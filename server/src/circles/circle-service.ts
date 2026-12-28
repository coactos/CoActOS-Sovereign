/**
 * Teams and projects ("circles").
 *
 * Informal: an app record; members are verified org members added by the
 * circle's admins. Formal: additionally a VTC affiliated with the org VTN;
 * members hold a VMC issued by it, revoked when they leave.
 *
 * Who may do what is decided by the governance rules (GovernanceService):
 * group.create / edit / members / admins / formalize. Fixed regardless of
 * rules: anyone may leave; a group keeps at least one admin; making a group
 * formal is signed on the phone and needs a formal (or no) parent.
 */
import { randomBytes } from 'node:crypto';
import { signedStatement } from '@coactos/client-core/protocol';
import type { Db, DbClient } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { createCommunity } from '../trust/create-community.js';
import { admitWithCredential, identityByUuid } from '../trust/membership-credentials.js';
import type { MembershipRegistry, Who } from '../trust/membership-registry.js';
import { IdentityError, verifyContextSignature } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { canAccessCircle } from './circle-access.js';
import { isPerson, requireNotEnded } from '../agents/agent-standing.js';
import type { GovernanceService, Permissions } from '../governance/governance-service.js';

export type CircleKind = 'team' | 'project';
export type CircleStatus = 'planning' | 'active' | 'on_hold' | 'completed' | 'cancelled';

export interface CircleSummary {
  id: string;
  name: string;
  description: string;
  kind: CircleKind;
  teamType: 'functional' | 'project' | null;
  status: CircleStatus;
  startDate: string | null;
  endDate: string | null;
  parentId: string | null;
  formality: 'informal' | 'formal';
  vtcDid: string | null;
  formalizedAt: Date | null;
  memberCount: number;
  autoAdmitMembers: boolean;
  youAreMember: boolean;
  youAreAdmin: boolean;
  /** You may open it (a member, or an organization admin). Otherwise this is only its basic summary. */
  canAccess: boolean;
  archived: boolean;
}

export interface CircleMember {
  did: string;
  displayName: string;
  isAdmin: boolean;
  joinedAt: Date;
  agent: boolean;
}

const KINDS = new Set(['team', 'project']);
const STATUSES = new Set(['planning', 'active', 'on_hold', 'completed', 'cancelled']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** What the circle's founding admin signs to make it a formal group (a VTC). */
export function formalizeNonce(nonce: string, circleId: string): string {
  return `${nonce}:${circleId}`;
}

export class CircleService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #domain: string;
  readonly #keySecret: string;
  readonly #gov: GovernanceService;
  readonly #registry: MembershipRegistry;
  /** Set by the app: what else ends when someone leaves a group (their roles in it). */
  onMemberRemoved: (circleId: string, identityUuid: string, by: string) => Promise<void> = async () => {};
  /** Set by the app: someone joined a group (its conversation follows). */
  onMemberAdded: (circleId: string, identityUuid: string, by: string) => Promise<void> = async () => {};
  /** Set by the app: a project was just finished. */
  onCompleted: (circleId: string, by: string) => Promise<void> = async () => {};
  /** Set by the app: this person became a group's admin because its only one left the organization. */
  onAdminInherited: (circleId: string, identityUuid: string, by: string) => Promise<void> = async () => {};

  constructor(deps: { db: Db; trust: TrustDb; domain: string; communityKeySecret: string; governance: GovernanceService; registry: MembershipRegistry }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#registry = deps.registry;
    this.#trust = deps.trust;
    this.#domain = deps.domain;
    this.#keySecret = deps.communityKeySecret;
  }

  // ── reading ─────────────────────────────────────────────────────────────

  /**
   * Every circle the member may open, plus the basic summary of the others at
   * organization level. A circle inside one they are not in is left out.
   */
  async list(m: AuthedMember, opts: { includeArchived?: boolean } = {}): Promise<{ circles: CircleSummary[] }> {
    const r = await this.#db.query(
      `SELECT c.*,
              (SELECT count(*) FROM app.circle_members x WHERE x.circle_id = c.id AND ${isPerson('x.identity_uuid')})::int AS member_count,
              me.identity_uuid IS NOT NULL AS you_are_member,
              coalesce(me.is_admin, false) AS you_are_admin,
              EXISTS (SELECT 1 FROM app.circle_members p WHERE p.circle_id = c.parent_circle_id AND p.identity_uuid = $1) AS in_parent
         FROM app.circles c
         LEFT JOIN app.circle_members me ON me.circle_id = c.id AND me.identity_uuid = $1
        WHERE ($2 OR c.archived_at IS NULL)
          AND ($3 OR me.identity_uuid IS NOT NULL OR c.parent_circle_id IS NULL OR in_parent)
        ORDER BY c.archived_at NULLS FIRST, lower(c.name)`,
      [m.identityUuid, Boolean(opts.includeArchived), m.isOrgAdmin],
    );
    return { circles: r.rows.map((c) => (m.isOrgAdmin || c.you_are_member ? toSummary(c, true) : basicSummary(c, Boolean(c.in_parent)))) };
  }

  async get(m: AuthedMember, id: string): Promise<{
    circle: CircleSummary; members: CircleMember[]; children: Array<{ id: string; name: string; kind: CircleKind; formality: string }>;
    history: Array<{ at: Date; kind: string; actor: string | null; detail: unknown }>; can: Permissions;
  }> {
    const c = await this.#row(id);
    if (!(await canAccessCircle(this.#db, m, id))) {
      const count = (await this.#db.query(`SELECT count(*)::int AS n FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [id])).rows[0].n;
      const inParent = Boolean(c.parent_circle_id) && await canAccessCircle(this.#db, m, c.parent_circle_id);
      return {
        circle: basicSummary({ ...c, member_count: count }, inParent), members: [], children: [], history: [],
        can: await this.#gov.permissions(m, id),
      };
    }
    const members = await this.#db.query(
      `SELECT m.did, m.display_name, m.kind, cm.is_admin, cm.joined_at
         FROM app.circle_members cm JOIN app.members m USING (identity_uuid)
        WHERE cm.circle_id = $1 ORDER BY cm.is_admin DESC, lower(m.display_name)`, [id],
    );
    const children = await this.#db.query('SELECT id, name, kind, formality FROM app.circles WHERE parent_circle_id = $1 AND archived_at IS NULL ORDER BY lower(name)', [id]);
    const history = await this.#db.query(
      `SELECT e.at, e.kind, e.detail, m.display_name AS actor
         FROM app.circle_events e LEFT JOIN app.members m ON m.identity_uuid = e.actor
        WHERE e.circle_id = $1 ORDER BY e.at DESC LIMIT 50`, [id],
    );
    const summary = toSummary({
      ...c,
      member_count: members.rows.filter((x) => x.kind === 'human').length,
      you_are_member: members.rows.some((x) => x.did === m.did),
      you_are_admin: members.rows.some((x) => x.did === m.did && x.is_admin),
    }, true);
    return {
      circle: summary,
      members: members.rows.map((x): CircleMember => ({ did: x.did, displayName: x.display_name, isAdmin: x.is_admin, joinedAt: x.joined_at, agent: x.kind === 'ai_agent' })),
      children: children.rows.map((x) => ({ id: x.id, name: x.name, kind: x.kind, formality: x.formality })),
      history: history.rows.map((x) => ({ at: x.at, kind: x.kind, actor: x.actor, detail: x.detail })),
      can: await this.#gov.permissions(m, id),
    };
  }

  // ── writing ─────────────────────────────────────────────────────────────

  async create(m: AuthedMember, body: {
    name?: unknown; description?: unknown; kind?: unknown; teamType?: unknown; parentId?: unknown;
    status?: unknown; startDate?: unknown; endDate?: unknown; autoAdmitMembers?: unknown;
  }) {
    const name = cleanText(body.name, 'name', 1, 120);
    const description = body.description === undefined ? '' : cleanText(body.description, 'description', 0, 4000);
    const kind = String(body.kind ?? '');
    if (!KINDS.has(kind)) throw new IdentityError('kind must be "team" or "project"');
    const teamType = body.teamType === undefined || body.teamType === null ? null : String(body.teamType);
    if (teamType !== null && teamType !== 'functional' && teamType !== 'project') throw new IdentityError('teamType must be "functional" or "project"');
    const status = body.status === undefined ? 'active' : String(body.status);
    if (!STATUSES.has(status)) throw new IdentityError('invalid status');
    const startDate = optionalDate(body.startDate, 'startDate');
    const endDate = optionalDate(body.endDate, 'endDate');
    const parentId = typeof body.parentId === 'string' && body.parentId ? body.parentId : null;
    const autoAdmit = body.autoAdmitMembers === true;
    await this.#gov.require(m, 'group.create', parentId);
    if (parentId) {
      const parent = await this.#row(parentId);
      if (parent.archived_at) throw new IdentityError('The parent group is archived.', 409);
    }

    const id = randomBytes(9).toString('base64url');
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO app.circles (id, name, description, kind, team_type, status, start_date, end_date, parent_circle_id, created_by, auto_admit_members)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, name, description, kind, teamType, status, startDate, endDate, parentId, m.identityUuid, autoAdmit],
      );
      await client.query('INSERT INTO app.circle_members (circle_id, identity_uuid, is_admin) VALUES ($1, $2, true)', [id, m.identityUuid]);
      await event(client, id, m.identityUuid, 'created', { name, kind, parentId });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return this.get(m, id);
  }

  async update(m: AuthedMember, id: string, body: { name?: unknown; description?: unknown; status?: unknown; startDate?: unknown; endDate?: unknown; autoAdmitMembers?: unknown }) {
    const c = await this.#row(id);
    await this.#gov.require(m, 'group.edit', id);
    if (c.archived_at) throw new IdentityError('This group is archived.', 409);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length + 1}`); };
    if (body.name !== undefined) set('name', cleanText(body.name, 'name', 1, 120));
    if (body.description !== undefined) set('description', cleanText(body.description, 'description', 0, 4000));
    if (body.status !== undefined) {
      if (!STATUSES.has(String(body.status))) throw new IdentityError('invalid status');
      set('status', String(body.status));
      if ((body.status === 'completed') !== (c.status === 'completed')) set('completed_at', body.status === 'completed' ? new Date() : null);
    }
    if (body.startDate !== undefined) set('start_date', optionalDate(body.startDate, 'startDate'));
    if (body.endDate !== undefined) set('end_date', optionalDate(body.endDate, 'endDate'));
    // Letting every new organization member in is a way of adding people, so the same rule decides.
    if (body.autoAdmitMembers === true && !c.auto_admit_members) await this.#gov.require(m, 'group.members', id);
    if (body.autoAdmitMembers !== undefined) set('auto_admit_members', body.autoAdmitMembers === true);
    if (!sets.length) return this.get(m, id);
    await this.#db.query(`UPDATE app.circles SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...vals]);
    await event(this.#db, id, m.identityUuid, 'updated', Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)));
    if (body.status === 'completed' && c.status !== 'completed' && c.kind === 'project') await this.onCompleted(id, m.identityUuid);
    return this.get(m, id);
  }

  async archive(m: AuthedMember, id: string) {
    await this.#row(id);
    await this.#gov.require(m, 'group.edit', id);
    await this.#db.query('UPDATE app.circles SET archived_at = now(), updated_at = now() WHERE id = $1 AND archived_at IS NULL', [id]);
    await event(this.#db, id, m.identityUuid, 'archived', {});
    return this.get(m, id);
  }

  async addMember(m: AuthedMember, id: string, body: { did?: unknown; isAdmin?: unknown }) {
    const c = await this.#row(id);
    await this.#gov.require(m, 'group.members', id);
    if (body.isAdmin === true) await this.#gov.require(m, 'group.admins', id);
    if (c.archived_at) throw new IdentityError('This group is archived.', 409);
    const target = await this.#orgMember(body.did);
    await requireNotEnded(this.#db, target.identity_uuid);
    const isAdmin = body.isAdmin === true;
    if (isAdmin && target.kind !== 'human') throw new IdentityError('An AI agent cannot be an admin.', 409);
    const exists = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [id, target.identity_uuid]);
    if (exists.rowCount) throw new IdentityError(`${target.display_name} is already in this group.`, 409);
    if (c.formality === 'formal') {
      await this.#registry.admit({ circleId: id, identityUuid: target.identity_uuid, member: { did: target.did, name: target.display_name }, admin: isAdmin, agent: target.kind === 'ai_agent', by: { did: m.did, name: m.displayName } });
    }
    await this.#db.query('INSERT INTO app.circle_members (circle_id, identity_uuid, is_admin) VALUES ($1, $2, $3)', [id, target.identity_uuid, isAdmin]);
    await this.onMemberAdded(id, target.identity_uuid, m.identityUuid);
    await event(this.#db, id, m.identityUuid, 'member_added', { did: target.did, name: target.display_name, isAdmin });
    return this.get(m, id);
  }

  async removeMember(m: AuthedMember, id: string, did: string) {
    const c = await this.#row(id);
    const target = await this.#orgMember(did);
    // Members may always leave on their own; removing others follows the rules.
    if (target.identity_uuid !== m.identityUuid) await this.#gov.require(m, 'group.members', id);
    const cm = (await this.#db.query('SELECT is_admin FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [id, target.identity_uuid])).rows[0];
    if (!cm) throw new IdentityError(`${target.display_name} is not in this group.`, 404);
    if (cm.is_admin) {
      const admins = (await this.#db.query('SELECT count(*)::int AS n FROM app.circle_members WHERE circle_id = $1 AND is_admin', [id])).rows[0].n;
      if (admins <= 1) throw new IdentityError('A group needs at least one admin. Make someone else an admin first.', 409);
    }
    await this.#remove(c, target, m.identityUuid, target.identity_uuid === m.identityUuid ? 'left the group' : 'removed from the group');
    return { removed: true };
  }

  /** Someone stops being a member of the organization: they leave every group. The caller has decided that they may be removed. */
  async removeEverywhere(identityUuid: string, by: string, reason: string) {
    const rows = (await this.#db.query(
      `SELECT c.*, m.did, m.display_name FROM app.circle_members cm JOIN app.circles c ON c.id = cm.circle_id JOIN app.members m ON m.identity_uuid = cm.identity_uuid
        WHERE cm.identity_uuid = $1`, [identityUuid],
    )).rows;
    for (const c of rows) await this.#remove(c, { identity_uuid: identityUuid, did: c.did, display_name: c.display_name }, by, reason);
  }

  /**
   * A person is about to leave every group. Where they are the only admin, whoever has been there longest
   * takes over; where nobody else is, the group is archived, for only people in it can open it.
   */
  async handOver(identityUuid: string, by: string) {
    const rows = (await this.#db.query(
      `SELECT c.id, c.formality FROM app.circle_members cm JOIN app.circles c ON c.id = cm.circle_id WHERE cm.identity_uuid = $1 AND c.archived_at IS NULL`, [identityUuid],
    )).rows;
    for (const c of rows) {
      const { id } = c;
      const others = (await this.#db.query(
        `SELECT cm.identity_uuid, cm.is_admin, p.did, p.display_name FROM app.circle_members cm JOIN app.members p USING (identity_uuid)
          WHERE cm.circle_id = $1 AND cm.identity_uuid <> $2 AND p.kind = 'human' ORDER BY cm.joined_at, cm.rowid`, [id, identityUuid],
      )).rows;
      if (!others.length) {
        await this.#db.query('UPDATE app.circles SET archived_at = now(), updated_at = now() WHERE id = $1 AND archived_at IS NULL', [id]);
        await event(this.#db, id, by, 'archived', {});
      } else if (!others.some((o) => o.is_admin)) {
        const [next] = others;
        await this.#mark(c, next, true, null, 'The only admin left the organization, so whoever had been there longest took over.');
        await event(this.#db, id, by, 'admin_granted', { did: next.did, name: next.display_name });
        await this.onAdminInherited(id, next.identity_uuid, by);
      }
    }
  }

  async #remove(c: Record<string, any>, target: { identity_uuid: string; did: string; display_name: string }, by: string, reason: string) {
    if (c.formality === 'formal') {
      await this.#registry.end({ circleId: c.id, identityUuid: target.identity_uuid, member: { did: target.did, name: target.display_name }, by: await this.#registry.who(by), reason });
    }
    await this.#db.query('DELETE FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [c.id, target.identity_uuid]);
    await this.onMemberRemoved(c.id, target.identity_uuid, by);
    await event(this.#db, c.id, by, 'member_removed', { did: target.did, name: target.display_name });
  }

  /** In a formal group the credential says who is an admin; the group's list repeats it. */
  async #mark(c: Record<string, any>, target: { identity_uuid: string; did: string; display_name: string }, isAdmin: boolean, by: Who | null, note?: string) {
    if (c.formality === 'formal') {
      await this.#registry.setAdmin({ circleId: c.id, identityUuid: target.identity_uuid, member: { did: target.did, name: target.display_name }, admin: isAdmin, by, note });
    }
    await this.#db.query('UPDATE app.circle_members SET is_admin = $3 WHERE circle_id = $1 AND identity_uuid = $2', [c.id, target.identity_uuid, isAdmin]);
  }

  async setAdmin(m: AuthedMember, id: string, did: string, isAdmin: boolean) {
    const c = await this.#row(id);
    await this.#gov.require(m, 'group.admins', id);
    const target = await this.#orgMember(did);
    if (isAdmin && target.kind !== 'human') throw new IdentityError('An AI agent cannot be an admin.', 409);
    if (!isAdmin) {
      const admins = (await this.#db.query('SELECT count(*)::int AS n FROM app.circle_members WHERE circle_id = $1 AND is_admin', [id])).rows[0].n;
      if (admins <= 1) throw new IdentityError('A group needs at least one admin.', 409);
    }
    const was = (await this.#db.query('SELECT is_admin FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [id, target.identity_uuid])).rows[0];
    if (!was) throw new IdentityError(`${target.display_name} is not in this group.`, 404);
    if (Boolean(was.is_admin) === isAdmin) return this.get(m, id);
    await this.#mark(c, target, isAdmin, { did: m.did, name: m.displayName });
    await event(this.#db, id, m.identityUuid, isAdmin ? 'admin_granted' : 'admin_revoked', { did: target.did, name: target.display_name });
    return this.get(m, id);
  }

  /** Admit a new org member to every Space that includes all org members (invite-free). */
  async autoAdmitMembers(identityUuid: string, by: string) {
    const member = (await this.#db.query('SELECT did, display_name FROM app.members WHERE identity_uuid = $1', [identityUuid])).rows[0];
    if (!member) return;
    const circles = (await this.#db.query(
      'SELECT id, formality, vtc_identity_uuid FROM app.circles WHERE auto_admit_members AND archived_at IS NULL',
    )).rows as Array<{ id: string; formality: string; vtc_identity_uuid: string | null }>;
    for (const c of circles) {
      const exists = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [c.id, identityUuid]);
      if (exists.rowCount) continue;
      if (c.formality === 'formal' && c.vtc_identity_uuid) {
        await this.#registry.admit({ circleId: c.id, identityUuid, member: { did: member.did, name: member.display_name }, by: await this.#registry.who(by), note: 'This group takes in every member of the organization.' });
      }
      await this.#db.query('INSERT INTO app.circle_members (circle_id, identity_uuid, is_admin) VALUES ($1, $2, false)', [c.id, identityUuid]);
      await this.onMemberAdded(c.id, identityUuid, by);
      await event(this.#db, c.id, by, 'member_added', { did: member.did, name: member.display_name, auto: true });
    }
  }

  /**
   * Make a circle formal: a VTC under the org VTN, founded by the signer, with
   * VMCs issued to its current members. The signer proves intent with a
   * `coactos-formalize/v1` statement signed by their CoActOS context key over a
   * fresh challenge nonce bound to this circle.
   */
  async formalize(m: AuthedMember, id: string, body: { nonce?: unknown; signature?: unknown }) {
    if (m.deviceId) throw new IdentityError('Making a group formal needs your phone.', 403);
    const c = await this.#row(id);
    await this.#gov.require(m, 'group.formalize', id);
    if (c.archived_at) throw new IdentityError('This group is archived.', 409);
    if (c.formality === 'formal') throw new IdentityError('This group is already formal.', 409);
    if (c.parent_circle_id) {
      const parent = await this.#row(c.parent_circle_id);
      if (parent.formality !== 'formal') {
        throw new IdentityError('A formal group can only sit under the organization or another formal group. Make the parent formal first.', 409);
      }
    }
    if (typeof body.nonce !== 'string') throw new IdentityError('nonce is required');

    const used = await this.#db.query(
      `UPDATE app.auth_challenges SET used_at = now()
        WHERE nonce = $1 AND did = $2 AND used_at IS NULL AND expires_at > now() RETURNING nonce`, [body.nonce, m.did],
    );
    if (!used.rowCount) throw new IdentityError('That challenge is invalid or expired. Try again.', 401);
    const ctx = (await this.#db.query(
      'SELECT signing_public_key FROM app.member_contexts WHERE identity_uuid = $1 AND revoked_at IS NULL', [m.identityUuid],
    )).rows[0];
    if (!ctx) throw new IdentityError('Sign in again on your phone.', 401);
    const statement = signedStatement('formalize', this.#domain, formalizeNonce(body.nonce, id), m.did);
    verifyContextSignature(new Uint8Array(ctx.signing_public_key), statement, body.signature);

    const org = (await this.#db.query('SELECT vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0];
    const members = (await this.#db.query(
      'SELECT cm.identity_uuid, cm.is_admin, m.did, m.display_name, m.kind FROM app.circle_members cm JOIN app.members m USING (identity_uuid) WHERE cm.circle_id = $1', [id],
    )).rows as Array<{ identity_uuid: string; is_admin: boolean; did: string; display_name: string; kind: string }>;

    // The stack's services (createCommunity) self-transact, so no outer transaction.
    const tds = this.#trust.ds;
    const vtn = await identityByUuid(tds, org.vtn_identity_uuid);
    const founder = await identityByUuid(tds, m.identityUuid);
    // Community names are unique in the trust DB; the id suffix keeps same-named groups apart.
    const vtc = await createCommunity(tds, {
      name: `${c.name} · ${id.slice(0, 6)}`,
      kind: 'vtc',
      adminIdentityUuids: [founder.uuid],
      parentCommunityUuid: vtn.uuid,
      keyPassphrase: this.#keySecret,
    });
    for (const x of members) {
      await admitWithCredential(tds, {
        community: vtc.identity,
        member: x.identity_uuid === m.identityUuid ? founder : await identityByUuid(tds, x.identity_uuid),
        memberDid: x.did,
        role: x.identity_uuid === m.identityUuid ? 'founding_admin' : x.is_admin ? 'admin' : 'member',
        passphrase: this.#keySecret,
      });
    }

    await this.#db.query(
      `UPDATE app.circles SET formality = 'formal', vtc_identity_uuid = $2, vtc_did = $3, formalized_at = now(), updated_at = now() WHERE id = $1`,
      [id, vtc.identity.uuid, vtc.did],
    );
    // They hold their credentials; this writes them down.
    const by = { did: m.did, name: m.displayName };
    await this.#registry.founded(m.identityUuid, by, id);
    for (const x of members) {
      if (x.identity_uuid === m.identityUuid) continue;
      await this.#registry.admit({ circleId: id, identityUuid: x.identity_uuid, member: { did: x.did, name: x.display_name }, admin: Boolean(x.is_admin), agent: x.kind === 'ai_agent', by, note: 'Was in the group when it became formal.' });
    }
    await event(this.#db, id, m.identityUuid, 'formalized', {
      vtcDid: vtc.did, statement, signature: body.signature, membersCredentialed: members.length,
    });
    return this.get(m, id);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #row(id: string) {
    const r = await this.#db.query('SELECT * FROM app.circles WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such group.', 404);
    return r.rows[0];
  }

  async #orgMember(did: unknown) {
    if (typeof did !== 'string') throw new IdentityError('did is required');
    const r = await this.#db.query('SELECT identity_uuid, did, display_name, kind FROM app.members WHERE did = $1 AND kind <> \'former\'', [did]);
    if (!r.rowCount) throw new IdentityError('That person is not a member of this organization.', 404);
    return r.rows[0] as { identity_uuid: string; did: string; display_name: string; kind: string };
  }
}

/** What someone outside a circle sees of it: no dates, and where it sits only if they are in the circle above. */
function basicSummary(r: Record<string, any>, inParent: boolean): CircleSummary {
  const s = toSummary(r, false);
  return { ...s, teamType: null, startDate: null, endDate: null, parentId: inParent ? s.parentId : null };
}

function toSummary(r: Record<string, any>, canAccess: boolean): CircleSummary {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    kind: r.kind,
    teamType: r.team_type,
    status: r.status,
    startDate: r.start_date ? toIsoDate(r.start_date) : null,
    endDate: r.end_date ? toIsoDate(r.end_date) : null,
    parentId: r.parent_circle_id,
    formality: r.formality,
    vtcDid: r.vtc_did,
    formalizedAt: r.formalized_at,
    memberCount: Number(r.member_count ?? 0),
    autoAdmitMembers: Boolean(r.auto_admit_members),
    youAreMember: Boolean(r.you_are_member),
    youAreAdmin: Boolean(r.you_are_admin),
    canAccess,
    archived: Boolean(r.archived_at),
  };
}

const toIsoDate = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));

function cleanText(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

function optionalDate(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE_RE.test(v)) throw new IdentityError(`${field} must be YYYY-MM-DD`);
  return v;
}

async function event(q: { query: Db['query'] } | DbClient, circleId: string, actor: string, kind: string, detail: object) {
  await q.query('INSERT INTO app.circle_events (circle_id, actor, kind, detail) VALUES ($1, $2, $3, $4)', [circleId, actor, kind, JSON.stringify(detail)]);
}

