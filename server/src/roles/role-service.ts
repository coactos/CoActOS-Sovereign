/**
 * Roles: defined per group (or organization-wide), offered to a person who
 * accepts or declines, and ended by the holder or an admin. Members can
 * express interest in a role; admins answer by offering it or declining.
 *
 * Default permissions until Phase 6's governance rules:
 *   group role ........ its group's admins (and org admins) define/offer/end
 *   org-wide role ..... org admins define/offer/end
 *   holders ........... accept/decline their own offers; end their own role
 * Group roles can only be offered to members of that group.
 */
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/pg.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';

export interface RoleSummary {
  id: string;
  circleId: string | null;
  circleName: string | null;
  name: string;
  purpose: string;
  responsibilities: string[];
  accountabilities: string[];
  decisionRights: string;
  holders: Array<{ did: string; displayName: string; since: Date }>;
  archived: boolean;
}

const newId = () => randomBytes(9).toString('base64url');

function text(v: unknown, field: string, max: number, min = 0): string {
  const s = typeof v === 'string' ? v.trim() : v === undefined ? '' : null;
  if (s === null || s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

function list(v: unknown, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 50) throw new IdentityError(`${field} must be a list of up to 50 items`);
  return v.map((x, i) => text(x, `${field}[${i}]`, 500, 1));
}

export class RoleService {
  readonly #db: Db;

  constructor(deps: { db: Db }) {
    this.#db = deps.db;
  }

  // ── roles ───────────────────────────────────────────────────────────────

  async list(opts: { circleId?: string | null; includeArchived?: boolean } = {}): Promise<{ roles: RoleSummary[] }> {
    const params: unknown[] = [Boolean(opts.includeArchived)];
    let where = '($1 OR r.archived_at IS NULL)';
    if (opts.circleId === null) where += ' AND r.circle_id IS NULL';
    else if (opts.circleId) { params.push(opts.circleId); where += ` AND r.circle_id = $${params.length}`; }
    const r = await this.#db.query(
      `SELECT r.*, c.name AS circle_name FROM app.roles r LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE ${where} ORDER BY c.name NULLS FIRST, lower(r.name)`, params,
    );
    return { roles: await Promise.all(r.rows.map((row) => this.#summary(row))) };
  }

  async get(id: string) {
    const row = await this.#role(id);
    const assignments = await this.#db.query(
      `SELECT a.id, a.status, a.offered_at, a.responded_at, a.ended_at, a.note, m.did, m.display_name, o.display_name AS offered_by
         FROM app.role_assignments a JOIN app.members m ON m.identity_uuid = a.identity_uuid
         JOIN app.members o ON o.identity_uuid = a.offered_by
        WHERE a.role_id = $1 ORDER BY a.offered_at DESC`, [id],
    );
    const interests = await this.#db.query(
      `SELECT i.id, i.status, i.message, i.response, i.created_at, m.did, m.display_name
         FROM app.role_interests i JOIN app.members m USING (identity_uuid)
        WHERE i.role_id = $1 ORDER BY i.created_at DESC`, [id],
    );
    return {
      role: await this.#summary(row),
      assignments: assignments.rows.map((a) => ({
        id: a.id, status: a.status, did: a.did, displayName: a.display_name, offeredBy: a.offered_by,
        offeredAt: a.offered_at, respondedAt: a.responded_at, endedAt: a.ended_at, note: a.note,
      })),
      interests: interests.rows.map((i) => ({
        id: i.id, status: i.status, did: i.did, displayName: i.display_name, message: i.message, response: i.response, createdAt: i.created_at,
      })),
    };
  }

  async create(m: AuthedMember, body: Record<string, unknown>) {
    const circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    await this.#requireManager(m, circleId);
    if (circleId) {
      const c = await this.#db.query('SELECT archived_at FROM app.circles WHERE id = $1', [circleId]);
      if (!c.rowCount) throw new IdentityError('No such group.', 404);
      if (c.rows[0].archived_at) throw new IdentityError('This group is archived.', 409);
    }
    const id = newId();
    await this.#db.query(
      `INSERT INTO app.roles (id, circle_id, name, purpose, responsibilities, accountabilities, decision_rights, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, circleId, text(body.name, 'name', 120, 1), text(body.purpose, 'purpose', 4000),
        list(body.responsibilities, 'responsibilities'), list(body.accountabilities, 'accountabilities'),
        text(body.decisionRights, 'decisionRights', 2000), m.identityUuid],
    );
    return this.get(id);
  }

  async update(m: AuthedMember, id: string, body: Record<string, unknown>) {
    const row = await this.#role(id);
    await this.#requireManager(m, row.circle_id);
    const cols: Array<[string, unknown]> = [];
    if (body.name !== undefined) cols.push(['name', text(body.name, 'name', 120, 1)]);
    if (body.purpose !== undefined) cols.push(['purpose', text(body.purpose, 'purpose', 4000)]);
    if (body.responsibilities !== undefined) cols.push(['responsibilities', list(body.responsibilities, 'responsibilities')]);
    if (body.accountabilities !== undefined) cols.push(['accountabilities', list(body.accountabilities, 'accountabilities')]);
    if (body.decisionRights !== undefined) cols.push(['decision_rights', text(body.decisionRights, 'decisionRights', 2000)]);
    if (cols.length) {
      await this.#db.query(
        `UPDATE app.roles SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
        [id, ...cols.map(([, v]) => v)],
      );
    }
    return this.get(id);
  }

  async archive(m: AuthedMember, id: string) {
    const row = await this.#role(id);
    await this.#requireManager(m, row.circle_id);
    await this.#db.query("UPDATE app.role_assignments SET status = 'ended', ended_at = now(), ended_by = $2 WHERE role_id = $1 AND status IN ('offered', 'accepted')", [id, m.identityUuid]);
    await this.#db.query("UPDATE app.role_interests SET status = 'declined', responded_at = now(), response = 'Role archived' WHERE role_id = $1 AND status = 'open'", [id]);
    await this.#db.query('UPDATE app.roles SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
    return this.get(id);
  }

  // ── assignments ─────────────────────────────────────────────────────────

  async offer(m: AuthedMember, roleId: string, body: { did?: unknown; note?: unknown }) {
    const row = await this.#role(roleId);
    if (row.archived_at) throw new IdentityError('This role is archived.', 409);
    await this.#requireManager(m, row.circle_id);
    const target = await this.#member(body.did);
    if (row.circle_id) {
      const inCircle = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [row.circle_id, target.identity_uuid]);
      if (!inCircle.rowCount) throw new IdentityError(`${target.display_name} must be in this group to take one of its roles.`, 409);
    }
    const open = await this.#db.query("SELECT status FROM app.role_assignments WHERE role_id = $1 AND identity_uuid = $2 AND status IN ('offered', 'accepted')", [roleId, target.identity_uuid]);
    if (open.rowCount) throw new IdentityError(open.rows[0].status === 'accepted' ? `${target.display_name} already holds this role.` : 'This role has already been offered to them.', 409);
    await this.#db.query(
      "INSERT INTO app.role_assignments (id, role_id, identity_uuid, status, offered_by, note) VALUES ($1, $2, $3, 'offered', $4, $5)",
      [newId(), roleId, target.identity_uuid, m.identityUuid, text(body.note, 'note', 1000)],
    );
    await this.#db.query("UPDATE app.role_interests SET status = 'offered', responded_at = now() WHERE role_id = $1 AND identity_uuid = $2 AND status = 'open'", [roleId, target.identity_uuid]);
    return this.get(roleId);
  }

  async respond(m: AuthedMember, assignmentId: string, accept: boolean) {
    const a = await this.#assignment(assignmentId);
    if (a.identity_uuid !== m.identityUuid) throw new IdentityError('Only the person it was offered to can answer.', 403);
    if (a.status !== 'offered') throw new IdentityError('This offer has already been answered.', 409);
    await this.#db.query('UPDATE app.role_assignments SET status = $2, responded_at = now() WHERE id = $1', [assignmentId, accept ? 'accepted' : 'declined']);
    return this.get(a.role_id);
  }

  async end(m: AuthedMember, assignmentId: string) {
    const a = await this.#assignment(assignmentId);
    if (a.status !== 'accepted' && a.status !== 'offered') throw new IdentityError('This assignment is not active.', 409);
    if (a.identity_uuid !== m.identityUuid) await this.#requireManager(m, (await this.#role(a.role_id)).circle_id);
    await this.#db.query("UPDATE app.role_assignments SET status = 'ended', ended_at = now(), ended_by = $2 WHERE id = $1", [assignmentId, m.identityUuid]);
    return this.get(a.role_id);
  }

  // ── interest ────────────────────────────────────────────────────────────

  async expressInterest(m: AuthedMember, roleId: string, body: { message?: unknown }) {
    const row = await this.#role(roleId);
    if (row.archived_at) throw new IdentityError('This role is archived.', 409);
    const open = await this.#db.query("SELECT 1 FROM app.role_interests WHERE role_id = $1 AND identity_uuid = $2 AND status = 'open'", [roleId, m.identityUuid]);
    if (open.rowCount) throw new IdentityError('You have already expressed interest in this role.', 409);
    await this.#db.query('INSERT INTO app.role_interests (id, role_id, identity_uuid, message) VALUES ($1, $2, $3, $4)',
      [newId(), roleId, m.identityUuid, text(body.message, 'message', 2000)]);
    return this.get(roleId);
  }

  async closeInterest(m: AuthedMember, interestId: string, action: 'withdraw' | 'decline', response = '') {
    const r = await this.#db.query('SELECT * FROM app.role_interests WHERE id = $1', [interestId]);
    if (!r.rowCount) throw new IdentityError('No such request.', 404);
    const i = r.rows[0];
    if (i.status !== 'open') throw new IdentityError('This request is already closed.', 409);
    if (action === 'withdraw' && i.identity_uuid !== m.identityUuid) throw new IdentityError('Only the person who asked can withdraw.', 403);
    if (action === 'decline') await this.#requireManager(m, (await this.#role(i.role_id)).circle_id);
    await this.#db.query('UPDATE app.role_interests SET status = $2, responded_at = now(), response = $3 WHERE id = $1',
      [interestId, action === 'withdraw' ? 'withdrawn' : 'declined', text(response, 'response', 1000)]);
    return this.get(i.role_id);
  }

  /** Roles the member holds or has been offered. */
  async mine(m: AuthedMember) {
    const r = await this.#db.query(
      `SELECT a.id AS assignment_id, a.status, a.offered_at, a.responded_at, r.id, r.name, r.circle_id, c.name AS circle_name
         FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE a.identity_uuid = $1 AND a.status IN ('offered', 'accepted') ORDER BY a.status DESC, lower(r.name)`, [m.identityUuid],
    );
    return {
      roles: r.rows.map((x) => ({
        assignmentId: x.assignment_id, status: x.status, roleId: x.id, name: x.name,
        circleId: x.circle_id, circleName: x.circle_name, offeredAt: x.offered_at, respondedAt: x.responded_at,
      })),
    };
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #summary(row: Record<string, any>): Promise<RoleSummary> {
    const holders = await this.#db.query(
      `SELECT m.did, m.display_name, a.responded_at FROM app.role_assignments a JOIN app.members m USING (identity_uuid)
        WHERE a.role_id = $1 AND a.status = 'accepted' ORDER BY a.responded_at`, [row.id],
    );
    const circleName = row.circle_name ?? (row.circle_id
      ? (await this.#db.query('SELECT name FROM app.circles WHERE id = $1', [row.circle_id])).rows[0]?.name ?? null
      : null);
    return {
      id: row.id,
      circleId: row.circle_id,
      circleName,
      name: row.name,
      purpose: row.purpose,
      responsibilities: row.responsibilities,
      accountabilities: row.accountabilities,
      decisionRights: row.decision_rights,
      holders: holders.rows.map((h) => ({ did: h.did, displayName: h.display_name, since: h.responded_at })),
      archived: Boolean(row.archived_at),
    };
  }

  async #role(id: string) {
    const r = await this.#db.query('SELECT * FROM app.roles WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such role.', 404);
    return r.rows[0];
  }

  async #assignment(id: string) {
    const r = await this.#db.query('SELECT * FROM app.role_assignments WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such role assignment.', 404);
    return r.rows[0];
  }

  async #member(did: unknown) {
    if (typeof did !== 'string') throw new IdentityError('did is required');
    const r = await this.#db.query('SELECT identity_uuid, display_name FROM app.members WHERE did = $1', [did]);
    if (!r.rowCount) throw new IdentityError('That person is not a member of this organization.', 404);
    return r.rows[0] as { identity_uuid: string; display_name: string };
  }

  async #requireManager(m: AuthedMember, circleId: string | null) {
    if (m.isOrgAdmin) return;
    if (circleId) {
      const r = await this.#db.query('SELECT is_admin FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, m.identityUuid]);
      if (r.rows[0]?.is_admin) return;
      throw new IdentityError('Only this group’s admins can manage its roles.', 403);
    }
    throw new IdentityError('Only organization admins can manage organization-wide roles.', 403);
  }
}
