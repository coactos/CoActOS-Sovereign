/**
 * Takes the limits of organizations from the control plane, and tells it what its agents cost.
 *
 * This service opens no port, so it asks. What it is told counts only for organizations managed
 * there; those set here by hand stay as they are. The ceiling for everything together is set
 * here and nowhere else.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentStore } from './agent-store.js';
import type { AgentRow, HostRow } from './db.js';
import type { Hosting } from './hosting.js';
import type { Service } from './service.js';

const AGAIN_MS = 20_000;
const REST_MS = 60_000;
const about = (url: string) => `control:${url}`;
const words = (err: unknown): string => String((err as Error)?.message ?? err).replace(/\s+/g, ' ').slice(0, 400);

interface Link { url: string; sealed: string; note: string }
interface Notes { get(key: string): string | null; set(key: string, value: string): void }
interface Wanted { address: string; slots: number; mostRunCents: number; mostMonthCents: number; token?: string }

export class Control {
  readonly #db: DatabaseSync;
  readonly #store: AgentStore;
  readonly #hosting: Hosting;
  readonly #service: Pick<Service, 'spent' | 'spentBy' | 'spentAll' | 'ceiling'>;
  readonly #notes: Notes;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  #next = 0;
  #token: { sealed: string; value: string } | null = null;

  constructor(db: DatabaseSync, store: AgentStore, hosting: Hosting, service: Pick<Service, 'spent' | 'spentBy' | 'spentAll' | 'ceiling'>, notes: Notes, opts: { now?: () => number; log?: (line: string) => void } = {}) {
    this.#db = db;
    this.#store = store;
    this.#hosting = hosting;
    this.#service = service;
    this.#notes = notes;
    this.#now = opts.now ?? Date.now;
    this.#log = opts.log ?? ((line) => console.log(`${new Date().toISOString()} ${line}`));
  }

  linked(): Link | null {
    return JSON.parse(this.#notes.get('control') || 'null') as Link | null;
  }

  /** `code` comes from the control plane's page and works once. */
  async link(address: string, code: string): Promise<string> {
    const u = new URL(address.includes('://') ? address : `https://${address}`);
    if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('The address must begin with https://.');
    const { token } = await this.#post(u.origin, '/api/v1/agent-host/link', { code }) as { token?: unknown };
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new Error('The control plane gave an answer that was not understood.');
    const sealed = Buffer.from(await this.#store.sealFor(about(u.origin), Buffer.from(token, 'base64url'))).toString('base64');
    this.#notes.set('control', JSON.stringify({ url: u.origin, sealed, note: '' } satisfies Link));
    return u.origin;
  }

  /** The limits stay as they are now, and can be changed here again. */
  unlink(): void {
    this.#notes.set('control', '');
    this.#db.prepare('UPDATE hosts SET managed = 0').run();
  }

  /** Trouble with the control plane never stops an agent. */
  async tick(): Promise<void> {
    const link = this.linked();
    if (!link || this.#now() < this.#next) return;
    const done = (wait: number, note: string) => {
      this.#next = this.#now() + wait;
      const now = this.linked(); // a command may have changed it meanwhile
      if (note !== link.note && now?.sealed === link.sealed) this.#notes.set('control', JSON.stringify({ ...now, note }));
    };
    try {
      if (this.#token?.sealed !== link.sealed) this.#token = { sealed: link.sealed, value: (await this.#store.openFor(about(link.url), Buffer.from(link.sealed, 'base64'))).toString('base64url') };
      const plan = await this.#post(link.url, '/api/v1/agent-host/sync', await this.#report(), this.#token.value) as { orgs?: unknown };
      if (!Array.isArray(plan.orgs)) throw new Error('The control plane gave an answer that was not understood.');
      if (this.linked()?.sealed !== link.sealed) return;
      await this.#apply(plan.orgs as Wanted[]);
      done(AGAIN_MS, '');
    } catch (err) {
      const note = (err as { status?: number }).status === 401 ? 'The control plane does not know this agent server any more. Connect it again from there.' : words(err);
      if (note !== link.note) this.#log(`${link.url}: ${note}`);
      done(REST_MS, note);
    }
  }

  async #apply(orgs: Wanted[]): Promise<void> {
    const before = new Map(this.#hosting.all().map((h) => [h.instance, h]));
    const listed = new Set<string>();
    for (const o of orgs) {
      try {
        const instance = new URL(o.address).origin;
        const limits = { slots: o.slots, mostRunCents: o.mostRunCents, mostMonthCents: o.mostMonthCents };
        if (!Object.values(limits).every((n) => Number.isInteger(n) && n >= 0) || limits.slots > 999 || limits.mostRunCents < 5 || limits.mostMonthCents < limits.mostRunCents) throw new Error('its limits make no sense');
        const token = typeof o.token === 'string' && /^[\w-]{43}$/.test(o.token) ? Buffer.from(o.token, 'base64url') : null;
        listed.add(instance);
        const h = before.get(instance);
        if (!h && !token) throw new Error('its token is missing');
        if (h?.managed && !token && h.slots === limits.slots && h.most_run_cents === limits.mostRunCents && h.most_month_cents === limits.mostMonthCents) continue;
        await this.#hosting.put(instance, limits, token, true);
        this.#log(`${instance}: ${limits.slots} agent${limits.slots === 1 ? '' : 's'}, as set at the control plane`);
      } catch (err) {
        this.#log(`${String(o?.address).slice(0, 200)}: ${words(err)}`);
      }
    }
    // One that was taken off the list there may have nothing any more. Its agents stop, and their costs stay on record.
    for (const h of before.values()) if (h.managed && h.slots && !listed.has(h.instance)) {
      this.#db.prepare('UPDATE hosts SET slots = 0, next_at = 0 WHERE instance = ?').run(h.instance);
      this.#log(`${h.instance}: no agents any more, as set at the control plane`);
    }
  }

  async #report(): Promise<object> {
    const hosts = this.#hosting.all();
    const agents = this.#store.all();
    const open = new Set((this.#db.prepare('SELECT agent_id FROM runs WHERE ended_at IS NULL').all() as Array<{ agent_id: string }>).map((r) => r.agent_id));
    const agent = (a: AgentRow) => {
      const { cents, runs } = this.#service.spent(a.id);
      return { name: a.name, spentCents: cents, monthCents: a.month_cents, runs, state: open.has(a.id) ? 'working' : a.held ? 'held' : 'ready', note: a.note };
    };
    const org = async (h: HostRow) => ({
      address: h.instance, managed: h.managed === 1, mark: createHash('sha256').update(await this.#hosting.token(h)).digest('hex').slice(0, 16),
      slots: h.slots, mostRunCents: h.most_run_cents, mostMonthCents: h.most_month_cents, spentCents: this.#service.spentBy(h.instance), note: h.note,
      agents: agents.filter((a) => a.instance === h.instance).map(agent),
    });
    return {
      spentCents: this.#service.spentAll(), ceilingCents: this.#service.ceiling(), orgs: await Promise.all(hosts.map(org)),
      others: agents.filter((a) => !hosts.some((h) => h.instance === a.instance)).map(agent),
    };
  }

  async #post(url: string, path: string, body: object, token?: string): Promise<unknown> {
    const res = await fetch(url + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    });
    const said = await res.json().catch(() => ({})) as { error?: string };
    if (!res.ok) throw Object.assign(new Error(said.error ?? `${url} answered ${res.status}.`), { status: res.status });
    return said;
  }
}
