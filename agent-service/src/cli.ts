/**
 * The agent service and the commands to look after it. See README.md.
 */
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentStore, type Settings } from './agent-store.js';
import { ClaudeRunner } from './claude-runner.js';
import { googleMasterKey } from './google-kms.js';
import { openDb, type AgentRow, type RunRow } from './db.js';
import { fileMasterKey, newKey, type MasterKey } from './keys.js';
import { nextTime, readSchedule } from './schedule.js';
import { Service } from './service.js';

const USAGE = `usage:
  add <coactos://agent?... link> <name> [options]   make an agent and ask to join; the member who made the link signs on their phone
  adopt <folder> <name> [options]                   take over an agent from the helper program's folder
  list                                              every agent, what it used this month and how it stands
  runs <name>                                       its last 20 runs, with their cost
  set <name> [options]                              change its settings
  wake <name>                                       work now, also if it was held
  hold <name> | release <name>                      stop it from working, or let it work again
  remove <name>                                     delete its keys here for good
  run                                               keep the agents working until stopped
  health                                            say whether \`run\` is alive
  check                                             try the master key and the sign-in at Anthropic; uses no AI

options:
  --about "<what it does>"     shown to its sponsor (add only)
  --instructions <file>        a text file that says how it should work, or - to paste it in
  --model <id>                 default claude-sonnet-5-6
  --claude-agent <agent_...>   use this agent from Claude Managed Agents, with its own model and instructions ("none" to stop)
  --run-limit <dollars>        the most one run may cost, default 0.50
  --month-limit <dollars>      the most a calendar month may cost, default 10
  --schedule "<when>"          "daily 09:00", "weekdays 09:00", "mon,thu 14:30" or "none"
  --zone <time zone>           default ${Intl.DateTimeFormat().resolvedOptions().timeZone}
  --web <sites>                the websites it may search and read: "example.com,example.org", "any" or "none" (default)

The data is in AGENTS_DIR (default ~/coactos-agents). The master key is in Google Cloud KMS if AGENTS_KMS_KEY names one there,
with the service account's file in GOOGLE_APPLICATION_CREDENTIALS. Otherwise it is in AGENTS_MASTER_KEY_FILE (default ~/.coactos-agents.key).`;

const EVERY_MS = 20_000;
const from = process.env.INIT_CWD ?? process.cwd(); // npm runs scripts from the workspace's own folder
const dir = resolve(from, process.env.AGENTS_DIR ?? join(homedir(), 'coactos-agents'));
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

type Options = Record<string, string | undefined>;

function cents(text: string, what: string): number {
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) throw new Error(`--${what} must be an amount in dollars, such as 0.50.`);
  return Math.round(Number(text) * 100);
}

/** The settings that were given, checked. */
function settings(o: Options): Partial<Settings> {
  const s: Partial<Settings> = {};
  if (o.instructions !== undefined) s.instructions = readFileSync(o.instructions === '-' ? 0 : resolve(from, o.instructions), 'utf8').trim().slice(0, 50_000);
  if (o.model !== undefined) s.model = o.model;
  if (o['claude-agent'] !== undefined) s.existing = o['claude-agent'] === 'none' ? null : o['claude-agent'];
  if (o['run-limit'] !== undefined) {
    s.run_cents = cents(o['run-limit'], 'run-limit');
    if (s.run_cents < 5) throw new Error('--run-limit must be at least 0.05.');
  }
  if (o['month-limit'] !== undefined) s.month_cents = cents(o['month-limit'], 'month-limit');
  if (o.schedule !== undefined) {
    s.schedule = o.schedule === 'none' ? null : readSchedule(o.schedule, o.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    s.next_at = s.schedule ? nextTime(s.schedule, new Date()).getTime() : null;
  }
  if (o.web !== undefined) {
    const sites = o.web === 'none' ? [] : o.web.split(',').map((x) => x.trim().toLowerCase());
    if (o.web !== 'any' && sites.some((x) => !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(x))) throw new Error('--web takes site names such as example.com, with commas between them, or "any" or "none".');
    s.web = o.web === 'any' ? 'any' : sites.join(',');
  }
  return s;
}

function masterKey(mayCreate: boolean): MasterKey {
  const { AGENTS_KMS_KEY: key, GOOGLE_APPLICATION_CREDENTIALS: account, AGENTS_MASTER_KEY_FILE: file } = process.env;
  if (key) {
    if (!account) throw new Error('GOOGLE_APPLICATION_CREDENTIALS must name the service account\'s key file.');
    return googleMasterKey(key, resolve(from, account));
  }
  if (process.env.AGENTS_NEED_KMS) throw new Error('AGENTS_KMS_KEY is not set. Here the master key must be in Google Cloud KMS.');
  return fileMasterKey(resolve(from, file ?? join(homedir(), '.coactos-agents.key')), mayCreate);
}

const DEFAULTS: Omit<Settings, 'name'> = { about: '', model: 'claude-sonnet-5-6', instructions: '', existing: null, run_cents: 50, month_cents: 1000, schedule: null, web: '', next_at: null };

function describe(a: AgentRow, used: { cents: number; runs: number }): string {
  const lines = [
    `${a.name}${a.held ? ' (held)' : ''}, at ${a.instance ?? 'no organization yet'}`,
    `  this month: ${dollars(used.cents)} of ${dollars(a.month_cents)}, ${used.runs} run${used.runs === 1 ? '' : 's'}, at most ${dollars(a.run_cents)} each`,
    `  runs as: ${a.existing ?? a.model}; web: ${a.web || 'none'}; schedule: ${a.schedule ? `${a.schedule}, next ${new Date(a.next_at!).toLocaleString()}` : 'none'}`,
  ];
  if (a.note) lines.push(`  note: ${a.note}`);
  return lines.join('\n');
}

async function main(): Promise<void> {
  const text = { type: 'string' } as const;
  const { values, positionals: [command, ...rest] } = parseArgs({
    allowPositionals: true,
    options: { about: text, instructions: text, model: text, 'claude-agent': text, 'run-limit': text, 'month-limit': text, schedule: text, zone: text, web: text },
  });
  const needs = { add: 2, adopt: 2, list: 0, runs: 1, set: 1, wake: 1, hold: 1, release: 1, remove: 1, run: 0, health: 0, check: 0 }[command ?? ''];
  if (needs === undefined || rest.length !== needs) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const file = join(dir, 'agents.db');
  const fresh = !existsSync(file);
  if (fresh && command === 'health') throw new Error('The service has never run here.');
  const db = openDb(file);
  const master = masterKey(!db.prepare('SELECT 1 FROM agents LIMIT 1').get());
  const store = new AgentStore(db, join(dir, 'identities'), master, { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }) });
  const note = { get: (k: string) => (db.prepare('SELECT value FROM notes WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null, set: (k: string, v: string) => { db.prepare('INSERT INTO notes (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(k, v); } };
  const service = () => new Service(db, store, new ClaudeRunner(note), { atOnce: Number(process.env.AGENTS_AT_ONCE) || 5 });

  switch (command) {
    case 'add': {
      const name = rest[1].trim();
      const r = await store.create({ ...DEFAULTS, about: values.about ?? '', ...settings(values), name }, rest[0]);
      console.log(`${name} asks to join ${r.orgName}. ${r.sponsor} now has to sign on their phone.\nCheck that the phone shows this code: ${r.code}`);
      break;
    }
    case 'adopt': {
      const folder = resolve(from, rest[0]);
      await store.adopt({ ...DEFAULTS, ...settings(values), name: rest[1].trim() }, folder);
      console.log(`${rest[1].trim()} is in the service now. ${folder} still holds a copy of its keys: delete that folder once you have seen it work.`);
      break;
    }
    case 'list': {
      const all = store.all();
      const month = new Date().toISOString().slice(0, 7);
      const s = new Service(db, store, null as never);
      console.log(all.length ? all.map((a) => describe(a, s.spent(a.id, month))).join('\n\n') : 'There are no agents here yet.');
      break;
    }
    case 'runs': {
      const a = store.named(rest[0]);
      const runs = db.prepare('SELECT * FROM runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT 20').all(a.id) as unknown as RunRow[];
      console.log(runs.map((r) => `${new Date(r.started_at).toLocaleString()}  ${r.state.padEnd(8)} ${r.cost_cents === null ? 'up to ' + dollars(r.limit_cents) : dollars(r.cost_cents)}  for ${r.why}${r.error ? `. ${r.error}` : ''}`).join('\n') || 'No runs yet.');
      break;
    }
    case 'set': {
      const a = store.named(rest[0]);
      const s = settings(values);
      if (values.about !== undefined) throw new Error('What it does was signed by its sponsor, so it cannot be changed here.');
      if (!Object.keys(s).length) throw new Error('Say what to change.');
      store.set(a.id, { ...s, look_at: 0 });
      console.log(`Changed. It counts from its next run.`);
      break;
    }
    case 'wake': store.set(store.named(rest[0]).id, { wake: 1, held: 0, fails: 0 }); console.log('It starts within a minute if the service is running.'); break;
    case 'hold': store.set(store.named(rest[0]).id, { held: 1, wake: 0 }); console.log('It starts nothing new, and what it is doing now is stopped.'); break;
    case 'release': store.set(store.named(rest[0]).id, { held: 0, fails: 0, look_at: 0, note: '' }); console.log('It may work again.'); break;
    case 'remove': {
      const a = store.named(rest[0]);
      if (db.prepare('SELECT 1 FROM runs WHERE agent_id = ? AND ended_at IS NULL').get(a.id)) throw new Error('It is working now. Hold it first, and try again in a minute.');
      if (a.access) await new ClaudeRunner(note).forget(JSON.parse(a.access)).catch((err) => console.error(`Its sign-in at Anthropic was not deleted, and stops working within 15 minutes: ${(err as Error).message}`));
      await store.remove(a.id);
      console.log(`${a.name}'s keys are deleted. It is still a member until its sponsor or an admin ends it in the app.`);
      break;
    }
    case 'health': {
      const lease = note.get('lease');
      const age = lease ? Date.now() - JSON.parse(lease).at : Infinity;
      if (age > 120_000) throw new Error('The service is not running.');
      console.log('The service is running.');
      break;
    }
    case 'check': {
      const key = newKey();
      if (!(await master.open(await master.seal(key, 'check'), 'check')).equals(key)) throw new Error('The master key did not give back what it sealed.');
      const [first] = store.all();
      if (first) await master.open(Buffer.from(first.sealed_key), first.id);
      console.log(`The master key works (${process.env.AGENTS_KMS_KEY ? 'Google Cloud KMS' : 'a file on this computer'}).`);
      await new ClaudeRunner(note).reach();
      console.log('The sign-in at Anthropic works.');
      break;
    }
    case 'run': {
      const [first] = store.all();
      if (first) await master.open(Buffer.from(first.sealed_key), first.id); // better to stop here than to fail for every agent
      const s = service();
      if (!s.claim()) throw new Error('The service is already running with this data. If it was just killed, try again in three minutes.');
      let stop: (() => void) | null = null;
      let stopping = false;
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { stopping = true; stop?.(); });
      console.log(`Looking after ${store.all().length} agent${store.all().length === 1 ? '' : 's'}. Stop with Control-C; a run that has begun goes on, and is picked up again at the next start.`);
      while (!stopping) {
        if (!s.claim()) throw new Error('Another copy of the service took over.');
        await s.tick();
        if (!stopping) await new Promise<void>((r) => { const t = setTimeout(r, EVERY_MS); stop = () => { clearTimeout(t); r(); }; });
      }
      s.release();
      break;
    }
  }
  db.close();
}

await main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
