/**
 * Membership and sign-in for an organization's instance.
 *
 *   invite → join:   an org admin creates an invite link; a person presents
 *                    their VTA + CoActOS delegation and signs a join challenge
 *                    with their context key. Valid invite → member.
 *   sign-in:         challenge → signature by the context key → 15-minute token.
 *
 * Membership credentials (VMCs) for the org VTN are Phase 5; for now joining
 * records an active membership row in the trust DB.
 */
import { HATEFUL, isHateful } from '@coactos/client-core/safety';
import { createHash, randomBytes } from 'node:crypto';
import { buildCoactosLink, signedStatement } from '@coactos/client-core/protocol';
import type { SharedProfileDetail } from '@coactos/client-core/profiles';
import type { SharedSkill } from '@coactos/client-core/skills';
import { verifyPeerVrc } from '@coactos/vta-core';
import type { Db, DbClient } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import * as didDocumentsRepo from '@p2p-trust-stack/core/db/repositories/did-documents-repo.js';
import { isRevoked } from '../trust/membership-credentials.js';
import { adminRule, type MembershipRegistry, type Who } from '../trust/membership-registry.js';
import {
  IdentityError,
  identityUuidOf,
  registerIdentity,
  registerVta,
  signatureVerifies,
  storedLog,
  verifyContextSignature,
  verifyDelegationFor,
  verifyPresentation,
  verifyVta,
  type VerifiedPresentation,
} from './member-identity.js';
import { issueAccessToken, verifyAccessToken, type AccessClaims } from './tokens.js';
import { DelegationError, encodeRotationLogEntry, extractEd25519PublicKey, primitives, type VerifiedDelegation } from '@coactos/vta-core';
import { iconOf } from './member-icon-service.js';
import { agentCards } from '../agents/agent-standing.js';
import type { DeviceService } from './device-service.js';
import type { GovernanceService } from '../governance/governance-service.js';

const CHALLENGE_TTL_S = 5 * 60;
/** Restore challenges are not for a DID (the phone does not know it yet), so they carry this instead. */
const RESTORE = 'restore';
const MAX_RESTORE_KEYS = 8;
/** A key nobody holds, to check a signature against when there is no other. */
const NOBODYS_KEY = primitives.generateEd25519KeyPair().publicKey;
const signInFailed = () => new IdentityError('Sign-in did not work. Check that you are a member of this organization and that this device still has access, then try again.', 401);
const noLonger = () => new IdentityError('You are no longer a member of this organization.', 403);
const notYet = () => new IdentityError('Your earlier membership has not been closed completely yet. Try again in a while.', 409);
const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');

export interface MemberServiceDeps {
  db: Db;
  trust: TrustDb;
  domain: string;
  publicUrl: string;
  sessionSecret: string;
  registry: MembershipRegistry;
  devices: DeviceService;
  governance: GovernanceService;
}

export interface AuthedMember {
  identityUuid: string;
  did: string;
  displayName: string;
  isOrgAdmin: boolean;
  /** Set when signed in from a linked browser rather than with the CoActOS context key. */
  deviceId?: string;
  /** False for members in the VTA-key (stack-agent) model, who have no CoActOS context. */
  hasContext?: boolean;
  /** Set for an AI agent, which only ever comes in through the agent door (agents/agent-service.ts). */
  agent?: true;
  /** The role an AI agent is acting in for this call. The door has checked that it holds it. */
  actingAs?: { roleId: string; circleId: string | null };
}

export class MemberService {
  /** Set by the app: a new member joined (e.g. to ask them to sign org-wide agreements). */
  onJoined: (identityUuid: string) => Promise<void> = async () => {};
  /** Set by the app: finish what ended when this person left, before they come back. False: it could not be. */
  beforeReturn: (identityUuid: string) => Promise<boolean> = async () => true;
  /** Set by the app: an application to join was filed (e.g. to tell organization admins). */
  onApplied: (identityUuid: string, displayName: string) => Promise<void> = async () => {};

  readonly deps: MemberServiceDeps;

  constructor(deps: MemberServiceDeps) {
    this.deps = deps;
  }

  routingHandle(identityUuid: string): string {
    return `${this.deps.publicUrl}/m/${identityUuid}`;
  }

  async #org() {
    const r = await this.deps.db.query('SELECT org_name, domain, vtn_identity_uuid, vtn_did FROM app.instance WHERE id = 1');
    if (!r.rowCount) throw new IdentityError('This instance has not been set up yet.', 409);
    return r.rows[0] as { org_name: string; domain: string; vtn_identity_uuid: string; vtn_did: string };
  }

  // ── challenges ──────────────────────────────────────────────────────────

  async challenge(did: unknown) {
    if (typeof did !== 'string' || !did.startsWith('did:scid:vh:') || did.length > 200) {
      throw new IdentityError('did must be a did:scid:vh identifier');
    }
    return this.#newChallenge(did);
  }

  async #newChallenge(subject: string) {
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_S * 1000);
    await this.deps.db.query('DELETE FROM app.auth_challenges WHERE expires_at < now()');
    await this.deps.db.query('INSERT INTO app.auth_challenges (nonce, did, expires_at) VALUES ($1, $2, $3)', [nonce, subject, expiresAt]);
    return { nonce, domain: this.deps.domain, expiresAt };
  }

  /** Consume a challenge nonce: it must exist, belong to this DID, be unexpired and unused. */
  async #consumeChallenge(client: DbClient | Db, did: string, nonce: unknown) {
    if (typeof nonce !== 'string') throw new IdentityError('nonce is required');
    if (!await this.#takeChallenge(client, did, nonce)) throw new IdentityError('That sign-in challenge is invalid or expired. Try again.', 401);
  }

  /** For the agent door, which signs in with the same challenges. */
  takeChallenge(did: string, nonce: string): Promise<boolean> {
    return this.#takeChallenge(this.deps.db, did, nonce);
  }

  async #takeChallenge(client: DbClient | Db, subject: string, nonce: string): Promise<boolean> {
    const r = await client.query(
      `UPDATE app.auth_challenges SET used_at = now()
        WHERE nonce = $1 AND did = $2 AND used_at IS NULL AND expires_at > now()
        RETURNING nonce`, [nonce, subject],
    );
    return Boolean(r.rowCount);
  }

  // ── invites ─────────────────────────────────────────────────────────────

  async createInvite(admin: AuthedMember, opts: { maxUses?: unknown; expiresInDays?: unknown }) {
    await this.deps.governance.require(admin, 'org.invite', null);
    const maxUses = opts.maxUses === undefined ? 1 : Number(opts.maxUses);
    const days = opts.expiresInDays === undefined ? 7 : Number(opts.expiresInDays);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 500) throw new IdentityError('maxUses must be 1–500');
    if (!(days > 0 && days <= 30)) throw new IdentityError('expiresInDays must be greater than 0 and at most 30');
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + days * 86_400_000);
    await this.deps.db.query(
      'INSERT INTO app.invites (token_hash, created_by, expires_at, max_uses) VALUES ($1, $2, $3, $4)',
      [sha256hex(token), admin.identityUuid, expiresAt, maxUses],
    );
    return {
      token,
      joinUrl: buildCoactosLink({ kind: 'join', instance: this.deps.publicUrl, token }),
      expiresAt,
      maxUses,
    };
  }

  async inviteInfo(token: unknown) {
    const org = await this.#org();
    const r = await this.deps.db.query(
      `SELECT expires_at FROM app.invites
        WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses`,
      [sha256hex(String(token ?? ''))],
    );
    if (!r.rowCount) throw new IdentityError('This invitation is not valid (it may have expired or been used).', 404);
    return { orgName: org.org_name, domain: this.deps.domain, expiresAt: r.rows[0].expires_at };
  }

  // ── join ────────────────────────────────────────────────────────────────

  async join(body: { token?: unknown; name?: unknown; did?: unknown; rotationLog?: unknown; delegation?: unknown; nonce?: unknown; signature?: unknown; signingKey?: unknown; vouchers?: unknown }) {
    const org = await this.#org();
    const displayName = cleanName(body.name);
    // VTA-key model (stack agent): no delegation; the VTA's own key signs the join.
    const vtaKey = body.signingKey === 'vta';
    const verified = vtaKey ? null : verifyPresentation(body);
    const vta = vtaKey ? verifyVta(body.did, body.rotationLog) : verified!.vta;
    const identityUuid = identityUuidOf(vta.did);

    const client = await this.deps.db.connect();
    try {
      await this.beforeReturn(identityUuid);
      await client.query('BEGIN');
      // Fast-track: if a current member vouches for this person via a peer VRC
      // ("I personally know them"), that takes the place of an invite token.
      const vouch = await this.#vouchingMember(body, vta.did);
      let inviteTokenHash: string | null = null;
      let joinTicketId: string | null = null;
      if (!vouch) {
        const tokenHash = sha256hex(String(body.token ?? ''));
        const invite = (await client.query(
          `SELECT token_hash FROM app.invites
            WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses
            FOR UPDATE`, [tokenHash],
        )).rows[0];
        if (invite) {
          inviteTokenHash = invite.token_hash as string;
        } else {
          // Open join: a single-use ticket issued by the /join page, only while open joining is on.
          const ticket = (await client.query(
            `SELECT id FROM app.join_tickets
              WHERE token_hash = $1 AND mode = 'join' AND used_at IS NULL AND expires_at > now()
              FOR UPDATE`, [tokenHash],
          )).rows[0];
          if (!ticket) throw new IdentityError('This invitation is not valid (it may have expired or been used).', 404);
          const allow = (await client.query("SELECT landing_join_button FROM app.instance WHERE id = 1")).rows[0]?.landing_join_button;
          if (allow !== 'join') throw new IdentityError('This organization does not allow open joining.', 403);
          joinTicketId = ticket.id as string;
        }
      }
      await this.#consumeChallenge(client, vta.did, body.nonce);
      const signingPublicKey = vtaKey ? vta.signingPublicKey : verified!.delegation.signingPublicKey;
      verifyContextSignature(signingPublicKey, signedStatement('join', this.deps.domain, body.nonce as string, vta.did), body.signature);
      await this.#mayReturn(client, identityUuid, vouch ? null : inviteTokenHash);

      // The stack's services self-transact, so no outer trust-DB transaction here.
      const tds = this.deps.trust.ds;
      const identity = vtaKey
        ? await registerVta(tds, vta, displayName, this.routingHandle(identityUuid))
        : await registerIdentity(tds, verified!, displayName, this.routingHandle(identityUuid));
      const self: Who = { did: vta.did, name: displayName };
      const inviter = vouch ?? (inviteTokenHash && (await client.query('SELECT created_by FROM app.invites WHERE token_hash = $1', [inviteTokenHash])).rows[0]?.created_by as string | null);
      await this.deps.registry.admit({
        circleId: null, identityUuid: identity.uuid, member: self, by: inviter ? await this.deps.registry.who(inviter) : self,
        note: vouch ? 'A member showed that they know this person.' : inviteTokenHash ? 'Came with an invitation.' : 'Came through the open door.',
      });

      await seat(client, identityUuid, vta.did, displayName);
      if (!vtaKey) await upsertContext(client, identityUuid, verified!);
      if (inviteTokenHash) await client.query('UPDATE app.invites SET uses = uses + 1 WHERE token_hash = $1', [inviteTokenHash]);
      if (joinTicketId) await client.query('UPDATE app.join_tickets SET used_at = now(), used_by = $2 WHERE id = $1', [joinTicketId, identityUuid]);
      await client.query('COMMIT');
      await this.onJoined(identityUuid).catch(() => {});
      return { orgName: org.org_name, did: vta.did };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** Not while they are a member. Someone who was removed needs an invitation made since, not an open door or an old link. */
  async #mayReturn(q: { query: Db['query'] }, identityUuid: string, inviteTokenHash: string | null) {
    const was = (await q.query('SELECT kind, left_at, left_by, left_done_at FROM app.members WHERE identity_uuid = $1', [identityUuid])).rows[0];
    if (!was) return;
    if (was.kind !== 'former') throw new IdentityError('You are already a member of this organization.', 409);
    if (!was.left_done_at) throw notYet();
    if (was.left_by === identityUuid) return;
    const fresh = inviteTokenHash && (await q.query('SELECT 1 FROM app.invites WHERE token_hash = $1 AND created_at >= $2', [inviteTokenHash, was.left_at])).rowCount;
    if (!fresh) throw new IdentityError('You were removed from this organization. To come back, ask an admin for a new invitation.', 403);
  }

  // ── open joining and applications ─────────────────────────────────────────

  /** Issue a single-use ticket for the /join or /apply page (carried in its QR code). */
  async startJoinTicket(mode: 'join' | 'apply') {
    const org = await this.#org();
    const allow = (await this.deps.db.query('SELECT landing_join_button FROM app.instance WHERE id = 1')).rows[0]?.landing_join_button;
    if (mode === 'join' && allow !== 'join') throw new IdentityError('This organization does not allow open joining.', 403);
    if (mode === 'apply' && allow !== 'apply') throw new IdentityError('This organization does not take applications here.', 403);
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    await this.deps.db.query('INSERT INTO app.join_tickets (id, mode, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
      [randomBytes(9).toString('base64url'), mode, sha256hex(token), expiresAt]);
    return { token, joinUrl: buildCoactosLink({ kind: mode, instance: this.deps.publicUrl, token }), expiresAt, orgName: org.org_name };
  }

  /** What a scanned join/apply link refers to, before the person commits. */
  async joinInfo(token: unknown) {
    const org = await this.#org();
    const hash = sha256hex(String(token ?? ''));
    const invite = await this.deps.db.query(
      'SELECT 1 FROM app.invites WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses', [hash]);
    if (invite.rowCount) return { orgName: org.org_name, mode: 'invite', domain: this.deps.domain };
    const ticket = await this.deps.db.query(
      "SELECT mode FROM app.join_tickets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()", [hash]);
    if (ticket.rowCount) return { orgName: org.org_name, mode: ticket.rows[0].mode, domain: this.deps.domain };
    throw new IdentityError('This link is not valid (it may have expired or been used).', 404);
  }

  /** File an application to join (the /apply ceremony): record the person, await an admin's answer. */
  async apply(body: { token?: unknown; name?: unknown; did?: unknown; rotationLog?: unknown; delegation?: unknown; nonce?: unknown; signature?: unknown; signingKey?: unknown }) {
    const org = await this.#org();
    const displayName = cleanName(body.name);
    const vtaKey = body.signingKey === 'vta';
    const verified = vtaKey ? null : verifyPresentation(body);
    const vta = vtaKey ? verifyVta(body.did, body.rotationLog) : verified!.vta;
    const identityUuid = identityUuidOf(vta.did);

    const client = await this.deps.db.connect();
    try {
      await client.query('BEGIN');
      const ticket = (await client.query(
        `SELECT id FROM app.join_tickets
          WHERE token_hash = $1 AND mode = 'apply' AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
        [sha256hex(String(body.token ?? ''))],
      )).rows[0];
      if (!ticket) throw new IdentityError('This application link is not valid (it may have expired or been used).', 404);
      await this.#consumeChallenge(client, vta.did, body.nonce);
      const signingPublicKey = vtaKey ? vta.signingPublicKey : verified!.delegation.signingPublicKey;
      verifyContextSignature(signingPublicKey, signedStatement('apply', this.deps.domain, body.nonce as string, vta.did), body.signature);
      if ((await client.query("SELECT 1 FROM app.members WHERE identity_uuid = $1 AND kind <> 'former'", [identityUuid])).rowCount) {
        throw new IdentityError('You are already a member of this organization.', 409);
      }

      const id = randomBytes(12).toString('base64url');
      await client.query(
        `INSERT INTO app.org_join_requests (id, requester_uuid, requester_did, requester_name, rotation_log, delegation, vta_key, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
         ON CONFLICT (requester_uuid) DO UPDATE SET status = 'pending', meeting_requested = false,
           requester_did = EXCLUDED.requester_did, requester_name = EXCLUDED.requester_name,
           rotation_log = EXCLUDED.rotation_log, delegation = EXCLUDED.delegation, vta_key = EXCLUDED.vta_key,
           created_at = now()`,
        [id, identityUuid, vta.did, displayName, body.rotationLog ?? [], body.delegation ?? null, vtaKey],
      );
      await client.query('UPDATE app.join_tickets SET used_at = now() WHERE id = $1', [ticket.id]);
      await client.query('COMMIT');
      await this.onApplied(identityUuid, displayName).catch(() => {});
      return { applied: true, orgName: org.org_name };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  /** Pending applications to join, for organization admins. */
  async joinRequests(m: AuthedMember) {
    await this.deps.governance.require(m, 'org.invite', null);
    const rows = await this.deps.db.query(
      `SELECT id, requester_uuid, requester_did, requester_name, message, status, meeting_requested, created_at, decided_at
         FROM app.org_join_requests WHERE status = 'pending' ORDER BY created_at`,
    );
    return { requests: rows.rows.map((r) => this.#requestShape(r)) };
  }

  /** Accept an application: register, admit and seat the applicant exactly as an invite would. */
  async acceptJoinRequest(m: AuthedMember, id: string) {
    await this.deps.governance.require(m, 'org.invite', null);
    const r = (await this.deps.db.query("SELECT * FROM app.org_join_requests WHERE id = $1 AND status = 'pending'", [id])).rows[0];
    if (!r) throw new IdentityError('No such pending application.', 404);
    if (!await this.beforeReturn(r.requester_uuid)) throw notYet();
    const tds = this.deps.trust.ds;
    const vtaKey = r.vta_key === true;
    const verified = vtaKey ? null : verifyPresentation({ did: r.requester_did, rotationLog: r.rotation_log, delegation: r.delegation });
    const vta = vtaKey ? verifyVta(r.requester_did, r.rotation_log) : verified!.vta;
    const identity = vtaKey
      ? await registerVta(tds, vta, r.requester_name, this.routingHandle(r.requester_uuid))
      : await registerIdentity(tds, verified!, r.requester_name, this.routingHandle(r.requester_uuid));
    await this.deps.registry.admit({
      circleId: null, identityUuid: identity.uuid, member: { did: r.requester_did, name: r.requester_name }, by: { did: m.did, name: m.displayName }, note: 'Applied and was accepted.',
    });
    await seat(this.deps.db, r.requester_uuid, r.requester_did, r.requester_name);
    if (!vtaKey) await upsertContext(this.deps.db, r.requester_uuid, verified!);
    await this.deps.db.query("UPDATE app.org_join_requests SET status = 'accepted', decided_at = now(), decided_by = $2 WHERE id = $1", [id, m.identityUuid]);
    await this.onJoined(r.requester_uuid).catch(() => {});
    return { accepted: true, requesterUuid: r.requester_uuid as string };
  }

  /** Decline an application. */
  async declineJoinRequest(m: AuthedMember, id: string) {
    await this.deps.governance.require(m, 'org.invite', null);
    const changed = await this.deps.db.query(
      "UPDATE app.org_join_requests SET status = 'declined', decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'pending' RETURNING id",
      [id, m.identityUuid],
    );
    if (!changed.rowCount) throw new IdentityError('No such pending application.', 404);
    return { declined: true };
  }

  /** Ask the applicant to meet before a decision is made. */
  async requestMeeting(m: AuthedMember, id: string) {
    await this.deps.governance.require(m, 'org.invite', null);
    const changed = await this.deps.db.query(
      "UPDATE app.org_join_requests SET meeting_requested = true WHERE id = $1 AND status = 'pending' RETURNING id",
      [id],
    );
    if (!changed.rowCount) throw new IdentityError('No such pending application.', 404);
    return { meetingRequested: true };
  }

  #requestShape(r: Record<string, any>) {
    return {
      id: r.id, requesterDid: r.requester_did, requesterName: r.requester_name,
      message: r.message ?? '', status: r.status, meetingRequested: Boolean(r.meeting_requested),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ''),
    };
  }

  /**
   * A current member who vouches for this joiner via a peer VRC ("I personally
   * know them") — the fast-track alternative to an invite token. Returns the
   * vouching member's identity UUID, or null when nobody valid vouches.
   */
  async #vouchingMember(body: { vouchers?: unknown }, subjectDid: string): Promise<string | null> {
    const vouchers = Array.isArray(body.vouchers) ? body.vouchers : [];
    for (const v of vouchers) {
      const vc = (v as { vc?: unknown })?.vc;
      const issuer = (vc as { issuer?: unknown })?.issuer;
      if (!vc || typeof issuer !== 'string') continue;
      const member = (await this.deps.db.query("SELECT identity_uuid FROM app.members WHERE did = $1 AND kind = 'human'", [issuer])).rows[0];
      if (!member) continue;
      try {
        verifyPeerVrc(vc, await storedLog(this.deps.trust.ds, issuer), { subject: subjectDid });
      } catch { continue; }
      return member.identity_uuid as string;
    }
    return null;
  }

  // ── sign-in ─────────────────────────────────────────────────────────────

  /**
   * Every failure before the signature is proven gets one answer, whoever is asking.
   * What is the matter with someone's access is told only to the holder of its key.
   */
  async login(body: { did?: unknown; nonce?: unknown; signature?: unknown; delegation?: unknown; deviceId?: unknown; signingKey?: unknown }) {
    const { did, nonce, signature, deviceId } = body;
    if (typeof did !== 'string') throw new IdentityError('did is required');
    if (typeof nonce !== 'string') throw new IdentityError('nonce is required');
    if (typeof signature !== 'string') throw new IdentityError('signature is required');
    if (deviceId !== undefined && typeof deviceId !== 'string') throw new IdentityError('deviceId must be text');

    if (!await this.#takeChallenge(this.deps.db, did, nonce)) throw signInFailed();
    const identityUuid = identityUuidOf(did);
    const kind = (await this.deps.db.query('SELECT kind FROM app.members WHERE identity_uuid = $1', [identityUuid])).rows[0]?.kind;
    const isMember = kind === 'human' || kind === 'former';
    const statement = signedStatement('login', this.deps.domain, nonce, did);
    /** Without a key to check against, the same work is done and the answer is no. */
    const prove = (key: Uint8Array | null | undefined) => {
      const good = signatureVerifies(key ?? NOBODYS_KEY, statement, signature);
      if (!key || !good) throw signInFailed();
      if (kind === 'former') throw noLonger();
    };
    const signedIn = (dev?: string) => {
      const { token, expiresAt } = issueAccessToken(this.deps.sessionSecret, { sub: identityUuid, did, aud: this.deps.domain, ...(dev ? { dev } : {}) });
      return { accessToken: token, expiresAt };
    };

    // A device may sign in directly with its VTA root key — the stack-agent model,
    // where the UI holds no context key. Verified against the stored rotation log.
    if (body.signingKey === 'vta') {
      const latest = isMember ? (await storedLog(this.deps.trust.ds, did)).at(-1) : undefined;
      prove(latest && extractEd25519PublicKey(latest.didDocument));
      return signedIn();
    }

    const ctx = isMember ? (await this.deps.db.query(
      'SELECT signing_public_key, valid_until, revoked_at FROM app.member_contexts WHERE identity_uuid = $1', [identityUuid],
    )).rows[0] as { signing_public_key: Buffer; valid_until: Date; revoked_at: Date | null } | undefined : undefined;

    // A linked browser signs in with its own key (never the context key).
    if (deviceId !== undefined) {
      const device = isMember ? await this.deps.devices.signInKey(deviceId, identityUuid) : null;
      prove(device?.publicKey);
      if (!ctx || ctx.revoked_at || ctx.valid_until.getTime() <= Date.now()) throw new IdentityError('Your CoActOS access has been revoked or has expired.', 401);
      if (!device!.active) throw new IdentityError('This browser is no longer linked. Link it again with your phone.', 401);
      await this.deps.devices.markUsed(deviceId);
      return signedIn(deviceId);
    }

    // A device may present a fresher delegation (renewal); accept it if the current root key signed it.
    let renewal: VerifiedDelegation | null = null;
    let refused: DelegationError | null = null;
    if (isMember && body.delegation !== undefined) {
      const latest = (await storedLog(this.deps.trust.ds, did)).at(-1);
      if (latest) {
        try { renewal = verifyDelegationFor(did, latest, body.delegation); } catch (err) {
          refused = err instanceof DelegationError ? err : new DelegationError('The delegation could not be read.');
        }
      }
    }
    prove(renewal?.signingPublicKey ?? (ctx && new Uint8Array(ctx.signing_public_key)));
    if (refused) throw new IdentityError(refused.message, 401);
    if (ctx?.revoked_at) throw new IdentityError('This device’s CoActOS access has been revoked.', 401);
    if (renewal) await upsertContext(this.deps.db, identityUuid, { delegation: renewal, delegationVc: body.delegation });
    else if (ctx!.valid_until.getTime() <= Date.now()) throw new IdentityError('Your CoActOS access has expired; renew it on your device.', 401);
    return signedIn();
  }

  // ── restoring on a new phone ────────────────────────────────────────────

  async restoreChallenge() {
    return this.#newChallenge(RESTORE);
  }

  /**
   * Give a member's identity (DID and rotation log) to whoever holds its signing key.
   * Every signature is checked before anything is looked up.
   */
  async restoreIdentity(body: { nonce?: unknown; proofs?: unknown }) {
    const { nonce } = body;
    if (typeof nonce !== 'string') throw new IdentityError('nonce is required');
    const proofs = (Array.isArray(body.proofs) ? body.proofs : []) as Array<{ publicKey?: unknown; signature?: unknown } | null>;
    if (!proofs.length || proofs.length > MAX_RESTORE_KEYS) throw new IdentityError(`proofs must hold 1–${MAX_RESTORE_KEYS} signed keys`);
    if (!await this.#takeChallenge(this.deps.db, RESTORE, nonce)) throw signInFailed();
    const keys = proofs.map((p) => {
      const key = Buffer.from(typeof p?.publicKey === 'string' ? p.publicKey : '', 'base64');
      const statement = signedStatement('restore', this.deps.domain, nonce, key.toString('base64'));
      if (key.length !== 32 || !signatureVerifies(new Uint8Array(key), statement, p?.signature)) throw signInFailed();
      return key;
    });
    const ds = this.deps.trust.ds;
    for (const key of keys) {
      const row = await ds.get<{ identity_uuid: string }>(
        `SELECT k.identity_uuid FROM keys k JOIN identities i ON i.uuid = k.identity_uuid
          WHERE k.key_type = 'ed25519' AND k.public_key = ? AND i.role = 'vta' AND i.custody = 'remote' LIMIT 1`, key,
      );
      const doc = row ? await didDocumentsRepo.findPrimaryForIdentity(ds, row.identity_uuid) : null;
      if (doc) return { did: doc.did as string, rotationLog: await this.rotationLog(doc.did) };
    }
    throw new IdentityError('No member uses that key here', 404);
  }

  /** A known identity's rotation log as it goes over the wire; empty when unknown. */
  async rotationLog(did: string): Promise<string[]> {
    return (await storedLog(this.deps.trust.ds, did)).map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));
  }

  /**
   * Resolve a bearer token to a current member. Their membership credential decides, every time: without one
   * in force they are not let in, and only one that says so makes them an admin.
   */
  async authenticate(authorization: string | undefined): Promise<AuthedMember> {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
    const claims: AccessClaims | null = token ? verifyAccessToken(this.deps.sessionSecret, token, this.deps.domain) : null;
    if (!claims) throw new IdentityError('Sign in required.', 401);
    const r = await this.deps.db.query(
      `SELECT m.identity_uuid, m.did, m.display_name,
              c.identity_uuid IS NOT NULL AS has_context
         FROM app.members m LEFT JOIN app.member_contexts c USING (identity_uuid)
        WHERE m.identity_uuid = $1 AND m.kind = 'human' AND (c.identity_uuid IS NULL OR c.revoked_at IS NULL)`, [claims.sub],
    );
    if (!r.rowCount && (await this.deps.db.query("SELECT 1 FROM app.members WHERE identity_uuid = $1 AND kind = 'former'", [claims.sub])).rowCount) throw noLonger();
    if (!r.rowCount) throw new IdentityError('Sign in required.', 401);
    if (claims.dev && !(await this.deps.devices.isActive(claims.dev))) {
      throw new IdentityError('This browser is no longer linked. Link it again with your phone.', 401);
    }
    const m = r.rows[0];
    const standing = await this.deps.registry.standing(m.identity_uuid);
    if (!standing) throw noLonger();
    return { identityUuid: m.identity_uuid, did: m.did, displayName: m.display_name, isOrgAdmin: standing.admin, deviceId: claims.dev, hasContext: m.has_context };
  }

  async me(m: AuthedMember) {
    const org = await this.#org();
    const joined = (await this.deps.db.query('SELECT joined_at, icon_color, picture_id, picture_url FROM app.members WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    return {
      identityUuid: m.identityUuid, did: m.did, displayName: m.displayName, isOrgAdmin: m.isOrgAdmin, joinedAt: joined.joined_at, icon: iconOf(joined),
      org: { name: org.org_name, vtnDid: org.vtn_did, domain: org.domain },
      signedInWith: m.deviceId ? 'linked-browser' : m.hasContext ? 'coactos-key' : 'vta-key',
      /** What the governance rules let this member do at organization level. */
      can: await this.deps.governance.permissions(m, null),
      payments: await this.#payments(m),
      adminRule: await adminRule(this.deps.db),
      ...(m.isOrgAdmin ? { former: (await this.deps.db.query("SELECT count(*)::int AS n FROM app.members WHERE kind = 'former' AND erased_at IS NULL")).rows[0].n as number } : {}),
      safety: {
        /** Reports waiting for this admin. */
        reports: m.isOrgAdmin ? (await this.deps.db.query('SELECT count(*)::int AS n FROM app.reports WHERE closed_at IS NULL AND about <> $1', [m.identityUuid])).rows[0].n as number : 0,
      },
    };
  }

  async #payments(m: AuthedMember) {
    const on = (await this.deps.db.query('SELECT kind FROM app.payment_providers WHERE enabled')).rows.map((r) => r.kind as string);
    return {
      members: on.includes('members'), org: on.includes('stripe') || on.includes('link'),
      mine: Boolean((await this.deps.db.query('SELECT 1 FROM app.payments WHERE payer = $1 OR payee = $1 LIMIT 1', [m.identityUuid])).rowCount),
    };
  }

  async updateProfile(m: AuthedMember, body: { displayName?: unknown }) {
    const displayName = cleanName(body.displayName);
    await this.deps.db.query('UPDATE app.members SET display_name = $2 WHERE identity_uuid = $1', [m.identityUuid, displayName]);
    return this.me({ ...m, displayName });
  }

  /** The member's own membership credentials (org and groups), to keep on their device. */
  async myCredentials(m: AuthedMember) {
    const rows = await this.deps.trust.ds.all<{ uuid: string; w3c_vc_json: string; issuer_identity_uuid: string }>(
      `SELECT c.uuid, c.w3c_vc_json, c.issuer_identity_uuid FROM credentials c
         JOIN identities s ON s.uuid = c.subject_identity_uuid
        WHERE s.uuid = ? AND c.vc_type = 'vmc' ORDER BY c.created_at`, m.identityUuid,
    );
    const out = [];
    for (const r of rows) {
      out.push({ uuid: r.uuid, communityIdentityUuid: r.issuer_identity_uuid, revoked: await isRevoked(this.deps.trust.ds, r.uuid), vc: JSON.parse(r.w3c_vc_json) });
    }
    return { credentials: out };
  }

  /** One member as every other member sees them: with the profile they chose and the skills they do not hide from this organization. */
  async member(did: string) {
    const [m] = await this.#directory("WHERE m.did = $1 AND m.kind <> 'former'", [did]);
    if (!m) throw new IdentityError('No such member.', 404);
    return m;
  }

  async members() {
    return { members: (await this.#directory("WHERE m.kind <> 'former'", [])).filter((m) => m.agent?.state !== 'ended' && m.agent?.state !== 'waiting') };
  }

  /** Everyone's name and icon, without their profiles: what the app needs to draw a person anywhere. Those who have left too: their name stays on what they did. */
  async people() {
    const { rows } = await this.deps.db.query('SELECT did, display_name, kind, icon_color, picture_id, picture_url FROM app.members ORDER BY joined_at, rowid');
    return { people: rows.map((m) => ({ did: m.did as string, displayName: m.display_name as string, icon: iconOf(m), agent: m.kind === 'ai_agent' })) };
  }

  async #directory(where: string, params: unknown[]) {
    const { rows } = await this.deps.db.query(
      `SELECT m.identity_uuid, m.did, m.display_name, m.is_org_admin, m.joined_at, m.icon_color, m.picture_id, m.picture_url, p.profile_uuid, p.label, p.purpose, p.details
         FROM app.members m LEFT JOIN app.member_profiles p ON p.identity_uuid = m.identity_uuid ${where} ORDER BY m.joined_at, m.rowid`, params);
    const skills = new Map<string, SharedSkill[]>();
    for (const s of (await this.deps.db.query(
      `SELECT s.* FROM app.member_skills s JOIN app.members m ON m.identity_uuid = s.identity_uuid ${where} ORDER BY s.name_key`, params)).rows) {
      const list = skills.get(s.identity_uuid) ?? [];
      list.push({ uuid: s.skill_uuid, name: s.name, description: s.description, category: s.category, mastery: s.mastery });
      skills.set(s.identity_uuid, list);
    }
    const agents = await agentCards(this.deps.db);
    return rows.map((m) => ({
      ...(agents.has(m.identity_uuid) ? { agent: agents.get(m.identity_uuid)! } : {}),
      did: m.did as string, displayName: m.display_name as string, isOrgAdmin: m.is_org_admin as boolean, joinedAt: m.joined_at as Date, icon: iconOf(m),
      profile: m.profile_uuid ? { uuid: m.profile_uuid as string, label: m.label as string, purpose: m.purpose as string, details: m.details as SharedProfileDetail[] } : null,
      skills: skills.get(m.identity_uuid) ?? [],
    }));
  }
}

/** Make someone a member, or a member again. */
async function seat(q: { query: Db['query'] }, identityUuid: string, did: string, displayName: string) {
  // The access that ended when they left does not stand in the way of the new one.
  await q.query("DELETE FROM app.member_contexts WHERE identity_uuid = $1 AND EXISTS (SELECT 1 FROM app.members m WHERE m.identity_uuid = $1 AND m.kind = 'former')", [identityUuid]);
  await q.query(
    `INSERT INTO app.members (identity_uuid, did, display_name) VALUES ($1, $2, $3)
     ON CONFLICT (identity_uuid) DO UPDATE SET kind = 'human', display_name = EXCLUDED.display_name, joined_at = now(), left_at = NULL, left_by = NULL, left_done_at = NULL, erased_at = NULL
       WHERE kind = 'former'`, [identityUuid, did, displayName]);
}

export function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (n.length < 1 || n.length > 80) throw new IdentityError('name must be 1–80 characters.');
  if (isHateful(n)) throw new IdentityError(HATEFUL, 422);
  return n;
}

/** Store (or replace with a fresher one) the member's CoActOS context keys. */
export async function upsertContext(
  q: { query: Db['query'] },
  identityUuid: string,
  p: Pick<VerifiedPresentation, 'delegation' | 'delegationVc'>,
) {
  await q.query(
    `INSERT INTO app.member_contexts
       (identity_uuid, context_id, signing_public_key, agreement_public_key, root_key_version, delegation, valid_until)
     VALUES ($1, $2, $3, $4, $5, $6, to_timestamp($7))
     ON CONFLICT (identity_uuid) DO UPDATE SET
       context_id = EXCLUDED.context_id,
       signing_public_key = EXCLUDED.signing_public_key,
       agreement_public_key = EXCLUDED.agreement_public_key,
       root_key_version = EXCLUDED.root_key_version,
       delegation = EXCLUDED.delegation,
       valid_until = EXCLUDED.valid_until,
       updated_at = now()
     WHERE app.member_contexts.revoked_at IS NULL`,
    [
      identityUuid, p.delegation.contextId,
      Buffer.from(p.delegation.signingPublicKey), Buffer.from(p.delegation.agreementPublicKey),
      p.delegation.rootKeyVersion, JSON.stringify(p.delegationVc), p.delegation.validUntil,
    ],
  );
}
