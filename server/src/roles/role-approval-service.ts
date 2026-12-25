/**
 * Acts under a role that wait for someone's approval: those the role holds back
 * (its `approvals` list), and an expense above its spending limit.
 *
 * Those who define roles there (role.define) answer. Nobody answers their own
 * request, and holding a role does not let anyone loosen its limits, unless they
 * are the only one there who defines roles: a group with one admin can still work.
 *
 * The service that owns an act (finances, workboards) asks here, and registers how
 * the act is carried out once approved. That happens once, as the person who asked.
 */
import { randomBytes } from 'node:crypto';
import type { RoleAction, RoleRequest } from '@coactos/client-core/roles';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

type RoleRow = { id: string; name: string; circle_id: string | null };
export interface ApprovedAct { roleId: string; taskId: string | null; requestedBy: string; proposed: Record<string, any> }
type CarryOut = (act: ApprovedAct) => Promise<{ transactionId?: string } | void>;

const SELECT = `SELECT q.*, r.name AS role_name, r.circle_id, m.did, m.display_name, m.kind AS asked_by_kind, d.display_name AS decided_by_name, t.name AS task_name, t.circle_id AS task_circle
  FROM app.role_requests q JOIN app.roles r ON r.id = q.role_id JOIN app.members m ON m.identity_uuid = q.requested_by
  LEFT JOIN app.members d ON d.identity_uuid = q.decided_by LEFT JOIN app.tasks t ON t.id = q.task_id`;

export class RoleApprovalService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #notify: NotificationService['notify'];
  readonly #carryOut = new Map<RoleAction, CarryOut>();

  constructor(deps: { db: Db; governance: GovernanceService; notifications?: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
  }

  onApproved(action: RoleAction, fn: CarryOut): void { this.#carryOut.set(action, fn); }

  async holds(identityUuid: string, roleId: string): Promise<boolean> {
    return (await this.#db.query("SELECT 1 FROM app.role_assignments WHERE role_id = $1 AND identity_uuid = $2 AND status = 'accepted'", [roleId, identityUuid])).rowCount > 0;
  }

  /** Whether the member needs nobody else for an act under this role: they define roles there, and do not hold it or are the only one who does. */
  async actsAlone(m: AuthedMember, role: RoleRow): Promise<boolean> {
    if (!(await this.#gov.can(m, 'role.define', role.circle_id))) return false;
    if (!(await this.holds(m.identityUuid, role.id))) return true;
    return !(await this.#definers(role, m.identityUuid, true)).length;
  }

  /** Put an act before those who can approve it. A task already waiting is not asked about twice. */
  async ask(m: AuthedMember, role: RoleRow, act: { action: RoleAction; reason: 'always' | 'over_limit'; proposed: Record<string, unknown>; taskId?: string; what: string }): Promise<RoleRequest> {
    const id = randomBytes(9).toString('base64url');
    const made = await this.#db.query(
      `INSERT INTO app.role_requests (id, role_id, action, reason, proposed, task_id, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [id, role.id, act.action, act.reason, act.proposed, act.taskId ?? null, m.identityUuid],
    );
    if (!made.rowCount) {
      const open = (await this.#db.query(`${SELECT} WHERE q.task_id = $1 AND q.status = 'open'`, [act.taskId])).rows[0];
      if (!open) throw new IdentityError('That could not be sent for approval. Try again.', 409);
      return this.#shape(open, m);
    }
    await this.#notify(await this.#definers(role, m.identityUuid), {
      kind: 'role.request', title: `${m.displayName} needs your approval as ${role.name}`, body: act.what, link: `role/${role.id}`, actor: m.identityUuid,
    });
    return this.#shape(await this.#row(id), m);
  }

  /** What is waiting under one role, as far as the member may see it. */
  async forRole(m: AuthedMember, roleId: string): Promise<RoleRequest[]> {
    const rows = (await this.#db.query(`${SELECT} WHERE q.role_id = $1 AND q.status = 'open' ORDER BY q.requested_at, q.rowid`, [roleId])).rows;
    if (!rows.length) return [];
    const all = await this.holds(m.identityUuid, roleId) || await this.#gov.can(m, 'role.define', rows[0].circle_id);
    return Promise.all(rows.filter((r) => all || r.requested_by === m.identityUuid).map((r) => this.#shape(r, m)));
  }

  /** What the member asked for under a role, answered or not, latest first. */
  async askedBy(m: AuthedMember, roleId: string): Promise<RoleRequest[]> {
    const rows = (await this.#db.query(`${SELECT} WHERE q.role_id = $1 AND q.requested_by = $2 ORDER BY q.requested_at DESC, q.rowid DESC LIMIT 20`, [roleId, m.identityUuid])).rows;
    return Promise.all(rows.map((r) => this.#shape(r, m)));
  }

  /** Open requests the member may answer, and their own. */
  async waiting(m: AuthedMember): Promise<{ requests: RoleRequest[] }> {
    const rows = (await this.#db.query(`${SELECT} WHERE q.status = 'open' ORDER BY q.requested_at, q.rowid`)).rows;
    const defines = new Map<string | null, boolean>();
    for (const c of new Set(rows.map((r) => r.circle_id as string | null))) defines.set(c, await this.#gov.can(m, 'role.define', c));
    return { requests: await Promise.all(rows.filter((r) => r.requested_by === m.identityUuid || defines.get(r.circle_id)).map((r) => this.#shape(r, m))) };
  }

  async decide(m: AuthedMember, id: string, approve: boolean, answer: unknown): Promise<{ request: RoleRequest }> {
    const q = await this.#row(id);
    if (!(await this.#mayDecide(m, q))) {
      throw new IdentityError(q.requested_by === m.identityUuid ? 'Someone else who defines roles here has to approve this.' : 'Only those who define roles here can answer this.', 403);
    }
    const note = typeof answer === 'string' ? answer.trim().slice(0, 1000) : '';
    // Claimed first, so two people answering at once cannot carry it out twice.
    const claimed = await this.#db.query(
      "UPDATE app.role_requests SET status = $2, decided_by = $3, decided_at = now(), answer = $4 WHERE id = $1 AND status = 'open'",
      [id, approve ? 'approved' : 'refused', m.identityUuid, note],
    );
    if (!claimed.rowCount) throw new IdentityError('This has already been answered.', 409);
    if (approve) {
      try {
        const done = await this.#carryOut.get(q.action as RoleAction)!({ roleId: q.role_id, taskId: q.task_id, requestedBy: q.requested_by, proposed: q.proposed });
        if (done?.transactionId) await this.#db.query('UPDATE app.role_requests SET transaction_id = $2 WHERE id = $1', [id, done.transactionId]);
      } catch (err) {
        await this.#db.query("UPDATE app.role_requests SET status = 'open', decided_by = NULL, decided_at = NULL, answer = '' WHERE id = $1", [id]);
        throw err;
      }
    }
    await this.#notify([q.requested_by], {
      kind: 'role.request_answered', title: `${m.displayName} ${approve ? 'approved' : 'refused'} your request as ${q.role_name}`,
      body: note || undefined, link: `role/${q.role_id}`, actor: m.identityUuid,
    });
    return { request: await this.#shape(await this.#row(id), m) };
  }

  async withdraw(m: AuthedMember, id: string): Promise<{ request: RoleRequest }> {
    const q = await this.#row(id);
    if (q.requested_by !== m.identityUuid) throw new IdentityError('Only the person who asked can withdraw this.', 403);
    const r = await this.#db.query("UPDATE app.role_requests SET status = 'withdrawn', decided_at = now() WHERE id = $1 AND status = 'open'", [id]);
    if (!r.rowCount) throw new IdentityError('This has already been answered.', 409);
    return { request: await this.#shape(await this.#row(id), m) };
  }

  /** The role was archived, or this person no longer holds it: what they asked for under it lapses. */
  async lapse(roleId: string, identityUuid: string | null, why: string): Promise<void> {
    await this.#db.query(
      "UPDATE app.role_requests SET status = 'withdrawn', decided_at = now(), answer = $3 WHERE role_id = $1 AND status = 'open' AND ($2 IS NULL OR requested_by = $2)",
      [roleId, identityUuid, why],
    );
  }

  /** Who besides `except` defines roles where this role belongs. `any`: the first one found is enough. */
  async #definers(role: RoleRow, except: string, any = false): Promise<string[]> {
    const people = (await this.#db.query(
      `SELECT m.identity_uuid, m.did, m.display_name, m.is_org_admin FROM app.members m
        WHERE m.identity_uuid <> $2 AND m.kind = 'human' AND CASE WHEN $1 IS NULL
          THEN m.is_org_admin OR EXISTS (SELECT 1 FROM app.role_assignments a WHERE a.identity_uuid = m.identity_uuid AND a.status = 'accepted')
          ELSE EXISTS (SELECT 1 FROM app.circle_members cm WHERE cm.circle_id = $1 AND cm.identity_uuid = m.identity_uuid) END
        ORDER BY m.is_org_admin DESC`, [role.circle_id, except],
    )).rows;
    const out: string[] = [];
    for (const p of people) {
      const who: AuthedMember = { identityUuid: p.identity_uuid, did: p.did, displayName: p.display_name, isOrgAdmin: Boolean(p.is_org_admin) };
      if (!(await this.#gov.can(who, 'role.define', role.circle_id))) continue;
      out.push(who.identityUuid);
      if (any) break;
    }
    return out;
  }

  async #mayDecide(m: AuthedMember, q: Record<string, any>): Promise<boolean> {
    if (q.requested_by === m.identityUuid) return this.actsAlone(m, { id: q.role_id, name: q.role_name, circle_id: q.circle_id });
    return this.#gov.can(m, 'role.define', q.circle_id);
  }

  async #row(id: string): Promise<Record<string, any>> {
    const r = (await this.#db.query(`${SELECT} WHERE q.id = $1`, [id])).rows[0];
    if (!r) throw new IdentityError('No such request.', 404);
    return r;
  }

  async #shape(q: Record<string, any>, m: AuthedMember): Promise<RoleRequest> {
    const p = q.proposed as Record<string, any>;
    return {
      id: q.id, roleId: q.role_id, roleName: q.role_name, circleId: q.circle_id ?? null, action: q.action, reason: q.reason, status: q.status,
      expense: q.action === 'expense' ? { amountMinor: p.amountMinor, currency: p.currency, category: p.category, description: p.description, occurredOn: p.occurredOn } : null,
      task: q.task_id ? { id: q.task_id, name: q.task_name, circleId: q.task_circle ?? null } : null,
      requestedBy: { did: q.did, displayName: q.display_name, ...(q.asked_by_kind === 'ai_agent' ? { agent: true } : {}) }, requestedAt: (q.requested_at as Date).toISOString(),
      decidedBy: q.decided_by_name ?? null, decidedAt: q.decided_at ? (q.decided_at as Date).toISOString() : null, answer: q.answer,
      yours: q.requested_by === m.identityUuid, canDecide: q.status === 'open' && await this.#mayDecide(m, q),
    };
  }
}
