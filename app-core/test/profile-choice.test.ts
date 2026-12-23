/** Which profile each organization gets, and whether it has the latest one. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const ACME = 'https://acme.example.com';
const BETA = 'https://beta.example.com';

test('a choice is per organization, whatever way its address is written, and can be taken back', async () => {
  const s = await open();
  assert.deepEqual(await s.profileChoices(), []);
  await s.chooseProfile(`${ACME}/`, 'work');
  await s.chooseProfile(BETA, 'home');
  await s.chooseProfile(ACME, 'club');
  assert.deepEqual(await s.profileChoices(), [{ org: ACME, profileUuid: 'club' }, { org: BETA, profileUuid: 'home' }]);
  await s.chooseProfile(BETA, null);
  assert.deepEqual((await s.profileChoices()).map((c) => c.org), [ACME]);
  await assert.rejects(s.chooseProfile('not a url', 'x'));
});

test('the revision grows only when what is sent changes, and an organization is up to date only once it confirms', async () => {
  const s = await open();
  const first = await s.prepareProfile(ACME, 'a');
  assert.ok(first.revision > 0 && first.accepted === 0);
  assert.equal((await s.prepareProfile(ACME, 'a')).revision, first.revision);
  await s.recordProfileSync(ACME, { error: 'offline' });
  assert.deepEqual((await s.profileSyncState()).map((o) => [o.accepted, o.error]), [[0, 'offline']]);
  await s.recordProfileSync(ACME, { revision: first.revision });
  assert.deepEqual((await s.profileSyncState()).map((o) => [o.accepted === o.revision, o.error]), [[true, null]]);
  const second = await s.prepareProfile(ACME, 'b');
  assert.ok(second.revision > second.accepted);
  // Going back to earlier content is a change too: the organization may have the one in between.
  assert.ok((await s.prepareProfile(ACME, 'a')).revision > second.revision);
  await assert.rejects(s.prepareProfile(ACME, ''), /no profile/);
});

test('a failure before anything was prepared is kept, and does not count as sent', async () => {
  const s = await open();
  await s.recordProfileSync(ACME, { error: 'could not be read' });
  const at = await s.prepareProfile(ACME, 'a');
  assert.ok(at.revision > 0 && at.accepted === 0);
});
