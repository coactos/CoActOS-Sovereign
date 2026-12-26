/** Agents and their identities: made here, kept sealed, opened only in memory. */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer, type SecretStore } from '@coactos/vta-core';
import { AgentClient, parseCoactosLink } from '@coactos/client-core';
import type { AgentRow } from './db.js';
import { newKey, open, seal, type MasterKey } from './keys.js';

export interface Settings {
  name: string; about: string; model: string; instructions: string; existing: string | null;
  run_cents: number; month_cents: number; schedule: string | null; web: string; next_at: number | null;
}
const COLUMNS = ['name', 'about', 'model', 'instructions', 'existing', 'run_cents', 'month_cents', 'schedule', 'web', 'next_at'] as const;

/** For an agent nothing else is said about. */
export const DEFAULTS: Omit<Settings, 'name'> = { about: '', model: 'claude-sonnet-5-6', instructions: '', existing: null, run_cents: 50, month_cents: 1000, schedule: null, web: '', next_at: null };
const plainUrl = (url: string): string => url.replace(/\/+$/, '');

export class AgentStore {
  readonly #db: DatabaseSync;
  readonly #dir: string;
  readonly #master: MasterKey;
  readonly #open = new Map<string, Promise<{ client: AgentClient; vta: EmbeddedVtaLayer; source: SqliteDataSource }>>();
  readonly #fetch: typeof fetch | undefined;

  /** `dir`: where each agent's own trust database goes. It holds no private keys. */
  constructor(db: DatabaseSync, dir: string, master: MasterKey, opts: { fetch?: typeof fetch } = {}) {
    this.#db = db;
    this.#dir = dir;
    this.#master = master;
    this.#fetch = opts.fetch;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  all(): AgentRow[] {
    return this.#db.prepare('SELECT * FROM agents ORDER BY lower(name)').all() as unknown as AgentRow[];
  }

  /** By its name, or as name@address where two organizations have one of that name. */
  named(name: string): AgentRow {
    const wanted = name.trim().toLowerCase();
    const found = this.all().filter((a) => wanted === a.name.toLowerCase() || (a.instance && wanted === `${a.name.toLowerCase()}@${new URL(a.instance).host}`));
    if (!found.length) throw new Error(`There is no agent called ${name} here.`);
    if (found.length > 1) throw new Error(`There are ${found.length} agents called ${name}. Say which: ${found.map((a) => `"${a.name}@${a.instance ? new URL(a.instance).host : ''}"`).join(' or ')}.`);
    return found[0];
  }

  set(id: string, v: Partial<Omit<AgentRow, 'id' | 'sealed_key'>>): void {
    const keys = Object.keys(v);
    if (keys.length) this.#db.prepare(`UPDATE agents SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(v) as never[], id);
  }

  /** Make a new identity and ask to join with a member's link. That member then signs on their phone. */
  async create(s: Settings, link: string, order?: { id: string; version: number }): Promise<{ orgName: string; sponsor: string; code: string }> {
    const to = parseCoactosLink(link);
    return this.#adding(s, plainUrl('instance' in to ? to.instance : ''), async (id) => {
      if (order) this.set(id, { order_id: order.id, version: order.version });
      const { vta, client } = await this.#opened(id);
      await vta.createVta(s.name);
      const r = await client.connect(link, s.name, s.about);
      this.set(id, { instance: r.instance });
      return r;
    });
  }

  /** Take over an agent whose identity is in a folder of the helper program (server/scripts/agent.ts). The folder stays as it is. */
  async adopt(s: Settings, folder: string): Promise<void> {
    const file = (name: string) => join(folder, name);
    if (!existsSync(file('secrets.json')) || !existsSync(file('organization.json'))) throw new Error(`There is no agent in ${folder}.`);
    const { instance } = JSON.parse(readFileSync(file('organization.json'), 'utf8'));
    await this.#adding(s, plainUrl(instance), async (id) => {
      const from = new DatabaseSync(file('trust.db'));
      try { from.prepare('VACUUM INTO ?').run(this.#path(id)); } finally { from.close(); }
      const secrets = this.#secrets(id);
      for (const [k, v] of Object.entries(JSON.parse(readFileSync(file('secrets.json'), 'utf8')) as Record<string, string>)) await secrets.set(k, v);
      const { client } = await this.#opened(id);
      await client.me(instance); // it can sign in
      this.set(id, { instance });
    });
  }

  async client(a: AgentRow): Promise<AgentClient> {
    return (await this.#opened(a.id)).client;
  }

  /** Delete the agent's keys. Nobody can act as it again. */
  async remove(id: string): Promise<void> {
    const o = this.#open.get(id);
    this.#open.delete(id);
    await (await o?.catch(() => undefined))?.source.close();
    this.#db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    for (const end of ['', '-wal', '-shm']) rmSync(this.#path(id) + end, { force: true });
  }

  /** An agent of this name works for that organization, or is only half set up. */
  taken(name: string, instance: string): boolean {
    return this.all().some((a) => a.name.toLowerCase() === name.toLowerCase() && (a.instance === null || plainUrl(a.instance) === plainUrl(instance)));
  }

  /** Seal or open something that is not an agent's, such as the token shared with an organization's server. */
  sealFor(about: string, value: Buffer): Promise<Buffer> { return this.#master.seal(value, about); }
  openFor(about: string, sealed: Uint8Array): Promise<Buffer> { return this.#master.open(Buffer.from(sealed), about); }

  async #adding<T>(s: Settings, instance: string, make: (id: string) => Promise<T>): Promise<T> {
    if (this.taken(s.name, instance)) throw new Error(`There is already an agent called ${s.name} here.`);
    const id = randomBytes(9).toString('hex');
    this.#db.prepare(`INSERT INTO agents (id, sealed_key, created_at, ${COLUMNS.join(', ')}) VALUES (?, ?, ?, ${COLUMNS.map(() => '?').join(', ')})`)
      .run(id, await this.#master.seal(newKey(), id), Date.now(), ...COLUMNS.map((c) => s[c]));
    try {
      return await make(id);
    } catch (err) {
      await this.remove(id);
      throw err;
    }
  }

  #path(id: string): string {
    return join(this.#dir, `${id}.db`);
  }

  #opened(id: string) {
    let o = this.#open.get(id);
    if (!o) {
      o = (async () => {
        const source = new SqliteDataSource(this.#path(id));
        const vta = await EmbeddedVtaLayer.open(source, this.#secrets(id));
        return { source, vta, client: new AgentClient(vta, this.#fetch ? { fetch: this.#fetch } : {}) };
      })();
      this.#open.set(id, o);
      o.catch(() => this.#open.delete(id)); // so that the next try starts afresh
    }
    return o;
  }

  #secrets(id: string): SecretStore {
    const about = (name: string) => `${id}/${name}`;
    let key: Promise<Buffer> | null = null;
    const own = () => {
      key ??= this.#master.open(Buffer.from((this.#db.prepare('SELECT sealed_key FROM agents WHERE id = ?').get(id) as { sealed_key: Uint8Array }).sealed_key), id);
      key.catch(() => { key = null; });
      return key;
    };
    return {
      get: async (name) => {
        const r = this.#db.prepare('SELECT sealed FROM secrets WHERE agent_id = ? AND name = ?').get(id, name) as { sealed: Uint8Array } | undefined;
        return r ? open(await own(), r.sealed, about(name)).toString('utf8') : null;
      },
      set: async (name, value) => {
        const sealed = seal(await own(), Buffer.from(value, 'utf8'), about(name));
        this.#db.prepare('INSERT INTO secrets (agent_id, name, sealed) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET sealed = excluded.sealed').run(id, name, sealed);
      },
      delete: async (name) => { this.#db.prepare('DELETE FROM secrets WHERE agent_id = ? AND name = ?').run(id, name); },
    };
  }
}
