/**
 * The one place where people become members or admins, and stop being so, in the organization and in
 * formal groups. Each change is made to the membership credential first and then written to the
 * membership record: a list that is only added to, where every entry names the one before it by its
 * digest and carries the organization's signature.
 */
import { DEFAULT_ADMIN_RULE, type AdminRule, type MembershipLogEntry, type MembershipLogKind, type MembershipLogPage } from '@coactos/client-core/admins';
import { artifactDigest, extractEd25519PublicKey, primitives, resolveDidPeer4 } from '@coactos/vta-core';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from './trust-db.js';
import { admitWithCredential, communitySigner, identityByUuid, membershipStanding, reissueWithRole, removeWithRevocation, type Standing } from './membership-credentials.js';

export interface Who { did: string; name: string }
type Written = Partial<Omit<MembershipLogEntry, 'seq' | 'kind' | 'at' | 'previous' | 'community'>>;
interface Place { communityUuid: string; communityDid: string; circleId: string | null }

const PAGE = 50;
const bytes = (s: string) => new TextEncoder().encode(s);

export async function adminRule(db: Db): Promise<AdminRule> {
  const r = (await db.query('SELECT need_admins, need_members, need_connection FROM app.org_admin_rule WHERE id = 1')).rows[0];
  return r ? { admins: r.need_admins, members: r.need_members, connection: r.need_connection } : { ...DEFAULT_ADMIN_RULE };
}

export class MembershipRegistry {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #secret: () => string;
  #queues = new Map<string, Promise<unknown>>();

  constructor(deps: { db: Db; trust: TrustDb; communityKeySecret: () => string }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#secret = deps.communityKeySecret;
  }

  /** Changes to who is an admin happen one at a time, so that the last two cannot both stop at once. */
  serial<T>(fn: () => Promise<T>): Promise<T> { return this.#queue('admins', fn); }

  #queue<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.#queues.get(name) ?? Promise.resolve()).then(fn, fn);
    this.#queues.set(name, run.catch(() => {}));
    return run;
  }

  async #org(): Promise<Place | null> {
    const r = (await this.#db.query('SELECT vtn_identity_uuid, vtn_did FROM app.instance WHERE id = 1')).rows[0];
    return r ? { communityUuid: r.vtn_identity_uuid, communityDid: r.vtn_did, circleId: null } : null;
  }

  async #place(circleId: string | null): Promise<Place> {
    if (circleId === null) {
      const org = await this.#org();
      if (!org) throw new Error('the organization is not set up');
      return org;
    }
    const c = (await this.#db.query('SELECT vtc_identity_uuid, vtc_did FROM app.circles WHERE id = $1', [circleId])).rows[0];
    if (!c?.vtc_identity_uuid) throw new Error(`group ${circleId} has no membership credentials`);
    return { communityUuid: c.vtc_identity_uuid, communityDid: c.vtc_did, circleId };
  }

  /** What someone's credential from the organization (or a formal group) says they are; null without one in force. */
  async standing(identityUuid: string, circleId: string | null = null): Promise<Standing | null> {
    return membershipStanding(this.#trust.ds, (await this.#place(circleId)).communityUuid, identityUuid);
  }

  // ── changes ─────────────────────────────────────────────────────────────

  async admit(input: { circleId: string | null; identityUuid: string; member: Who; admin?: boolean; agent?: boolean; by: Who | null; note?: string; signatures?: MembershipLogEntry['signatures'] }): Promise<void> {
    const p = await this.#place(input.circleId);
    await communitySigner(this.#trust.ds, p.communityUuid, this.#secret()); // unlock the key before the transaction
    const { credentialUuid } = await this.#trust.ds.transaction(async (tx) => admitWithCredential(tx, {
      community: await identityByUuid(tx, p.communityUuid), member: await identityByUuid(tx, input.identityUuid),
      memberDid: input.member.did, role: input.admin ? 'admin' : 'member', passphrase: this.#secret(),
    }));
    await this.#write(p, 'joined', {
      subject: { ...input.member, ...(input.agent ? { agent: true as const } : {}) }, by: input.by, role: input.admin ? 'admin' : 'member',
      note: input.note ?? null, credential: credentialUuid, signatures: input.signatures ?? [],
    });
  }

  /** The organization's first admin holds a credential from its setup; write down that it was founded. */
  async founded(identityUuid: string, founder: Who, circleId: string | null = null): Promise<void> {
    const p = await this.#place(circleId);
    const s = await membershipStanding(this.#trust.ds, p.communityUuid, identityUuid);
    await this.#write(p, 'founded', { subject: founder, by: founder, role: 'admin', credential: s?.credentialUuid ?? null });
  }

  /** Make a member an admin, or an admin a member. Nothing happens if their credential already says so. */
  async setAdmin(input: { circleId: string | null; identityUuid: string; member: Who; admin: boolean; by: Who | null } & Pick<Written, 'note' | 'knownBy' | 'signatures'>): Promise<void> {
    const p = await this.#place(input.circleId);
    const self = input.by?.did === input.member.did;
    const kind = input.admin ? 'admin_added' : self ? 'admin_stepped_down' : 'admin_removed';
    await communitySigner(this.#trust.ds, p.communityUuid, this.#secret());
    const r = await this.#trust.ds.transaction(async (tx) => reissueWithRole(tx, {
      community: await identityByUuid(tx, p.communityUuid), member: await identityByUuid(tx, input.identityUuid), memberDid: input.member.did,
      role: input.admin ? 'admin' : 'member', passphrase: this.#secret(), reason: input.admin ? 'became an admin' : 'is no longer an admin',
    }));
    if (!r) return;
    await this.#write(p, kind, {
      subject: input.member, by: input.by, role: input.admin ? 'admin' : 'member', note: input.note ?? null, knownBy: input.knownBy ?? null,
      credential: r.issued.credentialUuid, endedCredential: r.ended, signatures: input.signatures ?? [],
    });
  }

  /** Revoke someone's membership credential. Safe to repeat. */
  async end(input: { circleId: string | null; identityUuid: string; member: Who; agent?: boolean; by: Who | null; reason: string }): Promise<void> {
    const p = await this.#place(input.circleId);
    const r = await this.#trust.ds.transaction(async (tx) => removeWithRevocation(tx, {
      community: await identityByUuid(tx, p.communityUuid), member: await identityByUuid(tx, input.identityUuid), reason: input.reason,
    }));
    if (!r) return;
    await this.#write(p, input.by?.did === input.member.did ? 'left' : 'removed', {
      subject: { ...input.member, ...(input.agent ? { agent: true as const } : {}) }, by: input.by, note: input.reason, endedCredential: r.credentialUuid,
    });
  }

  async ruleChanged(by: Who, rule: AdminRule, signatures: MembershipLogEntry['signatures']): Promise<void> {
    await this.#write(await this.#place(null), 'admin_rule', { by, rule, signatures });
  }

  /** Someone's name and DID, for an entry. */
  async who(identityUuid: string): Promise<Who | null> {
    const r = (await this.#db.query('SELECT did, display_name FROM app.members WHERE identity_uuid = $1', [identityUuid])).rows[0];
    return r ? { did: r.did, name: r.display_name } : null;
  }

  // ── the record ──────────────────────────────────────────────────────────

  #write(p: Place, kind: MembershipLogKind, what: Written, at = new Date()): Promise<void> {
    return this.#queue('record', async () => {
      const known = await this.#db.query('SELECT 1 FROM app.membership_log WHERE credential_id = $1 OR ended_credential_id = $2', [what.credential ?? null, what.endedCredential ?? null]);
      if (known.rowCount) return;
      const org = await this.#org();
      const signer = await communitySigner(this.#trust.ds, org!.communityUuid, this.#secret());
      const last = (await this.#db.query('SELECT seq, entry_hash FROM app.membership_log ORDER BY seq DESC LIMIT 1')).rows[0];
      const entry: MembershipLogEntry = {
        seq: (last?.seq ?? 0) + 1, kind, at: at.toISOString(), community: p.communityDid,
        subject: null, by: null, role: null, note: null, rule: null, knownBy: null, credential: null, endedCredential: null, signatures: [],
        ...what, previous: last?.entry_hash ?? null,
      };
      const hash = artifactDigest(entry);
      await this.#db.query(
        `INSERT INTO app.membership_log (seq, circle_id, entry_kind, subject_did, credential_id, ended_credential_id, entry_body, entry_hash, entry_signature)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [entry.seq, p.circleId, kind, entry.subject?.did ?? null, entry.credential, entry.endedCredential, JSON.stringify(entry), hash,
          Buffer.from(primitives.signEd25519(bytes(hash), signer.secretKey)).toString('base64url')],
      );
    });
  }

  /** Newest first: the organization's entries, or one formal group's. */
  async page(opts: { circleId: string | null; before?: number; kinds?: readonly MembershipLogKind[] }): Promise<MembershipLogPage> {
    const rows = (await this.#db.query(
      `SELECT entry_body FROM app.membership_log WHERE circle_id IS NOT DISTINCT FROM $1 AND ($2 IS NULL OR seq < $2) AND ($3 OR entry_kind = ANY($4)) ORDER BY seq DESC LIMIT ${PAGE + 1}`,
      [opts.circleId, opts.before ?? null, !opts.kinds, opts.kinds ?? []],
    )).rows;
    return { entries: rows.slice(0, PAGE).map((r) => r.entry_body as MembershipLogEntry), intact: await this.intact(), more: rows.length > PAGE };
  }

  /** Signatures checked before, so that only new ones cost anything. The digests are worked out every time. */
  readonly #signed = new Set<string>();

  /** Does every entry follow from the one before it, under the organization's signature? */
  async intact(): Promise<boolean> {
    const org = await this.#org();
    if (!org) return true;
    const { issuerDid } = await communitySigner(this.#trust.ds, org.communityUuid, this.#secret());
    const key = extractEd25519PublicKey(resolveDidPeer4(issuerDid));
    let seq = 0;
    let previous: string | null = null;
    for (const r of (await this.#db.query('SELECT seq, entry_body, entry_hash, entry_signature FROM app.membership_log ORDER BY seq')).rows) {
      const body = r.entry_body as MembershipLogEntry;
      if (r.seq !== seq + 1 || body.seq !== r.seq || body.previous !== previous || artifactDigest(body) !== r.entry_hash) return false;
      const mark = `${r.entry_hash} ${r.entry_signature}`;
      if (!this.#signed.has(mark)) {
        if (!primitives.verifyEd25519(new Uint8Array(Buffer.from(r.entry_signature, 'base64url')), bytes(r.entry_hash), key)) return false;
        this.#signed.add(mark);
      }
      seq = r.seq;
      previous = r.entry_hash;
    }
    return true;
  }

  // ── when the server starts ──────────────────────────────────────────────

  /**
   * Bring the app's tables and the record in line with the credentials. The first time, admins of formal
   * groups whose credential was never replaced get one that says so. Then whatever the record does not
   * have yet is added to it: everything from before it existed, or a change it was interrupted in.
   */
  async start(): Promise<void> {
    const org = await this.#org();
    if (!org) return;
    const ds = this.#trust.ds;
    const groups = (await this.#db.query("SELECT id, vtc_identity_uuid, vtc_did FROM app.circles WHERE formality = 'formal' AND vtc_identity_uuid IS NOT NULL")).rows;
    const places: Place[] = [org, ...groups.map((g) => ({ communityUuid: g.vtc_identity_uuid as string, communityDid: g.vtc_did as string, circleId: g.id as string }))];
    if (!(await this.#db.query('SELECT 1 FROM app.membership_log LIMIT 1')).rowCount) {
      for (const p of places) await this.#recordExisting(p);
      for (const g of groups) {
        const rows = (await this.#db.query(
          'SELECT cm.identity_uuid, cm.is_admin, m.did, m.display_name FROM app.circle_members cm JOIN app.members m USING (identity_uuid) WHERE cm.circle_id = $1', [g.id])).rows;
        for (const r of rows) {
          if (!await membershipStanding(ds, g.vtc_identity_uuid, r.identity_uuid)) continue;
          await this.setAdmin({ circleId: g.id, identityUuid: r.identity_uuid, member: { did: r.did, name: r.display_name }, admin: Boolean(r.is_admin), by: null, note: 'The credential now says what the group had decided earlier.' });
        }
      }
    } else for (const p of places) await this.#recordExisting(p);
    let without = 0;
    for (const m of (await this.#db.query("SELECT identity_uuid, is_org_admin FROM app.members WHERE kind = 'human'")).rows) {
      const held = await this.standing(m.identity_uuid);
      if (!held) without++;
      const admin = Boolean(held?.admin);
      if (admin !== Boolean(m.is_org_admin)) await this.#db.query('UPDATE app.members SET is_org_admin = $2 WHERE identity_uuid = $1', [m.identity_uuid, admin]);
    }
    if (without) console.warn(`[members] ${without} listed member(s) hold no valid membership credential, so they cannot sign in`);
  }

  async #recordExisting(p: Place) {
    const rows = await this.#trust.ds.all<{ uuid: string; status: string; w3c_vc_json: string; subject_identity_uuid: string; valid_from: number; subject_kind: string | null }>(
      `SELECT c.uuid, c.status, c.w3c_vc_json, c.subject_identity_uuid, c.valid_from, i.subject_kind FROM credentials c JOIN identities i ON i.uuid = c.subject_identity_uuid
        WHERE c.vc_type = 'vmc' AND c.issuer_identity_uuid = ? AND c.w3c_vc_json IS NOT NULL ORDER BY c.valid_from, c.rowid`, p.communityUuid);
    for (const r of rows) {
      const s = (JSON.parse(r.w3c_vc_json) as { credentialSubject: { id: string; membershipRole?: string } }).credentialSubject;
      const subject = { did: s.id, name: (await this.who(r.subject_identity_uuid))?.name ?? '', ...(r.subject_kind === 'ai_agent' ? { agent: true as const } : {}) };
      const role = s.membershipRole === 'admin' || s.membershipRole === 'founding_admin' ? 'admin' : 'member';
      await this.#write(p, 'recorded', { subject, role, credential: r.uuid, note: `Issued on ${new Date(r.valid_from * 1000).toISOString().slice(0, 10)}, before this entry was made.` });
      if (r.status === 'revoked') await this.#write(p, 'ended', { subject, endedCredential: r.uuid, note: 'Revoked before this entry was made.' });
    }
  }
}
