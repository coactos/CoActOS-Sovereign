/**
 * P10 — the directory, and the requester side of join petitions.
 *
 * Two things live here, and both keep membership exactly where it belongs:
 *
 * **Listings.** A Space opts in to being listed, and the listing is signed by *the
 * Space itself* — its VTC's C-DID key, the same key that issues its membership
 * credentials. The descriptor is stored verbatim, so any reader (another instance, a
 * central aggregator, a device) can check that this Space really published this text.
 * The directory is an **index, never an authority** (D-17): it says what a Space is and
 * how one may ask to join; membership remains the Space's VMC.
 *
 * **Petitions.** Someone who is not in the Space asks to join, **on the Space's own
 * server** — devices cannot relay a petition to each other (D-16: the server is
 * canonical, the app DB is a mirror). Whether a Space takes petitions at all, and how
 * many of its members must endorse one, is the Space's **stack governance**: an enabled
 * `request_membership` binding, whose `min_approvals` fact is the bar. That bar is
 * captured on the petition when it is filed, so a rule change mid-petition cannot move
 * it underneath the petitioner. Reaching the bar admits the requester through the same
 * credentialled path as any other member (its VMC, issued by the membership registry) — a petition
 * never admits anyone by itself, and nothing here is self-service.
 *
 * A note on the threshold: `min_approvals` is the platform's shared slot for
 * "binding-supplied minimum approvals" (docs/plan.md §14), so the value read here is the
 * merged fact bag the engine itself would evaluate — read, not re-invented.
 */
import { randomBytes } from 'node:crypto';
import { signEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import {
  LISTING_DESCRIPTOR_VERSION, endorseNonce, listingNonce, petitionNonce, signedStatement, type SignedPurpose,
} from '@coactos/client-core/protocol';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { communitySigner } from '../trust/membership-credentials.js';
import type { MembershipRegistry } from '../trust/membership-registry.js';
import { IdentityError, verifyContextSignature } from '../identity/member-identity.js';
import { isPerson } from '../agents/agent-standing.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { PolicyService } from '../policy/policy-service.js';

/** How a Space may be joined, as its governance currently stands. */
export interface JoinPolicy {
  mode: 'petition' | 'invitation';
  minApprovals: number | null;
  rule: string | null;
}

/** One listed Space, as anyone may read it. */
export interface SpaceListingView {
  circleId: string;
  did: string;
  title: string;
  kind: string;
  purpose: string;
  memberCount: number;
  instance: string;
  join: JoinPolicy;
  listedAt: string;
  updatedAt: string;
  /** The descriptor the Space signed, byte-for-byte as stored. */
  listing: Record<string, unknown>;
  signature: string;
  signerDid: string;
  signerKey: string;
}

export interface PetitionView {
  id: string;
  circleId: string;
  requesterDid: string;
  requesterName: string;
  message: string;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  threshold: number;
  endorsements: string[];
  createdAt: string;
  decidedAt: string | null;
}

interface SpaceRow {
  id: string; name: string; description: string; kind: string; formality: string;
  vtc_identity_uuid: string | null; vtc_did: string | null; archived_at: Date | null;
}

interface ListingRow {
  circle_id: string; did: string; title: string; kind: string; purpose: string; instance_url: string;
  listing: unknown; signature: string; signer_did: string; signer_key: string;
  listed_at: Date; updated_at: Date;
}

interface PetitionRow {
  id: string; circle_id: string; requester_uuid: string; requester_did: string; requester_name: string;
  message: string; threshold: number; status: PetitionView['status']; created_at: Date; decided_at: Date | null;
}

/** The columns every petition read needs (the signed statement stays on the row). */
const PETITION_COLUMNS = 'id, circle_id, requester_uuid, requester_did, requester_name, message, threshold, status, created_at, decided_at';

const toIso = (d: Date | string): string => (d instanceof Date ? d.toISOString() : String(d));

export class SpaceDirectoryService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #policy: PolicyService;
  readonly #gov: GovernanceService;
  readonly #registry: MembershipRegistry;
  readonly #domain: string;
  readonly #instanceUrl: string;
  readonly #keySecret: string;
  /** Same side effects as adding a member by hand (credentials, chat, notifications). */
  onMemberAdded: (circleId: string, identityUuid: string, by: string) => Promise<void> = async () => {};

  constructor(deps: {
    db: Db; trust: TrustDb; policy: PolicyService; gov: GovernanceService; registry: MembershipRegistry;
    domain: string; instanceUrl: string; keySecret: string;
  }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#policy = deps.policy;
    this.#gov = deps.gov;
    this.#registry = deps.registry;
    this.#domain = deps.domain;
    this.#instanceUrl = deps.instanceUrl.replace(/\/+$/, '');
    this.#keySecret = deps.keySecret;
  }

  // ── listings: public reads ─────────────────────────────────────────────

  /** Every Space this instance currently lists. Public: it is a directory. */
  async list(): Promise<{ spaces: SpaceListingView[] }> {
    const rows = (await this.#db.query(
      `SELECT circle_id, did, title, kind, purpose, instance_url, listing, signature, signer_did, signer_key, listed_at, updated_at
         FROM app.space_listings WHERE unlisted_at IS NULL ORDER BY listed_at DESC LIMIT 200`,
    )).rows as ListingRow[];
    const spaces: SpaceListingView[] = [];
    for (const r of rows) spaces.push(await this.#view(r));
    return { spaces };
  }

  /** One Space's listing — what its landing page shows. Public. Accepts its DID or id. */
  async landing(idOrDid: string): Promise<SpaceListingView> {
    const r = (await this.#db.query(
      `SELECT circle_id, did, title, kind, purpose, instance_url, listing, signature, signer_did, signer_key, listed_at, updated_at
         FROM app.space_listings WHERE (did = $1 OR circle_id = $1) AND unlisted_at IS NULL`, [idOrDid],
    )).rows[0] as ListingRow | undefined;
    if (!r) throw new IdentityError('No Space is listed at that address.', 404);
    return this.#view(r);
  }

  /**
   * A Space's current join policy, derived from its **stack governance** (D-16). No
   * VTC means no policy and no bar to reach, so such a Space can only be invited into.
   */
  async joinPolicy(circleId: string): Promise<JoinPolicy> {
    const c = await this.#space(circleId);
    if (c.formality !== 'formal' || !c.vtc_did) return { mode: 'invitation', minApprovals: null, rule: null };
    const view = await this.#policy.view(c.vtc_did);
    const rule = view.rules.find((r) => (r.when as { action?: string } | undefined)?.action === 'request_membership');
    if (!rule) return { mode: 'invitation', minApprovals: null, rule: null };
    const raw = (view.facts as Record<string, unknown> | undefined)?.min_approvals;
    const min = typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 3;
    return { mode: 'petition', minApprovals: min, rule: rule.id ?? null };
  }

  // ── listings: the Space opts in, and only the Space signs ──────────────

  /** Publish (or re-publish) this Space's listing. An admin act, signed on the phone. */
  async publish(m: AuthedMember, circleId: string, body: { title?: unknown; purpose?: unknown; nonce?: unknown; signature?: unknown }) {
    const c = await this.#space(circleId);
    await this.#requireAdmin(m, circleId);
    if (c.archived_at) throw new IdentityError('This Space is archived.', 409);
    if (c.formality !== 'formal' || !c.vtc_identity_uuid || !c.vtc_did) {
      throw new IdentityError('Only a formal Space can be listed: the listing is signed by the Space itself. Make it formal first.', 409);
    }
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 120) : c.name;
    const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 600) : c.description;
    const statement = await this.#verifyAct(m, {
      nonce: body.nonce, signature: body.signature, purpose: 'listing', bind: (n) => listingNonce(n, circleId),
    });

    const descriptor = {
      v: LISTING_DESCRIPTOR_VERSION,
      did: c.vtc_did,
      instance: this.#instanceUrl,
      title,
      kind: c.kind,
      purpose,
      memberCount: await this.#memberCount(circleId),
      updatedAt: new Date().toISOString(),
    };
    const signed = await this.#signAsSpace(c.vtc_identity_uuid, descriptor);
    await this.#db.query(
      `INSERT INTO app.space_listings
         (circle_id, did, title, kind, purpose, instance_url, listing, signature, signer_did, signer_key, statement, admin_signature, unlisted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL)
       ON CONFLICT (circle_id) DO UPDATE SET
         did = EXCLUDED.did, title = EXCLUDED.title, kind = EXCLUDED.kind, purpose = EXCLUDED.purpose,
         instance_url = EXCLUDED.instance_url, listing = EXCLUDED.listing, signature = EXCLUDED.signature,
         signer_did = EXCLUDED.signer_did, signer_key = EXCLUDED.signer_key, statement = EXCLUDED.statement,
         admin_signature = EXCLUDED.admin_signature, updated_at = now(), unlisted_at = NULL`,
      [circleId, c.vtc_did, title, c.kind, purpose, this.#instanceUrl, JSON.stringify(descriptor), signed.signature,
        signed.signerDid, signed.signerKey, statement, String(body.signature ?? '')],
    );
    return this.landing(c.vtc_did);
  }

  /** Withdraw a listing: the Space stops being discoverable. Admin only. */
  async unlist(m: AuthedMember, circleId: string) {
    await this.#requireAdmin(m, circleId);
    const r = await this.#db.query(
      'UPDATE app.space_listings SET unlisted_at = now(), updated_at = now() WHERE circle_id = $1 AND unlisted_at IS NULL RETURNING did', [circleId],
    );
    if (!r.rowCount) throw new IdentityError('This Space is not listed.', 404);
    return { listed: false, did: r.rows[0].did as string };
  }

  // ── petitions: the requester side ──────────────────────────────────────

  /**
   * File a petition to join. Anyone with an account here may ask; whether asking is
   * allowed at all is the Space's governance, and its bar is captured now — so a rule
   * change mid-petition cannot move the bar underneath this petitioner.
   */
  async petition(m: AuthedMember, circleId: string, body: { message?: unknown; nonce?: unknown; signature?: unknown }) {
    const c = await this.#space(circleId);
    if (c.archived_at) throw new IdentityError('This Space is archived.', 409);
    const join = await this.joinPolicy(circleId);
    if (join.mode !== 'petition') throw new IdentityError('This Space is invitation only, so it does not take petitions.', 409);
    if (await this.#isMember(circleId, m.identityUuid)) throw new IdentityError('You are already in this Space.', 409);
    const open = await this.#db.query(
      "SELECT id FROM app.space_petitions WHERE circle_id = $1 AND requester_uuid = $2 AND status = 'pending'", [circleId, m.identityUuid],
    );
    if (open.rowCount) throw new IdentityError('You already have a petition waiting for endorsements.', 409);

    const statement = await this.#verifyAct(m, {
      nonce: body.nonce, signature: body.signature, purpose: 'petition', bind: (n) => petitionNonce(n, circleId),
    });
    const id = randomBytes(15).toString('base64url');
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : '';
    await this.#db.query(
      `INSERT INTO app.space_petitions
         (id, circle_id, requester_uuid, requester_did, requester_name, message, statement, signature, threshold, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')`,
      [id, circleId, m.identityUuid, m.did, await this.#displayName(m.identityUuid), message, statement,
        String(body.signature ?? ''), join.minApprovals ?? 3],
    );
    return this.petitionView(id);
  }

  /** A Space's petitions: its members see the open ones; a petitioner sees their own. */
  async petitions(m: AuthedMember, circleId: string) {
    await this.#space(circleId);
    const membership = await this.#membership(circleId, m.identityUuid);
    const rows = (await this.#db.query(
      membership
        ? `SELECT ${PETITION_COLUMNS} FROM app.space_petitions WHERE circle_id = $1 AND status = 'pending' ORDER BY created_at`
        : `SELECT ${PETITION_COLUMNS} FROM app.space_petitions WHERE circle_id = $1 AND requester_uuid = $2 ORDER BY created_at DESC`,
      membership ? [circleId] : [circleId, m.identityUuid],
    )).rows as PetitionRow[];
    const petitions: PetitionView[] = [];
    for (const r of rows) petitions.push(await this.petitionView(r.id));
    return {
      circleId,
      youAreAMember: Boolean(membership),
      youAreAnAdmin: membership?.is_admin === 1,
      petitions,
    };
  }

  /**
   * Endorse a petition. Only members of **that Space** may endorse (that is what makes
   * the count mean anything), the petitioner may not endorse their own, and reaching the
   * captured bar **admits** the petitioner through the ordinary credentialled path.
   */
  async endorse(m: AuthedMember, petitionId: string, body: { nonce?: unknown; signature?: unknown }) {
    const p = await this.#petition(petitionId);
    if (p.status !== 'pending') throw new IdentityError('This petition is already closed.', 409);
    if (p.requester_uuid === m.identityUuid) throw new IdentityError('A petitioner does not endorse their own petition.', 403);
    await this.#requireSpaceMember(m, p.circle_id);
    const statement = await this.#verifyAct(m, {
      nonce: body.nonce, signature: body.signature, purpose: 'endorse', bind: (n) => endorseNonce(n, petitionId),
    });
    await this.#db.query(
      `INSERT INTO app.space_petition_endorsements (petition_id, member_uuid, member_did, statement, signature)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (petition_id, member_uuid) DO NOTHING`,
      [petitionId, m.identityUuid, m.did, statement, String(body.signature ?? '')],
    );
    const admitted = (await this.#endorsementCount(petitionId)) >= p.threshold ? await this.#accept(p, m) : false;
    return { ...(await this.petitionView(p.id, await this.#endorsements(p.id))), admitted };
  }

  /** A member of the Space turns a petition down. */
  async decline(m: AuthedMember, petitionId: string) {
    const p = await this.#petition(petitionId);
    await this.#requireSpaceMember(m, p.circle_id);
    const r = await this.#db.query(
      "UPDATE app.space_petitions SET status = 'declined', decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'pending' RETURNING id",
      [petitionId, m.identityUuid],
    );
    if (!r.rowCount) throw new IdentityError('This petition is already closed.', 409);
    return this.petitionView(petitionId);
  }

  /** The petitioner takes their own petition back. */
  async withdraw(m: AuthedMember, petitionId: string) {
    const p = await this.#petition(petitionId);
    if (p.requester_uuid !== m.identityUuid) throw new IdentityError('Only the petitioner can withdraw a petition.', 403);
    const r = await this.#db.query(
      "UPDATE app.space_petitions SET status = 'withdrawn', decided_at = now() WHERE id = $1 AND status = 'pending' RETURNING id", [petitionId],
    );
    if (!r.rowCount) throw new IdentityError('This petition is already closed.', 409);
    return this.petitionView(petitionId);
  }

  /**
   * The bar is met: the Space admits the petitioner — the same VMC-issuing path as any
   * other member, so an accepted petition produces exactly the membership an invitation
   * would. The status change is the lock: whoever wins it admits, once.
   */
  async #accept(p: PetitionRow, by: AuthedMember): Promise<boolean> {
    const won = await this.#db.query(
      "UPDATE app.space_petitions SET status = 'accepted', decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'pending' RETURNING id",
      [p.id, by.identityUuid],
    );
    if (!won.rowCount) return false;
    await this.#registry.admit({
      circleId: p.circle_id, identityUuid: p.requester_uuid, member: { did: p.requester_did, name: p.requester_name },
      by: { did: by.did, name: by.displayName }, note: 'Asked to join and was endorsed.',
    });
    await this.#db.query(
      'INSERT INTO app.circle_members (circle_id, identity_uuid, is_admin) VALUES ($1, $2, false) ON CONFLICT DO NOTHING',
      [p.circle_id, p.requester_uuid],
    );
    await this.onMemberAdded(p.circle_id, p.requester_uuid, by.identityUuid);
    return true;
  }

  // ── internals ──────────────────────────────────────────────────────────

  async #space(id: string): Promise<SpaceRow> {
    const r = (await this.#db.query(
      'SELECT id, name, description, kind, formality, vtc_identity_uuid, vtc_did, archived_at FROM app.circles WHERE id = $1', [id],
    )).rows[0] as SpaceRow | undefined;
    if (!r) throw new IdentityError('Unknown Space.', 404);
    return r;
  }

  async #petition(id: string): Promise<PetitionRow> {
    const r = (await this.#db.query(`SELECT ${PETITION_COLUMNS} FROM app.space_petitions WHERE id = $1`, [id])).rows[0] as PetitionRow | undefined;
    if (!r) throw new IdentityError('Unknown petition.', 404);
    return r;
  }

  async #memberCount(circleId: string): Promise<number> {
    return Number((await this.#db.query(`SELECT count(*) AS n FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [circleId])).rows[0]?.n ?? 0);
  }

  async #isMember(circleId: string, identityUuid: string): Promise<boolean> {
    return Boolean((await this.#db.query(
      'SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, identityUuid],
    )).rowCount);
  }

  /** This member's row in that Space (undefined when they are not in it). */
  async #membership(circleId: string, identityUuid: string): Promise<{ is_admin: number } | undefined> {
    return (await this.#db.query(
      'SELECT is_admin FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, identityUuid],
    )).rows[0] as { is_admin: number } | undefined;
  }

  async #displayName(identityUuid: string): Promise<string> {
    const r = await this.#db.query('SELECT display_name FROM app.members WHERE identity_uuid = $1', [identityUuid]);
    return (r.rows[0]?.display_name as string | undefined) ?? '';
  }

  /** Endorsing and declining are acts of the Space, so of its members. */
  async #requireSpaceMember(m: AuthedMember, circleId: string): Promise<void> {
    if (!(await this.#isMember(circleId, m.identityUuid))) throw new IdentityError('Only members of this Space can do that.', 403);
  }

  /** Publishing a listing is an admin act, through the same governance check as any other. Organization admins may too. */
  async #requireAdmin(m: AuthedMember, circleId: string): Promise<void> {
    await this.#gov.require(m, 'group.admins', circleId, { orgAdminsToo: true });
  }

  async #endorsementCount(petitionId: string): Promise<number> {
    return Number((await this.#db.query(
      'SELECT count(*) AS n FROM app.space_petition_endorsements WHERE petition_id = $1', [petitionId],
    )).rows[0]?.n ?? 0);
  }

  async #endorsements(petitionId: string): Promise<string[]> {
    const r = await this.#db.query(
      'SELECT member_did FROM app.space_petition_endorsements WHERE petition_id = $1 ORDER BY endorsed_at', [petitionId]);
    return r.rows.map((x) => x.member_did as string);
  }

  /** One petition as the app sees it, with who endorsed it so far. */
  async petitionView(id: string, endorsements?: string[]): Promise<PetitionView> {
    const r = await this.#petition(id);
    return {
      id: r.id,
      circleId: r.circle_id,
      requesterDid: r.requester_did,
      requesterName: r.requester_name,
      message: r.message,
      status: r.status,
      threshold: r.threshold,
      endorsements: endorsements ?? (await this.#endorsements(id)),
      createdAt: toIso(r.created_at),
      decidedAt: r.decided_at ? toIso(r.decided_at) : null,
    };
  }

  /**
   * The signed-act dance every consequential write here shares — the same one
   * `formalize` does: consume a server challenge for this DID, then verify the person's
   * CoActOS context key over `coactos-<purpose>/v1` with the nonce bound to the thing the
   * act is about (`bind`). Returns the exact statement, so the act is recorded verbatim.
   */
  async #verifyAct(
    m: AuthedMember,
    input: { nonce: unknown; signature: unknown; purpose: SignedPurpose; bind: (nonce: string) => string },
  ): Promise<string> {
    if (typeof input.nonce !== 'string' || !input.nonce) throw new IdentityError('nonce is required');
    const used = await this.#db.query(
      `UPDATE app.auth_challenges SET used_at = now()
        WHERE nonce = $1 AND did = $2 AND used_at IS NULL AND expires_at > now() RETURNING nonce`, [input.nonce, m.did],
    );
    if (!used.rowCount) throw new IdentityError('That challenge is invalid or expired. Try again.', 401);
    const ctx = (await this.#db.query(
      'SELECT signing_public_key FROM app.member_contexts WHERE identity_uuid = $1 AND revoked_at IS NULL', [m.identityUuid],
    )).rows[0];
    if (!ctx) throw new IdentityError('Sign in again on your phone.', 401);
    const statement = signedStatement(input.purpose, this.#domain, input.bind(input.nonce), m.did);
    verifyContextSignature(new Uint8Array(ctx.signing_public_key), statement, input.signature);
    return statement;
  }

  /**
   * Sign a descriptor **as the Space**: the VTC's C-DID key — the same key that issues
   * its membership credentials, so a listing and a membership speak with one authority.
   * The public key travels with the listing, so a reader that has never seen this
   * instance can still check the signature.
   */
  async #signAsSpace(communityUuid: string, descriptor: Record<string, unknown>) {
    const signer = await communitySigner(this.#trust.ds, communityUuid, this.#keySecret);
    const row = await this.#trust.ds.get<{ public_key: Uint8Array }>(
      `SELECT k.public_key FROM keys k JOIN did_documents d ON d.uuid = k.did_document_uuid
        WHERE d.identity_uuid = ? AND d.context_type = 'community' AND k.key_type = 'ed25519'
        ORDER BY d.created_at LIMIT 1`, communityUuid,
    );
    if (!row) throw new Error(`community ${communityUuid} has no signing key`);
    const signature = Buffer.from(signEd25519(new TextEncoder().encode(JSON.stringify(descriptor)), signer.secretKey)).toString('base64');
    return { signerDid: signer.issuerDid, signerKey: Buffer.from(new Uint8Array(row.public_key)).toString('base64'), signature };
  }

  /** A stored listing, plus what only this instance can add: the live count and the policy. */
  async #view(r: ListingRow): Promise<SpaceListingView> {
    return {
      circleId: r.circle_id,
      did: r.did,
      title: r.title,
      kind: r.kind,
      purpose: r.purpose,
      memberCount: await this.#memberCount(r.circle_id),
      instance: r.instance_url,
      join: await this.joinPolicy(r.circle_id),
      listedAt: toIso(r.listed_at),
      updatedAt: toIso(r.updated_at),
      listing: (typeof r.listing === 'string' ? JSON.parse(r.listing) : (r.listing ?? {})) as Record<string, unknown>,
      signature: r.signature,
      signerDid: r.signer_did,
      signerKey: r.signer_key,
    };
  }
}
