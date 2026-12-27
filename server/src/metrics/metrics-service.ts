/**
 * Governance metrics for the organization or one group: how decisions,
 * votes, tensions and meetings are going, per month, quarter or year.
 *
 * Closed periods are computed once and kept as snapshots, so the history
 * stays as it was; the current period is always computed live. Periods use
 * UTC boundaries. Private tensions are never counted. A group's metrics are for
 * its members; the organization's are totals over every group, naming none.
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import { byPerson, isPerson } from '../agents/agent-standing.js';
import type { AuthedMember } from '../identity/member-service.js';
import { requireCircleAccess } from '../circles/circle-access.js';

export type MetricsPeriod = 'month' | 'quarter' | 'year';
const PERIODS = new Set<MetricsPeriod>(['month', 'quarter', 'year']);
const HISTORY = 6;

export interface PeriodMetrics {
  decisionsStarted: number;
  decisionsCompleted: number;
  /** Average hours from start to decided, for decisions completed in the period. */
  avgDecisionHours: number | null;
  objectionsRaised: number;
  objectionsResolved: number;
  votesHeld: number;
  /** Share of voters who voted, over votes closed in the period (0–1). */
  voteTurnout: number | null;
  tensionsRaised: number;
  tensionsResolved: number;
  meetingsHeld: number;
  /** Share of invited people present, over meetings held (0–1). */
  meetingAttendance: number | null;
  agreementsRatified: number;
  /** People who took part in anything above (positions, comments, objections, votes, meetings). */
  activePeople: number;
}

export class MetricsService {
  readonly #db: Db;

  constructor(deps: { db: Db }) {
    this.#db = deps.db;
  }

  async dashboard(m: AuthedMember, opts: { circleId?: string | null; period?: unknown }) {
    const period = (opts.period ?? 'month') as MetricsPeriod;
    if (!PERIODS.has(period)) throw new IdentityError('period must be month, quarter or year');
    const circleId = opts.circleId || null;
    let circle: { id: string; name: string } | null = null;
    if (circleId) {
      await requireCircleAccess(this.#db, m, circleId);
      circle = (await this.#db.query('SELECT id, name FROM app.circles WHERE id = $1', [circleId])).rows[0];
    }
    const scope = circleId ?? 'org';
    const starts = [periodStart(new Date(), period)];
    for (let i = 1; i < HISTORY; i++) starts.push(shift(starts[0], period, -i));

    const periods = [];
    for (const [i, start] of starts.entries()) {
      const end = shift(start, period, 1);
      let data: PeriodMetrics;
      if (i === 0) {
        data = await this.compute(circleId, start, end);
      } else {
        const snap = (await this.#db.query(
          'SELECT data FROM app.metric_snapshots WHERE scope = $1 AND period = $2 AND period_start = $3', [scope, period, isoDate(start)],
        )).rows[0];
        if (snap) {
          data = snap.data;
        } else {
          data = await this.compute(circleId, start, end);
          await this.#db.query(
            'INSERT INTO app.metric_snapshots (scope, period, period_start, data) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
            [scope, period, isoDate(start), JSON.stringify(data)],
          );
        }
      }
      periods.push({ start: isoDate(start), end: isoDate(end), current: i === 0, metrics: data });
    }
    return { scope: circle ? { circleId: circle.id, name: circle.name } : null, period, periods, now: await this.#now(circleId) };
  }

  /** Metrics for [start, end) in one group, or the whole organization. */
  async compute(circleId: string | null, start: Date, end: Date): Promise<PeriodMetrics> {
    // $1 = start, $2 = end, $3 = circle (NULL: everything in the organization)
    const inScope = (alias: string) => `($3::text IS NULL OR ${alias}.circle_id = $3)`;
    const q = async (sql: string) => (await this.#db.query(sql, [start, end, circleId])).rows[0];
    const [d, o, v, t, mt, a, people] = await Promise.all([
      q(`SELECT count(CASE WHEN d.started_at >= $1 AND d.started_at < $2 THEN 1 END)::int AS started,
                count(CASE WHEN d.status = 'completed' AND d.completed_at >= $1 AND d.completed_at < $2 THEN 1 END)::int AS completed,
                avg(CASE WHEN d.status = 'completed' AND d.completed_at >= $1 AND d.completed_at < $2 AND d.started_at IS NOT NULL
                         THEN extract(epoch FROM d.completed_at - d.started_at) / 3600 END) AS hours
           FROM app.decisions d WHERE ${inScope('d')}`),
      q(`SELECT count(CASE WHEN o.created_at >= $1 AND o.created_at < $2 THEN 1 END)::int AS raised,
                count(CASE WHEN o.status = 'resolved' AND o.resolved_at >= $1 AND o.resolved_at < $2 THEN 1 END)::int AS resolved
           FROM app.decision_objections o JOIN app.decisions d ON d.id = o.decision_id WHERE ${inScope('d')}`),
      q(`SELECT count(CASE WHEN v.created_at >= $1 AND v.created_at < $2 AND v.status <> 'cancelled' THEN 1 END)::int AS held,
                avg(CASE WHEN v.status <> 'cancelled' AND v.status <> 'open' AND v.closed_at >= $1 AND v.closed_at < $2
                         THEN (SELECT count(*) FROM app.vote_responses r WHERE r.vote_id = v.id)::float
                              / nullif((SELECT count(*) FROM app.vote_voters x WHERE x.vote_id = v.id), 0) END) AS turnout
           FROM app.votes v WHERE ${inScope('v')}`),
      q(`SELECT count(CASE WHEN t.created_at >= $1 AND t.created_at < $2 THEN 1 END)::int AS raised,
                count(CASE WHEN t.status = 'resolved' AND t.resolved_at >= $1 AND t.resolved_at < $2 THEN 1 END)::int AS resolved
           FROM app.tensions t WHERE t.visibility = 'group' AND ${inScope('t')}`),
      q(`SELECT count(*)::int AS held,
                avg(cardinality(s.attendance)::float / nullif((SELECT count(*) FROM app.meeting_participants p WHERE p.meeting_id = s.meeting_id), 0)) AS attendance
           FROM app.meeting_sessions s JOIN app.meetings m ON m.id = s.meeting_id
          WHERE s.status = 'completed' AND s.ended_at >= $1 AND s.ended_at < $2 AND ${inScope('m')}`),
      q(`SELECT count(*)::int AS ratified FROM app.agreement_versions av JOIN app.agreements a ON a.id = av.agreement_id
          WHERE av.ratified_at >= $1 AND av.ratified_at < $2 AND ${inScope('a')}`),
      q(`SELECT count(DISTINCT who)::int AS n FROM (
            SELECT p.identity_uuid AS who FROM app.decision_participants p JOIN app.decisions d ON d.id = p.decision_id
             WHERE p.position_at >= $1 AND p.position_at < $2 AND ${inScope('d')}
            UNION SELECT c.author FROM app.decision_comments c JOIN app.decisions d ON d.id = c.decision_id
             WHERE c.created_at >= $1 AND c.created_at < $2 AND ${inScope('d')}
            UNION SELECT o.raised_by FROM app.decision_objections o JOIN app.decisions d ON d.id = o.decision_id
             WHERE o.created_at >= $1 AND o.created_at < $2 AND ${inScope('d')}
            UNION SELECT r.identity_uuid FROM app.vote_responses r JOIN app.votes v ON v.id = r.vote_id
             WHERE r.submitted_at >= $1 AND r.submitted_at < $2 AND ${inScope('v')}
            UNION SELECT je.value FROM app.meeting_sessions s JOIN app.meetings m ON m.id = s.meeting_id, json_each(s.attendance) je
             WHERE s.status = 'completed' AND s.ended_at >= $1 AND s.ended_at < $2 AND ${inScope('m')}
          ) x WHERE ${byPerson('x.who')}`),
    ]);
    return {
      decisionsStarted: d.started, decisionsCompleted: d.completed, avgDecisionHours: round(d.hours, 1),
      objectionsRaised: o.raised, objectionsResolved: o.resolved,
      votesHeld: v.held, voteTurnout: round(v.turnout, 2),
      tensionsRaised: t.raised, tensionsResolved: t.resolved,
      meetingsHeld: mt.held, meetingAttendance: round(mt.attendance, 2),
      agreementsRatified: a.ratified, activePeople: people.n,
    };
  }

  /** How things stand right now (not per period). */
  async #now(circleId: string | null) {
    const q = async (sql: string) => (await this.#db.query(sql, [circleId])).rows[0];
    const inScope = (alias: string) => `($1::text IS NULL OR ${alias}.circle_id = $1)`;
    const [members, roles, tensions, decisions, agreements] = await Promise.all([
      circleId
        ? q(`SELECT count(*)::int AS n FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`)
        : q("SELECT count(*)::int AS n FROM app.members WHERE $1::text IS NULL AND kind = 'human'"),
      q(`SELECT count(*)::int AS defined,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM app.role_assignments ra WHERE ra.role_id = r.id AND ra.status = 'accepted'))::int AS filled
           FROM app.roles r WHERE r.archived_at IS NULL AND ${inScope('r')}`),
      q(`SELECT count(*)::int AS n FROM app.tensions t WHERE t.visibility = 'group' AND t.status IN ('open', 'processing') AND ${inScope('t')}`),
      q(`SELECT count(*)::int AS n FROM app.decisions d WHERE d.status IN ('active', 'paused', 'finalizing') AND ${inScope('d')}`),
      q(`SELECT count(*)::int AS n FROM app.agreements a WHERE a.retired_at IS NULL
            AND EXISTS (SELECT 1 FROM app.agreement_versions av WHERE av.agreement_id = a.id AND av.status = 'active') AND ${inScope('a')}`),
    ]);
    return {
      members: members.n, rolesDefined: roles.defined, rolesFilled: roles.filled,
      openTensions: tensions.n, decisionsInProgress: decisions.n, agreementsInForce: agreements.n,
    };
  }
}

function periodStart(d: Date, p: MetricsPeriod): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return p === 'year' ? new Date(Date.UTC(y, 0, 1)) : p === 'quarter' ? new Date(Date.UTC(y, m - (m % 3), 1)) : new Date(Date.UTC(y, m, 1));
}

function shift(d: Date, p: MetricsPeriod, n: number): Date {
  const months = p === 'year' ? 12 : p === 'quarter' ? 3 : 1;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n * months, 1));
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function round(v: unknown, digits: number): number | null {
  if (v === null || v === undefined) return null;
  const f = 10 ** digits;
  return Math.round(Number(v) * f) / f;
}
