/**
 * Tensions (ported from CoActOS): a gap someone senses between how things are
 * and how they could be, in a group or the organization. Group-visible
 * tensions are seen by the group's members (everyone, for org-level ones);
 * private ones only by the person who raised it and the person it is about.
 * A tension can be turned into a proposal (a draft decision); it resolves
 * when that decision completes.
 */
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { requireCircleAccess } from '../circles/circle-access.js';
import { visibleTensionSql } from './tension-visibility.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { DecisionService } from './decision-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

const KINDS = new Set(['process', 'role', 'accountability', 'resource', 'other']);

export class TensionService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #decisions: DecisionService;
  readonly #notify: NotificationService['notify'];

  constructor(deps: { db: Db; governance: GovernanceService; decisions: DecisionService; notifications?: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#decisions = deps.decisions;
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
  }

  async create(m: AuthedMember, body: { circleId?: unknown; title?: unknown; description?: unknown; kind?: unknown; visibility?: unknown; aboutDid?: unknown }) {
    const circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    if (circleId && !(await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1 AND archived_at IS NULL', [circleId])).rowCount) {
      throw new IdentityError('No such group.', 404);
    }
    await this.#gov.require(m, 'tension.raise', circleId);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 200) throw new IdentityError('title must be 1–200 characters.');
    const kind = body.kind === undefined ? 'other' : String(body.kind);
    if (!KINDS.has(kind)) throw new IdentityError('kind must be process, role, accountability, resource or other');
    const visibility = body.visibility === 'private' ? 'private' : 'group';
    let about: string | null = null;
    if (typeof body.aboutDid === 'string' && body.aboutDid) {
      const r = await this.#db.query("SELECT identity_uuid FROM app.members WHERE did = $1 AND kind <> 'former'", [body.aboutDid]);
      if (!r.rowCount) throw new IdentityError('That person is not a member of this organization.', 404);
      about = r.rows[0].identity_uuid;
    }
    if (visibility === 'private' && !about) throw new IdentityError('A private tension must be about someone (only the two of you see it).');
    const id = randomBytes(9).toString('base64url');
    await this.#db.query(
      'INSERT INTO app.tensions (id, circle_id, raised_by, about, title, description, kind, visibility) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, circleId, m.identityUuid, about, title, typeof body.description === 'string' ? body.description.trim().slice(0, 8000) : '', kind, visibility],
    );
    if (about) {
      await this.#notify([about], {
        kind: 'tension.about_you', title: `${m.displayName} raised a tension about you`,
        body: visibility === 'private' ? 'Only the two of you can see it.' : '', link: `tension/${id}`, actor: m.identityUuid,
      });
    }
    return this.get(m, id);
  }

  async list(m: AuthedMember, opts: { circleId?: string | null; includeClosed?: boolean } = {}) {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    const params: unknown[] = [m.identityUuid];
    const where = [visibleTensionSql('t', '$1')];
    if (opts.circleId === null) where.push('t.circle_id IS NULL');
    else if (opts.circleId) { params.push(opts.circleId); where.push(`t.circle_id = $${params.length}`); }
    if (!opts.includeClosed) where.push("t.status IN ('open', 'processing')");
    const r = await this.#db.query(
      `SELECT t.*, c.name AS circle_name, r.display_name || CASE WHEN r.kind = 'ai_agent' THEN ' (AI agent)' ELSE '' END AS raised_by_name, a.display_name AS about_name
         FROM app.tensions t JOIN app.members r ON r.identity_uuid = t.raised_by
         LEFT JOIN app.members a ON a.identity_uuid = t.about LEFT JOIN app.circles c ON c.id = t.circle_id
        WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC LIMIT 200`, params,
    );
    return { tensions: r.rows.map((t) => this.#summary(t)) };
  }

  async get(m: AuthedMember, id: string) {
    const r = await this.#db.query(
      `SELECT t.*, c.name AS circle_name, r.display_name || CASE WHEN r.kind = 'ai_agent' THEN ' (AI agent)' ELSE '' END AS raised_by_name, a.display_name AS about_name
         FROM app.tensions t JOIN app.members r ON r.identity_uuid = t.raised_by
         LEFT JOIN app.members a ON a.identity_uuid = t.about LEFT JOIN app.circles c ON c.id = t.circle_id
        WHERE t.id = $2 AND ${visibleTensionSql('t', '$1')}`, [m.identityUuid, id],
    );
    if (!r.rowCount) throw new IdentityError('No such tension.', 404);
    const t = r.rows[0];
    return {
      tension: this.#summary(t),
      you: {
        isRaiser: t.raised_by === m.identityUuid,
        canManage: t.raised_by === m.identityUuid || await this.#gov.can(m, 'group.edit', t.circle_id),
      },
    };
  }

  async update(m: AuthedMember, id: string, body: { title?: unknown; description?: unknown; kind?: unknown; status?: unknown }) {
    const { tension, you } = await this.get(m, id);
    if (body.status !== undefined) {
      if (!you.canManage) throw new IdentityError('Only the person who raised it or the group’s admins can change its status.', 403);
      if (body.status !== 'resolved' && body.status !== 'archived' && body.status !== 'open') throw new IdentityError('status must be open, resolved or archived');
      if (tension.status === 'processing' && body.status === 'open') throw new IdentityError('It is being handled by a decision.', 409);
      await this.#db.query(
        "UPDATE app.tensions SET status = $2, resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE resolved_at END, updated_at = now() WHERE id = $1",
        [id, body.status],
      );
    }
    if (body.title !== undefined || body.description !== undefined || body.kind !== undefined) {
      if (!you.isRaiser) throw new IdentityError('Only the person who raised it can edit it.', 403);
      if (body.kind !== undefined && !KINDS.has(String(body.kind))) throw new IdentityError('Unknown kind.');
      const title = body.title === undefined ? tension.title : String(body.title).trim();
      if (!title || title.length > 200) throw new IdentityError('title must be 1–200 characters.');
      await this.#db.query('UPDATE app.tensions SET title = $2, description = $3, kind = $4, updated_at = now() WHERE id = $1',
        [id, title, body.description === undefined ? tension.description : String(body.description).trim().slice(0, 8000), body.kind ?? tension.kind]);
    }
    return this.get(m, id);
  }

  /** Turn the tension into a draft decision (proposal); the tension resolves when the decision completes. */
  async toProposal(m: AuthedMember, id: string, body: {
    proposal?: unknown; decisionType?: unknown; title?: unknown; mode?: unknown; participants?: unknown; facilitator?: unknown;
  }) {
    const { tension } = await this.get(m, id);
    if (tension.status !== 'open') throw new IdentityError('Only an open tension can become a proposal.', 409);
    return this.#decisions.create(m, {
      circleId: tension.circleId,
      title: body.title ?? tension.title,
      proposal: body.proposal ?? tension.description ?? tension.title,
      decisionType: body.decisionType ?? 'consent',
      mode: body.mode,
      participants: body.participants,
      facilitator: body.facilitator,
      tensionId: id,
    });
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  #summary(t: Record<string, any>) {
    return {
      id: t.id as string, circleId: t.circle_id as string | null, circleName: t.circle_name as string | null,
      title: t.title as string, description: t.description as string, kind: t.kind as string, visibility: t.visibility as 'private' | 'group',
      status: t.status as 'open' | 'processing' | 'resolved' | 'archived', raisedBy: t.raised_by_name as string, about: t.about_name as string | null,
      decisionId: t.decision_id as string | null, createdAt: t.created_at as Date, resolvedAt: t.resolved_at as Date | null,
    };
  }
}
