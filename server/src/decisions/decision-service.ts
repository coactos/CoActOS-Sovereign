/**
 * Decision processes (ported from CoActOS): a proposal taken through the steps
 * of its decision type (consent, consensus, integrative, advice, consultative,
 * individual action), asynchronously or in a live facilitated session.
 *
 * - Who may start one follows the governance rules (decision.start).
 * - The proposer and the facilitator run it (start, advance, skip, reopen,
 *   pause, finalize); the proposer amends the proposal (every version kept).
 * - Participants comment, suggest, state positions and raise objections.
 * - An AI agent may draft a proposal in the group of its role. It goes nowhere until a
 *   member takes it on, and that member then runs it. An agent may also comment and object
 *   there, with reasons, but is not a participant: it states no position.
 * - A group's decision is read by the group's members, organization admins and
 *   the people taking part in it; an organization-level one by everyone.
 * - Finalizing records the outcome and asks the attester (the decider, or the
 *   facilitator for group processes, plan §5.4) to sign the decision record on
 *   their phone. The record carries recordsDigest, a digest over the positions,
 *   objections and proposal versions, so those unsigned inputs cannot be changed
 *   afterwards without detection. The decision completes once it is signed.
 * - The tasks agreed when finalizing are created in the Decision Log at that moment.
 */
import { randomBytes } from 'node:crypto';
import { artifactDigest } from '@coactos/vta-core';
import {
  POSITIONS, TEMPLATE_BY_TYPE, isDecisionType,
  type DecisionType, type Position, type PositionKind,
} from '@coactos/client-core/decisions';
import type { Db, DbClient } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { canAccessCircle, openCircleSql, requireCircleAccess } from '../circles/circle-access.js';
import { visibleTensionSql } from './tension-visibility.js';
import { isPerson } from '../agents/agent-standing.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { signingCommunity, type SignatureService } from '../signatures/signature-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import type { WorkboardService } from '../circles/workboard-service.js';
import type { DecisionTaskInput } from '@coactos/client-core/workboards';

const newId = () => randomBytes(9).toString('base64url');
const COMMENT_KINDS = new Set(['discussion', 'clarification', 'suggestion', 'advice', 'objection_rationale']);

function text(v: unknown, field: string, max: number, min = 0): string {
  const s = typeof v === 'string' ? v.trim() : v === undefined ? '' : null;
  if (s === null || s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

const agentMark = (kind: unknown): { agent?: true } => (kind === 'ai_agent' ? { agent: true } : {});

export class DecisionService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #sig: SignatureService;
  readonly #notify: NotificationService['notify'];
  readonly #boards: WorkboardService | null;
  #finalizeGuard: ((m: AuthedMember, id: string) => Promise<Record<string, unknown> | null>) | null = null;

  /** Checked when finalizing (the AI assistant's check, when set up): may block, and returns a summary to keep with the record. */
  setFinalizeGuard(fn: (m: AuthedMember, id: string) => Promise<Record<string, unknown> | null>) {
    this.#finalizeGuard = fn;
  }

  constructor(deps: { db: Db; governance: GovernanceService; signatures: SignatureService; notifications?: NotificationService; workboards?: WorkboardService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#sig = deps.signatures;
    this.#boards = deps.workboards ?? null;
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
    this.#sig.onSigned('decision-record', async (c, signer) => {
      if (!c.complete) return;
      const d = (await this.#db.query(
        "UPDATE app.decisions SET status = 'completed', completed_at = now(), updated_at = now() WHERE id = $1 AND status = 'finalizing' RETURNING tension_id",
        [c.subjectId],
      )).rows[0];
      await this.#db.query("UPDATE app.decision_steps SET status = 'complete', completed_at = now() WHERE decision_id = $1 AND status = 'in_progress'", [c.subjectId]);
      if (d?.tension_id) {
        await this.#db.query("UPDATE app.tensions SET status = 'resolved', resolved_at = now(), updated_at = now() WHERE id = $1", [d.tension_id]);
      }
      if (d) {
        const x = await this.#row(c.subjectId);
        await this.#notify(await this.#participantUuids(c.subjectId), { kind: 'decision.completed', title: `“${x.title}” was decided`, link: `decision/${x.id}`, actor: signer.identityUuid });
        const tasks = (await this.#db.query('SELECT tasks FROM app.decision_records WHERE decision_id = $1', [c.subjectId])).rows[0]?.tasks as DecisionTaskInput[] | null;
        // The decision stands whether or not its tasks could be made; they can be added on it by hand.
        await this.#boards?.addDecisionTasks({ id: x.id, title: x.title, circleId: x.circle_id, by: x.proposed_by }, tasks ?? [])
          .catch((err) => console.error('[decisions] could not create the tasks of a decision:', (err as Error).message));
      }
    });
  }

  // ── reading ─────────────────────────────────────────────────────────────

  async list(m: AuthedMember, opts: { circleId?: string | null; status?: string } = {}) {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    const params: unknown[] = [m.identityUuid, m.isOrgAdmin];
    const where = [`(${openCircleSql('d.circle_id', '$1', '$2')} OR d.proposed_by = $1 OR d.facilitator = $1
      OR EXISTS (SELECT 1 FROM app.decision_participants x WHERE x.decision_id = d.id AND x.identity_uuid = $1))`];
    if (opts.circleId === null) where.push('d.circle_id IS NULL');
    else if (opts.circleId) { params.push(opts.circleId); where.push(`d.circle_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`d.status = $${params.length}`); }
    const r = await this.#db.query(
      `SELECT d.id, d.title, d.decision_type, d.mode, d.status, d.circle_id, c.name AS circle_name, d.created_at, d.completed_at,
              p.display_name AS proposed_by,
              (SELECT title FROM app.decision_steps s WHERE s.decision_id = d.id AND s.status = 'in_progress' LIMIT 1) AS current_step,
              (d.status = 'active'
                AND EXISTS (SELECT 1 FROM app.decision_steps s WHERE s.decision_id = d.id AND s.status = 'in_progress' AND s.positions IS NOT NULL)
                AND EXISTS (SELECT 1 FROM app.decision_participants x WHERE x.decision_id = d.id AND x.identity_uuid = $1 AND x.position IS NULL)
                AND NOT EXISTS (SELECT 1 FROM app.decision_objections o WHERE o.decision_id = d.id AND o.raised_by = $1 AND o.status IN ('raised', 'resolving'))) AS answer_wanted
         FROM app.decisions d JOIN app.members p ON p.identity_uuid = d.proposed_by LEFT JOIN app.circles c ON c.id = d.circle_id
        WHERE ${where.join(' AND ')}
        ORDER BY (d.status IN ('active', 'finalizing', 'paused')) DESC, d.updated_at DESC LIMIT 200`, params,
    );
    return {
      decisions: r.rows.map((x) => ({
        id: x.id, title: x.title, decisionType: x.decision_type as DecisionType, mode: x.mode, status: x.status,
        circleId: x.circle_id, circleName: x.circle_name, proposedBy: x.proposed_by, currentStep: x.current_step, answerWanted: Boolean(x.answer_wanted),
        createdAt: x.created_at, completedAt: x.completed_at,
      })),
    };
  }

  async get(m: AuthedMember, id: string) {
    const d = await this.#visible(m, id);
    const q = (sql: string) => this.#db.query(sql, [id]);
    const [steps, participants, objections, comments, versions, record] = await Promise.all([
      q('SELECT * FROM app.decision_steps WHERE decision_id = $1 ORDER BY position'),
      q(`SELECT p.*, m.did, m.display_name FROM app.decision_participants p JOIN app.members m USING (identity_uuid)
          WHERE p.decision_id = $1 ORDER BY (p.role = 'proposer') DESC, (p.role = 'facilitator') DESC, lower(m.display_name)`),
      q(`SELECT o.*, m.did, m.display_name, m.kind AS author_kind, r.display_name AS resolved_by_name FROM app.decision_objections o
           JOIN app.members m ON m.identity_uuid = o.raised_by LEFT JOIN app.members r ON r.identity_uuid = o.resolved_by
          WHERE o.decision_id = $1 ORDER BY o.created_at`),
      q(`SELECT c.*, m.did, m.display_name, m.kind AS author_kind FROM app.decision_comments c JOIN app.members m ON m.identity_uuid = c.author
          WHERE c.decision_id = $1 ORDER BY c.created_at`),
      q(`SELECT v.version, v.text, v.note, v.edited_at, m.display_name FROM app.decision_proposal_versions v JOIN app.members m ON m.identity_uuid = v.edited_by
          WHERE v.decision_id = $1 ORDER BY v.version`),
      q('SELECT * FROM app.decision_records WHERE decision_id = $1'),
    ]);
    const names = await this.#db.query('SELECT identity_uuid, did, display_name, kind FROM app.members WHERE identity_uuid = ANY($1)',
      [[d.proposed_by, d.facilitator].filter(Boolean)]);
    const proposerAway = names.rows.find((n) => n.identity_uuid === d.proposed_by)?.kind !== 'human';
    const person = (uuid: string | null) => {
      const x = names.rows.find((n) => n.identity_uuid === uuid);
      return x ? { did: x.did as string, displayName: x.display_name as string, ...agentMark(x.kind) } : null;
    };
    const byAgent = person(d.proposed_by)?.agent === true;
    const current = steps.rows.find((s) => s.status === 'in_progress') ?? null;
    const isRunner = this.#isRunner(m, d);
    const me = participants.rows.find((p) => p.identity_uuid === m.identityUuid);
    const circle = d.circle_id ? (await this.#db.query('SELECT name FROM app.circles WHERE id = $1', [d.circle_id])).rows[0] : null;
    const rec = record.rows[0];
    const vote = d.vote_id ? (await this.#db.query('SELECT title FROM app.votes WHERE id = $1', [d.vote_id])).rows[0] : null;
    const inChat = d.conversation_id ? (await this.#db.query(
      'SELECT 1 FROM app.conversation_members WHERE conversation_id = $1 AND identity_uuid = $2 AND left_epoch IS NULL', [d.conversation_id, m.identityUuid])).rowCount > 0 : false;
    const finalize = d.status === 'active' ? await this.#finalizeBlockers(d, steps.rows) : [];
    return {
      decision: {
        id: d.id, title: d.title, decisionType: d.decision_type as DecisionType, mode: d.mode, status: d.status,
        circleId: d.circle_id, circleName: circle?.name ?? null, proposal: d.proposal, currentProposal: d.current_proposal,
        proposedBy: person(d.proposed_by)!, facilitator: person(d.facilitator), tensionId: d.tension_id,
        conversationId: inChat ? d.conversation_id as string : null, voteId: d.vote_id as string | null, voteTitle: (vote?.title ?? null) as string | null,
        createdAt: d.created_at, startedAt: d.started_at, completedAt: d.completed_at,
      },
      steps: steps.rows.map((s) => ({
        id: s.id, position: s.position, type: s.step_type, title: s.title, description: s.description, guidance: s.guidance,
        participation: s.participation, positions: s.positions as PositionKind | null, status: s.status,
        startedAt: s.started_at, completedAt: s.completed_at, reopenReason: s.reopen_reason,
      })),
      currentStepId: current?.id ?? null,
      participants: participants.rows.map((p) => ({
        did: p.did, displayName: p.display_name, role: p.role, position: p.position as Position | null, positionAt: p.position_at,
      })),
      objections: objections.rows.map((o) => ({
        id: o.id, stepId: o.step_id, raisedBy: { did: o.did, displayName: o.display_name, ...agentMark(o.author_kind) }, text: o.text, status: o.status,
        resolution: o.resolution, resolvedBy: o.resolved_by_name, resolvedAt: o.resolved_at, createdAt: o.created_at,
      })),
      comments: comments.rows.map((c) => ({
        id: c.id, stepId: c.step_id, parentId: c.parent_id, author: { did: c.did, displayName: c.display_name, ...agentMark(c.author_kind) }, kind: c.kind,
        content: c.content, suggestionStatus: c.suggestion_status, createdAt: c.created_at, editedAt: c.edited_at,
      })),
      proposalVersions: versions.rows.map((v) => ({ version: v.version, text: v.text, note: v.note, editedBy: v.display_name, editedAt: v.edited_at })),
      record: rec ? {
        outcome: rec.outcome, rationale: rec.rationale, recordsDigest: rec.records_digest, record: rec.record,
        ceremony: await this.#sig.view(rec.ceremony_id), createdAt: rec.created_at, aiSummary: rec.ai_summary as Record<string, any> | null,
        plannedTasks: (rec.tasks ?? []) as DecisionTaskInput[],
      } : null,
      tasks: await this.#boards?.tasksOf(m, id) ?? [],
      you: {
        isRunner,
        // Whoever took on the proposal of an AI agent, or of someone who has left, stands in for the proposer.
        isProposer: proposerAway ? d.facilitator === m.identityUuid : d.proposed_by === m.identityUuid,
        canTakeOn: byAgent && d.status === 'draft' && !d.facilitator && await this.#gov.can(m, 'decision.start', d.circle_id),
        isParticipant: Boolean(me),
        position: (me?.position ?? null) as Position | null,
        canFinalize: isRunner && d.status === 'active' && finalize.length === 0,
        finalizeBlockers: finalize,
      },
    };
  }

  // ── creating and running ────────────────────────────────────────────────

  async create(m: AuthedMember, body: {
    circleId?: unknown; title?: unknown; proposal?: unknown; decisionType?: unknown; mode?: unknown;
    participants?: unknown; facilitator?: unknown; tensionId?: unknown; conversationId?: unknown; voteId?: unknown;
  }, opts: { tensionShared?: boolean } = {}) {
    let circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    // Proposed in a chat, or to settle a quick vote: it belongs to the same group as that.
    const conversationId = typeof body.conversationId === 'string' && body.conversationId ? body.conversationId : null;
    if (conversationId) {
      const conv = (await this.#db.query(
        `SELECT c.circle_id FROM app.conversations c JOIN app.conversation_members x ON x.conversation_id = c.id AND x.left_epoch IS NULL
          WHERE c.id = $1 AND x.identity_uuid = $2`, [conversationId, m.identityUuid])).rows[0];
      if (!conv) throw new IdentityError('You are not in this conversation.', 403);
      // An organization-level decision is open to everyone, which a private chat is not.
      if (!conv.circle_id) throw new IdentityError('A decision can be proposed in the chat of a Space, team or project. Here you can start a quick vote.', 409);
      circleId = conv.circle_id;
    }
    const voteId = typeof body.voteId === 'string' && body.voteId ? body.voteId : null;
    if (voteId) {
      const v = (await this.#db.query(
        `SELECT v.circle_id, v.conversation_id, v.status, (v.created_by = $2 OR EXISTS (SELECT 1 FROM app.vote_voters x WHERE x.vote_id = v.id AND x.identity_uuid = $2)) AS part
           FROM app.votes v WHERE v.id = $1`, [voteId, m.identityUuid])).rows[0];
      if (!v?.part) throw new IdentityError('No such vote.', 404);
      if (v.status === 'open' || v.status === 'cancelled') throw new IdentityError('Only a finished vote can become a decision.', 409);
      if (!v.circle_id && v.conversation_id) throw new IdentityError('This vote belongs to a private conversation, so it cannot become a decision others would see.', 409);
      const made = (await this.#db.query("SELECT 1 FROM app.decisions WHERE vote_id = $1 AND status <> 'cancelled'", [voteId])).rowCount;
      if (made) throw new IdentityError('This vote already has a decision.', 409);
      circleId = v.circle_id;
    }
    if (circleId) {
      const c = await this.#db.query('SELECT archived_at FROM app.circles WHERE id = $1', [circleId]);
      if (!c.rowCount) throw new IdentityError('No such group.', 404);
      if (c.rows[0].archived_at) throw new IdentityError('This group is archived.', 409);
    }
    await this.#gov.require(m, 'decision.start', circleId);
    const title = text(body.title, 'title', 200, 1);
    const proposal = text(body.proposal, 'proposal', 20000, 1);
    if (!isDecisionType(body.decisionType)) throw new IdentityError('decisionType must be consent, consensus, integrative, advice, consultative or individual_action');
    const type = body.decisionType;
    if (m.agent && TEMPLATE_BY_TYPE[type].attester !== 'facilitator') throw new IdentityError('An AI agent can only propose what the group decides together: consent, consensus or integrative.', 403);
    const mode = body.mode === 'realtime' ? 'realtime' : 'async';
    const template = TEMPLATE_BY_TYPE[type];

    // Participants: named people, or by default everyone in the group (just the proposer at org level).
    let participantUuids: string[];
    if (Array.isArray(body.participants)) {
      participantUuids = await this.#uuidsFor(body.participants);
    } else if (circleId) {
      participantUuids = (await this.#db.query(`SELECT cm.identity_uuid FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [circleId])).rows.map((r) => r.identity_uuid);
    } else {
      participantUuids = [];
    }
    if (voteId && !Array.isArray(body.participants)) {
      participantUuids = (await this.#db.query('SELECT identity_uuid FROM app.vote_voters WHERE vote_id = $1', [voteId])).rows.map((r) => r.identity_uuid);
    }
    const facilitator = typeof body.facilitator === 'string' && body.facilitator ? (await this.#uuidsFor([body.facilitator]))[0] : null;

    let tensionId: string | null = null;
    if (typeof body.tensionId === 'string' && body.tensionId) {
      // One the member can see, or one a meeting they are in already has on its agenda.
      const t = opts.tensionShared
        ? await this.#db.query('SELECT 1 FROM app.tensions WHERE id = $1', [body.tensionId])
        : await this.#db.query(`SELECT 1 FROM app.tensions t WHERE t.id = $2 AND ${visibleTensionSql('t', '$1')}`, [m.identityUuid, body.tensionId]);
      if (!t.rowCount) throw new IdentityError('No such tension.', 404);
      tensionId = body.tensionId;
    }

    const id = newId();
    await this.#tx(async (c) => {
      await c.query(
        `INSERT INTO app.decisions (id, circle_id, title, proposal, current_proposal, decision_type, mode, proposed_by, facilitator, tension_id, conversation_id, vote_id)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, circleId, title, proposal, type, mode, m.identityUuid, facilitator, tensionId, conversationId, voteId],
      );
      for (const [i, s] of template.steps.entries()) {
        await c.query(
          `INSERT INTO app.decision_steps (id, decision_id, position, step_type, title, description, guidance, participation, positions)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [newId(), id, i, s.type, s.title, s.description, s.guidance, s.participation, s.positions ?? null],
        );
      }
      const roles = new Map<string, string>(participantUuids.map((u) => [u, 'participant']));
      if (facilitator) roles.set(facilitator, 'facilitator');
      if (!m.agent) roles.set(m.identityUuid, 'proposer');
      for (const [u, role] of roles) {
        await c.query('INSERT INTO app.decision_participants (decision_id, identity_uuid, role) VALUES ($1, $2, $3)', [id, u, role]);
      }
      await c.query('INSERT INTO app.decision_proposal_versions (decision_id, version, text, note, edited_by) VALUES ($1, 1, $2, $3, $4)',
        [id, proposal, 'First proposal', m.identityUuid]);
      if (tensionId) await c.query("UPDATE app.tensions SET status = 'processing', decision_id = $2, updated_at = now() WHERE id = $1", [tensionId, id]);
    });
    return this.get(m, id);
  }

  /** A member takes on a proposal an AI agent drafted: from here they run it, and can change it first. */
  async takeOn(m: AuthedMember, id: string) {
    const d = await this.#visible(m, id);
    if (!(await this.#byAgent(d))) throw new IdentityError('Only a proposal by an AI agent has to be taken on.', 409);
    await this.#gov.require(m, 'decision.start', d.circle_id);
    await this.#tx(async (c) => {
      const r = await c.query("UPDATE app.decisions SET facilitator = $2, updated_at = now() WHERE id = $1 AND facilitator IS NULL AND status = 'draft'", [id, m.identityUuid]);
      if (!r.rowCount) throw new IdentityError('Someone has already taken this on.', 409);
      await c.query(`INSERT INTO app.decision_participants (decision_id, identity_uuid, role) VALUES ($1, $2, 'facilitator')
        ON CONFLICT (decision_id, identity_uuid) DO UPDATE SET role = 'facilitator'`, [id, m.identityUuid]);
    });
    return this.get(m, id);
  }

  /** `askNow` goes straight to the step where people answer (the discussion is happening in the chat, or has happened). */
  async start(m: AuthedMember, id: string, opts: { askNow?: boolean } = {}) {
    const d = await this.#runner(m, id);
    if (d.status !== 'draft') throw new IdentityError('This decision has already started.', 409);
    const ask = opts.askNow ? (await this.#db.query('SELECT position FROM app.decision_steps WHERE decision_id = $1 AND positions IS NOT NULL ORDER BY position LIMIT 1', [id])).rows[0] : null;
    if (opts.askNow && !ask) throw new IdentityError('This kind of decision does not ask everyone for a position.');
    const first: number = ask?.position ?? 0;
    await this.#tx(async (c) => {
      await c.query("UPDATE app.decisions SET status = 'active', started_at = now(), updated_at = now() WHERE id = $1", [id]);
      await c.query("UPDATE app.decision_steps SET status = CASE WHEN position = 0 THEN 'complete' ELSE 'skipped' END, completed_at = now() WHERE decision_id = $1 AND position < $2", [id, first]);
      await c.query("UPDATE app.decision_steps SET status = 'in_progress', started_at = now() WHERE decision_id = $1 AND position = $2", [id, first]);
    });
    await this.#notify(await this.#participantUuids(id), {
      kind: 'decision.started', title: ask ? `Your answer is wanted on “${d.title}”` : `You are part of “${d.title}”`, body: `${TEMPLATE_BY_TYPE[d.decision_type as DecisionType].name} process, started by ${m.displayName}.`,
      link: `decision/${id}`, actor: m.identityUuid,
    });
    return this.get(m, id);
  }

  async setPaused(m: AuthedMember, id: string, paused: boolean) {
    const d = await this.#runner(m, id);
    if (d.status !== (paused ? 'active' : 'paused')) throw new IdentityError(paused ? 'Only a running decision can be paused.' : 'This decision is not paused.', 409);
    await this.#db.query('UPDATE app.decisions SET status = $2, updated_at = now() WHERE id = $1', [id, paused ? 'paused' : 'active']);
    return this.get(m, id);
  }

  async cancel(m: AuthedMember, id: string) {
    const d = await this.#runner(m, id);
    if (!['draft', 'active', 'paused'].includes(d.status)) throw new IdentityError('This decision can no longer be cancelled.', 409);
    await this.#db.query("UPDATE app.decisions SET status = 'cancelled', updated_at = now() WHERE id = $1", [id]);
    if (d.tension_id) await this.#db.query("UPDATE app.tensions SET status = 'open', decision_id = NULL, updated_at = now() WHERE id = $1", [d.tension_id]);
    return this.get(m, id);
  }

  /** Finish (or skip) the current step and open the next one. The last step is finished by finalizing. */
  async advance(m: AuthedMember, id: string, opts: { skip?: boolean } = {}) {
    const d = await this.#runner(m, id);
    this.#requireActive(d);
    const steps = (await this.#db.query('SELECT * FROM app.decision_steps WHERE decision_id = $1 ORDER BY position', [id])).rows;
    const cur = steps.find((s) => s.status === 'in_progress');
    if (!cur) throw new IdentityError('There is no step in progress.', 409);
    const next = steps.find((s) => s.position > cur.position && s.status === 'pending');
    if (!next) throw new IdentityError('This is the last step: finalize the decision to finish it.', 409);
    if (!opts.skip && cur.positions) {
      const open = await this.#unresolvedObjections(id);
      if (open) throw new IdentityError(`${open} objection${open === 1 ? ' is' : 's are'} still unresolved.`, 409);
    }
    await this.#tx(async (c) => {
      await c.query('UPDATE app.decision_steps SET status = $2, completed_at = now() WHERE id = $1', [cur.id, opts.skip ? 'skipped' : 'complete']);
      await c.query("UPDATE app.decision_steps SET status = 'in_progress', started_at = now() WHERE id = $1", [next.id]);
      await c.query('UPDATE app.decisions SET updated_at = now() WHERE id = $1', [id]);
    });
    await this.#notify(await this.#participantUuids(id), { kind: 'decision.step', title: `“${d.title}”: now ${next.title}`, body: next.description, link: `decision/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  /** Go back to an earlier step (rare; the reason is recorded). Later steps become pending again. */
  async reopen(m: AuthedMember, id: string, stepId: string, body: { reason?: unknown }) {
    const d = await this.#runner(m, id);
    this.#requireActive(d);
    const reason = text(body.reason, 'reason', 1000, 1);
    const steps = (await this.#db.query('SELECT * FROM app.decision_steps WHERE decision_id = $1 ORDER BY position', [id])).rows;
    const target = steps.find((s) => s.id === stepId);
    const cur = steps.find((s) => s.status === 'in_progress');
    if (!target || !cur || target.position >= cur.position) throw new IdentityError('Only an earlier step can be reopened.', 409);
    await this.#tx(async (c) => {
      await c.query("UPDATE app.decision_steps SET status = 'pending', started_at = NULL, completed_at = NULL WHERE decision_id = $1 AND position > $2", [id, target.position]);
      await c.query(
        "UPDATE app.decision_steps SET status = 'in_progress', completed_at = NULL, reopened_at = now(), reopened_by = $2, reopen_reason = $3 WHERE id = $1",
        [stepId, m.identityUuid, reason],
      );
    });
    return this.get(m, id);
  }

  /** The proposer amends the proposal. Positions already stated are cleared: people restate them on the new text. */
  async amend(m: AuthedMember, id: string, body: { text?: unknown; note?: unknown }) {
    const d = await this.#visible(m, id);
    if (!(await this.#speaksForProposal(m, d))) throw new IdentityError('Only the proposer can change the proposal.', 403);
    if (!['draft', 'active', 'paused'].includes(d.status)) throw new IdentityError('This decision can no longer be changed.', 409);
    const next = text(body.text, 'text', 20000, 1);
    if (next === d.current_proposal) return this.get(m, id);
    const note = text(body.note, 'note', 500);
    await this.#tx(async (c) => {
      const v = (await c.query('SELECT coalesce(max(version), 0) + 1 AS v FROM app.decision_proposal_versions WHERE decision_id = $1', [id])).rows[0].v;
      await c.query('INSERT INTO app.decision_proposal_versions (decision_id, version, text, note, edited_by) VALUES ($1, $2, $3, $4, $5)',
        [id, v, next, note, m.identityUuid]);
      await c.query('UPDATE app.decisions SET current_proposal = $2, updated_at = now() WHERE id = $1', [id, next]);
      await c.query('UPDATE app.decision_participants SET position = NULL, position_at = NULL WHERE decision_id = $1', [id]);
    });
    return this.get(m, id);
  }

  async setParticipant(m: AuthedMember, id: string, body: { did?: unknown; remove?: unknown }) {
    const d = await this.#runner(m, id);
    if (!['draft', 'active', 'paused'].includes(d.status)) throw new IdentityError('This decision can no longer be changed.', 409);
    const [uuid] = await this.#uuidsFor([body.did]);
    if (body.remove === true) {
      if (uuid === d.proposed_by) throw new IdentityError('The proposer stays in their own decision.', 409);
      await this.#db.query('DELETE FROM app.decision_participants WHERE decision_id = $1 AND identity_uuid = $2', [id, uuid]);
    } else {
      await this.#db.query('INSERT INTO app.decision_participants (decision_id, identity_uuid) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, uuid]);
    }
    return this.get(m, id);
  }

  // ── participating ───────────────────────────────────────────────────────

  async setPosition(m: AuthedMember, id: string, body: { position?: unknown }) {
    if (m.agent) throw new IdentityError('An AI agent states no position. It can object, with reasons.', 403);
    const d = await this.#visible(m, id);
    this.#requireActive(d);
    await this.#participant(m, id);
    const step = await this.#positionsStep(id);
    if (!step) throw new IdentityError('Positions are stated from the objection or consent step on.', 409);
    const allowed = POSITIONS[step.positions as PositionKind];
    if (!allowed.includes(body.position as Position)) {
      throw new IdentityError(`Your position must be one of: ${allowed.join(', ')}${step.positions === 'consent' ? ' (or raise an objection)' : ''}.`);
    }
    if (body.position === 'no_objection') {
      const mine = await this.#db.query("SELECT 1 FROM app.decision_objections WHERE decision_id = $1 AND raised_by = $2 AND status IN ('raised', 'resolving')", [id, m.identityUuid]);
      if (mine.rowCount) throw new IdentityError('Withdraw your open objection first, or wait for it to be resolved.', 409);
    }
    await this.#db.query('UPDATE app.decision_participants SET position = $3, position_at = now() WHERE decision_id = $1 AND identity_uuid = $2', [id, m.identityUuid, body.position]);
    return this.get(m, id);
  }

  async object(m: AuthedMember, id: string, body: { text?: unknown }) {
    const d = await this.#visible(m, id);
    this.#requireActive(d);
    await this.#participant(m, id);
    const step = await this.#positionsStep(id);
    if (!step) throw new IdentityError('Objections are raised from the objection or consent step on.', 409);
    const objection = text(body.text, 'objection', 4000, 1);
    if (m.agent && (await this.#db.query("SELECT 1 FROM app.decision_objections WHERE decision_id = $1 AND raised_by = $2 AND status IN ('raised', 'resolving')", [id, m.identityUuid])).rowCount) {
      throw new IdentityError('You already have an open objection to this decision.', 409);
    }
    await this.#tx(async (c) => {
      await c.query('INSERT INTO app.decision_objections (id, decision_id, step_id, raised_by, text) VALUES ($1, $2, $3, $4, $5)',
        [newId(), id, step.id, m.identityUuid, objection]);
      await c.query('UPDATE app.decision_participants SET position = NULL, position_at = NULL WHERE decision_id = $1 AND identity_uuid = $2', [id, m.identityUuid]);
    });
    return this.get(m, id);
  }

  /** Objection lifecycle: runners mark it being worked on or resolved (with how); the objector can withdraw it. */
  async updateObjection(m: AuthedMember, objectionId: string, body: { action?: unknown; resolution?: unknown }) {
    const o = (await this.#db.query('SELECT * FROM app.decision_objections WHERE id = $1', [objectionId])).rows[0];
    if (!o) throw new IdentityError('No such objection.', 404);
    const d = await this.#visible(m, o.decision_id);
    this.#requireActive(d);
    if (o.status === 'resolved' || o.status === 'withdrawn') throw new IdentityError('This objection is already closed.', 409);
    if (body.action === 'withdraw') {
      if (o.raised_by !== m.identityUuid) throw new IdentityError('Only the person who raised it can withdraw it.', 403);
      await this.#db.query("UPDATE app.decision_objections SET status = 'withdrawn', resolved_at = now(), resolved_by = $2 WHERE id = $1", [objectionId, m.identityUuid]);
    } else if (body.action === 'resolving' || body.action === 'resolve') {
      if (!this.#isRunner(m, d)) throw new IdentityError('Only the proposer or facilitator can do that.', 403);
      if (body.action === 'resolving') {
        await this.#db.query("UPDATE app.decision_objections SET status = 'resolving' WHERE id = $1", [objectionId]);
      } else {
        await this.#db.query("UPDATE app.decision_objections SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = now() WHERE id = $1",
          [objectionId, text(body.resolution, 'resolution', 4000, 1), m.identityUuid]);
      }
    } else {
      throw new IdentityError('action must be withdraw, resolving or resolve');
    }
    return this.get(m, o.decision_id);
  }

  async comment(m: AuthedMember, id: string, body: { content?: unknown; kind?: unknown; parentId?: unknown }) {
    const d = await this.#visible(m, id);
    if (!['draft', 'active', 'paused'].includes(d.status)) throw new IdentityError('Comments are closed on this decision.', 409);
    await this.#participant(m, id);
    const kind = body.kind === undefined ? 'discussion' : String(body.kind);
    if (!COMMENT_KINDS.has(kind)) throw new IdentityError('Unknown comment kind.');
    let parentId: string | null = null;
    if (typeof body.parentId === 'string' && body.parentId) {
      const p = await this.#db.query('SELECT 1 FROM app.decision_comments WHERE id = $1 AND decision_id = $2', [body.parentId, id]);
      if (!p.rowCount) throw new IdentityError('No such comment to reply to.', 404);
      parentId = body.parentId;
    }
    const step = await this.#currentStep(id);
    await this.#db.query(
      'INSERT INTO app.decision_comments (id, decision_id, step_id, parent_id, author, kind, content, suggestion_status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [newId(), id, step?.id ?? null, parentId, m.identityUuid, kind, text(body.content, 'comment', 8000, 1), kind === 'suggestion' ? 'pending' : null],
    );
    return this.get(m, id);
  }

  async setSuggestionStatus(m: AuthedMember, commentId: string, body: { status?: unknown }) {
    const c = (await this.#db.query("SELECT * FROM app.decision_comments WHERE id = $1 AND kind = 'suggestion'", [commentId])).rows[0];
    if (!c) throw new IdentityError('No such suggestion.', 404);
    const d = await this.#visible(m, c.decision_id);
    if (!(await this.#speaksForProposal(m, d))) throw new IdentityError('Only the proposer decides what happens to suggestions.', 403);
    if (body.status !== 'integrated' && body.status !== 'declined' && body.status !== 'pending') throw new IdentityError('status must be integrated, declined or pending');
    await this.#db.query('UPDATE app.decision_comments SET suggestion_status = $2 WHERE id = $1', [commentId, body.status]);
    return this.get(m, c.decision_id);
  }

  // ── finalizing ──────────────────────────────────────────────────────────

  /**
   * Record the outcome and ask the attester to sign the decision record.
   * The decision completes when the record is signed.
   */
  async finalize(m: AuthedMember, id: string, body: { outcome?: unknown; rationale?: unknown; tasks?: unknown }) {
    const d = await this.#runner(m, id);
    this.#requireActive(d);
    const steps = (await this.#db.query('SELECT * FROM app.decision_steps WHERE decision_id = $1 ORDER BY position', [id])).rows;
    const blockers = await this.#finalizeBlockers(d, steps);
    if (blockers.length) throw new IdentityError(`Not ready to finalize: ${blockers.join(' ')}`, 409);
    const outcome = text(body.outcome, 'outcome', 8000, 1);
    const rationale = text(body.rationale, 'rationale', 8000);
    const tasks = await this.#boards?.checkDecisionTasks(d.circle_id, body.tasks) ?? [];
    const aiSummary = this.#finalizeGuard ? await this.#finalizeGuard(m, id) : null;
    const template = TEMPLATE_BY_TYPE[d.decision_type as DecisionType];
    const attester: string = template.attester === 'facilitator' || await this.#proposerAway(d) ? (d.facilitator ?? d.proposed_by) : d.proposed_by;

    const [org, circle, participants, records, people] = await Promise.all([
      this.#db.query('SELECT org_name, vtn_did, vtn_identity_uuid FROM app.instance WHERE id = 1'),
      d.circle_id ? this.#db.query('SELECT id, name, vtc_did FROM app.circles WHERE id = $1', [d.circle_id]) : null,
      this.#db.query(`SELECT m.did, m.display_name, p.role, p.position FROM app.decision_participants p JOIN app.members m USING (identity_uuid)
                        WHERE p.decision_id = $1 ORDER BY m.did`, [id]),
      this.#collectRecords(id),
      this.#db.query('SELECT identity_uuid, did, display_name, kind FROM app.members WHERE identity_uuid = ANY($1)', [[d.proposed_by, d.facilitator, attester].filter(Boolean)]),
    ]);
    const who = (uuid: string | null) => {
      const p = people.rows.find((x) => x.identity_uuid === uuid);
      return p ? { did: p.did, name: p.display_name, ...(p.kind === 'ai_agent' ? { aiAgent: true } : {}) } : null;
    };
    const recordsDigest = artifactDigest(records);
    const c = circle?.rows[0];
    const record = {
      type: 'decision-record',
      organization: { name: org.rows[0].org_name, did: org.rows[0].vtn_did },
      group: c ? { id: c.id, name: c.name, did: c.vtc_did } : null,
      decision: { id: d.id, title: d.title, decisionType: d.decision_type, mode: d.mode },
      proposal: d.current_proposal,
      outcome,
      rationale,
      proposedBy: who(d.proposed_by),
      facilitator: who(d.facilitator),
      attestedBy: who(attester),
      participants: participants.rows.map((p) => ({ did: p.did, name: p.display_name, role: p.role, position: p.position })),
      objections: records.objections.map((o) => ({ by: o.by, status: o.status, resolution: o.resolution })),
      recordsDigest,
    };

    const revision = 1 + (await this.#db.query(
      "SELECT count(*)::int AS n FROM app.signature_ceremonies WHERE artifact_type = 'decision-record' AND subject_id = $1", [id],
    )).rows[0].n;
    await this.#tx(async (q) => {
      const ceremonyId = await this.#sig.create(q, {
        artifactType: 'decision-record',
        // A record taken back before signing is replaced by a new revision.
        artifactId: `urn:coactos:${org.rows[0].vtn_identity_uuid}:decision-record:${d.id}${revision > 1 ? `:r${revision}` : ''}`,
        artifact: record,
        subjectId: d.id,
        createdBy: m.identityUuid,
        signers: [{ identityUuid: attester, intent: 'attest-outcome', communityDid: await signingCommunity(this.#db, attester, d.circle_id) }],
      });
      await q.query(
        'INSERT INTO app.decision_records (decision_id, outcome, rationale, decided_by, record, records_digest, ceremony_id, ai_summary, tasks) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [id, outcome, rationale, m.identityUuid, JSON.stringify(record), recordsDigest, ceremonyId, aiSummary ? JSON.stringify(aiSummary) : null, tasks.length ? JSON.stringify(tasks) : null],
      );
      await q.query("UPDATE app.decisions SET status = 'finalizing', updated_at = now() WHERE id = $1", [id]);
    });
    await this.#notify([attester], { kind: 'decision.to_attest', title: `Sign the record of “${d.title}”`, body: 'Review what was decided and sign it on your phone.', link: `decision/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  /** Take back an unsigned record (e.g. to correct the outcome): the decision runs again. */
  async withdrawRecord(m: AuthedMember, id: string) {
    const d = await this.#runner(m, id);
    if (d.status !== 'finalizing') throw new IdentityError('There is no unsigned record to take back.', 409);
    const rec = (await this.#db.query('SELECT ceremony_id FROM app.decision_records WHERE decision_id = $1', [id])).rows[0];
    await this.#sig.revoke(rec.ceremony_id, 'record withdrawn before signing');
    await this.#tx(async (c) => {
      await c.query('DELETE FROM app.decision_records WHERE decision_id = $1', [id]);
      await c.query("UPDATE app.decisions SET status = 'active', updated_at = now() WHERE id = $1", [id]);
    });
    return this.get(m, id);
  }

  /**
   * The unsigned inputs of a finalized decision as they are now, their digest,
   * and whether it still equals the recordsDigest in the signed record (i.e.
   * nothing was changed after the decision was recorded).
   */
  async records(m: AuthedMember, id: string) {
    await this.#visible(m, id);
    const r = (await this.#db.query('SELECT record, records_digest FROM app.decision_records WHERE decision_id = $1', [id])).rows[0];
    if (!r) throw new IdentityError('This decision has no record yet.', 404);
    const records = await this.#collectRecords(id);
    const digest = artifactDigest(records);
    return { recordsDigest: r.records_digest as string, currentDigest: digest, unchanged: digest === r.records_digest, records, record: r.record };
  }

  /** Positions, objections and proposal versions: the unsigned inputs a decision record vouches for. */
  async #collectRecords(id: string) {
    const iso = (t: Date | null) => (t ? new Date(t).toISOString() : null);
    const [participants, objections, versions] = await Promise.all([
      this.#db.query(`SELECT m.did, p.role, p.position, p.position_at FROM app.decision_participants p JOIN app.members m USING (identity_uuid)
                        WHERE p.decision_id = $1 ORDER BY m.did`, [id]),
      this.#db.query(`SELECT o.id, m.did, o.text, o.status, o.resolution, o.created_at, o.resolved_at FROM app.decision_objections o
                        JOIN app.members m ON m.identity_uuid = o.raised_by WHERE o.decision_id = $1 ORDER BY o.created_at, o.id`, [id]),
      this.#db.query('SELECT version, text, note, edited_at FROM app.decision_proposal_versions WHERE decision_id = $1 ORDER BY version', [id]),
    ]);
    return {
      positions: participants.rows.map((p) => ({ did: p.did as string, role: p.role as string, position: p.position as string | null, at: iso(p.position_at) })),
      objections: objections.rows.map((o) => ({
        id: o.id as string, by: o.did as string, text: o.text as string, status: o.status as string, resolution: o.resolution as string | null,
        at: iso(o.created_at), closedAt: iso(o.resolved_at),
      })),
      proposalVersions: versions.rows.map((v) => ({ version: v.version as number, text: v.text as string, note: v.note as string, at: iso(v.edited_at) })),
    };
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #finalizeBlockers(d: Record<string, any>, steps: Array<Record<string, any>>): Promise<string[]> {
    const out: string[] = [];
    const last = steps[steps.length - 1];
    if (last?.status !== 'in_progress') out.push('Move through the steps to the last one first.');
    const open = await this.#unresolvedObjections(d.id);
    if (open) out.push(`${open} objection${open === 1 ? ' is' : 's are'} still unresolved.`);
    if (d.decision_type === 'consensus') {
      const ps = (await this.#db.query('SELECT position FROM app.decision_participants WHERE decision_id = $1', [d.id])).rows;
      if (ps.some((p) => p.position === 'block')) out.push('Someone is blocking.');
      const missing = ps.filter((p) => p.position !== 'agree' && p.position !== 'stand_aside' && p.position !== 'block').length;
      if (missing) out.push(`${missing} participant${missing === 1 ? ' has' : 's have'} not stated a position.`);
    }
    return out;
  }

  /**
   * Someone left the organization. Decisions still running no longer wait for them; a position they
   * stated is kept. One that nobody is left to run goes to an admin of its group, or of the organization.
   */
  async memberLeft(identityUuid: string) {
    const rows = (await this.#db.query(
      `SELECT d.* FROM app.decisions d WHERE d.status IN ('draft', 'active', 'paused', 'finalizing')
         AND (d.proposed_by = $1 OR d.facilitator = $1 OR EXISTS (SELECT 1 FROM app.decision_participants x WHERE x.decision_id = d.id AND x.identity_uuid = $1))`, [identityUuid],
    )).rows;
    for (const d of rows) {
      // A record waiting for their signature is taken back, for someone else to finalize.
      const rec = d.status !== 'finalizing' ? null : (await this.#db.query(
        `SELECT r.ceremony_id FROM app.decision_records r JOIN app.ceremony_signers s ON s.ceremony_id = r.ceremony_id WHERE r.decision_id = $1 AND s.identity_uuid = $2 AND s.signed_at IS NULL`, [d.id, identityUuid])).rows[0];
      if (rec) await this.#sig.revoke(rec.ceremony_id, 'the person who was to sign it left');
      let next: string | null = null;
      if (d.proposed_by === identityUuid || d.facilitator === identityUuid) {
        const others = [d.proposed_by, d.facilitator].filter((u) => u && u !== identityUuid);
        next = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE identity_uuid = ANY($1) AND kind = 'human' LIMIT 1", [others])).rows[0]?.identity_uuid
          ?? (await this.#db.query(d.circle_id
            ? "SELECT m.identity_uuid FROM app.circle_members cm JOIN app.members m USING (identity_uuid) WHERE cm.circle_id = $1 AND cm.is_admin AND m.kind = 'human' AND m.identity_uuid <> $2 ORDER BY cm.joined_at LIMIT 1"
            : "SELECT identity_uuid FROM app.members WHERE is_org_admin AND $1 IS NULL AND kind = 'human' AND identity_uuid <> $2 ORDER BY joined_at LIMIT 1", [d.circle_id, identityUuid])).rows[0]?.identity_uuid ?? null;
      }
      await this.#tx(async (c) => {
        if (rec) {
          await c.query('DELETE FROM app.decision_records WHERE decision_id = $1', [d.id]);
          await c.query("UPDATE app.decisions SET status = 'active', updated_at = now() WHERE id = $1", [d.id]);
        }
        await c.query('DELETE FROM app.decision_participants WHERE decision_id = $1 AND identity_uuid = $2 AND position IS NULL', [d.id, identityUuid]);
        await c.query("UPDATE app.decision_objections SET status = 'withdrawn', resolved_at = now(), resolved_by = $2 WHERE decision_id = $1 AND raised_by = $2 AND status IN ('raised', 'resolving')", [d.id, identityUuid]);
        // A block stops everyone until it is talked through, which can no longer happen.
        await c.query("DELETE FROM app.decision_participants WHERE decision_id = $1 AND identity_uuid = $2 AND position = 'block'", [d.id, identityUuid]);
        if (next && next !== (d.facilitator ?? d.proposed_by)) {
          await c.query('UPDATE app.decisions SET facilitator = $2, updated_at = now() WHERE id = $1', [d.id, next]);
          await c.query(`INSERT INTO app.decision_participants (decision_id, identity_uuid, role) VALUES ($1, $2, 'facilitator')
            ON CONFLICT (decision_id, identity_uuid) DO UPDATE SET role = 'facilitator'`, [d.id, next]);
        }
      });
      if (next) await this.#notify([next], { kind: 'decision.step', title: `You now run “${d.title}”`, body: 'Whoever ran it left the organization.', link: `decision/${d.id}` });
    }
  }

  async #participantUuids(id: string): Promise<string[]> {
    return (await this.#db.query('SELECT identity_uuid FROM app.decision_participants WHERE decision_id = $1', [id])).rows.map((r) => r.identity_uuid as string);
  }

  async #unresolvedObjections(id: string): Promise<number> {
    return (await this.#db.query("SELECT count(*)::int AS n FROM app.decision_objections WHERE decision_id = $1 AND status IN ('raised', 'resolving')", [id])).rows[0].n;
  }

  /** The step where positions are stated, once the process has reached it (they stay open until finalizing). */
  async #positionsStep(id: string) {
    return (await this.#db.query(
      "SELECT * FROM app.decision_steps WHERE decision_id = $1 AND positions IS NOT NULL AND status IN ('in_progress', 'complete') ORDER BY position DESC LIMIT 1", [id],
    )).rows[0] ?? null;
  }

  async #currentStep(id: string) {
    return (await this.#db.query("SELECT * FROM app.decision_steps WHERE decision_id = $1 AND status = 'in_progress' LIMIT 1", [id])).rows[0] ?? null;
  }

  async #row(id: string) {
    const r = await this.#db.query('SELECT * FROM app.decisions WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such decision.', 404);
    return r.rows[0];
  }

  /** The decision, if the member may open it: through its group, or by taking part in it. */
  async #visible(m: AuthedMember, id: string) {
    const d = await this.#row(id);
    if (!d.circle_id || this.#isRunner(m, d) || await canAccessCircle(this.#db, m, d.circle_id)) return d;
    const named = await this.#db.query('SELECT 1 FROM app.decision_participants WHERE decision_id = $1 AND identity_uuid = $2', [id, m.identityUuid]);
    if (!named.rowCount) throw new IdentityError('You are not a member of this group.', 403);
    return d;
  }

  #isRunner(m: AuthedMember, d: Record<string, any>) {
    return !m.agent && (d.proposed_by === m.identityUuid || d.facilitator === m.identityUuid);
  }

  async #byAgent(d: Record<string, any>): Promise<boolean> {
    return (await this.#db.query("SELECT 1 FROM app.members WHERE identity_uuid = $1 AND kind = 'ai_agent'", [d.proposed_by])).rowCount > 0;
  }

  /** Whoever made the proposal cannot speak for it: an AI agent, or someone who has left. */
  async #proposerAway(d: Record<string, any>): Promise<boolean> {
    return (await this.#db.query("SELECT 1 FROM app.members WHERE identity_uuid = $1 AND kind <> 'human'", [d.proposed_by])).rowCount > 0;
  }

  /** The proposer, or for the proposal of an AI agent or of someone who has left, the member who took it on. */
  async #speaksForProposal(m: AuthedMember, d: Record<string, any>): Promise<boolean> {
    if (m.agent) return false;
    return d.proposed_by === m.identityUuid || (d.facilitator === m.identityUuid && await this.#proposerAway(d));
  }

  async #runner(m: AuthedMember, id: string) {
    const d = await this.#visible(m, id);
    if (!this.#isRunner(m, d)) throw new IdentityError('Only the proposer or facilitator can do that.', 403);
    return d;
  }

  #requireActive(d: Record<string, any>) {
    if (d.status !== 'active') {
      throw new IdentityError(d.status === 'paused' ? 'This decision is paused.' : d.status === 'draft' ? 'This decision has not started yet.' : 'This decision is no longer running.', 409);
    }
  }

  async #participant(m: AuthedMember, id: string) {
    if (m.agent) {
      const d = await this.#row(id);
      if (!m.actingAs || m.actingAs.circleId !== (d.circle_id ?? null)) throw new IdentityError('This decision is outside your role.', 403);
      return;
    }
    const r = await this.#db.query('SELECT 1 FROM app.decision_participants WHERE decision_id = $1 AND identity_uuid = $2', [id, m.identityUuid]);
    if (!r.rowCount) throw new IdentityError('Only participants take part in this decision.', 403);
  }

  async #uuidsFor(dids: unknown[]): Promise<string[]> {
    if (dids.some((d) => typeof d !== 'string')) throw new IdentityError('participants must be a list of member DIDs');
    const r = await this.#db.query('SELECT did, identity_uuid, kind FROM app.members WHERE did = ANY($1)', [dids]);
    if (r.rowCount !== new Set(dids).size) throw new IdentityError('Everyone taking part must be a member of this organization.', 404);
    if (r.rows.some((x) => x.kind !== 'human')) throw new IdentityError('AI agents do not take part in decisions.', 409);
    return r.rows.map((x) => x.identity_uuid);
  }

  async #tx(fn: (c: DbClient) => Promise<void>) {
    const c = await this.#db.connect();
    try {
      await c.query('BEGIN');
      await fn(c);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
}

