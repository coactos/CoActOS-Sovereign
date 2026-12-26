/** The commands, run as a person would, on an agent taken over from the helper program. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer } from '@coactos/vta-core';
import { AgentClient, InstanceClient } from '@coactos/client-core';
import { startInstance, type RunningInstance } from '../../server/test/helpers.ts';
import { deviceWithVta } from '../../server/scripts/device-sim.ts';
import { FakeAnthropic } from './fake-anthropic.ts';

const dir = mkdtempSync(join(tmpdir(), 'coactos-cli-'));
const bin = fileURLToPath(new URL('../bin/agents.mjs', import.meta.url));
let inst: RunningInstance;
let ai: FakeAnthropic;
let env: NodeJS.ProcessEnv;
const run = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
  execFile(process.execPath, ['--no-warnings', bin, ...args], { env, cwd: dir }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, out: stdout + stderr }));
});

before(async () => {
  [inst, ai] = [await startInstance('cli.example.com'), await new FakeAnthropic().start()];
  env = { ...process.env, INIT_CWD: dir, AGENTS_DIR: join(dir, 'data'), AGENTS_MASTER_KEY_FILE: join(dir, 'master.key'), ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: ai.url };
  const ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('CLI Co-op'), 'Ada');
  const api = new InstanceClient(inst.url);
  // What server/scripts/agent.ts leaves in its folder.
  mkdirSync(join(dir, 'old'));
  const secrets: Record<string, string> = {};
  const db = new SqliteDataSource(join(dir, 'old', 'trust.db'));
  const vta = await EmbeddedVtaLayer.open(db, { get: async (k) => secrets[k] ?? null, set: async (k, v) => { secrets[k] = v; }, delete: async (k) => { delete secrets[k]; } });
  await vta.createVta('Robin');
  await new AgentClient(vta).connect((await api.createAgentLink(await ada.client.accessToken(inst.url))).link, 'Robin');
  await ada.client.signRequest(inst.url, (await api.agents(await ada.client.accessToken(inst.url))).agents[0].toSign!);
  await db.close();
  writeFileSync(join(dir, 'old', 'secrets.json'), JSON.stringify(secrets));
  writeFileSync(join(dir, 'old', 'organization.json'), JSON.stringify({ instance: inst.url }));
});
after(async () => { await inst.close(); await ai.close(); rmSync(dir, { recursive: true, force: true }); });

test('an agent is taken over, looked after, and removed', async () => {
  assert.equal((await run('health')).code, 1);
  assert.match((await run('check')).out, /master key works \(a file[^]*Anthropic works/);
  const adopted = await run('adopt', 'old', 'Robin', '--schedule', 'weekdays 09:00', '--zone', 'America/New_York', '--run-limit', '0.25');
  assert.equal(adopted.code, 0, adopted.out);
  assert.equal(statSync(join(dir, 'master.key')).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'data')).mode & 0o777, 0o700);
  const [listed, twice, wrong, unknown] = await Promise.all([run('list'), run('adopt', 'old', 'robin'), run('set', 'Robin', '--month-limit', 'lots'), run('wake', 'Nobody')]);
  assert.match(listed.out, /\$0\.00 of \$10\.00, 0 runs, at most \$0\.25 each/);
  assert.match(listed.out, /weekdays 09:00 America\/New_York/);
  assert.match(twice.out, /already an agent called/);
  assert.match(wrong.out, /amount in dollars/);
  assert.match(unknown.out, /no agent called Nobody/);
  assert.equal((await run('wake', 'Robin')).code, 0);

  const service = spawn(process.execPath, ['--no-warnings', bin, 'run'], { env, cwd: dir });
  let said = '';
  service.stdout.on('data', (d) => { said += d; });
  service.stderr.on('data', (d) => { said += d; });
  const ended = new Promise<number | null>((r) => service.on('close', r));
  for (let i = 0; i < 100 && !/starts, for asked to by hand/.test(said); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(said, /Robin: starts, for asked to by hand, with up to \$0\.25/);
  assert.match((await run('health')).out, /is running/);
  assert.match((await run('run')).out, /already running/);
  service.kill('SIGTERM');
  assert.equal(await ended, 0, said);
  assert.match((await run('runs', 'Robin')).out, /working +up to \$0\.25/);
  assert.match((await run('remove', 'Robin')).out, /working now/);
});

test('an organization is let in with a token of its own, which is shown once', async () => {
  assert.match((await run('serve', 'org.example.com')).out, /how many agents/);
  assert.match((await run('serve', 'http://org.example.com', '--agents', '1')).out, /https/);
  const first = await run('serve', 'org.example.com', '--agents', '2', '--most-month', '5');
  assert.match(first.out, /https:\/\/org\.example\.com may have 2 agents, each at most \$1\.00 a run and \$5\.00 a month: up to \$10\.00/);
  assert.match(first.out, /^COACTOS_AGENTS_TOKEN=[\w-]{43}$/m);
  const again = await run('serve', 'org.example.com', '--agents', '3');
  assert.equal(again.code, 0, again.out);
  assert.ok(!/TOKEN/.test(again.out));
  assert.match((await run('served')).out, /0 of 3 agents, \$0\.00 of \$30\.00/);
  assert.equal((await run('unserve', 'org.example.com')).code, 0);
  assert.match((await run('served')).out, /No organization/);
});

test('the ceiling for all agents together is set here', async () => {
  assert.match((await run('served')).out, /no ceiling/);
  assert.match((await run('ceiling', 'lots')).out, /amount in dollars/);
  assert.equal((await run('ceiling', '20')).code, 0);
  assert.match((await run('served')).out, /together: \$\d\.\d\d of \$20\.00 this month/);
  assert.equal((await run('ceiling', 'none')).code, 0);
  assert.match((await run('served')).out, /no ceiling/);
});
