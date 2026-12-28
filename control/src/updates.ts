/**
 * Updating an organization's server: fetch the new version, stop, copy everything, start, check.
 * If the new version does not come up, the copy and the old version are put back.
 *
 * One at a time on this computer. Each step is written down before it is taken, so an update
 * that was cut off (this service restarted) is finished or undone at the next start.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type ControlDb, type TenantRow } from './db.js';
import { isTimeZone, nextAtNight, type LastUpdate } from './nightly.js';
import { compare, isVersion, type Release, type Releases } from './releases.js';
import { CtlError } from './types.js';

export type UpdateStep = 'waiting' | 'fetch' | 'copy' | 'start' | 'back';
export interface UpdateJob {
  from: string; to: string; state: 'running' | 'done' | 'failed'; step: UpdateStep; startedAt: number; endedAt: number | null;
  /** Said to admins. The details are in this service's own log. */
  error: string | null;
  /** Started at night, by nobody. */
  automatic: boolean;
}
export interface UpdateView { version: string; /** Null: nothing newer. */ newest: string | null; security: boolean; releases: Release[]; job: UpdateJob | null;
  /** At night by itself. Null when this host does not do that. */
  nightly: { on: boolean; timeZone: string } | null }

/** What is done to the server itself (see provision.ts). `id` tells one update of a server from another. */
export interface UpdateHost {
  /** The version it runs now, or null when it does not answer. */
  current(t: TenantRow): Promise<string | null>;
  /** Gets the new version ready. The server goes on as it is. */
  fetch(t: TenantRow, version: string, id: number): Promise<void>;
  /** Stops the server and copies its data and keys. */
  copy(t: TenantRow, id: number): Promise<void>;
  /** Starts the version that was fetched. */
  start(t: TenantRow, id: number): Promise<void>;
  /** Waits until this version answers. False when it has not after a while. */
  answers(t: TenantRow, version: string): Promise<boolean>;
  /** The old version with the copied data, or as it is when nothing was copied yet. */
  back(t: TenantRow, id: number): Promise<void>;
}

const CHECK_EVERY_MS = 30 * 60_000;
/** Someone who opens a page that offers updates gets news at most this old, and waits for it at most so long. */
const FRESH_MS = 2 * 60_000;
const PATIENCE_MS = 4000;
interface JobRow { id: number; domain: string; from_version: string; to_version: string; state: UpdateJob['state']; step: UpdateStep; error: string | null; started_at: number; ended_at: number | null; automatic: number }

export interface Updates {
  newest(): string;
  /** Looks for a new release, unless that was done just now. */
  fresh(): Promise<void>;
  view(t: TenantRow): UpdateView;
  /** Starts an update and returns without waiting for it. */
  begin(t: TenantRow, version?: string, automatic?: boolean): UpdateJob;
  /** Starts the update that is due now, if it is night somewhere. */
  night(): void;
  busy(domain: string): boolean;
  /** Runs something else that restarts servers when no update is under way. */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
  /** Everything that is under way now. */
  settled(): Promise<void>;
}

export function addUpdates(app: FastifyInstance, db: ControlDb, deps: {
  host?: UpdateHost; releases?: () => Promise<Releases>; atLeast: string;
  tenant(domain: string): TenantRow | undefined;
  /** The organization's own server, or whoever runs this. */
  guard(req: FastifyRequest): Promise<void>;
  /** Everyone here, and the time zone of those that have not said theirs. Absent: nothing updates itself. */
  nightly?: { tenants(): TenantRow[]; zone: string; /** Nobody was watching. */ failed(t: TenantRow, to: string, error: string): void };
}): Updates {
  /** `since` is when this service first saw it. */
  let known: Releases & { since?: number } = { newest: deps.atLeast, list: [] };
  const kept = db.raw.prepare("SELECT value FROM settings WHERE key = 'releases'").get() as { value: string } | undefined;
  if (kept) known = JSON.parse(kept.value) as typeof known;
  let lookedAt = 0;
  let looking: Promise<void> | null = null;
  const lookNow = async () => {
    lookedAt = Date.now();
    try {
      const found = await deps.releases!();
      known = { ...found, since: found.newest === known.newest && known.since ? known.since : Date.now() };
      db.raw.prepare("INSERT INTO settings (key, value) VALUES ('releases', ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(JSON.stringify(known));
    } catch (e) { console.error('[control] could not look for a new release:', (e as Error).message); }
  };
  const look = () => (looking ??= lookNow().finally(() => { looking = null; }));
  const fresh = async () => {
    if (!deps.releases || (!looking && Date.now() - lookedAt < FRESH_MS)) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([look(), new Promise<void>((ok) => { timer = setTimeout(ok, PATIENCE_MS); })]);
    clearTimeout(timer);
  };
  if (deps.releases) {
    const timer = setInterval(() => void look(), CHECK_EVERY_MS);
    timer.unref();
    app.addHook('onReady', async () => { void look(); });
    app.addHook('onClose', async () => clearInterval(timer));
  }
  const newest = () => (compare(known.newest, deps.atLeast) > 0 ? known.newest : deps.atLeast);

  const row = (domain: string) => db.raw.prepare('SELECT * FROM updates WHERE domain = ?').get(domain) as unknown as JobRow | undefined;
  const job = (domain: string): UpdateJob | null => {
    const r = row(domain);
    return r ? { from: r.from_version, to: r.to_version, state: r.state, step: r.step, error: r.error, automatic: r.automatic === 1, startedAt: r.started_at, endedAt: r.ended_at } : null;
  };
  const step = (domain: string, s: UpdateStep) => { db.raw.prepare('UPDATE updates SET step = ? WHERE domain = ?').run(s, domain); };
  const end = (domain: string, state: 'done' | 'failed', error: string | null = null) => {
    db.raw.prepare('UPDATE updates SET state = ?, error = ?, ended_at = ? WHERE domain = ?').run(state, error, Math.floor(Date.now() / 1000), domain);
    const r = row(domain);
    const t = state === 'failed' && r?.automatic ? deps.tenant(domain) : undefined;
    if (t) deps.nightly?.failed(t, r!.to_version, error ?? 'The update did not work.');
  };

  let last: Promise<unknown> = Promise.resolve();
  const exclusive = <T,>(fn: () => Promise<T>): Promise<T> => {
    const mine = last.then(fn);
    last = mine.catch(() => {});
    return mine;
  };

  const undo = async (t: TenantRow, id: number, why: string) => {
    step(t.domain, 'back');
    try {
      await deps.host!.back(t, id);
      if (!(await deps.host!.answers(t, t.version))) throw new Error(`version ${t.version} does not answer`);
      end(t.domain, 'failed', why);
    } catch (e) {
      console.error(`[control] ${t.domain}: PUTTING BACK FAILED, look at it now:`, e);
      end(t.domain, 'failed', 'The update did not work, and the server did not come back by itself. Whoever hosts it has to look at it.');
    }
  };

  /** From the step an update had reached, or from its beginning. */
  const work = async (domain: string, resumed: boolean): Promise<void> => {
    let t = deps.tenant(domain);
    const j = row(domain);
    if (!t || !j || j.state !== 'running') return;
    const host = deps.host!;
    if (resumed && (j.step === 'waiting' || j.step === 'fetch')) return end(domain, 'failed', 'The update was interrupted before anything changed. You can start it again.');
    if (resumed && (j.step === 'copy' || j.step === 'back')) return undo(t, j.id, 'The update was interrupted, and everything was put back as it was. You can start it again.');
    try {
      if (!resumed) {
        // Someone may have changed its version by hand. Going back has to end where it really was.
        const real = await host.current(t);
        if (isVersion(real) && real !== t.version) {
          db.raw.prepare('UPDATE tenants SET version = ? WHERE domain = ?').run(real, domain);
          db.raw.prepare('UPDATE updates SET from_version = ? WHERE domain = ?').run(real, domain);
          t = deps.tenant(domain)!;
          if (compare(real, j.to_version) >= 0) return end(domain, 'done');
        }
        step(domain, 'fetch');
        try { await host.fetch(t, j.to_version, j.id); } catch (e) {
          console.error(`[control] ${domain}: ${j.to_version} could not be fetched:`, e);
          return end(domain, 'failed', 'The new version could not be fetched. Nothing has changed. Try again later.');
        }
        step(domain, 'copy');
        await host.copy(t, j.id);
        step(domain, 'start');
      }
      await host.start(t, j.id);
      if (!(await host.answers(t, j.to_version))) throw new Error(`version ${j.to_version} does not answer`);
    } catch (e) {
      console.error(`[control] ${domain}: update to ${j.to_version} failed, putting ${t.version} back:`, e);
      return undo(t, j.id, `Version ${j.to_version} did not start properly, so version ${t.version} was put back with all its data.`);
    }
    db.raw.prepare('UPDATE tenants SET version = ?, upgraded_at = unixepoch() WHERE domain = ?').run(j.to_version, domain);
    end(domain, 'done');
    console.log(`[control] ${domain}: updated from ${j.from_version} to ${j.to_version}`);
  };

  const busy = (domain: string) => row(domain)?.state === 'running';
  const begin = (t: TenantRow, version = newest(), automatic = false): UpdateJob => {
    if (!deps.host) throw new CtlError(501, 'Updating is not set up on this host.');
    if (!isVersion(version)) throw new CtlError(400, 'That is not a version.');
    if (t.status === 'suspended' || t.status === 'provisioning') throw new CtlError(409, 'This organization’s server is not running.');
    if (busy(t.domain)) throw new CtlError(409, 'An update is already under way.');
    if (compare(version, t.version) <= 0) throw new CtlError(409, `The server is already on version ${t.version}.`);
    db.raw.prepare(
      `INSERT INTO updates (domain, from_version, to_version, automatic) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET id = id + 1, from_version = excluded.from_version, to_version = excluded.to_version, automatic = excluded.automatic, state = 'running', step = 'waiting', error = NULL, started_at = unixepoch(), ended_at = NULL`,
    ).run(t.domain, t.version, version, automatic ? 1 : 0);
    void exclusive(() => work(t.domain, false)).catch((e) => { console.error('[control] update:', e); end(t.domain, 'failed', 'The update did not work.'); });
    return job(t.domain)!;
  };

  if (deps.host) {
    for (const { domain } of db.raw.prepare("SELECT domain FROM updates WHERE state = 'running'").all() as Array<{ domain: string }>) {
      void exclusive(() => work(domain, true)).catch((e) => { console.error('[control] update:', e); end(domain, 'failed', 'The update did not work.'); });
    }
  }

  const nightly = deps.host && deps.releases ? deps.nightly : undefined;
  const night = () => {
    // Only what was found on GitHub, where a release is known to be complete.
    if (!nightly || !known.since || newest() !== known.newest) return;
    const jobs = db.raw.prepare('SELECT domain, to_version, state, step, ended_at FROM updates').all() as unknown as LastUpdate[];
    const t = nextAtNight({ tenants: nightly.tenants(), jobs, newest: known.newest, since: known.since, releases: known.list, zone: nightly.zone, now: Date.now() });
    if (t) begin(t, known.newest, true);
  };
  if (nightly) {
    const timer = setInterval(() => { try { night(); } catch (e) { console.error('[control] nightly updates:', e); } }, 60_000);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }

  const view = (t: TenantRow): UpdateView => {
    const to = newest();
    const newer = compare(to, t.version) > 0;
    const releases = newer ? known.list.filter((r) => compare(r.version, t.version) > 0 && compare(r.version, to) <= 0).sort((a, b) => compare(b.version, a.version)) : [];
    return { version: t.version, newest: newer ? to : null, security: releases.some((r) => r.security), releases, job: job(t.domain),
      nightly: nightly ? { on: t.auto_update === 1, timeZone: t.time_zone ?? nightly.zone } : null };
  };

  const find = (domain: string): TenantRow => {
    const t = deps.tenant(domain);
    if (!t) throw new CtlError(404, 'No such tenant.');
    return t;
  };
  app.get<{ Params: { domain: string } }>('/api/v1/tenants/:domain/update', { preHandler: deps.guard }, async (req) => { await fresh(); return view(find(req.params.domain)); });
  // The version is the one the admin saw and read about: if there is a newer one by now, they see that first.
  app.post<{ Params: { domain: string }; Body: { version?: unknown } | null }>('/api/v1/tenants/:domain/update', { preHandler: deps.guard }, async (req) => {
    const t = find(req.params.domain);
    if (req.body?.version !== newest()) throw new CtlError(409, 'There is a newer version by now. Look at what is new, and try again.');
    begin(t);
    return view(t);
  });

  app.put<{ Params: { domain: string }; Body: { nightly?: unknown; timeZone?: unknown } | null }>('/api/v1/tenants/:domain/update', { preHandler: deps.guard }, async (req) => {
    const t = find(req.params.domain);
    const { nightly: on, timeZone } = req.body ?? {};
    if ((on !== undefined && typeof on !== 'boolean') || (timeZone !== undefined && !isTimeZone(timeZone))) throw new CtlError(400, 'That is not a setting for updates.');
    if (on !== undefined) db.raw.prepare('UPDATE tenants SET auto_update = ? WHERE domain = ?').run(on ? 1 : 0, t.domain);
    if (timeZone !== undefined) db.raw.prepare('UPDATE tenants SET time_zone = ? WHERE domain = ?').run(timeZone as string, t.domain);
    return view(find(t.domain));
  });

  return { newest, fresh, view, begin, night, busy, exclusive, settled: async () => { await last; } };
}
