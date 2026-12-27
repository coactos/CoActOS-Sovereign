/**
 * Roles: defined per group (or organization-wide), offered to a person who
 * accepts or declines, and ended by the holder or an admin. Members can
 * express interest in a role; admins answer by offering it or declining.
 *
 * Who may define roles (role.define) and offer or end them (role.assign) is
 * decided by the governance rules, in the role's group (or the organization
 * for org-wide roles). Fixed regardless of rules: only the person offered a
 * role answers the offer; holders may always step down; group roles can only
 * be offered to members of that group; a group's roles are seen by its members,
 * organization admins and whoever holds or has been offered the role.
 *
 * Offers and acceptances are signed acts (Phase 6b): an offer is a draft until
 * the person offering signs it (intent "assign") on their phone; the person
 * offered accepts by signing the same artifact ("accept"). Declining,
 * withdrawing, ending and archiving revoke those signatures.
 *
 * A role's limits (spending, and the acts that wait for approval) are changed by
 * someone who does not hold it, unless nobody else there defines roles.
 */
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { canAccessCircle, openCircleSql, requireCircleAccess } from '../circles/circle-access.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { signingCommunity, type SignatureService } from '../signatures/signature-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import { isFinancePeriod, type FinancePeriod } from '@coactos/client-core/finances';
import { isRoleAction, type RequiredSkill, type RoleAction } from '@coactos/client-core/roles';
import { SKILL_LEVELS, isSkillLevel, skillKey, type SkillLevel } from '@coactos/client-core/skills';
import { requireNotEnded } from '../agents/agent-standing.js';
import type { RoleApprovalService } from './role-approval-service.js';
import { roleSpending, today, type SpendingRole } from './role-spending.js';

export interface RoleSummary {
  id: string;
  circleId: string | null;
  circleName: string | null;
  name: string;
  purpose: string;
  responsibilities: string[];
  accountabilities: string[];
  decisionRights: string;
  spendingAuthority: boolean;
  spendingCapMinor: number | null;
  spendingCapCurrency: string;
  spendingCapPeriod: FinancePeriod;
  requiredSkills: RequiredSkill[];
  approvals: RoleAction[];
  holders: Array<{ did: string; displayName: string; since: Date; agent: boolean }>;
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
  readonly #gov: GovernanceService;
  readonly #sig: SignatureService;
  readonly #approvals: RoleApprovalService;
  readonly #notify: NotificationService['notify'];

  constructor(deps: { db: Db; governance: GovernanceService; signatures: SignatureService; approvals: RoleApprovalService; notifications?: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#sig = deps.signatures;
    this.#approvals = deps.approvals;
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
    this.#sig.onSigned('role-assignment', async (c, signer) => {
      if (signer.intent === 'assign') {
        const a = (await this.#db.query("UPDATE app.role_assignments SET status = 'offered', offered_at = now() WHERE id = $1 AND status = 'draft' RETURNING role_id, identity_uuid", [c.subjectId])).rows[0];
        if (a) {
          await this.#db.query("UPDATE app.role_interests SET status = 'offered', responded_at = now() WHERE role_id = $1 AND identity_uuid = $2 AND status = 'open'", [a.role_id, a.identity_uuid]);
          const x = await this.#about(c.subjectId);
          await this.#notify([x.assignee], {
            kind: 'role.offered', title: `${x.offeredByName} offered you the role ${x.roleName}`, body: 'Review it and sign on your phone to accept.',
            link: `role/${x.roleId}`, actor: x.offeredBy,
          });
          // An agent that works through an AI tool has its keys on its sponsor's phone, so that is where it accepts.
          const s = (await this.#db.query(
            `SELECT s.sponsor, g.name FROM app.agents g JOIN app.agent_sponsorships s ON s.identity_uuid = g.identity_uuid AND s.status = 'active'
              WHERE g.identity_uuid = $1 AND g.key_label IS NOT NULL`, [x.assignee])).rows[0];
          if (s) await this.#notify([s.sponsor], { kind: 'role.offered', title: `${s.name} is offered the role ${x.roleName}`, body: 'Accept it for your agent on your phone.', link: `agent/${x.assignee}` });
        }
      } else if (signer.intent === 'accept') {
        const r = await this.#db.query("UPDATE app.role_assignments SET status = 'accepted', responded_at = now() WHERE id = $1 AND status = 'offered'", [c.subjectId]);
        if (r.rowCount) {
          const x = await this.#about(c.subjectId);
          await this.#notify([x.offeredBy], { kind: 'role.accepted', title: `${x.assigneeName} accepted the role ${x.roleName}`, link: `role/${x.roleId}`, actor: x.assignee });
        }
      }
    });
  }

  // ── roles ───────────────────────────────────────────────────────────────

  async list(m: AuthedMember, opts: { circleId?: string | null; includeArchived?: boolean } = {}): Promise<{ roles: RoleSummary[] }> {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    const params: unknown[] = [Boolean(opts.includeArchived), m.identityUuid, m.isOrgAdmin];
    let where = `($1 OR r.archived_at IS NULL) AND (${openCircleSql('r.circle_id', '$2', '$3')}
      OR EXISTS (SELECT 1 FROM app.role_assignments x WHERE x.role_id = r.id AND x.identity_uuid = $2 AND x.status IN ('offered', 'accepted')))`;
    if (opts.circleId === null) where += ' AND r.circle_id IS NULL';
    else if (opts.circleId) { params.push(opts.circleId); where += ` AND r.circle_id = $${params.length}`; }
    const r = await this.#db.query(
      `SELECT r.*, c.name AS circle_name FROM app.roles r LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE ${where} ORDER BY c.name NULLS FIRST, lower(r.name)`, params,
    );
    return { roles: await Promise.all(r.rows.map((row) => this.#summary(row))) };
  }

  async get(m: AuthedMember, id: string) {
    await this.#requireVisible(m, await this.#role(id));
    return this.#detail(m, id);
  }

  /** The role as `get` shows it, for returning after an act that may have ended the member's access to it. */
  async #detail(m: AuthedMember, id: string) {
    const row = await this.#role(id);
    const perms = await this.#gov.permissions(m, row.circle_id);
    const holds = await this.#approvals.holds(m.identityUuid, id);
    const assignments = await this.#db.query(
      `SELECT a.id, a.status, a.offered_at, a.responded_at, a.ended_at, a.note, a.ceremony_id, m.did, m.display_name, o.display_name AS offered_by
         FROM app.role_assignments a JOIN app.members m ON m.identity_uuid = a.identity_uuid
         JOIN app.members o ON o.identity_uuid = a.offered_by
        WHERE a.role_id = $1 ORDER BY a.offered_at DESC`, [id],
    );
    const interests = await this.#db.query(
      `SELECT i.id, i.status, i.message, i.response, i.created_at, m.did, m.display_name
         FROM app.role_interests i JOIN app.members m USING (identity_uuid)
        WHERE i.role_id = $1 ORDER BY i.created_at DESC, i.rowid DESC`, [id],
    );
    const ceremonies = new Map(await Promise.all(assignments.rows.filter((a) => a.ceremony_id)
      .map(async (a) => [a.ceremony_id as string, await this.#sig.view(a.ceremony_id)] as const)));
    return {
      role: await this.#summary(row),
      assignments: assignments.rows.map((a) => {
        const c = a.ceremony_id ? ceremonies.get(a.ceremony_id) : undefined;
        return {
          id: a.id, status: a.status, did: a.did, displayName: a.display_name, offeredBy: a.offered_by,
          offeredAt: a.offered_at, respondedAt: a.responded_at, endedAt: a.ended_at, note: a.note,
          ceremonyId: a.ceremony_id as string | null,
          signatures: (c?.signers ?? []).map((x) => ({ displayName: x.displayName, intent: x.intent, signedAt: x.signedAt, revokedAt: x.revokedAt })),
          waitingFor: c?.waitingFor ?? null,
        };
      }),
      interests: interests.rows.map((i) => ({
        id: i.id, status: i.status, did: i.did, displayName: i.display_name, message: i.message, response: i.response, createdAt: i.created_at,
      })),
      spending: row.spending_authority && (holds || perms['finance.view'] || perms['role.define']) ? await roleSpending(this.#db, row as SpendingRole, today()) : null,
      tasks: await this.#openTasks(m, row),
      requests: await this.#approvals.forRole(m, id),
      skillHolders: await this.#skillHolders(row),
      can: { define: perms['role.define'], assign: perms['role.assign'], spend: Boolean(row.spending_authority) && !row.archived_at && (holds || perms['finance.enter']) },
    };
  }

  /** Unfinished tasks given to the role, for those who may open the board they are on. */
  async #openTasks(m: AuthedMember, role: Record<string, any>) {
    if (role.circle_id && !(await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [role.circle_id, m.identityUuid])).rowCount) return [];
    const r = await this.#db.query(
      `SELECT id, name, status, due_date, circle_id FROM app.tasks WHERE role_id = $1 AND NOT is_completed AND NOT is_archived
        ORDER BY due_date IS NULL, due_date, created_at LIMIT 100`, [role.id],
    );
    return r.rows.map((x) => ({ id: x.id as string, name: x.name as string, status: x.status as string, dueDate: x.due_date as Date | null, circleId: (x.circle_id ?? null) as string | null }));
  }

  /** Members the role could go to who show one of the skills it needs. Someone may hide a skill, so this only helps choosing; it decides nothing. */
  async #skillHolders(role: Record<string, any>) {
    const needed = new Map((role.required_skills as RequiredSkill[]).map((s) => [skillKey(s.name), s]));
    if (!needed.size) return [];
    const r = await this.#db.query(
      `SELECT m.did, m.display_name, k.name_key, k.mastery FROM app.member_skills k JOIN app.members m USING (identity_uuid)
        WHERE k.name_key = ANY($1) AND ($2 IS NULL OR EXISTS (SELECT 1 FROM app.circle_members cm WHERE cm.circle_id = $2 AND cm.identity_uuid = k.identity_uuid))
        ORDER BY lower(m.display_name)`, [[...needed.keys()], role.circle_id],
    );
    return r.rows.map((x) => {
      const s = needed.get(x.name_key)!;
      const level = x.mastery as SkillLevel;
      return { did: x.did as string, displayName: x.display_name as string, skill: s.name, level, enough: !s.level || SKILL_LEVELS.indexOf(level) >= SKILL_LEVELS.indexOf(s.level) };
    });
  }

  async create(m: AuthedMember, body: Record<string, unknown>) {
    const id = newId();
    const values = await this.#checked(m, body);
    await this.#db.query(
      `INSERT INTO app.roles (id, circle_id, name, purpose, responsibilities, accountabilities, decision_rights, spending_authority, spending_cap_minor, spending_cap_currency, spending_cap_period, created_by, required_skills, approvals)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`, [id, ...values],
    );
    return this.get(m, id);
  }

  /** Whether this member may make this role and then offer it, before anything is made. */
  async checkNew(m: AuthedMember, body: Record<string, unknown>): Promise<void> {
    const [circleId] = await this.#checked(m, body);
    await this.#gov.require(m, 'role.assign', circleId as string | null);
  }

  /** The same for a role that exists. */
  async checkOffer(m: AuthedMember, id: string): Promise<{ name: string; circleId: string | null }> {
    const row = await this.#role(id);
    if (row.archived_at) throw new IdentityError('This role is archived.', 409);
    await this.#gov.require(m, 'role.assign', row.circle_id);
    return { name: row.name, circleId: row.circle_id ?? null };
  }

  /** The columns of a new role, after its id, if this member may define it. */
  async #checked(m: AuthedMember, body: Record<string, unknown>): Promise<unknown[]> {
    const circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    if (circleId) {
      const c = await this.#db.query('SELECT archived_at FROM app.circles WHERE id = $1', [circleId]);
      if (!c.rowCount) throw new IdentityError('No such group.', 404);
      if (c.rows[0].archived_at) throw new IdentityError('This group is archived.', 409);
    }
    await this.#gov.require(m, 'role.define', circleId);
    const authority = body.spendingAuthority === true;
    const cap = spendingCap(body.spendingCapMinor, authority);
    return [circleId, text(body.name, 'name', 120, 1), text(body.purpose, 'purpose', 4000),
        list(body.responsibilities, 'responsibilities'), list(body.accountabilities, 'accountabilities'),
        text(body.decisionRights, 'decisionRights', 2000), authority, cap,
        roleCurrency(body.spendingCapCurrency), rolePeriod(body.spendingCapPeriod), m.identityUuid,
        requiredSkills(body.requiredSkills), approvals(body.approvals)];
  }

  async update(m: AuthedMember, id: string, body: Record<string, unknown>) {
    const row = await this.#role(id);
    await this.#gov.require(m, 'role.define', row.circle_id);
    const cols: Array<[string, unknown]> = [];
    if (body.name !== undefined) cols.push(['name', text(body.name, 'name', 120, 1)]);
    if (body.purpose !== undefined) cols.push(['purpose', text(body.purpose, 'purpose', 4000)]);
    if (body.responsibilities !== undefined) cols.push(['responsibilities', list(body.responsibilities, 'responsibilities')]);
    if (body.accountabilities !== undefined) cols.push(['accountabilities', list(body.accountabilities, 'accountabilities')]);
    if (body.decisionRights !== undefined) cols.push(['decision_rights', text(body.decisionRights, 'decisionRights', 2000)]);
    if (body.spendingAuthority !== undefined || body.spendingCapMinor !== undefined || body.spendingCapCurrency !== undefined || body.spendingCapPeriod !== undefined) {
      const authority = body.spendingAuthority !== undefined ? body.spendingAuthority === true : Boolean(row.spending_authority);
      const cap = spendingCap(body.spendingCapMinor !== undefined ? body.spendingCapMinor : row.spending_cap_minor, authority);
      cols.push(['spending_authority', authority], ['spending_cap_minor', cap]);
      if (body.spendingCapCurrency !== undefined) cols.push(['spending_cap_currency', roleCurrency(body.spendingCapCurrency)]);
      if (body.spendingCapPeriod !== undefined) cols.push(['spending_cap_period', rolePeriod(body.spendingCapPeriod)]);
    }
    if (body.requiredSkills !== undefined) cols.push(['required_skills', requiredSkills(body.requiredSkills)]);
    if (body.approvals !== undefined) cols.push(['approvals', approvals(body.approvals)]);
    const changed = cols.filter(([c, v]) => JSON.stringify(v ?? null) !== JSON.stringify(row[c] ?? null)).map(([c]) => c);
    const limits = changed.some((c) => c.startsWith('spending_') || c === 'approvals');
    if (limits) {
      if (await this.#approvals.holds(m.identityUuid, id) && !(await this.#approvals.actsAlone(m, row as never))) {
        throw new IdentityError('You hold this role, so someone else who defines roles here has to change its limits.', 409);
      }
      const offered = await this.#db.query("SELECT 1 FROM app.role_assignments WHERE role_id = $1 AND status IN ('draft', 'offered')", [id]);
      if (offered.rowCount) throw new IdentityError('An offer of this role is waiting for an answer. Withdraw it before changing the limits, so that people sign the limits they will have.', 409);
    }
    if (cols.length) {
      await this.#db.query(
        `UPDATE app.roles SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
        [id, ...cols.map(([, v]) => v)],
      );
    }
    if (limits) {
      const holders = (await this.#db.query("SELECT identity_uuid FROM app.role_assignments WHERE role_id = $1 AND status = 'accepted'", [id])).rows.map((r) => r.identity_uuid as string);
      await this.#notify(holders, { kind: 'role.changed', title: `The limits of your role ${row.name} changed`, link: `role/${id}`, actor: m.identityUuid });
    }
    return this.get(m, id);
  }

  async archive(m: AuthedMember, id: string) {
    const row = await this.#role(id);
    await this.#gov.require(m, 'role.define', row.circle_id);
    const open = (await this.#db.query("SELECT ceremony_id FROM app.role_assignments WHERE role_id = $1 AND status IN ('draft', 'offered', 'accepted') AND ceremony_id IS NOT NULL", [id])).rows;
    for (const a of open) await this.#sig.revoke(a.ceremony_id, 'role archived');
    await this.#db.query("UPDATE app.role_assignments SET status = 'withdrawn', ended_at = now(), ended_by = $2 WHERE role_id = $1 AND status = 'draft'", [id, m.identityUuid]);
    await this.#db.query("UPDATE app.role_assignments SET status = 'ended', ended_at = now(), ended_by = $2 WHERE role_id = $1 AND status IN ('offered', 'accepted')", [id, m.identityUuid]);
    await this.#db.query("UPDATE app.role_interests SET status = 'declined', responded_at = now(), response = 'Role archived' WHERE role_id = $1 AND status = 'open'", [id]);
    await this.#db.query('UPDATE app.roles SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
    await this.#approvals.lapse(id, null, 'Role archived');
    return this.get(m, id);
  }

  // ── assignments ─────────────────────────────────────────────────────────

  /**
   * Prepare an offer: a draft assignment plus a signing ceremony. It becomes
   * an offer once the person offering signs it on their phone; the person
   * offered then accepts by signing too. Returns the ceremony to sign.
   */
  async offer(m: AuthedMember, roleId: string, body: { did?: unknown; note?: unknown }) {
    const row = await this.#role(roleId);
    if (row.archived_at) throw new IdentityError('This role is archived.', 409);
    await this.#gov.require(m, 'role.assign', row.circle_id);
    const target = await this.#member(body.did);
    await requireNotEnded(this.#db, target.identity_uuid);
    if (row.circle_id) {
      const inCircle = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [row.circle_id, target.identity_uuid]);
      if (!inCircle.rowCount) throw new IdentityError(`${target.display_name} must be in this group to take one of its roles.`, 409);
    }
    const open = await this.#db.query("SELECT status FROM app.role_assignments WHERE role_id = $1 AND identity_uuid = $2 AND status IN ('draft', 'offered', 'accepted')", [roleId, target.identity_uuid]);
    if (open.rowCount) {
      const st = open.rows[0].status;
      throw new IdentityError(st === 'accepted' ? `${target.display_name} already holds this role.` : st === 'draft' ? 'An offer to them is already waiting to be signed.' : 'This role has already been offered to them.', 409);
    }
    const note = text(body.note, 'note', 1000);
    const org = (await this.#db.query('SELECT org_name, vtn_did, vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0];
    const circle = row.circle_id ? (await this.#db.query('SELECT id, name, vtc_did FROM app.circles WHERE id = $1', [row.circle_id])).rows[0] : null;
    const assigner = (await this.#db.query('SELECT did, display_name FROM app.members WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    const id = newId();
    const artifact = {
      type: 'role-assignment',
      organization: { name: org.org_name, did: org.vtn_did },
      role: {
        id: row.id, name: row.name, purpose: row.purpose, responsibilities: row.responsibilities,
        accountabilities: row.accountabilities, decisionRights: row.decision_rights,
        spendingAuthority: Boolean(row.spending_authority), spendingCapMinor: row.spending_cap_minor ?? null,
        spendingCapCurrency: row.spending_cap_currency ?? 'USD', spendingCapPeriod: row.spending_cap_period ?? 'monthly',
        requiredSkills: row.required_skills, approvals: row.approvals,
      },
      group: circle ? { id: circle.id, name: circle.name, did: circle.vtc_did } : null,
      assignee: { did: target.did, name: target.display_name },
      assignedBy: { did: assigner.did, name: assigner.display_name },
      note,
      assignment: id,
    };
    const client = await this.#db.connect();
    let ceremonyId: string;
    try {
      await client.query('BEGIN');
      ceremonyId = await this.#sig.create(client, {
        artifactType: 'role-assignment',
        artifactId: `urn:coactos:${org.vtn_identity_uuid}:role-assignment:${id}`,
        artifact,
        subjectId: id,
        createdBy: m.identityUuid,
        signers: [
          { identityUuid: m.identityUuid, intent: 'assign', communityDid: await signingCommunity(this.#db, m.identityUuid, row.circle_id) },
          { identityUuid: target.identity_uuid, intent: 'accept', communityDid: await signingCommunity(this.#db, target.identity_uuid, row.circle_id) },
        ],
      });
      await client.query(
        "INSERT INTO app.role_assignments (id, role_id, identity_uuid, status, offered_by, note, ceremony_id) VALUES ($1, $2, $3, 'draft', $4, $5, $6)",
        [id, roleId, target.identity_uuid, m.identityUuid, note, ceremonyId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return { ...(await this.get(m, roleId)), offer: { assignmentId: id, ceremonyId } };
  }

  async respond(m: AuthedMember, assignmentId: string, accept: boolean) {
    const a = await this.#assignment(assignmentId);
    if (a.identity_uuid !== m.identityUuid) throw new IdentityError('Only the person it was offered to can answer.', 403);
    if (a.status !== 'offered') throw new IdentityError('This offer is not waiting for an answer.', 409);
    if (accept) throw new IdentityError('Accept a role by signing it on your phone.', 409);
    await this.#db.query("UPDATE app.role_assignments SET status = 'declined', responded_at = now() WHERE id = $1", [assignmentId]);
    const x = await this.#about(assignmentId);
    await this.#notify([x.offeredBy], { kind: 'role.declined', title: `${x.assigneeName} declined the role ${x.roleName}`, link: `role/${x.roleId}`, actor: x.assignee });
    if (a.ceremony_id) await this.#sig.revoke(a.ceremony_id, 'offer declined');
    return this.#detail(m, a.role_id);
  }

  async end(m: AuthedMember, assignmentId: string) {
    const a = await this.#assignment(assignmentId);
    if (!['draft', 'offered', 'accepted'].includes(a.status)) throw new IdentityError('This assignment is not active.', 409);
    const self = a.identity_uuid === m.identityUuid;
    // Holders may always step down; the person offering may withdraw their own draft or offer.
    if (!self) {
      const role = await this.#role(a.role_id);
      if (a.offered_by !== m.identityUuid || a.status === 'accepted') await this.#gov.require(m, 'role.assign', role.circle_id);
      else if (role.circle_id) await requireCircleAccess(this.#db, m, role.circle_id);
    }
    const next = a.status === 'accepted' ? 'ended' : 'withdrawn';
    await this.#db.query('UPDATE app.role_assignments SET status = $3, ended_at = now(), ended_by = $2 WHERE id = $1', [assignmentId, m.identityUuid, next]);
    if (next === 'ended') await this.#approvals.lapse(a.role_id, a.identity_uuid, 'No longer holds the role');
    if (a.ceremony_id) await this.#sig.revoke(a.ceremony_id, a.status !== 'accepted' ? 'offer withdrawn' : self ? 'stepped down' : 'role ended');
    return this.#detail(m, a.role_id);
  }

  // ── interest ────────────────────────────────────────────────────────────

  async expressInterest(m: AuthedMember, roleId: string, body: { message?: unknown }) {
    const row = await this.#role(roleId);
    if (row.circle_id) await requireCircleAccess(this.#db, m, row.circle_id);
    if (row.archived_at) throw new IdentityError('This role is archived.', 409);
    const open = await this.#db.query("SELECT 1 FROM app.role_interests WHERE role_id = $1 AND identity_uuid = $2 AND status = 'open'", [roleId, m.identityUuid]);
    if (open.rowCount) throw new IdentityError('You have already expressed interest in this role.', 409);
    await this.#db.query('INSERT INTO app.role_interests (id, role_id, identity_uuid, message) VALUES ($1, $2, $3, $4)',
      [newId(), roleId, m.identityUuid, text(body.message, 'message', 2000)]);
    // Those who assign roles here by default: the group's admins, or organization admins for an organization-wide role.
    const managers = (await this.#db.query(
      `SELECT identity_uuid FROM app.members WHERE is_org_admin AND $1 IS NULL
        UNION SELECT identity_uuid FROM app.circle_members WHERE circle_id = $1 AND is_admin`, [row.circle_id],
    )).rows.map((r) => r.identity_uuid as string);
    await this.#notify(managers, { kind: 'role.interest', title: `${m.displayName} is interested in the role ${row.name}`, link: `role/${roleId}`, actor: m.identityUuid });
    return this.get(m, roleId);
  }

  async closeInterest(m: AuthedMember, interestId: string, action: 'withdraw' | 'decline', response = '') {
    const r = await this.#db.query('SELECT * FROM app.role_interests WHERE id = $1', [interestId]);
    if (!r.rowCount) throw new IdentityError('No such request.', 404);
    const i = r.rows[0];
    await this.#requireVisible(m, await this.#role(i.role_id));
    if (i.status !== 'open') throw new IdentityError('This request is already closed.', 409);
    if (action === 'withdraw' && i.identity_uuid !== m.identityUuid) throw new IdentityError('Only the person who asked can withdraw.', 403);
    if (action === 'decline') await this.#gov.require(m, 'role.assign', (await this.#role(i.role_id)).circle_id);
    await this.#db.query('UPDATE app.role_interests SET status = $2, responded_at = now(), response = $3 WHERE id = $1',
      [interestId, action === 'withdraw' ? 'withdrawn' : 'declined', text(response, 'response', 1000)]);
    return this.get(m, i.role_id);
  }

  /** Someone left a group: their roles in it (and offers still in progress) end, with signatures revoked. */
  endAllInGroup(circleId: string, identityUuid: string, endedBy: string) {
    return this.#endAll('r.circle_id = $2', [identityUuid, circleId], endedBy, 'Left the group');
  }

  /** The same for all their roles, everywhere. */
  endAll(identityUuid: string, endedBy: string, why: string) {
    return this.#endAll('true', [identityUuid], endedBy, why);
  }

  /** Someone left the organization: their roles end, and what they asked for or had only begun to offer lapses. */
  async memberLeft(identityUuid: string, by: string, why: string) {
    await this.endAll(identityUuid, by, why);
    await this.#db.query("UPDATE app.role_interests SET status = 'withdrawn', responded_at = now() WHERE identity_uuid = $1 AND status = 'open'", [identityUuid]);
    await this.#db.query("UPDATE app.role_requests SET status = 'withdrawn', decided_at = now(), answer = $2 WHERE requested_by = $1 AND status = 'open'", [identityUuid, why]);
    for (const a of (await this.#db.query("SELECT id, ceremony_id FROM app.role_assignments WHERE offered_by = $1 AND status = 'draft'", [identityUuid])).rows) {
      await this.#db.query("UPDATE app.role_assignments SET status = 'withdrawn', ended_at = now(), ended_by = $2 WHERE id = $1", [a.id, by]);
      if (a.ceremony_id) await this.#sig.revoke(a.ceremony_id, why);
    }
  }

  async #endAll(where: string, params: [identityUuid: string, ...unknown[]], endedBy: string, why: string) {
    const open = (await this.#db.query(
      `SELECT a.id, a.role_id, a.status, a.ceremony_id FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id
        WHERE a.identity_uuid = $1 AND ${where} AND a.status IN ('draft', 'offered', 'accepted')`, params,
    )).rows;
    for (const a of open) {
      await this.#db.query('UPDATE app.role_assignments SET status = $3, ended_at = now(), ended_by = $2 WHERE id = $1',
        [a.id, endedBy, a.status === 'accepted' ? 'ended' : 'withdrawn']);
      if (a.ceremony_id) await this.#sig.revoke(a.ceremony_id, why.charAt(0).toLowerCase() + why.slice(1));
      await this.#approvals.lapse(a.role_id, params[0], why);
    }
  }

  /** Names and people around one assignment, for notifications. */
  async #about(assignmentId: string) {
    const r = (await this.#db.query(
      `SELECT a.identity_uuid, a.offered_by, r.id AS role_id, r.name, m.display_name AS assignee_name, o.display_name AS offered_by_name
         FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id
         JOIN app.members m ON m.identity_uuid = a.identity_uuid JOIN app.members o ON o.identity_uuid = a.offered_by
        WHERE a.id = $1`, [assignmentId],
    )).rows[0];
    return {
      assignee: r.identity_uuid as string, offeredBy: r.offered_by as string, roleId: r.role_id as string, roleName: r.name as string,
      assigneeName: r.assignee_name as string, offeredByName: r.offered_by_name as string,
    };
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
      `SELECT m.did, m.display_name, m.kind, a.responded_at FROM app.role_assignments a JOIN app.members m USING (identity_uuid)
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
      spendingAuthority: Boolean(row.spending_authority),
      spendingCapMinor: row.spending_cap_minor == null ? null : Number(row.spending_cap_minor),
      spendingCapCurrency: row.spending_cap_currency ?? 'USD',
      spendingCapPeriod: row.spending_cap_period ?? 'monthly',
      requiredSkills: row.required_skills,
      approvals: row.approvals,
      holders: holders.rows.map((h) => ({ did: h.did, displayName: h.display_name, since: h.responded_at, agent: h.kind === 'ai_agent' })),
      archived: Boolean(row.archived_at),
    };
  }

  /** Through the role's group, or by holding or having been offered the role. */
  async #requireVisible(m: AuthedMember, role: Record<string, any>) {
    if (!role.circle_id || await canAccessCircle(this.#db, m, role.circle_id)) return;
    const named = await this.#db.query(
      "SELECT 1 FROM app.role_assignments WHERE role_id = $1 AND identity_uuid = $2 AND status IN ('offered', 'accepted')", [role.id, m.identityUuid],
    );
    if (!named.rowCount) throw new IdentityError('You are not a member of this group.', 403);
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
    const r = await this.#db.query("SELECT identity_uuid, did, display_name FROM app.members WHERE did = $1 AND kind <> 'former'", [did]);
    if (!r.rowCount) throw new IdentityError('That person is not a member of this organization.', 404);
    return r.rows[0] as { identity_uuid: string; did: string; display_name: string };
  }
}

function requiredSkills(v: unknown): RequiredSkill[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 30) throw new IdentityError('requiredSkills must be a list of up to 30.');
  const out = v.map((x) => {
    const s = (x ?? {}) as Record<string, unknown>;
    const level = s.level === undefined || s.level === null ? null : s.level;
    if (level !== null && !isSkillLevel(level)) throw new IdentityError('A skill’s level must be learning, beginner, mid or expert.');
    return { name: text(s.name, 'skill name', 120, 1), level: level as SkillLevel | null };
  });
  if (new Set(out.map((s) => skillKey(s.name))).size !== out.length) throw new IdentityError('Each skill can be listed once.');
  return out;
}

function approvals(v: unknown): RoleAction[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every(isRoleAction)) throw new IdentityError('approvals must be a list of acts a role can hold back.');
  return [...new Set(v)].sort();
}

function spendingCap(v: unknown, authority: boolean): number | null {
  if (!authority) return null;
  const n = typeof v === 'string' && v !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 1e15) {
    throw new IdentityError('spendingCapMinor must be a whole number of minor units (cents) when a role has spending authority.');
  }
  return n;
}

function roleCurrency(v: unknown): string {
  if (v === undefined || v === null || v === '') return 'USD';
  if (typeof v !== 'string') throw new IdentityError('spendingCapCurrency must be a 3-letter code (e.g. USD).');
  const c = v.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new IdentityError('spendingCapCurrency must be a 3-letter code (e.g. USD).');
  return c;
}

function rolePeriod(v: unknown): FinancePeriod {
  if (v === undefined || v === null) return 'monthly';
  if (!isFinancePeriod(v)) throw new IdentityError('spendingCapPeriod must be daily, weekly, monthly, quarterly, annually or one_time.');
  return v;
}
