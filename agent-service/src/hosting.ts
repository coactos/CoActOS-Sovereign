/**
 * Gets members the agents they ask for in the app.
 *
 * For each organization it serves, this asks that organization's server what is wanted, and makes
 * it so: it creates an agent, changes one, or deletes the keys of one that has ended. It decides
 * for itself what an organization may have, because that server may be run by someone else.
 */
import type { DatabaseSync } from 'node:sqlite';
import { InstanceClient } from '@coactos/client-core';
import { checkHosting, type HostPlan, type HostReport, type HostingLimits, type HostingSettings } from '@coactos/client-core/agent-hosting';
import { DEFAULTS, type AgentStore, type Settings } from './agent-store.js';
import type { AgentRow, HostRow } from './db.js';
import { newKey } from './keys.js';
import { nextTime } from './schedule.js';

const AGAIN_MS = 20_000;
const REST_MS = 60_000;
const about = (instance: string) => `host:${instance}`;
const words = (err: unknown): string => String((err as Error)?.message ?? err).replace(/\s+/g, ' ').slice(0, 400);

const toSettings = (a: AgentRow): HostingSettings => ({ instructions: a.instructions, web: a.web || 'none', runCents: a.run_cents, monthCents: a.month_cents, schedule: a.schedule });
const fromSettings = (s: HostingSettings, now: number): Pick<Settings, 'instructions' | 'web' | 'run_cents' | 'month_cents' | 'schedule' | 'next_at'> => ({
  instructions: s.instructions, web: s.web === 'none' ? '' : s.web, run_cents: s.runCents, month_cents: s.monthCents,
  schedule: s.schedule, next_at: s.schedule ? nextTime(s.schedule, new Date(now)).getTime() : null,
});

export class Hosting {
  readonly #db: DatabaseSync;
  readonly #store: AgentStore;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #forget: (a: AgentRow) => Promise<void>;
  readonly #tokens = new Map<string, string>();
  readonly #dids = new Map<string, string>();
  /** What could not be made, until the organization's server has heard it. */
  readonly #failed = new Map<string, Array<{ id: string; error: string }>>();

  /** `forget`: delete what the runner keeps to sign an agent in. */
  constructor(db: DatabaseSync, store: AgentStore, forget: (a: AgentRow) => Promise<void>, opts: { now?: () => number; log?: (line: string) => void } = {}) {
    this.#db = db;
    this.#store = store;
    this.#forget = forget;
    this.#now = opts.now ?? Date.now;
    this.#log = opts.log ?? ((line) => console.log(`${new Date().toISOString()} ${line}`));
  }

  all(): HostRow[] {
    return this.#db.prepare('SELECT * FROM hosts ORDER BY instance').all() as unknown as HostRow[];
  }

  /** Let an organization's members get agents here. Returns the token its server needs, or null when it has one. */
  async serve(url: string, limits: HostingLimits, newToken = false): Promise<{ instance: string; token: string | null }> {
    const u = new URL(url.includes('://') ? url : `https://${url}`);
    if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('The address must begin with https://.');
    const instance = u.origin;
    const before = this.all().find((h) => h.instance === instance);
    if (before?.managed) throw new Error('Its limits come from the control plane. Change them there.');
    const token = before && !newToken ? null : newKey();
    await this.put(instance, limits, token, false);
    return { instance, token: token?.toString('base64url') ?? null };
  }

  /** `token`: null to keep the one it has. `managed`: this came from the control plane. */
  async put(instance: string, limits: HostingLimits, token: Buffer | null, managed: boolean): Promise<void> {
    const sealed = token ? await this.#store.sealFor(about(instance), token) : this.all().find((h) => h.instance === instance)!.sealed_token;
    this.#db.prepare(
      `INSERT INTO hosts (instance, slots, most_run_cents, most_month_cents, sealed_token, managed) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET slots = excluded.slots, most_run_cents = excluded.most_run_cents, most_month_cents = excluded.most_month_cents, sealed_token = excluded.sealed_token, managed = excluded.managed, next_at = 0, note = ''`,
    ).run(instance, limits.slots, limits.mostRunCents, limits.mostMonthCents, sealed, Number(managed));
  }

  /** Go through every organization once. One organization's trouble never stops the others. */
  async tick(): Promise<void> {
    await Promise.all(this.all().filter((h) => h.next_at <= this.#now()).map(async (h) => {
      const done = (wait: number, note: string) => this.#db.prepare('UPDATE hosts SET next_at = ?, note = ? WHERE instance = ?').run(this.#now() + wait, note, h.instance);
      try {
        await this.#sync(h);
        done(AGAIN_MS, '');
      } catch (err) {
        const status = (err as { status?: number }).status;
        const note = status === 401 ? 'Its server does not accept the token. Set COACTOS_AGENTS_TOKEN there.' : status === 404 ? 'Its server has no hosted agents yet. It needs a newer version of CoActOS.' : words(err);
        if (note !== h.note) this.#log(`${h.instance}: ${note}`);
        done(REST_MS, note);
      }
    }));
  }

  async #sync(h: HostRow): Promise<void> {
    const limits: HostingLimits = { slots: h.slots, mostRunCents: h.most_run_cents, mostMonthCents: h.most_month_cents };
    const mine = () => this.#store.all().filter((a) => a.instance === h.instance || (a.order_id !== null && a.instance === null));
    const has: HostReport['has'] = [];
    for (const a of mine()) {
      if (a.instance) has.push({ id: a.order_id, did: await this.#did(a), version: a.version, ...(a.edited || !a.order_id ? { settings: toSettings(a) } : {}) });
    }
    const failed = this.#failed.get(h.instance) ?? [];
    this.#failed.delete(h.instance);
    let plan: HostPlan;
    try {
      plan = await new InstanceClient(h.instance).agentHostSync(await this.token(h), { limits, has, failed });
    } catch (err) {
      this.#failed.set(h.instance, failed);
      throw err;
    }
    for (const a of mine()) if (a.edited && has.some((x) => x.id === a.order_id && x.settings)) this.#store.set(a.id, { edited: 0 });

    const leaving = new Set(plan.agents.filter((p) => p.want === 'remove').map((p) => p.id));
    for (const p of plan.agents) {
      const a = mine().find((x) => x.order_id === p.id) ?? (p.did && has.some((x) => x.id === null && x.did === p.did) ? await this.#byDid(mine(), p.did) : undefined);
      try {
        if (p.want === 'make') await this.#make(h, limits, p, a, leaving);
        else if (p.want === 'remove') { if (a) await this.#remove(a); }
        else if (!a) this.#fail(h, p.id, 'Its keys are not at the agent service.');
        else this.#keep(h, p, a);
      } catch (err) {
        this.#log(`${p.name}, for ${h.instance}: ${words(err)}`); // tried again the next time
      }
    }
  }

  async #make(h: HostRow, limits: HostingLimits, p: HostPlan['agents'][number], half: AgentRow | undefined, leaving: Set<string>): Promise<void> {
    if (half) await this.#store.remove(half.id); // it was interrupted before it had asked to join
    let settings: HostingSettings;
    try {
      settings = checkHosting(p.settings, limits);
      if (this.#store.all().filter((a) => a.instance === h.instance && !leaving.has(a.order_id ?? '')).length >= h.slots) throw new Error('This organization has no room for another agent.');
      if (this.#store.taken(p.name, h.instance)) throw new Error(`There is already an agent called ${p.name}.`);
      if (!p.link || new URL(new URL(p.link).searchParams.get('instance') ?? '').origin !== h.instance) throw new Error('Its server gave a link for another address. Check COACTOS_PUBLIC_URL there.');
    } catch (err) {
      return this.#fail(h, p.id, words(err));
    }
    try {
      await this.#store.create({ ...DEFAULTS, name: p.name, about: p.about, ...fromSettings(settings, this.#now()) }, p.link, { id: p.id, version: p.version });
      this.#log(`${p.name}: made for ${h.instance}. Its sponsor now has to sign.`);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === undefined || status >= 500 || status === 429) throw err;
      this.#fail(h, p.id, words(err));
    }
  }

  #keep(h: HostRow, p: HostPlan['agents'][number], a: AgentRow): void {
    if (!a.instance || !a.order_id) this.#store.set(a.id, { instance: h.instance, order_id: p.id, version: p.version, edited: 0 });
    if (!a.order_id || a.version === p.version) return;
    try {
      const s = checkHosting(p.settings, { slots: h.slots, mostRunCents: h.most_run_cents, mostMonthCents: h.most_month_cents });
      const same = s.schedule === a.schedule;
      const { next_at, ...rest } = fromSettings(s, this.#now());
      this.#store.set(a.id, { ...rest, ...(same ? {} : { next_at }), version: p.version, edited: 0, look_at: 0 });
      this.#log(`${a.name}: its settings were changed in the app`);
    } catch (err) {
      this.#fail(h, p.id, words(err));
    }
  }

  async #remove(a: AgentRow): Promise<void> {
    if (this.#db.prepare('SELECT 1 FROM runs WHERE agent_id = ? AND ended_at IS NULL').get(a.id)) {
      this.#store.set(a.id, { held: 1, wake: 0 }); // stops what it is doing; its keys go once that has ended
      return;
    }
    if (a.access) await this.#forget(a).catch((err) => this.#log(`${a.name}: its sign-in at Anthropic was not deleted, and stops working within 15 minutes: ${words(err)}`));
    await this.#store.remove(a.id);
    this.#log(`${a.name}: ended in the app, so its keys are deleted`);
  }

  #fail(h: HostRow, id: string, error: string): void {
    this.#failed.set(h.instance, [...(this.#failed.get(h.instance) ?? []), { id, error }]);
  }

  /** What its server knows this service by. */
  async token(h: HostRow): Promise<string> {
    const key = Buffer.from(h.sealed_token).toString('base64');
    let t = this.#tokens.get(key);
    if (!t) this.#tokens.set(key, t = (await this.#store.openFor(about(h.instance), h.sealed_token)).toString('base64url'));
    return t;
  }

  async #did(a: AgentRow): Promise<string> {
    let did = this.#dids.get(a.id);
    if (!did) this.#dids.set(a.id, did = await (await this.#store.client(a)).did());
    return did;
  }

  async #byDid(all: AgentRow[], did: string): Promise<AgentRow | undefined> {
    for (const a of all) if (await this.#did(a) === did) return a;
    return undefined;
  }
}
