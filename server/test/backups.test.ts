/** Admins see how the backups of their server go, and hear once when they stop. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import { InstanceClient } from '@coactos/client-core';

const HOUR = 3_600_000;
const dir = mkdtempSync(join(tmpdir(), 'coactos-backups-'));
const word = (which: 'ok' | 'failed', at: number, place = 'Amazon S3') => writeFileSync(join(dir, `offsite-${which}.json`), JSON.stringify({ at: new Date(at).toISOString(), place }));
let inst: RunningInstance;
let api: InstanceClient;
let ada: string;
let bob: string;
const check = (now: number) => (inst.app as unknown as { checkBackups(now: number): Promise<void> }).checkBackups(now);
const notices = async (token: string) => (await api.notifications(token)).notifications.filter((n) => n.kind === 'org.backup');

before(async () => {
  inst = await startInstance('org.example.com', { dataDir: dir });
  api = new InstanceClient(inst.url);
  const a = await deviceWithVta('Ada'); const b = await deviceWithVta('Bob');
  await a.client.useLink(await inst.setupLink('Acme'), 'Ada');
  ada = await a.client.accessToken(inst.url);
  await b.client.useLink((await api.createInvite(ada)).joinUrl, 'Bob');
  bob = await b.client.accessToken(inst.url);
});
after(async () => { await inst.close(); rmSync(dir, { recursive: true }); });

test('a server that never heard of a backup says so, to admins only', async () => {
  await assert.rejects(api.backups(bob), { status: 403 });
  const b = await api.backups(ada);
  assert.deepEqual([b.state, b.last, b.failedAt, b.hosted], ['none', null, null, false]);
  assert.ok(Date.now() - Date.parse(b.watchedSince) < HOUR);
  await check(Date.now()); await check(Date.now());
  assert.equal((await notices(ada)).length, 0);
});

test('it knows the last good one, and a try after it that did not work', async () => {
  const now = Date.now();
  word('ok', now - 30 * HOUR); word('failed', now - 6 * HOUR);
  const b = await api.backups(ada);
  assert.deepEqual([b.state, b.last?.place, b.failedAt], ['ok', 'Amazon S3', new Date(now - 6 * HOUR).toISOString()]);
  word('ok', now - HOUR);
  assert.equal((await api.backups(ada)).failedAt, null);
  writeFileSync(join(dir, 'offsite-failed.json'), 'half a li');
  assert.equal((await api.backups(ada)).state, 'ok');
});

test('when backups stop, admins hear it once, and again only after they worked in between', async () => {
  const now = Date.now();
  word('ok', now - 3 * 24 * HOUR);
  assert.equal((await api.backups(ada)).state, 'late');
  await check(now);
  assert.equal((await notices(ada)).length, 0, 'a computer that just woke up gets an hour');
  await check(now); await check(now);
  const [n, ...more] = await notices(ada);
  assert.deepEqual([n.title, n.body, n.link, more.length], ['Backups have stopped', 'The last good backup is 3 days old.', 'backups', 0]);
  assert.equal((await notices(bob)).length, 0);
  word('ok', now + HOUR);
  await check(now + 2 * HOUR);
  await check(now + 70 * HOUR); await check(now + 71 * HOUR);
  assert.equal((await notices(ada)).length, 2);
});
