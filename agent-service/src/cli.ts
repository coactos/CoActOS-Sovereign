/**
 * The agent service and the commands to look after it. See README.md.
 */
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentStore, DEFAULTS, type Settings } from './agent-store.js';
import { ClaudeRunner } from './claude-runner.js';
import { googleMasterKey } from './google-kms.js';
import { openDb, type AgentRow, type RunRow } from './db.js';
import { fileMasterKey, newKey, type MasterKey } from './keys.js';
import { Control } from './control.js';
import { Hosting } from './hosting.js';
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
  serve <organization's address> [options]          let its members get agents here in the app; prints the token its server needs
  served                                            the organizations that may, and what they use
  link <control plane's address> <code>             take the limits of organizations from there, and show there what they use
  unlink                                            stop doing so; the limits stay as they are
  ceiling <dollars>|none                            the most all agents here together may spend in a month
  unserve <organization's address>                  no new agents or changes from its app; the agents it has go on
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
  --agents <number>            how many agents an organization may have here at a time (serve only)
  --most-run <dollars>         the most its members may allow for one run, default 1 (serve only)
  --most-month <dollars>       the most they may allow for one agent in a month, default 10 (serve only)
  --new-token                  replace the token of its server (serve only)
  --web <sites>                the websites it may search and read: "example.com,example.org", "any" or "none" (default)

The data is in AGENTS_DIR (default ~/coactos-agents). The master key is in Google Cloud KMS if AGENTS_KMS_KEY names one there,
with the service account's file in GOOGLE_APPLICATION_CREDENTIALS. Otherwise it is in AGENTS_MASTER_KEY_FILE (default ~/.coactos-agents.key).`;

const EVERY_MS = 20_000;
const from = process.env.INIT_CWD ?? process.cwd(); // npm runs scripts from the workspace's own folder
const dir = resolve(from, process.env.AGENTS_DIR ?? join(homedir(), 'coactos-agents'));
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

type Options = { [name: string]: string | undefined };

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
  const { values: { 'new-token': newToken, ...values }, positionals: [command, ...rest] } = parseArgs({
    allowPositionals: true,
    options: { about: text, instructions: text, model: text, 'claude-agent': text, 'run-limit': text, 'month-limit': text, schedule: text, zone: text, web: text, agents: text, 'most-run': text, 'most-month': text, 'new-token': { type: 'boolean' } },
  });
  const needs = { add: 2, adopt: 2, list: 0, runs: 1, set: 1, wake: 1, hold: 1, release: 1, remove: 1, serve: 1, served: 0, unserve: 1, link: 2, unlink: 0, ceiling: 1, run: 0, health: 0, check: 0 }[command ?? ''];
  if (needs === undefined || rest.length !== needs) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const file = join(dir, 'agents.db');
  const fresh = !existsSync(file);
  if (fresh && command === 'health') throw new Error('The service has never run here.');
  const db = openDb(file);
  const master = masterKey(!db.prepare('SELECT 1 FROM agents UNION ALL SELECT 1 FROM hosts LIMIT 1').get());
  const store = new AgentStore(db, join(dir, 'identities'), master, { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }) });
  const note = { get: (k: string) => (db.prepare('SELECT value FROM notes WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null, set: (k: string, v: string) => { db.prepare('INSERT INTO notes (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(k, v); } };
  const service = () => new Service(db, store, new ClaudeRunner(note), { atOnce: Number(process.env.AGENTS_AT_ONCE) || 5 });

  const hosting = new Hosting(db, store, (a) => new ClaudeRunner(note).forget(JSON.parse(a.access!)));

  const control = () => new Control(db, store, hosting, new Service(db, store, null as never), note);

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
      store.set(a.id, { ...s, look_at: 0, ...(a.order_id ? { edited: 1 } : {}) });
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
    case 'serve': {
      if (!/^\d{1,3}$/.test(values.agents ?? '')) throw new Error('Say how many agents it may have, such as --agents 1.');
      const limits = { slots: Number(values.agents), mostRunCents: cents(values['most-run'] ?? '1', 'most-run'), mostMonthCents: cents(values['most-month'] ?? '10', 'most-month') };
      if (limits.mostRunCents < 5 || limits.mostMonthCents < limits.mostRunCents) throw new Error('--most-run must be at least 0.05, and --most-month no less than that.');
      const r = await hosting.serve(rest[0], limits, newToken);
      console.log(`${r.instance} may have ${limits.slots} agent${limits.slots === 1 ? '' : 's'}, each at most ${dollars(limits.mostRunCents)} a run and ${dollars(limits.mostMonthCents)} a month: up to ${dollars(limits.slots * limits.mostMonthCents)} a month in all.`);
      if (r.token) console.log(`\nPut this line in the .env file of that organization's server and restart it. It is secret, and is not shown again:\n\nCOACTOS_AGENTS_TOKEN=${r.token}`);
      break;
    }
    case 'served': {
      const month = new Date().toISOString().slice(0, 7);
      const s = new Service(db, store, null as never);
      console.log(hosting.all().map((h) => {
        const agents = store.all().filter((a) => a.instance === h.instance);
        return `${h.instance}\n  ${agents.length} of ${h.slots} agents, ${dollars(s.spentBy(h.instance, month))} of ${dollars(h.slots * h.most_month_cents)} this month${h.note ? `\n  note: ${h.note}` : ''}${h.managed ? '\n  set at the control plane' : ''}`;
      }).join('\n\n') || 'No organization can get agents here in its app yet. See `serve`.');
      const most = s.ceiling();
      const link = control().linked();
      console.log(`\nAll agents together: ${dollars(s.spentAll(month))}${most === null ? ' this month, with no ceiling. See `ceiling`.' : ` of ${dollars(most)} this month`}`);
      if (link) console.log(`Control plane: ${link.url}${link.note ? `\n  note: ${link.note}` : ''}`);
      break;
    }
    case 'link': {
      const url = await control().link(rest[0], rest[1]);
      const s = new Service(db, store, null as never);
      if (s.ceiling() === null) note.set('ceiling', '5000');
      console.log(`Connected to ${url}. Organizations can be given agents there from now on.\nAll agents here together may spend at most ${dollars(s.ceiling()!)} in a month, whatever is set there. Change that with \`ceiling\`.`);
      break;
    }
    case 'unlink': control().unlink(); console.log('Not connected any more. The limits stay as they are, and `serve` changes them here.'); break;
    case 'ceiling': {
      note.set('ceiling', rest[0] === 'none' ? '' : String(cents(rest[0], 'ceiling')));
      console.log(rest[0] === 'none' ? 'There is no ceiling any more. Each agent and organization still has its own limit.' : `All agents here together may spend at most ${dollars(cents(rest[0], 'ceiling'))} in a month.`);
      break;
    }
    case 'unserve': {
      const instance = new URL(rest[0].includes('://') ? rest[0] : `https://${rest[0]}`).origin;
      if (hosting.all().some((h) => h.instance === instance && h.managed)) throw new Error('Its limits come from the control plane. Change them there.');
      if (!db.prepare('DELETE FROM hosts WHERE instance = ?').run(instance).changes) throw new Error(`${instance} is not on the list.`);
      console.log(`${instance} can get no new agents here. Those it has go on; use \`hold\` or \`remove\` for each.`);
      break;
    }
    case 'run': {
      const [first] = store.all();
      if (first) await master.open(Buffer.from(first.sealed_key), first.id); // better to stop here than to fail for every agent
      const s = service();
      const c = control();
      if (!s.claim()) throw new Error('The service is already running with this data. If it was just killed, try again in three minutes.');
      let stop: (() => void) | null = null;
      let stopping = false;
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { stopping = true; stop?.(); });
      console.log(`Looking after ${store.all().length} agent${store.all().length === 1 ? '' : 's'}. Stop with Control-C; a run that has begun goes on, and is picked up again at the next start.`);
      while (!stopping) {
        if (!s.claim()) throw new Error('Another copy of the service took over.');
        await c.tick();
        await hosting.tick();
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
