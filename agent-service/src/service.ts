/**
 * Keeps agents working: looks for work, starts a run when there is some, watches it, and
 * stops an agent at its limits.
 *
 * Looking for work costs no AI. An agent is woken for a task given to it or its role, for a
 * comment by a person on such a task, for an answer to something it asked, by its schedule, or
 * by hand. It does one run at a time. A run may spend `run_cents`, and no more than is left of
 * the month (a calendar month in UTC). A run that is under way counts as having spent all it
 * may, so the limits hold even if the service stops in the middle.
 *
 * This service has no say over what an agent may do. The organization's server decides that on
 * every call, and refuses the agent as soon as it is paused there.
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentClient } from '@coactos/client-core';
import type { AgentUse } from '@coactos/client-core/agents';
import type { AgentStore } from './agent-store.js';
import type { AgentRow, RunRow, RunState } from './db.js';
import type { Access, Runner } from './runner.js';
import { nextTime } from './schedule.js';

const MINUTE = 60_000;
/** How often to look for work. */
const LOOK_MS = 2 * MINUTE;
/** The same in an agent's first hours, while somebody is waiting for it to join and take on its role. */
const SOON_MS = MINUTE / 2;
const FIRST_MS = 3 * 60 * MINUTE;
/** A sign-in works for 15 minutes; it is renewed this often while a run needs it. */
const SIGN_IN_MS = 5 * MINUTE;
/** After trouble reaching the organization. */
const REST_MS = 10 * MINUTE;
const LONGEST_RUN_MS = 30 * MINUTE;
/** A run that was not heard of again after this long never began. */
const LOST_MS = 2 * MINUTE;
/** Not worth starting for less. */
const LEAST_CENTS = 5;
const TRIES = 3;
/** The runner's record of a run is deleted after this long. */
const KEEP_MS = 7 * 24 * 60 * MINUTE;
const LEASE_MS = 3 * MINUTE;
const TOO_LONG = 'It took too long.';

const words = (err: unknown): string => String((err as Error)?.message ?? err).replace(/\s+/g, ' ').slice(0, 400);
const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);
const statusOf = (err: unknown): number | undefined => (err as { status?: number })?.status;

export interface ServiceOptions { atOnce?: number; now?: () => number; log?: (line: string) => void }

export class Service {
  readonly #db: DatabaseSync;
  readonly #store: AgentStore;
  readonly #runner: Runner;
  readonly #atOnce: number;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #self = randomBytes(8).toString('hex');

  constructor(db: DatabaseSync, store: AgentStore, runner: Runner, opts: ServiceOptions = {}) {
    this.#db = db;
    this.#store = store;
    this.#runner = runner;
    this.#atOnce = opts.atOnce ?? 5;
    this.#now = opts.now ?? Date.now;
    this.#log = opts.log ?? ((line) => console.log(`${new Date().toISOString()} ${line}`));
  }

  /** Only one copy may work with a database. False: another one is. */
  claim(): boolean {
    const now = this.#now();
    const r = this.#db.prepare(
      `INSERT INTO notes (key, value) VALUES ('lease', json_object('by', ?, 'at', ?))
       ON CONFLICT DO UPDATE SET value = excluded.value WHERE json_extract(value, '$.by') = ? OR json_extract(value, '$.at') < ?`,
    ).run(this.#self, now, this.#self, now - LEASE_MS);
    return Number(r.changes) > 0;
  }

  release(): void {
    this.#db.prepare("DELETE FROM notes WHERE key = 'lease' AND json_extract(value, '$.by') = ?").run(this.#self);
  }

  /** How soon to look again at an agent that has nothing to do yet. */
  #pace(a: AgentRow): number {
    return this.#now() - a.created_at < FIRST_MS ? SOON_MS : LOOK_MS;
  }

  /** Go through every agent once. One agent's trouble never stops the others. */
  async tick(): Promise<void> {
    await Promise.all(this.#store.all().map(async (a) => {
      try {
        await this.#step(a);
      } catch (err) {
        const note = words(err);
        if (note !== a.note) this.#log(`${a.name}: ${note}`);
        // 403: nobody has signed for it yet, or it is paused.
        this.#store.set(a.id, { note, look_at: this.#now() + ((err as { status?: number }).status === 403 ? this.#pace(a) : REST_MS) });
      }
    }));
    await this.#clearOld();
  }

  spent(agentId: string, month = monthOf(this.#now())): { cents: number; runs: number } {
    const r = this.#db.prepare(
      `SELECT coalesce(sum(CASE WHEN ended_at IS NULL THEN limit_cents ELSE cost_cents END), 0) AS cents, count(CASE WHEN ref IS NOT NULL THEN 1 END) AS runs
         FROM runs WHERE agent_id = ? AND strftime('%Y-%m', started_at / 1000, 'unixepoch') = ?`,
    ).get(agentId, month) as { cents: number; runs: number };
    return { cents: r.cents, runs: r.runs };
  }

  /**
   * What an organization may still spend this month on the agents it got in the app: as much as all
   * its places together. Ending an agent and getting another one does not start the count afresh.
   */
  #leftForOrganization(a: AgentRow): number {
    const all = (this.ceiling() ?? Infinity) - this.spentAll();
    const h = a.order_id && this.#db.prepare('SELECT slots * most_month_cents AS most FROM hosts WHERE instance = ?').get(a.instance) as { most: number } | undefined;
    return h ? Math.min(all, h.most - this.spentBy(a.instance!)) : all;
  }

  #left(a: AgentRow): number {
    return Math.min(a.month_cents - this.spent(a.id).cents, this.#leftForOrganization(a));
  }

  /** The most all agents here together may spend in a month. Null: it was never set. */
  ceiling(): number | null {
    const r = this.#db.prepare("SELECT value FROM notes WHERE key = 'ceiling'").get() as { value: string } | undefined;
    return r?.value ? Number(r.value) : null;
  }

  spentAll(month = monthOf(this.#now())): number {
    return (this.#db.prepare(
      `SELECT coalesce(sum(CASE WHEN ended_at IS NULL THEN limit_cents ELSE cost_cents END), 0) AS cents
         FROM runs WHERE strftime('%Y-%m', started_at / 1000, 'unixepoch') = ?`,
    ).get(month) as { cents: number }).cents;
  }

  spentBy(instance: string, month = monthOf(this.#now())): number {
    return (this.#db.prepare(
      `SELECT coalesce(sum(CASE WHEN ended_at IS NULL THEN limit_cents ELSE cost_cents END), 0) AS cents
         FROM runs WHERE instance = ? AND strftime('%Y-%m', started_at / 1000, 'unixepoch') = ?`,
    ).get(instance, month) as { cents: number }).cents;
  }

  // ── one agent ───────────────────────────────────────────────────────────

  async #step(a: AgentRow): Promise<void> {
    const run = this.#db.prepare('SELECT * FROM runs WHERE agent_id = ? AND ended_at IS NULL').get(a.id) as unknown as RunRow | undefined;
    if (run) return this.#follow(a, run);
    if (a.held || !a.instance) return;
    const now = this.#now();
    if (!a.wake && now < a.look_at) return;
    this.#store.set(a.id, { look_at: now + LOOK_MS });

    const client = await this.#store.client(a);
    const me = await client.me(a.instance); // refused, with the reason, while nobody answers for it or it is paused
    for (const r of me.roles) if (r.status === 'offered' && r.ceremonyId) await client.acceptRole(a.instance, r.ceremonyId);
    if (!me.roles.length) this.#store.set(a.id, { look_at: now + this.#pace(a) });
    const left = this.#left(a);
    if (left < LEAST_CENTS) return this.#tell(a, 'resting'); // what waits stays new, and is taken up when there is room again
    if (!a.told?.includes('"trouble"')) await this.#tell(a, 'ok'); // trouble is over once it has worked again

    const news = await this.#news(a, client);
    const due = a.next_at !== null && a.next_at <= now;
    const why = [...(a.wake ? ['asked to by hand'] : []), ...(due ? ['its schedule'] : []), ...news.why];
    if (!why.length) return this.#store.set(a.id, { note: '' });
    await this.#start(a, client, { why, due, news });
  }

  /** What has come up for it since it last worked. */
  async #news(a: AgentRow, client: AgentClient): Promise<{ keys: string[]; why: string[]; lines: string[] }> {
    const use = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> => {
      const r = await client.mcp(a.instance!, {
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
      });
      if (!r?.result || r.result.isError) throw new Error(`Could not look for work: ${r?.result?.structuredContent?.error ?? r?.error?.message ?? 'no answer'}`);
      return r.result.structuredContent;
    };
    const out = { keys: [] as string[], why: [] as string[], lines: [] as string[] };
    const isNew = (key: string) => {
      if (out.keys.includes(key)) return false; // given to it by name, it is listed with each of its roles
      if (this.#db.prepare('SELECT 1 FROM seen WHERE agent_id = ? AND key = ?').get(a.id, key)) return false;
      out.keys.push(key);
      return true;
    };
    let tasks = 0, answers = 0;
    // Only ids go into the message: names and texts were written by others, and it reads those with its tools.
    for (const role of (await use('my_roles')).roles) {
      for (const t of (await use('list_tasks', { role: role.id })).tasks) {
        if (isNew(`task:${t.id}:${t.commentsFromPeople ?? 0}`)) { tasks++; out.lines.push(`- Task ${t.id}, in your role ${role.id}: new to you, or a person has commented on it.`); }
      }
      for (const q of (await use('my_requests', { role: role.id })).requests) {
        if ((q.status === 'approved' || q.status === 'refused') && isNew(`request:${q.id}`)) { answers++; out.lines.push(`- Your request ${q.id}, in your role ${role.id}, was ${q.status}.`); }
      }
    }
    if (tasks) out.why.push(`${tasks} task${tasks === 1 ? '' : 's'}`);
    if (answers) out.why.push(`${answers} answer${answers === 1 ? '' : 's'}`);
    return out;
  }

  async #start(a: AgentRow, client: AgentClient, o: { why: string[]; due: boolean; news: { keys: string[]; lines: string[] } }): Promise<void> {
    const now = this.#now();
    const door = `${a.instance}/api/v1/agent/mcp`;
    const access = await this.#signIn(a, client, door);
    if (this.#open() >= this.#atOnce) return this.#store.set(a.id, { look_at: now }); // its turn comes
    // Counted only now, with nothing to wait for before it is on record: others may have begun since.
    const limit = Math.min(a.run_cents, this.#left(a));
    if (limit < LEAST_CENTS) return this.#store.set(a.id, { look_at: now });
    const id = randomBytes(9).toString('hex');
    // On record before it begins, so that nothing can be spent that is not counted.
    this.#db.prepare(`INSERT INTO runs (id, agent_id, agent_name, state, why, started_at, limit_cents, seen, signed_in_at, instance) VALUES (?, ?, ?, 'starting', ?, ?, ?, ?, ?, ?)`)
      .run(id, a.id, a.name, o.why.join(', '), now, limit, JSON.stringify(o.news.keys), now, a.instance);
    this.#store.set(a.id, { wake: 0, ...(o.due ? { next_at: nextTime(a.schedule!, new Date(now)).getTime() } : {}) });
    this.#log(`${a.name}: starts, for ${o.why.join(', ')}, with up to $${(limit / 100).toFixed(2)}`);
    try {
      const ref = await this.#runner.start({
        runId: id, name: a.name, model: a.model, instructions: a.instructions, existing: a.existing,
        web: a.web === '' ? 'none' : a.web === 'any' ? 'any' : a.web.split(','), door, access, message: messageFor(o.news.lines, o.due), limitCents: limit,
      });
      this.#db.prepare("UPDATE runs SET state = 'working', ref = ? WHERE id = ?").run(ref, id);
    } catch (err) {
      const status = statusOf(err);
      // A plain refusal means nothing began. Otherwise it may have, and `#follow` finds out.
      if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 409) await this.#end(a, id, 'failed', 0, words(err));
      else this.#db.prepare('UPDATE runs SET error = ? WHERE id = ?').run(words(err), id);
    }
  }

  async #follow(a: AgentRow, run: RunRow): Promise<void> {
    const now = this.#now();
    let ref = run.ref;
    if (!ref) {
      ref = await this.#runner.find(run.id);
      if (!ref) {
        if (now - run.started_at > LOST_MS) await this.#end(a, run.id, 'failed', 0, run.error ?? 'It never began.');
        return;
      }
      this.#db.prepare("UPDATE runs SET state = 'working', ref = ? WHERE id = ?").run(ref, run.id);
    }
    const p = await this.#runner.check(ref);
    if (p.state !== 'working') {
      const stopped = run.stopping && p.state !== 'limit';
      return this.#end(a, run.id, stopped ? 'stopped' : p.state, p.cents, stopped ? run.stopping : p.error ?? null);
    }
    let stop = run.stopping ?? (a.held ? 'It was stopped by hand.' : now - run.started_at > LONGEST_RUN_MS ? TOO_LONG : null);
    if (!stop && now - run.signed_in_at > SIGN_IN_MS) {
      try {
        await this.#signIn(a, await this.#store.client(a), `${a.instance}/api/v1/agent/mcp`);
        this.#db.prepare('UPDATE runs SET signed_in_at = ? WHERE id = ?').run(now, run.id);
      } catch (err) {
        if (statusOf(err) === 403) stop = words(err); // paused, or nobody answers for it
        else this.#log(`${a.name}: the sign-in was not renewed: ${words(err)}`); // tried again on the next round
      }
    }
    if (stop) {
      this.#db.prepare('UPDATE runs SET stopping = ? WHERE id = ?').run(stop, run.id);
      await this.#runner.stop(ref);
    }
  }

  async #end(a: AgentRow, runId: string, state: RunState, known: number | null, error: string | null): Promise<void> {
    const now = this.#now();
    const run = this.#db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as unknown as RunRow;
    const cents = known ?? run.limit_cents;
    let trouble = false;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('UPDATE runs SET state = ?, ended_at = ?, cost_cents = ?, error = ? WHERE id = ?').run(state, now, cents, error, runId);
      // A run that reached its limit counts as an answer too. Starting it again would spend the same once more.
      if (state === 'done' || state === 'limit') {
        const seen = this.#db.prepare('INSERT OR IGNORE INTO seen (agent_id, key) VALUES (?, ?)');
        for (const key of JSON.parse(run.seen) as string[]) seen.run(a.id, key);
        this.#store.set(a.id, { fails: 0, note: state === 'limit' ? 'It reached its limit for one run, so its last work may be unfinished.' : '', look_at: now });
      } else if (!run.ref) { // it cost nothing, and is most likely not about this agent: keep trying
        trouble = true;
        this.#store.set(a.id, { note: `It could not start. ${error ?? ''}`, look_at: now + 3 * REST_MS });
      } else {
        const fails = state === 'failed' || error === TOO_LONG ? a.fails + 1 : a.fails;
        trouble = fails >= TRIES;
        this.#store.set(a.id, { fails: trouble ? 0 : fails, ...(trouble ? { held: 1 } : {}), note: `${trouble ? `Held after ${TRIES} failed runs. ` : ''}${error ?? ''}`, look_at: now + REST_MS * 2 ** fails });
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    this.#log(`${a.name}: ${state}, $${(cents / 100).toFixed(2)}${error ? `. ${error}` : ''}`);
    await this.#tell(a, trouble ? 'trouble' : this.#left(a) < LEAST_CENTS ? 'resting' : 'ok');
  }

  async #signIn(a: AgentRow, client: AgentClient, door: string): Promise<Access> {
    const token = await client.accessToken(a.instance!, true);
    const access = await this.#runner.signIn(a.name, door, token, a.access ? JSON.parse(a.access) : null);
    this.#store.set(a.id, { access: JSON.stringify(access) });
    return access;
  }

  /** Let its sponsor see what it has used, in the app. Only when that has changed, and never in the way of the work. */
  async #tell(a: AgentRow, state: AgentUse['state']): Promise<void> {
    const { cents, runs } = this.spent(a.id);
    const use: AgentUse = { month: monthOf(this.#now()), spentCents: cents, limitCents: a.month_cents, runs, state };
    const said = JSON.stringify(use);
    if (said === a.told) return;
    try {
      await (await this.#store.client(a)).reportUse(a.instance!, use);
      this.#store.set(a.id, { told: said });
    } catch (err) {
      if (statusOf(err) === 404) this.#store.set(a.id, { told: said }); // an older server, which does not ask
      else this.#log(`${a.name}: its use was not reported: ${words(err)}`);
    }
  }

  #open(): number {
    return (this.#db.prepare('SELECT count(*) AS n FROM runs WHERE ended_at IS NULL').get() as { n: number }).n;
  }

  /** What an organization's agent read and wrote does not stay at the runner. */
  async #clearOld(): Promise<void> {
    const old = this.#db.prepare('SELECT id, ref FROM runs WHERE NOT cleared AND ref IS NOT NULL AND ended_at < ? LIMIT 20').all(this.#now() - KEEP_MS) as Array<{ id: string; ref: string }>;
    for (const r of old) {
      try {
        await this.#runner.clear(r.ref);
        this.#db.prepare('UPDATE runs SET cleared = 1 WHERE id = ?').run(r.id);
      } catch (err) {
        this.#log(`A finished run was not deleted yet: ${words(err)}`);
      }
    }
  }
}

/** What an agent is told when it is woken. */
export function messageFor(lines: string[], bySchedule: boolean): string {
  return [
    'You are working on your own in CoActOS, through your CoActOS tools. Nobody is reading along or can answer you now, so do not end with a question to me.',
    'Begin with my_roles, then look at your tasks.',
    ...(lines.length ? [`This has come up:\n${lines.join('\n')}`] : []),
    ...(bySchedule ? ['This is your regular time to work. See what in your roles needs doing now, and do nothing if nothing does.'] : []),
    'For a task: read it and its comments, move it to the status that says it is being worked on, do what it asks for with your tools, and leave a comment that says what you did and where it is. If something is unclear or missing, ask in a comment on the task and leave it at that. If you have already done it, do not do it again.',
    'Do only what the task or your role asks for. When you are finished, stop.',
  ].join('\n\n');
}
