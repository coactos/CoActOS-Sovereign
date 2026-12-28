import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import { isNight } from '../src/nightly.ts';
import type { UpdateHost, Updates } from '../src/updates.ts';

const admin = { authorization: 'Bearer admin' };
const HOUR = 3_600_000;
/** Noon in Los Angeles: 14 hours later it is 2 at night. */
const NOON = Date.parse('2027-01-10T20:00:00Z');

/** A host with three organizations, a clock, and a new version that starts or not. */
async function setUp(t: { mock: { method: typeof import('node:test').mock.method } }, security = false) {
  const clock = { now: NOON };
  t.mock.method(Date, 'now', () => clock.now);
  const works = { fetch: true, start: true };
  const mails: string[] = [];
  const release = { newest: '1.1.0', security };
  const host: UpdateHost = {
    current: async (x) => x.version, fetch: async () => { if (!works.fetch) throw new Error('no'); }, copy: async () => {}, start: async () => {}, back: async () => {},
    answers: async (x, v) => works.start || v === x.version,
  };
  const db = openDb(':memory:');
  const app = buildApp(db, { adminToken: 'admin', currentVersion: '1.0.0', updateHost: host, notifyEmail: 'ops@example.com', mailer: async (_to, subject) => { mails.push(subject); },
    releases: async () => ({ newest: release.newest, list: [{ version: release.newest, date: '', security: release.security, notes: [] }] }) });
  const names = ['alpha', 'beta', 'gamma'].map((x) => `${x}.coactos.com`);
  for (const x of ['alpha', 'beta', 'gamma']) await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: admin, payload: { orgName: x, email: 'a@a.dev', subdomain: x } });
  db.raw.prepare("UPDATE tenants SET version = '1.0.0', status = 'active'").run();
  await app.ready(); await new Promise((ok) => setTimeout(ok, 5));
  const updates = (app as unknown as { updates: Updates }).updates;
  const versions = () => (db.raw.prepare('SELECT version FROM tenants ORDER BY domain').all() as Array<{ version: string }>).map((r) => r.version);
  /** So many hours later: a few minutes pass, each with its look at what is due. */
  const at = async (hours: number, looks = 4) => { clock.now = NOON + hours * HOUR; for (let i = 0; i < looks; i++) { updates.night(); await updates.settled(); } return versions(); };
  const put = (domain: string, payload: object, what = 'update', headers: Record<string, string> = admin) => app.inject({ method: 'PUT', url: `/api/v1/tenants/${domain}/${what}`, headers, payload });
  return { app, db, names, works, release, mails, at, put };
}
const OLD = '1.0.0'; const NEW = '1.1.0';

test('night is from two to five on the clock of the organization, also when clocks change', () => {
  assert.deepEqual(['09:59', '10:00', '12:59', '13:00'].map((x) => isNight('America/Los_Angeles', Date.parse(`2027-01-10T${x}:00Z`))), [false, true, true, false]);
  assert.equal(isNight('Europe/Oslo', Date.parse('2027-07-10T00:30:00Z')), true);
  assert.equal(isNight('Europe/Oslo', Date.parse('2027-01-10T00:30:00Z')), false);
});

test('a release waits a day, except where it goes first, and is installed at night only', async (t) => {
  const { app, names, at, put } = await setUp(t as never);
  assert.equal((await put(names[1], { first: true }, 'goes-first')).statusCode, 200);
  assert.deepEqual(await at(1), [OLD, OLD, OLD]);
  assert.deepEqual(await at(14.1), [OLD, NEW, OLD], 'the first night');
  assert.deepEqual(await at(30), [OLD, NEW, OLD], 'a day has passed, but it is not night');
  assert.deepEqual(await at(38.1, 1), [NEW, NEW, OLD], 'one after another');
  assert.deepEqual(await at(38.2), [NEW, NEW, NEW]);
  const seen = (await app.inject({ url: `/api/v1/tenants/${names[0]}/update`, headers: admin })).json();
  assert.equal(seen.job.automatic, true);
  await app.close();
});

test('an admin turns it off and says whose night it is; security releases come all the same, without a wait', async (t) => {
  const { app, db, names, release, at, put } = await setUp(t as never);
  const token = (d: string) => ({ authorization: `Bearer ${(db.raw.prepare('SELECT token FROM tenants WHERE domain = ?').get(d) as { token: string }).token}` });
  assert.deepEqual((await put(names[0], { nightly: false }, 'update', token(names[0]))).json().nightly, { on: false, timeZone: 'America/Los_Angeles' });
  assert.deepEqual((await put(names[1], { timeZone: 'Europe/Oslo' }, 'update', token(names[1]))).json().nightly, { on: true, timeZone: 'Europe/Oslo' });
  assert.equal((await put(names[1], { nightly: false }, 'update', token(names[0]))).statusCode, 401);
  assert.equal((await put(names[0], { first: true }, 'goes-first', token(names[0]))).statusCode, 401);
  for (const bad of [{ nightly: 'no' }, { timeZone: 'Mars/Base' }, { timeZone: 5 }]) assert.equal((await put(names[0], bad)).statusCode, 400);
  db.raw.prepare('UPDATE tenants SET pinned = 1 WHERE domain = ?').run(names[2]);
  assert.deepEqual(await at(29.5), [OLD, NEW, OLD], 'half past two in Oslo');
  assert.deepEqual(await at(38.1), [OLD, NEW, OLD]);
  release.security = true; release.newest = '1.2.0';
  await app.inject({ url: `/api/v1/tenants/${names[0]}/update`, headers: admin }); // looks for news
  assert.deepEqual(await at(38.3), ['1.2.0', NEW, OLD], 'the pinned one stays');
  await app.close();
});

test('a version that does not start on one server goes to no other, until it works there', async (t) => {
  const { app, names, works, mails, at } = await setUp(t as never);
  works.start = false;
  assert.deepEqual(await at(38.1), [OLD, OLD, OLD]);
  assert.deepEqual(mails.filter((m) => m.includes('Nightly')), ['Nightly update failed: alpha']);
  works.start = true;
  assert.deepEqual(await at(62.1), [OLD, OLD, OLD], 'nor the next night');
  await app.inject({ method: 'POST', url: `/api/v1/tenants/${names[0]}/upgrade`, headers: admin });
  assert.deepEqual(await at(62.2), [NEW, NEW, NEW]);
  await app.close();
});

test('a version that could not be fetched is tried again the next night', async (t) => {
  const { app, works, mails, at } = await setUp(t as never);
  works.fetch = false;
  assert.deepEqual(await at(38.1, 5), [OLD, OLD, OLD]);
  assert.equal(mails.filter((m) => m.includes('Nightly')).length, 3, 'each was tried once');
  works.fetch = true;
  assert.deepEqual(await at(62.1), [NEW, NEW, NEW]);
  await app.close();
});
