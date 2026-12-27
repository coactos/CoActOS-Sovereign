import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore } from '../src/index.ts';

const gina = { did: 'did:scid:vh:1:abc', label: 'a-label-of-16-or-more', log: ['e1', 'e2'], name: ' Gina ', about: 'Helps' };

test('one’s own agents are kept, renamed and removed, without any key', async () => {
  const s = await AppStore.open(new SqliteDataSource(':memory:'));
  const before = await s.contentMark();
  const a = await s.saveOwnAgent(gina);
  assert.deepEqual([a.name, a.log, a.label], ['Gina', ['e1', 'e2'], gina.label]);
  await s.saveOwnAgent({ ...gina, name: 'Gina B', log: ['other'] });
  const all = await s.listOwnAgents();
  assert.deepEqual(all.map((x) => [x.name, x.log]), [['Gina B', ['e1', 'e2']]], 'its identity stays');
  assert.notDeepEqual(await s.contentMark(), before, 'a backup without it is out of date');
  await assert.rejects(s.saveOwnAgent({ ...gina, name: ' ' }), /name/);
  await assert.rejects(s.saveOwnAgent({ ...gina, did: 'did:x:2', log: [] }), /not complete/);
  await s.removeOwnAgent(gina.did);
  assert.deepEqual(await s.contentMark(), before);
});
