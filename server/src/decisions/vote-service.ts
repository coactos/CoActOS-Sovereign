/**
 * Quick votes (ported from CoActOS): yes/no, single choice, multiple choice,
 * or ranked (instant runoff). Voters are a snapshot of the group (or the whole
 * organization) when the vote opens. People can change their vote until it
 * closes; it closes when everyone has voted, at its deadline, or when its
 * creator closes it. Results are shown once it is closed. A group's vote is
 * seen by the group's members, organization admins and its voters. A vote in a
 * private conversation is that conversation's business: its participants may
 * start one, and only its voters see it, not even organization admins.
 */
import { randomBytes } from 'node:crypto';
import {
  countVotes, isVoteType, validateVoteResponse, type VoteOption, type VoteType,
} from '@coactos/client-core/decisions';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { canAccessCircle, openCircleSql, requireCircleAccess } from '../circles/circle-access.js';
import { isPerson } from '../agents/agent-standing.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

/** SQL: vote `v` was started in a conversation that belongs to no group. */
const PRIVATE_SQL = '(v.conversation_id IS NOT NULL AND v.circle_id IS NULL)';

const newId = () => randomBytes(9).toString('base64url');

export class VoteService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #notify: NotificationService['notify'];

  constructor(deps: { db: Db; governance: GovernanceService; notifications?: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
  }

  async create(m: AuthedMember, body: {
    circleId?: unknown; conversationId?: unknown; title?: unknown; description?: unknown; voteType?: unknown; options?: unknown;
    allowAbstain?: unknown; anonymous?: unknown; deadline?: unknown;
  }) {
    // A vote started in a conversation: its members vote; it belongs to the conversation's group, if any.
    const conversationId = typeof body.conversationId === 'string' && body.conversationId ? body.conversationId : null;
    let conversationMembers: Array<{ identity_uuid: string }> | null = null;
    let circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    if (conversationId) {
      const conv = (await this.#db.query('SELECT circle_id FROM app.conversations WHERE id = $1', [conversationId])).rows[0];
      conversationMembers = (await this.#db.query(
        'SELECT identity_uuid FROM app.conversation_members WHERE conversation_id = $1 AND left_epoch IS NULL', [conversationId],
      )).rows;
      if (!conv || !conversationMembers.some((x) => x.identity_uuid === m.identityUuid)) throw new IdentityError('You are not in this conversation.', 403);
      circleId = conv.circle_id;
    }
    if (circleId && !(await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1 AND archived_at IS NULL', [circleId])).rowCount) {
      throw new IdentityError('No such group.', 404);
    }
    // Being in a private conversation is enough; the rules are about groups and the organization.
    if (!conversationId || circleId) await this.#gov.require(m, 'vote.start', circleId);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 200) throw new IdentityError('title must be 1–200 characters.');
    if (!isVoteType(body.voteType)) throw new IdentityError('voteType must be yes_no, multiple_choice, multi_select or ranked_choice');
    let options: VoteOption[] = [];
    if (body.voteType !== 'yes_no') {
      if (!Array.isArray(body.options) || body.options.length < 2 || body.options.length > 20) throw new IdentityError('Give 2–20 options.');
      options = body.options.map((o, i) => {
        const label = typeof o === 'string' ? o.trim() : '';
        if (!label || label.length > 200) throw new IdentityError('Each option needs a label of up to 200 characters.');
        return { id: `o${i + 1}`, label };
      });
    }
    let deadline: Date | null = null;
    if (body.deadline !== undefined && body.deadline !== null && body.deadline !== '') {
      deadline = new Date(String(body.deadline));
      if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= Date.now()) throw new IdentityError('deadline must be a future date and time.');
    }
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 4000) : '';
    const voters = conversationMembers ?? (circleId
      ? (await this.#db.query(`SELECT cm.identity_uuid FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [circleId])).rows
      : (await this.#db.query("SELECT identity_uuid FROM app.members WHERE kind = 'human'")).rows);
    const id = newId();
    const c = await this.#db.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO app.votes (id, circle_id, title, description, vote_type, options, allow_abstain, anonymous, deadline, created_by, conversation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, circleId, title, description, body.voteType, JSON.stringify(options), body.allowAbstain !== false, body.anonymous === true, deadline, m.identityUuid, conversationId],
      );
      for (const v of voters) await c.query('INSERT INTO app.vote_voters (vote_id, identity_uuid) VALUES ($1, $2)', [id, v.identity_uuid]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    await this.#notify(voters.map((v) => v.identity_uuid as string), { kind: 'vote.opened', title: `Vote: ${title}`, link: `vote/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  async list(m: AuthedMember, opts: { circleId?: string | null } = {}) {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    await this.#closeDue();
    const params: unknown[] = [m.identityUuid, m.isOrgAdmin];
    let where = `WHERE ((NOT ${PRIVATE_SQL} AND ${openCircleSql('v.circle_id', '$1', '$2')}) OR v.created_by = $1
      OR EXISTS (SELECT 1 FROM app.vote_voters x WHERE x.vote_id = v.id AND x.identity_uuid = $1))`;
    if (opts.circleId === null) where += ' AND v.circle_id IS NULL';
    else if (opts.circleId) { params.push(opts.circleId); where += ' AND v.circle_id = $3'; }
    const r = await this.#db.query(
      `SELECT v.id, v.title, v.vote_type, v.status, v.circle_id, c.name AS circle_name, v.deadline, v.created_at, v.closed_at,
              (SELECT count(*)::int FROM app.vote_voters x WHERE x.vote_id = v.id) AS voters,
              (SELECT count(*)::int FROM app.vote_responses x WHERE x.vote_id = v.id) AS responses,
              EXISTS (SELECT 1 FROM app.vote_voters x WHERE x.vote_id = v.id AND x.identity_uuid = $1) AS you_can_vote,
              EXISTS (SELECT 1 FROM app.vote_responses x WHERE x.vote_id = v.id AND x.identity_uuid = $1) AS you_voted
         FROM app.votes v LEFT JOIN app.circles c ON c.id = v.circle_id ${where}
        ORDER BY (v.status = 'open') DESC, v.created_at DESC LIMIT 200`, params,
    );
    return {
      votes: r.rows.map((v) => ({
        id: v.id, title: v.title, voteType: v.vote_type as VoteType, status: v.status, circleId: v.circle_id, circleName: v.circle_name,
        deadline: v.deadline, createdAt: v.created_at, closedAt: v.closed_at, voters: v.voters, responses: v.responses,
        youCanVote: v.you_can_vote, youVoted: v.you_voted,
      })),
    };
  }

  async get(m: AuthedMember, id: string) {
    await this.#closeDue(id);
    const v = await this.#visible(m, id);
    const [voters, responses, creator] = await Promise.all([
      this.#db.query(`SELECT m.did, m.display_name, m.identity_uuid FROM app.vote_voters x JOIN app.members m USING (identity_uuid)
                       WHERE x.vote_id = $1 ORDER BY lower(m.display_name)`, [id]),
      this.#db.query('SELECT identity_uuid, response, submitted_at FROM app.vote_responses WHERE vote_id = $1', [id]),
      this.#db.query('SELECT did, display_name FROM app.members WHERE identity_uuid = $1', [v.created_by]),
    ]);
    const closed = v.status !== 'open';
    const decision = (await this.#db.query("SELECT id, title FROM app.decisions WHERE vote_id = $1 AND status <> 'cancelled' LIMIT 1", [id])).rows[0];
    const mine = responses.rows.find((r) => r.identity_uuid === m.identityUuid);
    return {
      vote: {
        id: v.id, circleId: v.circle_id, title: v.title, description: v.description, voteType: v.vote_type as VoteType,
        options: v.options as VoteOption[], allowAbstain: v.allow_abstain, anonymous: v.anonymous, deadline: v.deadline,
        status: v.status, createdBy: { did: creator.rows[0].did, displayName: creator.rows[0].display_name },
        createdAt: v.created_at, closedAt: v.closed_at,
      },
      /** The decision made from it, and whether one can be. */
      decision: decision ? { id: decision.id as string, title: decision.title as string } : null,
      canBecomeDecision: closed && v.status !== 'cancelled' && !decision && !(v.conversation_id && !v.circle_id)
        && (v.created_by === m.identityUuid || voters.rows.some((x) => x.identity_uuid === m.identityUuid)),
      voters: voters.rows.map((x) => ({
        did: x.did, displayName: x.display_name, voted: responses.rows.some((r) => r.identity_uuid === x.identity_uuid),
      })),
      results: closed ? v.results : null,
      /** Who voted what: only once closed, and never for anonymous votes. */
      ballots: closed && !v.anonymous
        ? responses.rows.map((r) => ({ displayName: voters.rows.find((x) => x.identity_uuid === r.identity_uuid)?.display_name ?? '?', response: r.response }))
        : null,
      you: {
        canVote: v.status === 'open' && voters.rows.some((x) => x.identity_uuid === m.identityUuid),
        response: mine?.response ?? null,
        isCreator: v.created_by === m.identityUuid,
      },
    };
  }

  async respond(m: AuthedMember, id: string, body: { response?: unknown }) {
    await this.#closeDue(id);
    const v = await this.#visible(m, id);
    if (v.status !== 'open') throw new IdentityError('This vote is closed.', 409);
    const eligible = await this.#db.query('SELECT 1 FROM app.vote_voters WHERE vote_id = $1 AND identity_uuid = $2', [id, m.identityUuid]);
    if (!eligible.rowCount) throw new IdentityError('You are not one of the voters in this vote.', 403);
    const problem = validateVoteResponse(v.vote_type, v.options, body.response, v.allow_abstain);
    if (problem) throw new IdentityError(problem);
    await this.#db.query(
      `INSERT INTO app.vote_responses (vote_id, identity_uuid, response) VALUES ($1, $2, $3)
       ON CONFLICT (vote_id, identity_uuid) DO UPDATE SET response = EXCLUDED.response, submitted_at = now()`,
      [id, m.identityUuid, JSON.stringify(body.response)],
    );
    await this.#closeIfComplete(id);
    return this.get(m, id);
  }

  async close(m: AuthedMember, id: string, cancel = false) {
    const v = await this.#visible(m, id);
    // Once whoever opened it has left the organization, any of its voters can.
    const orphaned = v.created_by !== m.identityUuid && (await this.#db.query(
      `SELECT 1 FROM app.vote_voters x WHERE x.vote_id = $1 AND x.identity_uuid = $2 AND EXISTS (SELECT 1 FROM app.members p WHERE p.identity_uuid = $3 AND p.kind = 'former')`, [id, m.identityUuid, v.created_by])).rowCount;
    if (v.created_by !== m.identityUuid && !orphaned) throw new IdentityError('Only the person who opened the vote can close it.', 403);
    if (v.status !== 'open') throw new IdentityError('This vote is already closed.', 409);
    if (cancel) await this.#db.query("UPDATE app.votes SET status = 'cancelled', closed_at = now() WHERE id = $1", [id]);
    else await this.#finish(id);
    return this.get(m, id);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /** Someone left the organization: open votes no longer wait for them. What they already voted counts. */
  async memberLeft(identityUuid: string) {
    const open = (await this.#db.query(
      `SELECT x.vote_id FROM app.vote_voters x JOIN app.votes v ON v.id = x.vote_id WHERE x.identity_uuid = $1 AND v.status = 'open'
         AND NOT EXISTS (SELECT 1 FROM app.vote_responses r WHERE r.vote_id = x.vote_id AND r.identity_uuid = $1)`, [identityUuid],
    )).rows;
    for (const { vote_id } of open) {
      await this.#db.query('DELETE FROM app.vote_voters WHERE vote_id = $1 AND identity_uuid = $2', [vote_id, identityUuid]);
      if ((await this.#db.query('SELECT 1 FROM app.vote_voters WHERE vote_id = $1 LIMIT 1', [vote_id])).rowCount) await this.#closeIfComplete(vote_id);
      else await this.#db.query("UPDATE app.votes SET status = 'cancelled', closed_at = now() WHERE id = $1", [vote_id]);
    }
  }

  async #finish(id: string) {
    const v = await this.#row(id);
    const responses = (await this.#db.query('SELECT response FROM app.vote_responses WHERE vote_id = $1', [id])).rows.map((r) => r.response);
    const results = countVotes(v.vote_type, v.options, responses);
    const status = v.vote_type === 'yes_no' ? (results.winner === 'yes' ? 'passed' : 'failed') : 'completed';
    const closed = await this.#db.query("UPDATE app.votes SET status = $2, results = $3, closed_at = now() WHERE id = $1 AND status = 'open'", [id, status, JSON.stringify(results)]);
    if (closed.rowCount) {
      const voters = (await this.#db.query('SELECT identity_uuid FROM app.vote_voters WHERE vote_id = $1', [id])).rows.map((r) => r.identity_uuid as string);
      await this.#notify(voters, { kind: 'vote.closed', title: `Result of “${v.title}”`, link: `vote/${id}` });
    }
  }

  async #closeIfComplete(id: string) {
    const r = (await this.#db.query(
      `SELECT (SELECT count(*) FROM app.vote_voters WHERE vote_id = $1) = (SELECT count(*) FROM app.vote_responses WHERE vote_id = $1) AS done`, [id],
    )).rows[0];
    if (r.done) await this.#finish(id);
  }

  /** Close votes whose deadline has passed (checked whenever votes are read). */
  async #closeDue(id?: string) {
    const due = (await this.#db.query(
      `SELECT id FROM app.votes WHERE status = 'open' AND deadline IS NOT NULL AND deadline <= now() ${id ? 'AND id = $1' : ''}`, id ? [id] : [],
    )).rows;
    for (const d of due) await this.#finish(d.id);
  }

  /** The vote, if the member may open it: through its group, or as one of its voters (or whoever opened it). */
  async #visible(m: AuthedMember, id: string) {
    const v = await this.#row(id);
    const isPrivate = v.conversation_id && !v.circle_id;
    if (v.created_by === m.identityUuid || (!isPrivate && (!v.circle_id || await canAccessCircle(this.#db, m, v.circle_id)))) return v;
    const named = await this.#db.query('SELECT 1 FROM app.vote_voters WHERE vote_id = $1 AND identity_uuid = $2', [id, m.identityUuid]);
    if (named.rowCount) return v;
    throw isPrivate ? new IdentityError('No such vote.', 404) : new IdentityError('You are not a member of this group.', 403);
  }

  async #row(id: string) {
    const r = await this.#db.query('SELECT * FROM app.votes WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such vote.', 404);
    return r.rows[0];
  }
}
