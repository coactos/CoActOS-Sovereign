import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildApp } from '../src/app.ts';
import { openDb, type TenantRow } from '../src/db.ts';
import { makeUpdateHost, type ProvisionerIO } from '../src/provision.ts';
import { compare, fetchReleases, readReleases, type Releases } from '../src/releases.ts';
import type { UpdateHost } from '../src/updates.ts';

const admin = { authorization: 'Bearer admin' };
const NEWS: Releases = { newest: '1.2.0', list: [
  { version: '1.2.0', date: '2027-01-02', security: false, notes: ['Faster'] },
  { version: '1.1.0', date: '2027-01-01', security: true, notes: ['Safer'] },
  { version: '1.0.0', date: '2026-12-01', security: true, notes: ['First'] },
] };

/** A host that writes down what it is asked, with a version that answers. */
function pretend(fail: Partial<Record<'fetch' | 'copy' | 'start' | 'answers' | 'back', boolean>> = {}) {
  const calls: string[] = [];
  const step = (name: 'fetch' | 'copy' | 'start' | 'back') => async (t: TenantRow, a: unknown, b?: unknown) => { calls.push([name, t.domain, a, b].filter((x) => x !== undefined).join(' ')); if (fail[name]) throw new Error('no'); };
  const host: UpdateHost = { current: async (t) => t.version, fetch: step('fetch'), copy: step('copy'), start: step('start'), back: step('back'), answers: async (t, v) => { calls.push(`answers ${v}`); return !(fail.answers && v !== t.version); } };
  return { host, calls };
}

async function setUp(host: UpdateHost, db = openDb(':memory:'), names = ['Alpha', 'Beta']) {
  const app = buildApp(db, { adminToken: 'admin', pushToken: 'shared', currentVersion: '1.0.0', updateHost: host, releases: async () => NEWS });
  const made: TenantRow[] = [];
  for (const orgName of names) {
    const { domain } = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: admin, payload: { orgName, email: 'a@a.dev' } })).json();
    db.raw.prepare("UPDATE tenants SET version = '1.0.0', status = 'active' WHERE domain = ?").run(domain);
    made.push(db.raw.prepare('SELECT * FROM tenants WHERE domain = ?').get(domain) as unknown as TenantRow);
  }
  const at = (t: TenantRow) => `/api/v1/tenants/${t.domain}/update`;
  const own = (t: TenantRow) => ({ authorization: `Bearer ${t.token}` });
  const done = async (t: TenantRow) => { for (;;) { const v = (await app.inject({ url: at(t), headers: own(t) })).json(); if (v.job?.state !== 'running') return v; await new Promise((ok) => setTimeout(ok, 5)); } };
  await app.ready(); await new Promise((ok) => setTimeout(ok, 5));
  return { app, db, made, at, own, done };
}

test('an organization’s server sees what is new and starts its own update, and nobody else’s', async () => {
  const { host, calls } = pretend();
  const { app, made: [a, b], at, own, done } = await setUp(host);
  const seen = (await app.inject({ url: at(a), headers: own(a) })).json();
  assert.equal(seen.newest, '1.2.0');
  assert.equal(seen.security, true, 'one of the releases it has missed is a security release');
  assert.deepEqual(seen.releases.map((r: any) => r.version), ['1.2.0', '1.1.0']);

  for (const headers of [{}, own(b), { authorization: 'Bearer shared' }, { authorization: 'Bearer ' }]) {
    assert.equal((await app.inject({ url: at(a), headers })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: at(a), headers, payload: { version: '1.2.0' } })).statusCode, 401);
  }
  assert.equal((await app.inject({ method: 'POST', url: at(a), headers: own(a), payload: { version: '1.1.0' } })).statusCode, 409, 'not the one that is offered');
  assert.deepEqual(calls, []);

  assert.equal((await app.inject({ method: 'POST', url: at(a), headers: own(a), payload: { version: '1.2.0' } })).json().job.state, 'running');
  const after = await done(a);
  assert.deepEqual([after.version, after.newest, after.job.state, after.job.from], ['1.2.0', null, 'done', '1.0.0']);
  assert.deepEqual(calls, [`fetch ${a.domain} 1.2.0 1`, `copy ${a.domain} 1`, `start ${a.domain} 1`, 'answers 1.2.0']);
  assert.equal((await app.inject({ method: 'POST', url: at(a), headers: own(a), payload: { version: '1.2.0' } })).statusCode, 409, 'already there');
  assert.ok(!(await app.inject({ url: `/api/v1/tenants/${a.domain}`, headers: admin })).body.includes(a.token));
  await app.close();
});

test('a release that has just come out is offered to whoever opens the page, without waiting for the next check', async (t) => {
  let asked = 0;
  let newest = '1.0.0';
  const db = openDb(':memory:');
  const app = buildApp(db, { adminToken: 'admin', currentVersion: '1.0.0', updateHost: pretend().host, releases: async () => { asked += 1; return { newest, list: NEWS.list }; } });
  const { domain } = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: admin, payload: { orgName: 'Alpha', email: 'a@a.dev' } })).json();
  db.raw.prepare("UPDATE tenants SET version = '1.0.0', status = 'active'").run();
  const { token } = db.raw.prepare('SELECT token FROM tenants').get() as { token: string };
  const see = async () => (await app.inject({ url: `/api/v1/tenants/${domain}/update`, headers: { authorization: `Bearer ${token}` } })).json().newest;
  assert.equal(await see(), null);
  newest = '1.2.0';
  assert.equal(await see(), null, 'GitHub is not asked again and again');
  // One replacement only: with two, the clock would stay as the first left it.
  const now = Date.now();
  let minutes = 3;
  t.mock.method(Date, 'now', () => now + minutes * 60_000);
  assert.deepEqual(await Promise.all([see(), see()]), ['1.2.0', '1.2.0']);
  assert.equal(asked, 2);
  minutes = 6;
  assert.match((await app.inject({ url: '/admin', headers: admin })).body, /Version 1\.2\.0 is out/);
  assert.equal(asked, 3);
  await app.close();
});

test('a server still reports with its own token, or with the one that all had before', async () => {
  const { app, made: [a, b], own } = await setUp(pretend().host);
  const report = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/v1/tenant-usage', headers, payload: { domain: a.domain, digest: {} } });
  assert.equal((await report(own(a))).statusCode, 200);
  assert.equal((await report({ authorization: 'Bearer shared' })).statusCode, 200);
  assert.equal((await report(own(b))).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${a.domain}/claimed`, headers: own(b), payload: {} })).statusCode, 401);
  await app.close();
});

test('nothing is undone when nothing has changed yet, and everything is after that', async () => {
  for (const [fail, undone] of [['fetch', false], ['copy', true], ['start', true], ['answers', true]] as const) {
    const { host, calls } = pretend({ [fail]: true });
    const { app, made: [a], at, own, done } = await setUp(host);
    await app.inject({ method: 'POST', url: at(a), headers: own(a), payload: { version: '1.2.0' } });
    const v = await done(a);
    assert.deepEqual([v.version, v.newest, v.job.state], ['1.0.0', '1.2.0', 'failed'], fail);
    assert.equal(calls.includes(`back ${a.domain} 1`), undone, fail);
    assert.match(v.job.error, undone ? /was put back/ : /Nothing has changed/);
    await app.close();
  }
  const { app, made: [a], at, own, done } = await setUp(pretend({ start: true, back: true }).host);
  await app.inject({ method: 'POST', url: at(a), headers: own(a), payload: { version: '1.2.0' } });
  assert.match((await done(a)).job.error, /did not come back by itself/);
  await app.close();
});

test('an update that was cut off is finished or undone at the next start', async () => {
  for (const [step, state, expected] of [
    ['waiting', 'failed', []], ['fetch', 'failed', []], ['copy', 'failed', ['back', 'answers']], ['start', 'done', ['start', 'answers']], ['back', 'failed', ['back', 'answers']],
  ] as const) {
    const first = await setUp(pretend().host, undefined, ['Alpha']);
    const [a] = first.made;
    first.db.raw.prepare("INSERT INTO updates (domain, id, from_version, to_version, step) VALUES (?, 4, '1.0.0', '1.2.0', ?)").run(a.domain, step);
    const { host, calls } = pretend();
    const again = await setUp(host, first.db, []);
    const v = await again.done(a);
    assert.equal(v.job.state, state, step);
    assert.deepEqual(calls.map((c) => c.split(' ')[0]), expected, step);
    await first.app.close(); await again.app.close();
  }
});

test('a version that was changed by hand is noticed first', async () => {
  for (const [real, then] of [['1.1.0', { version: '1.1.0', state: 'failed', from: '1.1.0' }], ['1.2.0', { version: '1.2.0', state: 'done', from: '1.2.0' }]] as const) {
    const { host, calls } = pretend({ start: true });
    host.current = async () => real;
    const { app, made: [a], at, own, done } = await setUp(host);
    await app.inject({ method: 'POST', url: at(a), headers: own(a), payload: { version: '1.2.0' } });
    const v = await done(a);
    assert.deepEqual({ version: v.version, state: v.job.state, from: v.job.from }, then);
    assert.equal(calls.includes('answers 1.1.0'), real === '1.1.0', 'went back to what really ran');
    await app.close();
  }
});

test('whoever runs this can update one, or all that are not on a version of their own', async () => {
  const { host, calls } = pretend();
  const fetchIt = host.fetch;
  host.fetch = async (...x) => { await new Promise((ok) => setTimeout(ok, 40)); return fetchIt(...x); };
  const { app, made: [a, b], done } = await setUp(host);
  let page = (await app.inject({ url: '/admin', headers: admin })).body;
  assert.match(page, /Version 1\.2\.0 is out\.[\s\S]*Security[\s\S]*What is new[\s\S]*Safer/);
  assert.match(page, /Update all/);
  const one = (await app.inject({ method: 'POST', url: `/api/v1/tenants/${a.domain}/upgrade`, headers: admin, payload: { version: '1.1.0' } })).json();
  assert.deepEqual([one.pinned, one.update.to], [1, '1.1.0']);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${a.domain}`, headers: admin })).statusCode, 409, 'not while it is being updated');
  page = (await app.inject({ url: '/admin', headers: admin })).body;
  assert.match(page, /Updating to 1\.1\.0/);
  await done(a);
  const all = (await app.inject({ method: 'POST', url: '/api/v1/upgrades', headers: admin, payload: {} })).json();
  assert.deepEqual(all, { target: '1.2.0', started: [{ domain: b.domain, ok: true }] });
  await done(b);
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${b.domain}/upgrade`, headers: admin, payload: { version: '1.1.0' } })).statusCode, 409, 'never back to an older one');
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${b.domain}/upgrade`, headers: admin, payload: { version: '9.0.0; rm -rf /' } })).statusCode, 400);
  assert.equal(calls.filter((c) => c.startsWith('copy')).length, 2);
  await app.close();
});

test('releases: newest first by number, and nothing odd gets through', async () => {
  assert.ok(compare('1.0.10', '1.0.9') > 0);
  assert.deepEqual(readReleases([{ version: '1.0.0', notes: ['a', 3], security: 'yes' }, { version: '1.0.0"; x' }, null]), [{ version: '1.0.0', date: '', security: false, notes: ['a'] }]);
  const asked: string[] = [];
  const got = await fetchReleases((async (url: string) => { asked.push(url); return new Response(JSON.stringify(url.includes('api.github') ? { tag_name: 'v1.0.12' } : [{ version: '1.0.12', date: '2026-12-28', security: true, notes: ['n'] }])); }) as typeof fetch);
  assert.equal(got.newest, '1.0.12');
  assert.equal(got.list[0].security, true);
  assert.ok(asked[1].endsWith('/v1.0.12/releases.json'));
});

// The real scripts, in a real shell, with a pretend docker whose volumes are folders.
function computer() {
  const root = mkdtempSync(join(tmpdir(), 'coactos-update-'));
  const bin = join(root, 'bin'), vol = join(root, 'vol'), dir = join(root, 'instances', 'acme.coactos.com');
  for (const d of [bin, join(vol, 'data'), join(vol, 'secrets'), dir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(vol, 'data', 'app.sqlite'), 'old data'); writeFileSync(join(vol, 'secrets', 'key'), 'secret');
  writeFileSync(join(dir, '.env'), 'COACTOS_VERSION=1.0.0\nMINE=1\n');
  // `up` with 1.2.0 changes the data, as its migrations would.
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
env=; for a in "$@"; do [ "$last" = --env-file ] && env=$a; last=$a; done
version=$(sed -n 's/^COACTOS_VERSION=//p' "$env")
case " $* " in
  *" pull "*) [ ! -f "${root}/no-pull" ] ;;
  *" stop "*) rm -f "${root}/running" ;;
  *" run "*) if [ -f "${root}/no-run" ]; then echo half; exit 1; fi
    script=$(printf '%s' "$last" | sed 's#find /data /secrets#find data secrets#; s#-C /#-C .#g'); cd "${vol}" && sh -c "$script" ;;
  *" up "*) echo "$version" > "${root}/running"; [ "$version" = 1.2.0 ] && [ "$(cat "${vol}/data/app.sqlite")" = "old data" ] && echo "new data" > "${vol}/data/app.sqlite" && echo x > "${vol}/data/extra"; true ;;
esac
`);
  chmodSync(join(bin, 'docker'), 0o755);
  const io: Pick<ProvisionerIO, 'writeFile' | 'readFile' | 'run'> = {
    writeFile: async (p, c) => writeFileSync(p, c), readFile: async (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null),
    run: async (cmd, cwd) => (await promisify(execFile)('sh', ['-c', cmd], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })).stdout,
  };
  const running = () => (existsSync(join(root, 'running')) ? readFileSync(join(root, 'running'), 'utf8').trim() : null);
  const broken = { yes: false };
  const host = makeUpdateHost(io, { instancesDir: join(root, 'instances'), composeFile: '/c', workDir: root }, async () => (broken.yes && running() === '1.2.0' ? null : running()), 20, 5);
  const t = { domain: 'acme.coactos.com', project: 'coactos-acme', port: 3001, version: '1.0.0', token: 'own-token' } as TenantRow;
  return { root, host, t, broken, running, data: () => readFileSync(join(vol, 'data', 'app.sqlite'), 'utf8').trim(), vol, dir, env: () => readFileSync(join(dir, '.env'), 'utf8') };
}

test('the scripts: a copy is made, the new version starts, and going back brings back the old data', async () => {
  const c = computer();
  await c.host.fetch(c.t, '1.2.0', 1);
  assert.match(c.env(), /COACTOS_VERSION=1\.0\.0/, 'nothing has changed yet');
  await c.host.copy(c.t, 1);
  await c.host.start(c.t, 1);
  assert.ok(await c.host.answers(c.t, '1.2.0'));
  assert.match(c.env(), /COACTOS_VERSION=1\.2\.0[\s\S]*COACTOS_CONTROL_TOKEN=own-token|COACTOS_VERSION=1\.2\.0/);
  assert.match(c.env(), /^MINE=1$/m);
  assert.equal(c.data(), 'new data');

  await c.host.back(c.t, 1);
  assert.equal(c.running(), '1.0.0');
  assert.equal(c.data(), 'old data');
  assert.ok(!existsSync(join(c.vol, 'data', 'extra')), 'what the new version added is gone');
  assert.equal(readFileSync(join(c.vol, 'secrets', 'key'), 'utf8'), 'secret');

  // Cut off right after that, and done again: people have used the server since, and that stays.
  writeFileSync(join(c.vol, 'data', 'app.sqlite'), 'newer');
  await c.host.back(c.t, 1);
  assert.equal(c.data(), 'newer');
});

test('the scripts: an update that fails early never brings back the copy of an earlier one', async () => {
  const c = computer();
  await c.host.fetch(c.t, '1.2.0', 1); await c.host.copy(c.t, 1); await c.host.start(c.t, 1);
  writeFileSync(join(c.vol, 'data', 'app.sqlite'), 'months of work');
  await c.host.fetch(c.t, '1.2.0', 2);
  writeFileSync(join(c.root, 'no-run'), '');
  await assert.rejects(c.host.copy(c.t, 2));
  await c.host.back(c.t, 2);
  assert.equal(c.data(), 'months of work');
  assert.equal(c.running(), '1.2.0');
});

test('the scripts: a version that can’t be fetched leaves the server alone, and only the last copies are kept', async () => {
  const c = computer();
  writeFileSync(join(c.root, 'no-pull'), '');
  await assert.rejects(c.host.fetch(c.t, '1.2.0', 1));
  assert.match(c.env(), /COACTOS_VERSION=1\.0\.0/);
  const d = computer();
  for (let id = 1; id <= 5; id++) { await d.host.fetch(d.t, '1.2.0', id); await d.host.copy(d.t, id); await new Promise((ok) => setTimeout(ok, 1100)); }
  assert.deepEqual(readdirSync(join(d.dir, 'backups')).sort(), ['before-3.env', 'before-3.tar', 'before-4.env', 'before-4.tar', 'before-5.env', 'before-5.tar']);
  d.broken.yes = true;
  await d.host.start(d.t, 5);
  assert.equal(await d.host.answers(d.t, '1.2.0'), false);
});
