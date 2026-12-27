/**
 * Meetings (plan §7a): governance and other meetings of the organization, a
 * group, or named people; one-off or recurring.
 *
 * - A meeting is the series; each occurrence becomes a session when opened,
 *   holding its agenda, notes, attendance, action items and minutes. Moving or
 *   cancelling one occurrence is recorded on its session.
 * - Agenda items can be proposed by anyone who can see the meeting; a
 *   governance meeting's agenda can be filled from the group's open tensions;
 *   "Decide now" opens a live decision from an item.
 * - Closing a session writes its minutes; the facilitator may sign them
 *   (Verified Signature Credential, attest-outcome), like a decision record.
 * - Participants are notified of invitations, changes, cancellations and
 *   minutes, and reminded before each occurrence (in-process scheduler).
 * - Who may schedule follows the governance rules (meeting.schedule); the
 *   organizer, facilitator and group/org admins run a meeting.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  AGENDA_KINDS, expandOccurrences, isAgendaKind, isMeetingKind, isTimeZone, validateRecurrence,
  type Occurrence, type Recurrence, type Rsvp,
} from '@coactos/client-core/meetings';
import type { Db, DbClient } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { requireCircleAccess } from '../circles/circle-access.js';
import { visibleTensionSql } from '../decisions/tension-visibility.js';
import { isPerson } from '../agents/agent-standing.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import type { DecisionService } from '../decisions/decision-service.js';
import { signingCommunity, type SignatureService } from '../signatures/signature-service.js';

const newId = () => randomBytes(9).toString('base64url');
const DAY = 86_400_000;
const RSVPS = new Set(['yes', 'maybe', 'no']);

type MeetingRow = Record<string, any>;

export class MeetingService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #notify: NotificationService['notify'];
  readonly #decisions: DecisionService;
  readonly #sig: SignatureService;
  readonly #publicUrl: string;

  constructor(deps: { db: Db; governance: GovernanceService; notifications: NotificationService; decisions: DecisionService; signatures: SignatureService; publicUrl: string }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#notify = deps.notifications.notify.bind(deps.notifications);
    this.#decisions = deps.decisions;
    this.#sig = deps.signatures;
    this.#publicUrl = deps.publicUrl;
  }

  // ── scheduling ──────────────────────────────────────────────────────────

  async create(m: AuthedMember, body: Record<string, unknown>) {
    const circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    if (circleId && !(await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1 AND archived_at IS NULL', [circleId])).rowCount) {
      throw new IdentityError('No such group.', 404);
    }
    await this.#gov.require(m, 'meeting.schedule', circleId);
    // A group's meeting invites the group; otherwise the whole organization, or named people.
    const audience = body.audience === 'people' ? 'people' : circleId ? 'group' : 'org';
    const f = this.#fields(body, true);
    const id = newId();
    const tensionId = typeof body.tensionId === 'string' && body.tensionId ? body.tensionId : null;
    const decisionId = typeof body.decisionId === 'string' && body.decisionId ? body.decisionId : null;
    const invitees = await this.#audienceMembers(audience, circleId, body.people, m.identityUuid);
    const facilitator = typeof body.facilitator === 'string' && body.facilitator ? (await this.#uuids([body.facilitator]))[0] : null;
    await this.#tx(async (c) => {
      await c.query(
        `INSERT INTO app.meetings (id, circle_id, audience, tension_id, decision_id, kind, title, description, starts_at, duration_minutes, timezone,
                                   recurrence, location, video_link, facilitator, reminder_minutes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [id, circleId, audience, tensionId, decisionId, f.kind, f.title, f.description, f.startsAt, f.durationMinutes, f.timezone,
          f.recurrence ? JSON.stringify(f.recurrence) : null, f.location, f.videoLink, facilitator, f.reminderMinutes, m.identityUuid],
      );
      for (const u of new Set([...invitees, m.identityUuid, ...(facilitator ? [facilitator] : [])])) {
        await c.query('INSERT INTO app.meeting_participants (meeting_id, identity_uuid, rsvp) VALUES ($1, $2, $3)', [id, u, u === m.identityUuid ? 'yes' : 'invited']);
      }
    });
    await this.#notify(invitees, {
      kind: 'meeting.invited', title: `${m.displayName} invited you to “${f.title}”`, body: this.#when(f.startsAt, f.timezone, f.recurrence),
      link: `meeting/${id}`, actor: m.identityUuid,
    });
    return this.get(m, id);
  }

  async update(m: AuthedMember, id: string, body: Record<string, unknown>) {
    const mt = await this.#runner(m, id);
    const f = this.#fields({ ...this.#asBody(mt), ...body }, false);
    const facilitator = body.facilitator === undefined ? mt.facilitator
      : typeof body.facilitator === 'string' && body.facilitator ? (await this.#uuids([body.facilitator]))[0] : null;
    await this.#db.query(
      `UPDATE app.meetings SET kind = $2, title = $3, description = $4, starts_at = $5, duration_minutes = $6, timezone = $7, recurrence = $8,
              location = $9, video_link = $10, facilitator = $11, reminder_minutes = $12, updated_at = now() WHERE id = $1`,
      [id, f.kind, f.title, f.description, f.startsAt, f.durationMinutes, f.timezone, f.recurrence ? JSON.stringify(f.recurrence) : null,
        f.location, f.videoLink, facilitator, f.reminderMinutes],
    );
    if (facilitator) await this.#db.query('INSERT INTO app.meeting_participants (meeting_id, identity_uuid) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, facilitator]);
    await this.#notify(await this.#participants(id), {
      kind: 'meeting.changed', title: `“${f.title}” was changed`, body: this.#when(f.startsAt, f.timezone, f.recurrence), link: `meeting/${id}`, actor: m.identityUuid,
    });
    return this.get(m, id);
  }

  /** Cancel the whole meeting (every future occurrence). */
  async cancel(m: AuthedMember, id: string) {
    const mt = await this.#runner(m, id);
    await this.#db.query("UPDATE app.meetings SET status = 'cancelled', updated_at = now() WHERE id = $1", [id]);
    await this.#notify(await this.#participants(id), { kind: 'meeting.cancelled', title: `“${mt.title}” was cancelled`, link: `meeting/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  async rsvp(m: AuthedMember, id: string, body: { rsvp?: unknown; occurrenceStart?: unknown }) {
    const mt = await this.#visible(m, id);
    if (!RSVPS.has(String(body.rsvp))) throw new IdentityError('rsvp must be yes, maybe or no');
    const answer = body.rsvp as Rsvp;
    if (typeof body.occurrenceStart === 'string') {
      const s = await this.#session(m, mt, body.occurrenceStart);
      await this.#db.query(
        'INSERT INTO app.meeting_session_rsvps (session_id, identity_uuid, rsvp) VALUES ($1, $2, $3) ON CONFLICT (session_id, identity_uuid) DO UPDATE SET rsvp = EXCLUDED.rsvp',
        [s.id, m.identityUuid, answer],
      );
    } else {
      await this.#db.query(
        `INSERT INTO app.meeting_participants (meeting_id, identity_uuid, rsvp, responded_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (meeting_id, identity_uuid) DO UPDATE SET rsvp = EXCLUDED.rsvp, responded_at = now()`, [id, m.identityUuid, answer],
      );
    }
    const words = { yes: 'is going to', maybe: 'might come to', no: 'can’t come to' }[answer as 'yes' | 'maybe' | 'no'];
    await this.#notify([mt.created_by], { kind: 'meeting.rsvp', title: `${m.displayName} ${words} “${mt.title}”`, link: `meeting/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  async setParticipants(m: AuthedMember, id: string, body: { add?: unknown; remove?: unknown }) {
    const mt = await this.#runner(m, id);
    const add = Array.isArray(body.add) ? await this.#uuids(body.add) : [];
    const remove = Array.isArray(body.remove) ? await this.#uuids(body.remove) : [];
    for (const u of add) await this.#db.query('INSERT INTO app.meeting_participants (meeting_id, identity_uuid) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, u]);
    for (const u of remove) if (u !== mt.created_by) await this.#db.query('DELETE FROM app.meeting_participants WHERE meeting_id = $1 AND identity_uuid = $2', [id, u]);
    await this.#notify(add, { kind: 'meeting.invited', title: `${m.displayName} invited you to “${mt.title}”`, body: this.#when(mt.starts_at, mt.timezone, mt.recurrence), link: `meeting/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  // ── reading ─────────────────────────────────────────────────────────────

  /** Upcoming (or past) occurrences of the meetings this member can see. */
  async occurrences(m: AuthedMember, opts: { circleId?: string | null; from?: Date; to?: Date } = {}) {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    const from = opts.from ?? new Date(Date.now() - DAY);
    const to = opts.to ?? new Date(Date.now() + 60 * DAY);
    const rows = (await this.#db.query(
      `SELECT mt.*, c.name AS circle_name, p.rsvp AS my_rsvp FROM app.meetings mt
         LEFT JOIN app.circles c ON c.id = mt.circle_id
         LEFT JOIN app.meeting_participants p ON p.meeting_id = mt.id AND p.identity_uuid = $1
        WHERE mt.status = 'scheduled' AND ${this.#visibleSql('mt', '$1')} ${opts.circleId ? 'AND mt.circle_id = $2' : opts.circleId === null ? 'AND mt.circle_id IS NULL' : ''}`,
      opts.circleId ? [m.identityUuid, opts.circleId] : [m.identityUuid],
    )).rows;
    const out = [];
    for (const mt of rows) {
      for (const o of await this.#occurrencesOf(mt, from, to)) {
        out.push({
          meetingId: mt.id as string, title: mt.title as string, kind: mt.kind, circleId: mt.circle_id as string | null, circleName: mt.circle_name as string | null,
          occurrenceStart: o.occurrenceStart, startsAt: o.startsAt, endsAt: o.endsAt, cancelled: o.cancelled,
          sessionId: o.sessionId, sessionStatus: o.sessionStatus, myRsvp: (o.myRsvp ?? mt.my_rsvp ?? null) as Rsvp | null,
          location: mt.location as string, videoLink: mt.video_link as string,
        });
      }
    }
    out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    return { occurrences: out };
  }

  async get(m: AuthedMember, id: string) {
    const mt = await this.#visible(m, id);
    const participants = (await this.#db.query(
      `SELECT p.rsvp, m.did, m.display_name, m.identity_uuid FROM app.meeting_participants p JOIN app.members m USING (identity_uuid)
        WHERE p.meeting_id = $1 ORDER BY lower(m.display_name)`, [id],
    )).rows;
    const names = await this.#names([mt.created_by, mt.facilitator].filter(Boolean));
    const circle = mt.circle_id ? (await this.#db.query('SELECT name FROM app.circles WHERE id = $1', [mt.circle_id])).rows[0] : null;
    const upcoming = mt.status === 'scheduled' ? (await this.#occurrencesOf(mt, new Date(Date.now() - DAY), new Date(Date.now() + 120 * DAY), m.identityUuid)).slice(0, 12) : [];
    const past = (await this.#db.query(
      "SELECT id, occurrence_start, status, ended_at FROM app.meeting_sessions WHERE meeting_id = $1 AND status = 'completed' ORDER BY occurrence_start DESC LIMIT 20", [id],
    )).rows;
    return {
      meeting: {
        id: mt.id as string, kind: mt.kind, title: mt.title as string, description: mt.description as string, audience: mt.audience,
        circleId: mt.circle_id as string | null, circleName: circle?.name ?? null, tensionId: mt.tension_id, decisionId: mt.decision_id,
        startsAt: mt.starts_at as Date, durationMinutes: mt.duration_minutes as number | null, timezone: mt.timezone as string,
        recurrence: mt.recurrence as Recurrence | null, location: mt.location as string, videoLink: mt.video_link as string,
        reminderMinutes: mt.reminder_minutes as number, status: mt.status as 'scheduled' | 'cancelled',
        organizer: names.get(mt.created_by)!, facilitator: mt.facilitator ? names.get(mt.facilitator) ?? null : null,
      },
      participants: participants.map((p) => ({ did: p.did as string, displayName: p.display_name as string, rsvp: p.rsvp as Rsvp })),
      upcoming,
      past: past.map((s) => ({ sessionId: s.id as string, occurrenceStart: s.occurrence_start as Date, endedAt: s.ended_at as Date })),
      you: { canRun: await this.#canRun(m, mt), rsvp: (participants.find((p) => p.identity_uuid === m.identityUuid)?.rsvp ?? null) as Rsvp | null },
    };
  }

  // ── sessions (one occurrence) ───────────────────────────────────────────

  /** Open (create if needed) the session for one occurrence. */
  async openSession(m: AuthedMember, id: string, body: { occurrenceStart?: unknown }) {
    const mt = await this.#visible(m, id);
    if (typeof body.occurrenceStart !== 'string') throw new IdentityError('occurrenceStart is required');
    const s = await this.#session(m, mt, body.occurrenceStart);
    return this.session(m, s.id);
  }

  async session(m: AuthedMember, sessionId: string) {
    const s = await this.#sessionRow(sessionId);
    const mt = await this.#visible(m, s.meeting_id);
    const [agenda, rsvps, participants] = await Promise.all([
      this.#db.query(
        `SELECT a.*, p.display_name AS proposed_by_name, d.title AS decision_title, d.status AS decision_status, t.title AS tension_title
           FROM app.meeting_agenda_items a JOIN app.members p ON p.identity_uuid = a.proposed_by
           LEFT JOIN app.decisions d ON d.id = a.decision_id LEFT JOIN app.tensions t ON t.id = a.tension_id
          WHERE a.session_id = $1 ORDER BY a.position`, [sessionId]),
      this.#db.query('SELECT identity_uuid, rsvp FROM app.meeting_session_rsvps WHERE session_id = $1', [sessionId]),
      this.#db.query(`SELECT p.identity_uuid, p.rsvp, m.did, m.display_name FROM app.meeting_participants p JOIN app.members m USING (identity_uuid)
                        WHERE p.meeting_id = $1 ORDER BY lower(m.display_name)`, [s.meeting_id]),
    ]);
    const occ = this.#occurrenceTimes(mt, s);
    return {
      session: {
        id: s.id as string, meetingId: mt.id as string, title: mt.title as string, kind: mt.kind, circleId: mt.circle_id as string | null,
        occurrenceStart: s.occurrence_start as Date, startsAt: occ.startsAt, endsAt: occ.endsAt, status: s.status as 'scheduled' | 'in_progress' | 'completed' | 'cancelled',
        notes: s.notes as string, actionItems: s.action_items as Array<{ text: string; owner: string | null; done: boolean }>,
        startedAt: s.started_at as Date | null, endedAt: s.ended_at as Date | null, minutes: s.minutes as Record<string, any> | null,
        location: mt.location as string, videoLink: mt.video_link as string,
      },
      agenda: agenda.rows.map((a) => ({
        id: a.id as string, position: a.position as number, kind: a.kind, title: a.title as string, description: a.description as string,
        minutes: a.minutes as number | null, status: a.status as 'pending' | 'in_progress' | 'done' | 'deferred', outcome: a.outcome as string,
        proposedBy: a.proposed_by_name as string, tension: a.tension_id ? { id: a.tension_id as string, title: a.tension_title as string } : null,
        decision: a.decision_id ? { id: a.decision_id as string, title: a.decision_title as string, status: a.decision_status as string } : null,
      })),
      people: participants.rows.map((p) => ({
        did: p.did as string, displayName: p.display_name as string,
        rsvp: (rsvps.rows.find((r) => r.identity_uuid === p.identity_uuid)?.rsvp ?? p.rsvp) as Rsvp,
        attended: (s.attendance as string[]).includes(p.identity_uuid),
      })),
      ceremony: s.ceremony_id ? await this.#sig.view(s.ceremony_id) : null,
      you: { canRun: await this.#canRun(m, mt) },
    };
  }

  /** Move or cancel just this occurrence. */
  async changeSession(m: AuthedMember, sessionId: string, body: { startsAt?: unknown; endsAt?: unknown; cancel?: unknown }) {
    const s = await this.#sessionRow(sessionId);
    const mt = await this.#runner(m, s.meeting_id);
    if (body.cancel === true) {
      await this.#db.query("UPDATE app.meeting_sessions SET status = 'cancelled' WHERE id = $1", [sessionId]);
      await this.#notify(await this.#participants(mt.id), {
        kind: 'meeting.cancelled', title: `“${mt.title}” on ${this.#date(s.occurrence_start, mt.timezone)} is cancelled`, link: `meeting/${mt.id}`, actor: m.identityUuid,
      });
    } else {
      const startsAt = instant(body.startsAt, 'startsAt');
      const endsAt = body.endsAt ? instant(body.endsAt, 'endsAt') : mt.duration_minutes ? new Date(startsAt.getTime() + mt.duration_minutes * 60_000) : null;
      await this.#db.query("UPDATE app.meeting_sessions SET starts_at = $2, ends_at = $3, status = 'scheduled' WHERE id = $1", [sessionId, startsAt, endsAt]);
      await this.#db.query('DELETE FROM app.meeting_reminders WHERE meeting_id = $1 AND occurrence_start = $2', [mt.id, s.occurrence_start]);
      await this.#notify(await this.#participants(mt.id), {
        kind: 'meeting.changed', title: `“${mt.title}” on ${this.#date(s.occurrence_start, mt.timezone)} moved`, body: `Now ${this.#date(startsAt, mt.timezone, true)}`,
        link: `meeting/${mt.id}`, actor: m.identityUuid,
      });
    }
    return this.session(m, sessionId);
  }

  async addAgendaItem(m: AuthedMember, sessionId: string, body: { kind?: unknown; title?: unknown; description?: unknown; minutes?: unknown; tensionId?: unknown }, opts: { groupTension?: boolean } = {}) {
    const s = await this.#sessionRow(sessionId);
    await this.#visible(m, s.meeting_id);
    if (s.status === 'completed' || s.status === 'cancelled') throw new IdentityError('This meeting is over.', 409);
    const kind = body.kind === undefined ? 'other' : body.kind;
    if (!isAgendaKind(kind)) throw new IdentityError(`kind must be one of ${Object.keys(AGENDA_KINDS).join(', ')}`);
    let tensionId: string | null = null;
    let title = typeof body.title === 'string' ? body.title.trim() : '';
    if (typeof body.tensionId === 'string' && body.tensionId) {
      const t = (opts.groupTension
        ? await this.#db.query('SELECT id, title FROM app.tensions WHERE id = $1', [body.tensionId])
        : await this.#db.query(`SELECT t.id, t.title FROM app.tensions t WHERE t.id = $2 AND ${visibleTensionSql('t', '$1')}`, [m.identityUuid, body.tensionId])
      ).rows[0];
      if (!t) throw new IdentityError('No such tension.', 404);
      tensionId = t.id;
      title ||= t.title;
    }
    if (!title || title.length > 200) throw new IdentityError('title must be 1–200 characters.');
    const minutes = body.minutes === undefined || body.minutes === null ? null : Number(body.minutes);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 600)) throw new IdentityError('minutes must be 1–600');
    const pos = (await this.#db.query('SELECT coalesce(max(position), -1) + 1 AS p FROM app.meeting_agenda_items WHERE session_id = $1', [sessionId])).rows[0].p;
    await this.#db.query(
      'INSERT INTO app.meeting_agenda_items (id, session_id, position, kind, title, description, minutes, tension_id, proposed_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [newId(), sessionId, pos, kind, title, typeof body.description === 'string' ? body.description.trim().slice(0, 4000) : '', minutes, tensionId, m.identityUuid],
    );
    return this.session(m, sessionId);
  }

  /** Add the group's open tensions that are not on the agenda yet. */
  async agendaFromTensions(m: AuthedMember, sessionId: string) {
    const s = await this.#sessionRow(sessionId);
    const mt = await this.#runner(m, s.meeting_id);
    if (mt.circle_id) await requireCircleAccess(this.#db, m, mt.circle_id);
    const open = (await this.#db.query(
      `SELECT t.id, t.title, t.description FROM app.tensions t
        WHERE t.status = 'open' AND t.visibility = 'group' AND t.circle_id IS NOT DISTINCT FROM $1
          AND NOT EXISTS (SELECT 1 FROM app.meeting_agenda_items a WHERE a.session_id = $2 AND a.tension_id = t.id)
        ORDER BY t.created_at`, [mt.circle_id, sessionId],
    )).rows;
    for (const t of open) await this.addAgendaItem(m, sessionId, { kind: 'tension', tensionId: t.id, description: t.description }, { groupTension: true });
    return this.session(m, sessionId);
  }

  async updateAgendaItem(m: AuthedMember, itemId: string, body: { status?: unknown; outcome?: unknown; title?: unknown; description?: unknown; minutes?: unknown; move?: unknown }) {
    const a = (await this.#db.query('SELECT * FROM app.meeting_agenda_items WHERE id = $1', [itemId])).rows[0];
    if (!a) throw new IdentityError('No such agenda item.', 404);
    const s = await this.#sessionRow(a.session_id);
    await this.#runner(m, s.meeting_id);
    if (body.move === 'up' || body.move === 'down') {
      const other = (await this.#db.query(
        `SELECT id, position FROM app.meeting_agenda_items WHERE session_id = $1 AND position ${body.move === 'up' ? '<' : '>'} $2
          ORDER BY position ${body.move === 'up' ? 'DESC' : 'ASC'} LIMIT 1`, [a.session_id, a.position],
      )).rows[0];
      if (other) {
        await this.#db.query('UPDATE app.meeting_agenda_items SET position = $2 WHERE id = $1', [itemId, other.position]);
        await this.#db.query('UPDATE app.meeting_agenda_items SET position = $2 WHERE id = $1', [other.id, a.position]);
      }
    }
    const status = body.status === undefined ? a.status : String(body.status);
    if (!['pending', 'in_progress', 'done', 'deferred'].includes(status)) throw new IdentityError('status must be pending, in_progress, done or deferred');
    await this.#db.query('UPDATE app.meeting_agenda_items SET status = $2, outcome = $3, title = $4, description = $5 WHERE id = $1', [
      itemId, status,
      body.outcome === undefined ? a.outcome : String(body.outcome).slice(0, 4000),
      body.title === undefined ? a.title : String(body.title).trim().slice(0, 200) || a.title,
      body.description === undefined ? a.description : String(body.description).slice(0, 4000),
    ]);
    return this.session(m, a.session_id);
  }

  /** "Decide now": open a live decision from an agenda item, with the meeting's participants taking part. */
  async decideNow(m: AuthedMember, itemId: string, body: { decisionType?: unknown; title?: unknown; proposal?: unknown }) {
    const a = (await this.#db.query('SELECT * FROM app.meeting_agenda_items WHERE id = $1', [itemId])).rows[0];
    if (!a) throw new IdentityError('No such agenda item.', 404);
    if (a.decision_id) throw new IdentityError('This item already has a decision.', 409);
    const s = await this.#sessionRow(a.session_id);
    const mt = await this.#visible(m, s.meeting_id);
    const people = (await this.#db.query(
      'SELECT m.did FROM app.meeting_participants p JOIN app.members m USING (identity_uuid) WHERE p.meeting_id = $1 AND p.identity_uuid <> $2', [mt.id, m.identityUuid],
    )).rows.map((r) => r.did as string);
    const d = await this.#decisions.create(m, {
      circleId: mt.circle_id, title: body.title ?? a.title, proposal: body.proposal ?? (a.description || a.title),
      decisionType: body.decisionType ?? 'consent', mode: 'realtime', participants: people, facilitator: undefined,
      tensionId: a.tension_id ?? undefined,
    }, { tensionShared: true });
    await this.#decisions.start(m, d.decision.id);
    await this.#db.query("UPDATE app.meeting_agenda_items SET decision_id = $2, status = 'in_progress' WHERE id = $1", [itemId, d.decision.id]);
    return { decisionId: d.decision.id, ...(await this.session(m, a.session_id)) };
  }

  async saveNotes(m: AuthedMember, sessionId: string, body: { notes?: unknown; actionItems?: unknown; attendance?: unknown }) {
    const s = await this.#sessionRow(sessionId);
    await this.#runner(m, s.meeting_id);
    if (s.status === 'completed') throw new IdentityError('These minutes are closed.', 409);
    const notes = body.notes === undefined ? s.notes : String(body.notes).slice(0, 50_000);
    let actionItems = s.action_items;
    if (body.actionItems !== undefined) {
      if (!Array.isArray(body.actionItems) || body.actionItems.length > 100) throw new IdentityError('actionItems must be a list');
      actionItems = (body.actionItems as Array<Record<string, unknown>>).map((x) => ({
        text: String(x.text ?? '').trim().slice(0, 500), owner: typeof x.owner === 'string' ? x.owner : null, done: x.done === true,
      })).filter((x) => x.text);
    }
    const attendance = body.attendance === undefined ? s.attendance : await this.#uuids(Array.isArray(body.attendance) ? body.attendance : []);
    await this.#db.query('UPDATE app.meeting_sessions SET notes = $2, action_items = $3, attendance = $4 WHERE id = $1', [sessionId, notes, JSON.stringify(actionItems), attendance]);
    return this.session(m, sessionId);
  }

  async start(m: AuthedMember, sessionId: string) {
    const s = await this.#sessionRow(sessionId);
    await this.#runner(m, s.meeting_id);
    if (s.status !== 'scheduled') throw new IdentityError('This meeting has already started or is over.', 409);
    await this.#db.query("UPDATE app.meeting_sessions SET status = 'in_progress', started_at = now() WHERE id = $1", [sessionId]);
    return this.session(m, sessionId);
  }

  /** Close the meeting: write the minutes and tell the participants. */
  async end(m: AuthedMember, sessionId: string) {
    const s = await this.#sessionRow(sessionId);
    const mt = await this.#runner(m, s.meeting_id);
    if (s.status === 'completed' || s.status === 'cancelled') throw new IdentityError('This meeting is already over.', 409);
    await this.#db.query("UPDATE app.meeting_sessions SET status = 'completed', ended_at = now(), started_at = coalesce(started_at, now()) WHERE id = $1", [sessionId]);
    const view = await this.session(m, sessionId);
    const org = (await this.#db.query('SELECT org_name, vtn_did FROM app.instance WHERE id = 1')).rows[0];
    const circle = mt.circle_id ? (await this.#db.query('SELECT id, name, vtc_did FROM app.circles WHERE id = $1', [mt.circle_id])).rows[0] : null;
    const facilitator = mt.facilitator ?? mt.created_by;
    const names = await this.#names([facilitator]);
    const minutes = {
      type: 'meeting-minutes',
      organization: { name: org.org_name, did: org.vtn_did },
      group: circle ? { id: circle.id, name: circle.name, did: circle.vtc_did } : null,
      meeting: { id: mt.id, title: mt.title, kind: mt.kind },
      occurrence: new Date(s.occurrence_start).toISOString(),
      startedAt: new Date(view.session.startedAt ?? Date.now()).toISOString(),
      endedAt: new Date(view.session.endedAt ?? Date.now()).toISOString(),
      facilitator: names.get(facilitator),
      attendance: view.people.filter((p) => p.attended).map((p) => ({ did: p.did, name: p.displayName })),
      agenda: view.agenda.map((a) => ({
        kind: a.kind, title: a.title, status: a.status, outcome: a.outcome,
        tension: a.tension?.id ?? null, decision: a.decision ? { id: a.decision.id, title: a.decision.title, status: a.decision.status } : null,
      })),
      notes: view.session.notes,
      actionItems: view.session.actionItems,
    };
    await this.#db.query('UPDATE app.meeting_sessions SET minutes = $2 WHERE id = $1', [sessionId, JSON.stringify(minutes)]);
    await this.#notify(await this.#participants(mt.id), {
      kind: 'meeting.minutes', title: `Minutes of “${mt.title}” (${this.#date(s.occurrence_start, mt.timezone)})`, link: `meeting-session/${sessionId}`, actor: m.identityUuid,
    });
    return this.session(m, sessionId);
  }

  /** Ask the facilitator (or organizer) to sign the minutes on their phone. */
  async signMinutes(m: AuthedMember, sessionId: string) {
    const s = await this.#sessionRow(sessionId);
    const mt = await this.#runner(m, s.meeting_id);
    if (s.status !== 'completed' || !s.minutes) throw new IdentityError('Close the meeting first; then the minutes can be signed.', 409);
    if (s.ceremony_id) return { ceremonyId: s.ceremony_id as string };
    const here = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE identity_uuid = ANY($1) AND kind = 'human'", [[mt.facilitator, mt.created_by].filter(Boolean)])).rows.map((r) => r.identity_uuid as string);
    // If neither the facilitator nor the organizer is still a member, whoever asks signs.
    const signer = [mt.facilitator, mt.created_by].find((u) => u && here.includes(u)) ?? m.identityUuid;
    const org = (await this.#db.query('SELECT vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0];
    let ceremonyId = '';
    await this.#tx(async (c) => {
      ceremonyId = await this.#sig.create(c, {
        artifactType: 'meeting-minutes', artifactId: `urn:coactos:${org.vtn_identity_uuid}:meeting-minutes:${sessionId}`, artifact: s.minutes,
        subjectId: sessionId, createdBy: m.identityUuid,
        signers: [{ identityUuid: signer, intent: 'attest-outcome', communityDid: await signingCommunity(this.#db, signer, mt.circle_id) }],
      });
      await c.query('UPDATE app.meeting_sessions SET ceremony_id = $2 WHERE id = $1', [sessionId, ceremonyId]);
    });
    if (signer !== m.identityUuid) {
      await this.#notify([signer], { kind: 'meeting.minutes', title: `Sign the minutes of “${mt.title}”`, link: `meeting-session/${sessionId}`, actor: m.identityUuid });
    }
    return { ceremonyId };
  }

  /** Someone left the organization: they are invited no more, and minutes waiting for their signature can go to someone else. */
  async memberLeft(identityUuid: string) {
    await this.#db.query("DELETE FROM app.meeting_participants WHERE identity_uuid = $1 AND meeting_id IN (SELECT id FROM app.meetings WHERE status = 'scheduled')", [identityUuid]);
    const waiting = (await this.#db.query(
      `SELECT s.id, s.ceremony_id FROM app.meeting_sessions s JOIN app.signature_ceremonies c ON c.id = s.ceremony_id AND c.status = 'open'
         JOIN app.ceremony_signers x ON x.ceremony_id = c.id AND x.identity_uuid = $1 AND x.signed_at IS NULL`, [identityUuid],
    )).rows;
    for (const s of waiting) {
      await this.#sig.revoke(s.ceremony_id, 'the person who was to sign left');
      await this.#db.query('UPDATE app.meeting_sessions SET ceremony_id = NULL WHERE id = $1', [s.id]);
    }
  }

  // ── reminders ───────────────────────────────────────────────────────────

  /** Send due reminders (run every minute; `now` for tests). */
  async tick(now = new Date()) {
    const rows = (await this.#db.query("SELECT * FROM app.meetings WHERE status = 'scheduled' AND reminder_minutes > 0")).rows;
    let sent = 0;
    for (const mt of rows) {
      const occ = await this.#occurrencesOf(mt, now, new Date(now.getTime() + mt.reminder_minutes * 60_000 + 1));
      for (const o of occ) {
        if (o.cancelled) continue;
        const ins = await this.#db.query('INSERT INTO app.meeting_reminders (meeting_id, occurrence_start) VALUES ($1, $2) ON CONFLICT DO NOTHING', [mt.id, o.occurrenceStart]);
        if (!ins.rowCount) continue;
        const going = (await this.#db.query(
          `SELECT p.identity_uuid FROM app.meeting_participants p
            WHERE p.meeting_id = $1 AND coalesce((SELECT r.rsvp FROM app.meeting_sessions s JOIN app.meeting_session_rsvps r ON r.session_id = s.id
                                                   WHERE s.meeting_id = p.meeting_id AND s.occurrence_start = $2 AND r.identity_uuid = p.identity_uuid), p.rsvp) <> 'no'`,
          [mt.id, o.occurrenceStart],
        )).rows.map((r) => r.identity_uuid as string);
        await this.#notify(going, {
          kind: 'meeting.reminder', title: `“${mt.title}” starts ${this.#date(o.startsAt, mt.timezone, true)}`,
          body: [mt.location, mt.video_link].filter(Boolean).join(' · '), link: `meeting/${mt.id}`,
        });
        sent++;
      }
    }
    return sent;
  }

  // ── calendar subscription (iCalendar) ───────────────────────────────────

  /** This member's private feed URL (created on first use; `rotate` issues a new one). */
  async feed(m: AuthedMember, rotate = false) {
    const existing = (await this.#db.query('SELECT 1 FROM app.calendar_feeds WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    if (existing && !rotate) return { exists: true, url: null as string | null, note: 'Rotate to get the address again (the old one stops working).' };
    const token = randomBytes(24).toString('base64url');
    await this.#db.query(
      `INSERT INTO app.calendar_feeds (identity_uuid, token_hash) VALUES ($1, $2)
       ON CONFLICT (identity_uuid) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now()`, [m.identityUuid, sha256(token)],
    );
    return { exists: true, url: `${this.#publicUrl}/calendar/${token}.ics`, note: '' };
  }

  async removeFeed(m: AuthedMember) {
    await this.#db.query('DELETE FROM app.calendar_feeds WHERE identity_uuid = $1', [m.identityUuid]);
    return { exists: false };
  }

  /** The iCalendar text for a feed token (null if unknown). */
  async ics(token: string): Promise<string | null> {
    const f = (await this.#db.query('SELECT identity_uuid FROM app.calendar_feeds WHERE token_hash = $1', [sha256(token)])).rows[0];
    if (!f) return null;
    const who = (await this.#db.query('SELECT identity_uuid, did, display_name, is_org_admin FROM app.members WHERE identity_uuid = $1', [f.identity_uuid])).rows[0];
    const member = { identityUuid: who.identity_uuid, did: who.did, displayName: who.display_name, isOrgAdmin: who.is_org_admin } as AuthedMember;
    const { occurrences } = await this.occurrences(member, { from: new Date(Date.now() - 60 * DAY), to: new Date(Date.now() + 365 * DAY) });
    const org = (await this.#db.query('SELECT org_name, domain FROM app.instance WHERE id = 1')).rows[0];
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CoActOS-Sovereign//Meetings//EN', `X-WR-CALNAME:${esc(org.org_name)}`, 'CALSCALE:GREGORIAN'];
    const stamp = ics(new Date());
    for (const o of occurrences) {
      const details = await this.#db.query('SELECT description FROM app.meetings WHERE id = $1', [o.meetingId]);
      lines.push('BEGIN:VEVENT',
        `UID:${o.meetingId}-${o.occurrenceStart.getTime()}@${org.domain}`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${ics(o.startsAt)}`,
        ...(o.endsAt ? [`DTEND:${ics(o.endsAt)}`] : []),
        `SUMMARY:${esc(o.circleName ? `${o.title} (${o.circleName})` : o.title)}`,
        ...(o.location ? [`LOCATION:${esc(o.location)}`] : []),
        `DESCRIPTION:${esc([details.rows[0]?.description, o.videoLink].filter(Boolean).join('\n'))}`,
        ...(o.cancelled ? ['STATUS:CANCELLED'] : ['STATUS:CONFIRMED']),
        'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /** Occurrences with per-occurrence changes applied (moved / cancelled / session). */
  async #occurrencesOf(mt: MeetingRow, from: Date, to: Date, forMember?: string) {
    const base: Occurrence[] = expandOccurrences(
      { startsAt: new Date(mt.starts_at), durationMinutes: mt.duration_minutes, timezone: mt.timezone, recurrence: mt.recurrence },
      new Date(from.getTime() - 30 * DAY), new Date(to.getTime() + 30 * DAY), 2000,
    );
    const sessions = (await this.#db.query('SELECT * FROM app.meeting_sessions WHERE meeting_id = $1', [mt.id])).rows;
    const myRsvps = forMember ? (await this.#db.query(
      'SELECT r.session_id, r.rsvp FROM app.meeting_session_rsvps r JOIN app.meeting_sessions s ON s.id = r.session_id WHERE s.meeting_id = $1 AND r.identity_uuid = $2',
      [mt.id, forMember],
    )).rows : [];
    return base.map((o) => {
      const s = sessions.find((x) => new Date(x.occurrence_start).getTime() === o.occurrenceStart.getTime());
      return {
        occurrenceStart: o.occurrenceStart,
        startsAt: s?.starts_at ? new Date(s.starts_at) : o.startsAt,
        endsAt: s?.starts_at ? (s.ends_at ? new Date(s.ends_at) : null) : o.endsAt,
        cancelled: s?.status === 'cancelled',
        sessionId: (s?.id ?? null) as string | null,
        sessionStatus: (s?.status ?? null) as string | null,
        myRsvp: (myRsvps.find((r) => r.session_id === s?.id)?.rsvp ?? null) as Rsvp | null,
      };
    }).filter((o) => o.startsAt >= from && o.startsAt < to);
  }

  #occurrenceTimes(mt: MeetingRow, s: MeetingRow) {
    const startsAt = new Date(s.starts_at ?? s.occurrence_start);
    const endsAt = s.starts_at ? (s.ends_at ? new Date(s.ends_at) : null) : mt.duration_minutes ? new Date(startsAt.getTime() + mt.duration_minutes * 60_000) : null;
    return { startsAt, endsAt };
  }

  /** Get or create the session of an occurrence (which must belong to the series). */
  async #session(_m: AuthedMember, mt: MeetingRow, occurrenceStartIso: string) {
    const at = new Date(occurrenceStartIso);
    if (Number.isNaN(at.getTime())) throw new IdentityError('occurrenceStart is not a date');
    const real = expandOccurrences(
      { startsAt: new Date(mt.starts_at), durationMinutes: mt.duration_minutes, timezone: mt.timezone, recurrence: mt.recurrence },
      new Date(at.getTime() - 1), new Date(at.getTime() + 1),
    );
    if (!real.length) throw new IdentityError('That is not an occurrence of this meeting.', 404);
    await this.#db.query('INSERT INTO app.meeting_sessions (id, meeting_id, occurrence_start) VALUES ($1, $2, $3) ON CONFLICT (meeting_id, occurrence_start) DO NOTHING',
      [newId(), mt.id, at]);
    return (await this.#db.query('SELECT * FROM app.meeting_sessions WHERE meeting_id = $1 AND occurrence_start = $2', [mt.id, at])).rows[0];
  }

  async #sessionRow(id: string) {
    const r = await this.#db.query('SELECT * FROM app.meeting_sessions WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such meeting session.', 404);
    return r.rows[0];
  }

  #fields(body: Record<string, unknown>, creating: boolean) {
    const kind = body.kind ?? 'other';
    if (!isMeetingKind(kind)) throw new IdentityError('kind must be governance, tactical, retrospective or other');
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 200) throw new IdentityError('title must be 1–200 characters.');
    const startsAt = instant(body.startsAt, 'startsAt');
    if (creating && startsAt.getTime() < Date.now() - DAY) throw new IdentityError('startsAt is in the past.');
    const durationMinutes = body.durationMinutes === undefined || body.durationMinutes === null ? null : Number(body.durationMinutes);
    if (durationMinutes !== null && (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440)) throw new IdentityError('durationMinutes must be 5–1440');
    const timezone = body.timezone ?? 'UTC';
    if (!isTimeZone(timezone)) throw new IdentityError('timezone must be an IANA time zone, e.g. Europe/Oslo');
    let recurrence: Recurrence | null;
    try {
      recurrence = validateRecurrence(body.recurrence);
    } catch (err) {
      throw new IdentityError((err as Error).message);
    }
    const reminderMinutes = body.reminderMinutes === undefined ? 30 : Number(body.reminderMinutes);
    if (!Number.isInteger(reminderMinutes) || reminderMinutes < 0 || reminderMinutes > 10080) throw new IdentityError('reminderMinutes must be 0–10080');
    const videoLink = typeof body.videoLink === 'string' ? body.videoLink.trim().slice(0, 500) : '';
    if (videoLink && !/^https:\/\//.test(videoLink)) throw new IdentityError('videoLink must be an https link');
    return {
      kind, title, description: typeof body.description === 'string' ? body.description.trim().slice(0, 8000) : '',
      startsAt, durationMinutes, timezone, recurrence, reminderMinutes, videoLink,
      location: typeof body.location === 'string' ? body.location.trim().slice(0, 300) : '',
    };
  }

  #asBody(mt: MeetingRow): Record<string, unknown> {
    return {
      kind: mt.kind, title: mt.title, description: mt.description, startsAt: new Date(mt.starts_at).toISOString(), durationMinutes: mt.duration_minutes,
      timezone: mt.timezone, recurrence: mt.recurrence, location: mt.location, videoLink: mt.video_link, reminderMinutes: mt.reminder_minutes,
    };
  }

  async #audienceMembers(audience: string, circleId: string | null, people: unknown, me: string): Promise<string[]> {
    const rows = audience === 'group'
      ? (await this.#db.query(`SELECT cm.identity_uuid FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [circleId])).rows.map((r) => r.identity_uuid as string)
      : audience === 'org'
        ? (await this.#db.query("SELECT identity_uuid FROM app.members WHERE kind = 'human'")).rows.map((r) => r.identity_uuid as string)
        : await this.#uuids(Array.isArray(people) ? people : []);
    return rows.filter((u) => u !== me);
  }

  /** SQL: meeting alias `a` visible to member param `p`. */
  #visibleSql(a: string, p: string) {
    return `(${a}.audience = 'org'
             OR EXISTS (SELECT 1 FROM app.meeting_participants vp WHERE vp.meeting_id = ${a}.id AND vp.identity_uuid = ${p})
             OR (${a}.audience = 'group' AND EXISTS (SELECT 1 FROM app.circle_members vc WHERE vc.circle_id = ${a}.circle_id AND vc.identity_uuid = ${p}))
             OR EXISTS (SELECT 1 FROM app.members va WHERE va.identity_uuid = ${p} AND va.is_org_admin))`;
  }

  async #visible(m: AuthedMember, id: string): Promise<MeetingRow> {
    const r = await this.#db.query(`SELECT mt.* FROM app.meetings mt WHERE mt.id = $1 AND ${this.#visibleSql('mt', '$2')}`, [id, m.identityUuid]);
    if (!r.rowCount) throw new IdentityError('No such meeting.', 404);
    return r.rows[0];
  }

  async #canRun(m: AuthedMember, mt: MeetingRow) {
    if (m.isOrgAdmin || mt.created_by === m.identityUuid || mt.facilitator === m.identityUuid) return true;
    if (!mt.circle_id) return false;
    return Boolean((await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2 AND is_admin', [mt.circle_id, m.identityUuid])).rowCount);
  }

  async #runner(m: AuthedMember, id: string) {
    const mt = await this.#visible(m, id);
    if (!(await this.#canRun(m, mt))) throw new IdentityError('Only the organizer, the facilitator or an admin can do that.', 403);
    return mt;
  }

  async #participants(id: string): Promise<string[]> {
    return (await this.#db.query('SELECT identity_uuid FROM app.meeting_participants WHERE meeting_id = $1', [id])).rows.map((r) => r.identity_uuid as string);
  }

  async #names(uuids: string[]) {
    const r = await this.#db.query('SELECT identity_uuid, did, display_name FROM app.members WHERE identity_uuid = ANY($1)', [uuids]);
    return new Map(r.rows.map((x) => [x.identity_uuid as string, { did: x.did as string, displayName: x.display_name as string }]));
  }

  async #uuids(dids: unknown[]): Promise<string[]> {
    if (dids.some((d) => typeof d !== 'string')) throw new IdentityError('Expected member DIDs.');
    const r = await this.#db.query("SELECT did, identity_uuid FROM app.members WHERE did = ANY($1) AND kind = 'human'", [dids]);
    if (r.rowCount !== new Set(dids).size) throw new IdentityError('Everyone must be a person in this organization.', 404);
    return r.rows.map((x) => x.identity_uuid as string);
  }

  #when(startsAt: Date, tz: string, recurrence: Recurrence | null) {
    return `${this.#date(startsAt, tz, true)}${recurrence ? ` · repeats ${recurrence.freq}` : ''}`;
  }

  #date(d: Date | string, tz: string, withTime = false) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'medium', ...(withTime ? { timeStyle: 'short' } : {}) }).format(new Date(d))
      + (withTime ? ` (${tz})` : '');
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

function instant(v: unknown, field: string): Date {
  const d = typeof v === 'string' ? new Date(v) : v instanceof Date ? v : null;
  if (!d || Number.isNaN(d.getTime())) throw new IdentityError(`${field} must be a date and time`);
  return d;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const ics = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** RFC 5545 line folding at 75 octets. */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75;
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = ` ${rest.slice(cut)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}
