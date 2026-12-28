/**
 * Recognition of what people did for finished work (see client-core's recognition.ts).
 *
 * Who may speak for work: people, never AI agents, who were in its group when it was finished; for the
 * organization's own work, those who had a part in it, and the organization's admins. Nobody speaks for
 * themselves. For an AI agent its sponsor goes first and someone else has to agree.
 *
 * The person it is about hears of it once someone has agreed, and can hide it.
 */
import { randomBytes } from 'node:crypto';
import {
  ROLE_DAYS, WAITING_DAYS, badgesFrom,
  type FinishedWork, type MemberRecognition, type RecognitionDesk, type RecognizedPerson, type WaitingRecognition, type WorkKind,
} from '@coactos/client-core/recognition';
import { canAccessCircle } from '../circles/circle-access.js';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

const DAY = 86_400_000;
/** Work finished longer ago than this is no longer offered. */
const RECENT_DAYS = 180;
const ago = (days: number) => new Date(Date.now() - days * DAY);

interface Work { kind: WorkKind; id: string; name: string; circleId: string | null; circleName: string | null; finishedAt: Date | null; /** Who did it. */ did: string[] }
interface Who extends RecognizedPerson { uuid: string; sponsor: string | null }

export class RecognitionService {
  readonly #db: Db;
  readonly #notify: NotificationService['notify'];
  constructor(deps: { db: Db; notifications: NotificationService }) {
    this.#db = deps.db;
    this.#notify = deps.notifications.notify.bind(deps.notifications);
  }

  async desk(m: AuthedMember): Promise<RecognitionDesk> {
    const waiting = await this.#waiting(m);
    const yours = (await this.#db.query('SELECT * FROM app.recognitions WHERE nominated_by = $1 AND recognized_at IS NULL AND created_at > $2 ORDER BY created_at DESC', [m.identityUuid, ago(WAITING_DAYS)])).rows;
    return { waiting: await this.#shape(waiting), yours: await this.#shape(yours), finished: await this.#finished(m) };
  }

  /** How many wait for this member. */
  async count(m: AuthedMember): Promise<number> { return (await this.#waiting(m)).length; }

  async recognize(m: AuthedMember, body: Record<string, unknown>): Promise<RecognitionDesk> {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length < 10 || note.length > 500) throw new IdentityError('Say in a sentence or two what they did (10 to 500 characters).');
    const work = await this.#work(body.kind as WorkKind, String(body.workId ?? ''));
    const witnesses = work ? await this.#witnesses(work) : [];
    if (!work || !witnesses.includes(m.identityUuid)) throw new IdentityError('You can recognize people for finished work that you were part of.', 403);
    const uuid = (await this.#db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [String(body.did ?? '')])).rows[0]?.identity_uuid as string | undefined;
    const who = uuid && work.did.includes(uuid) ? (await this.#people([uuid])).get(uuid) : undefined;
    if (!who) throw new IdentityError('They did not take part in this.', 409);
    const no = this.#whyNot(m, who, witnesses);
    if (no) throw new IdentityError(no, 409);
    const skill = typeof body.skill === 'string' ? body.skill.trim() : '';
    if (skill && !(await this.#skills([who.uuid])).get(who.uuid)?.includes(skill)) throw new IdentityError(`${who.displayName} does not show this skill here.`, 409);

    // One that nobody agreed with in time makes room for another.
    await this.#db.query('DELETE FROM app.recognitions WHERE subject = $1 AND work_kind = $2 AND work_id = $3 AND recognized_at IS NULL AND created_at <= $4', [who.uuid, work.kind, work.id, ago(WAITING_DAYS)]);
    const made = await this.#db.query(
      `INSERT INTO app.recognitions (id, subject, work_kind, work_id, work_name, circle_id, note, skill, nominated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING`,
      [randomBytes(9).toString('base64url'), who.uuid, work.kind, work.id, work.name, work.circleId, note, skill, m.identityUuid],
    );
    if (!made.rowCount) throw new IdentityError(`Someone has already recognized ${who.displayName} for this.`, 409);
    await this.#notify(witnesses.filter((u) => u !== who.uuid), {
      kind: 'recognition.asked', title: `${m.displayName} recognizes ${who.displayName} for ${work.name}`, body: 'You were there too. Do you agree?', link: 'recognition', actor: m.identityUuid,
    });
    return this.desk(m);
  }

  /** Agreeing: the first makes it count, each one after that adds to it. */
  async agree(m: AuthedMember, id: string): Promise<void> {
    const r = await this.#row(id);
    if (!(await this.#mayAgree(m, r))) throw new IdentityError('Only someone else who was part of this work can agree.', 403);
    await this.#db.query('INSERT INTO app.recognition_endorsements (recognition_id, identity_uuid) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, m.identityUuid]);
    const first = await this.#db.query('UPDATE app.recognitions SET recognized_at = now() WHERE id = $1 AND recognized_at IS NULL', [id]);
    if (!first.rowCount) return;
    const people = await this.#people([r.subject, r.nominated_by], true);
    const who = people.get(r.subject);
    if (who) await this.#notify([who.sponsor ?? who.uuid], {
      kind: 'recognition.received', title: `${who.agent ? who.displayName : 'You'} ${who.agent ? 'was' : 'were'} recognized for ${r.work_name}`,
      body: `${people.get(r.nominated_by)!.displayName}: ${r.note}`, link: `member/${encodeURIComponent(who.did)}`,
    });
  }

  /** The one who started it can take it back while nobody has agreed; organization admins can remove any. */
  async remove(m: AuthedMember, id: string): Promise<void> {
    const r = await this.#row(id);
    if (!m.isOrgAdmin && (r.nominated_by !== m.identityUuid || r.recognized_at)) throw new IdentityError(r.nominated_by === m.identityUuid ? 'Others have agreed with it, so only an organization admin can remove it now.' : 'Only an organization admin can remove it.', 403);
    await this.#db.query('DELETE FROM app.recognitions WHERE id = $1', [id]);
  }

  async setHidden(m: AuthedMember, id: string, hidden: boolean): Promise<void> {
    const r = await this.#row(id);
    const who = (await this.#people([r.subject])).get(r.subject);
    if (!r.recognized_at || !who || (who.sponsor ?? who.uuid) !== m.identityUuid) throw new IdentityError('No such recognition.', 404);
    await this.#db.query('UPDATE app.recognitions SET hidden_at = $2 WHERE id = $1', [id, hidden ? new Date() : null]);
  }

  /** What a member's card shows of it. */
  async of(m: AuthedMember, did: string): Promise<MemberRecognition> {
    const uuid = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE did = $1 AND kind <> 'former'", [did])).rows[0]?.identity_uuid as string | undefined;
    const who = uuid ? (await this.#people([uuid])).get(uuid) : undefined;
    if (!who) throw new IdentityError('No such member.', 404);
    const yours = (who.sponsor ?? who.uuid) === m.identityUuid;
    const rows = (await this.#db.query(
      `SELECT r.*, c.name AS circle_name FROM app.recognitions r LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE r.subject = $1 AND r.recognized_at IS NOT NULL ${yours ? '' : 'AND r.hidden_at IS NULL'} ORDER BY r.recognized_at DESC`, [who.uuid],
    )).rows;
    const backers = await this.#backers(rows);
    const names = await this.#people([...backers.values()].flat(), true);
    const recognitions = await Promise.all(rows.map(async (r) => {
      const by = backers.get(r.id)!;
      const open = yours || !r.circle_id || await canAccessCircle(this.#db, m, r.circle_id);
      return {
        id: r.id as string, kind: r.work_kind as WorkKind, at: r.recognized_at, people: by.length, hidden: Boolean(r.hidden_at),
        open: open ? {
          name: r.work_name as string, circleName: r.circle_name as string | null, note: r.note as string, skill: r.skill as string,
          by: by.map((u) => names.get(u)!.displayName), canAgree: !by.includes(m.identityUuid) && !r.hidden_at && await this.#mayAgree(m, r),
        } : null,
      };
    }));
    const badges = badgesFrom(rows.filter((r) => !r.hidden_at).map((r) => ({ kind: r.work_kind, skill: r.skill, by: backers.get(r.id)! })));
    return { badges, recognitions, yours };
  }

  /** A finished project is the moment to ask, when there are enough people in it. */
  async projectFinished(circleId: string, by: string): Promise<void> {
    const work = await this.#work('project', circleId);
    const people = work ? await this.#witnesses(work) : [];
    if (people.length < 3) return;
    await this.#notify(people, { kind: 'work.finished', title: `${work!.name} is finished`, body: 'Did someone make a difference? Say so while it is fresh.', link: 'recognition', actor: by });
  }

  /** Someone deleted their identity: what was said about them goes, and what they wrote about others. */
  async erase(identityUuid: string): Promise<void> {
    await this.#db.query('DELETE FROM app.recognitions WHERE subject = $1', [identityUuid]);
    await this.#db.query('DELETE FROM app.recognitions WHERE nominated_by = $1 AND recognized_at IS NULL', [identityUuid]);
    await this.#db.query("UPDATE app.recognitions SET note = '' WHERE nominated_by = $1", [identityUuid]);
  }

  // ── who may say what ────────────────────────────────────────────────────

  /** Null when `m`, who was there, may recognize `who` for it. */
  #whyNot(m: AuthedMember, who: Who, witnesses: string[]): string | null {
    if (who.uuid === m.identityUuid) return 'You cannot recognize yourself.';
    if (who.agent && who.sponsor !== m.identityUuid) return `${who.displayName} is an AI agent. Whoever answers for it goes first, and then someone else has to agree.`;
    return witnesses.some((u) => u !== m.identityUuid && u !== who.uuid) ? null : 'Nobody else was part of this who could agree.';
  }

  async #mayAgree(m: AuthedMember, r: Record<string, any>): Promise<boolean> {
    if (r.subject === m.identityUuid || r.nominated_by === m.identityUuid) return false;
    if (!r.recognized_at && new Date(r.created_at) <= ago(WAITING_DAYS)) return false;
    const work = await this.#work(r.work_kind, r.work_id);
    if (!work || !(await this.#witnesses(work)).includes(m.identityUuid)) return false;
    const who = (await this.#people([r.subject])).get(r.subject);
    return Boolean(who) && who!.sponsor !== m.identityUuid;
  }

  async #waiting(m: AuthedMember): Promise<Array<Record<string, any>>> {
    const rows = (await this.#db.query('SELECT * FROM app.recognitions WHERE recognized_at IS NULL AND created_at > $1 ORDER BY created_at DESC', [ago(WAITING_DAYS)])).rows;
    const may = await Promise.all(rows.map((r) => this.#mayAgree(m, r)));
    return rows.filter((_, i) => may[i]);
  }

  /** The work, when it is finished (or, for a role, has been held long enough). */
  async #work(kind: WorkKind, id: string): Promise<Work | null> {
    const q = async (sql: string) => (await this.#db.query(sql, [id])).rows;
    if (kind === 'project') {
      const c = (await q("SELECT id, name, completed_at FROM app.circles WHERE id = $1 AND kind = 'project' AND status = 'completed' AND completed_at IS NOT NULL"))[0];
      if (!c) return null;
      const did = (await this.#db.query('SELECT identity_uuid FROM app.circle_members WHERE circle_id = $1 AND joined_at <= $2', [id, new Date(c.completed_at)])).rows;
      return { kind, id, name: c.name, circleId: id, circleName: c.name, finishedAt: new Date(c.completed_at), did: did.map((r) => r.identity_uuid) };
    }
    if (kind === 'task') {
      const t = (await q('SELECT t.id, t.name, t.circle_id, t.completed_at, t.role_id, c.name AS circle_name FROM app.tasks t LEFT JOIN app.circles c ON c.id = t.circle_id WHERE t.id = $1 AND t.is_completed AND t.completed_at IS NOT NULL'))[0];
      if (!t) return null;
      const did = (await this.#db.query(
        `SELECT identity_uuid FROM app.task_assignees WHERE task_id = $1 AND status = 'active'
          UNION SELECT identity_uuid FROM app.role_assignments WHERE role_id = $2 AND status = 'accepted' AND responded_at <= $3`, [id, t.role_id, new Date(t.completed_at)])).rows;
      return { kind, id, name: t.name, circleId: t.circle_id, circleName: t.circle_name, finishedAt: new Date(t.completed_at), did: did.map((r) => r.identity_uuid) };
    }
    if (kind === 'role') {
      const a = (await q(
        `SELECT a.*, r.name, r.circle_id, c.name AS circle_name FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id LEFT JOIN app.circles c ON c.id = r.circle_id
          WHERE a.id = $1 AND a.status IN ('accepted', 'ended') AND a.responded_at IS NOT NULL`))[0];
      if (!a) return null;
      const ended = a.status === 'ended' && a.ended_at ? new Date(a.ended_at) : null;
      if ((ended?.getTime() ?? Date.now()) - new Date(a.responded_at).getTime() < ROLE_DAYS * DAY) return null;
      return { kind, id, name: a.name, circleId: a.circle_id, circleName: a.circle_name, finishedAt: ended, did: [a.identity_uuid] };
    }
    return null;
  }

  async #witnesses(w: Work): Promise<string[]> {
    const { rows } = w.circleId
      ? await this.#db.query("SELECT m.identity_uuid FROM app.circle_members cm JOIN app.members m ON m.identity_uuid = cm.identity_uuid WHERE cm.circle_id = $1 AND cm.joined_at <= $2 AND m.kind = 'human'", [w.circleId, w.finishedAt ?? new Date()])
      : await this.#db.query(
        `SELECT identity_uuid FROM app.members WHERE kind = 'human' AND (is_org_admin OR identity_uuid = ANY($1)
            OR identity_uuid IN (SELECT created_by FROM app.tasks WHERE id = $2 UNION SELECT author FROM app.task_comments WHERE task_id = $2 AND created_at <= $3))`,
        [w.did, w.kind === 'task' ? w.id : '', w.finishedAt ?? new Date()]);
    return rows.map((r) => r.identity_uuid as string);
  }

  async #finished(m: AuthedMember): Promise<FinishedWork[]> {
    const since = ago(RECENT_DAYS);
    const mine = '(SELECT circle_id FROM app.circle_members WHERE identity_uuid = $1)';
    const found = (await this.#db.query(
      `SELECT 'project' AS kind, id, completed_at AS at FROM app.circles WHERE kind = 'project' AND status = 'completed' AND completed_at > $2 AND id IN ${mine}
       UNION ALL SELECT 'task', id, completed_at FROM app.tasks WHERE is_completed AND completed_at > $2 AND (circle_id IS NULL OR circle_id IN ${mine})
       UNION ALL SELECT 'role', a.id, coalesce(a.ended_at, a.responded_at) FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id
         WHERE (a.status = 'accepted' OR (a.status = 'ended' AND a.ended_at > $2)) AND a.responded_at <= $3 AND (r.circle_id IS NULL OR r.circle_id IN ${mine})
       ORDER BY 3 DESC LIMIT 200`, [m.identityUuid, since, ago(ROLE_DAYS)],
    )).rows;
    const done = new Set((await this.#db.query('SELECT subject, work_kind, work_id FROM app.recognitions WHERE recognized_at IS NOT NULL OR created_at > $1', [ago(WAITING_DAYS)])).rows.map((r) => `${r.subject} ${r.work_kind} ${r.work_id}`));
    const out: FinishedWork[] = [];
    for (const f of found) {
      if (out.length >= 50) break;
      const w = await this.#work(f.kind, f.id);
      if (!w) continue;
      const witnesses = await this.#witnesses(w);
      if (!witnesses.includes(m.identityUuid)) continue;
      const people = [...(await this.#people(w.did)).values()].filter((p) => !done.has(`${p.uuid} ${w.kind} ${w.id}`) && !this.#whyNot(m, p, witnesses));
      if (!people.length) continue;
      const skills = await this.#skills(people.map((p) => p.uuid));
      out.push({
        kind: w.kind, id: w.id, name: w.name, circleName: w.circleName, finishedAt: w.finishedAt?.toISOString() ?? null,
        people: people.map((p) => ({ did: p.did, displayName: p.displayName, agent: p.agent, skills: skills.get(p.uuid) ?? [] })),
      });
    }
    return out;
  }

  // ── reading ─────────────────────────────────────────────────────────────

  async #row(id: string): Promise<Record<string, any>> {
    const r = (await this.#db.query('SELECT * FROM app.recognitions WHERE id = $1', [id])).rows[0];
    if (!r) throw new IdentityError('No such recognition.', 404);
    return r;
  }

  /** Those of them who are members now, or also those who left. */
  async #people(uuids: string[], left = false): Promise<Map<string, Who>> {
    if (!uuids.length) return new Map();
    const { rows } = await this.#db.query(
      `SELECT m.identity_uuid, m.did, m.display_name, m.kind, s.sponsor FROM app.members m
         LEFT JOIN app.agent_sponsorships s ON s.identity_uuid = m.identity_uuid AND s.status = 'active'
        WHERE m.identity_uuid = ANY($1) AND ($2 OR m.kind <> 'former') ORDER BY lower(m.display_name)`, [[...new Set(uuids)], left]);
    return new Map(rows.map((r) => [r.identity_uuid, { uuid: r.identity_uuid, did: r.did, displayName: r.display_name, agent: r.kind === 'ai_agent', sponsor: r.sponsor }]));
  }

  async #skills(uuids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (const r of (await this.#db.query('SELECT identity_uuid, name FROM app.member_skills WHERE identity_uuid = ANY($1) ORDER BY name_key', [uuids])).rows) out.set(r.identity_uuid, [...out.get(r.identity_uuid) ?? [], r.name]);
    return out;
  }

  /** Everyone behind each recognition: who started it, then who agreed. */
  async #backers(rows: Array<Record<string, any>>): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(rows.map((r) => [r.id, [r.nominated_by]]));
    if (rows.length) for (const e of (await this.#db.query('SELECT recognition_id, identity_uuid FROM app.recognition_endorsements WHERE recognition_id = ANY($1) ORDER BY at', [rows.map((r) => r.id)])).rows) out.get(e.recognition_id)!.push(e.identity_uuid);
    return out;
  }

  async #shape(rows: Array<Record<string, any>>): Promise<WaitingRecognition[]> {
    const people = await this.#people(rows.map((r) => r.subject));
    const starters = await this.#people(rows.map((r) => r.nominated_by), true);
    const circles = new Map(rows.length ? (await this.#db.query('SELECT id, name FROM app.circles WHERE id = ANY($1)', [rows.map((r) => r.circle_id).filter(Boolean)])).rows.map((c) => [c.id, c.name as string]) : []);
    return rows.flatMap((r) => {
      const p = people.get(r.subject);
      return p ? [{
        id: r.id, person: { did: p.did, displayName: p.displayName, agent: p.agent }, note: r.note, skill: r.skill, createdAt: r.created_at,
        work: { kind: r.work_kind, name: r.work_name, circleName: circles.get(r.circle_id) ?? null }, by: starters.get(r.nominated_by)!.displayName,
      }] : [];
    });
  }
}
