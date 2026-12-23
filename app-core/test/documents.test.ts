/** The person's own documents: kept only here, with a history, and copied in from a server completely or not at all. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore, type DocumentToImport } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const ACME = 'https://acme.example.com';
const from: DocumentToImport = {
  id: 'srv1', title: 'Letter', description: 'to the council', content: '  # Dear council\n\ntext\n', docType: 'plan', tags: ['town', 'letters'], version: 2, createdAt: 1000, updatedAt: 2000,
  events: [{ kind: 'created', at: 1000, note: 'Created a personal document.' }, { kind: 'updated', at: 2000, note: 'Edited the document.' }],
};

test('a document is written, changed and deleted, and its history says when', async () => {
  const s = await open();
  const d = await s.createDocument({ title: ' Notes ', content: 'one', tags: ['x'] });
  assert.deepEqual([d.title, d.docType, d.version, d.tags], ['Notes', 'note', 1, ['x']]);
  const up = await s.updateDocument(d.uuid, { content: 'two' });
  assert.deepEqual([up.title, up.content, up.version], ['Notes', 'two', 2]);
  assert.deepEqual((await s.getDocument(d.uuid)).events.map((e) => e.kind), ['updated', 'created']);
  assert.ok(!('content' in (await s.listDocuments())[0]));
  await assert.rejects(s.createDocument({ title: ' ' }), /title/);
  await assert.rejects(s.updateDocument(d.uuid, { content: 'x'.repeat(200_001) }), /text/);
  await assert.rejects(s.createDocument({ title: 'x', docType: 'poem' as never }), /kind/);
  assert.equal((await s.getDocument(d.uuid)).document.version, 2, 'a refused change leaves it as it was');
  await s.removeDocument(d.uuid);
  assert.deepEqual(await s.listDocuments(), []);
  await assert.rejects(s.getDocument(d.uuid), /not on this phone/);
});

test('a copy from a server keeps text, dates, version and history exactly', async () => {
  const s = await open();
  const { uuid, added } = await s.importDocument(ACME, from);
  assert.equal(added, true);
  const { document, events } = await s.getDocument(uuid);
  const { id: _i, events: _e, ...fields } = from;
  assert.deepEqual(document, { uuid, ...fields });
  assert.deepEqual(events.map((e) => [e.kind, e.at]).slice(1), [['updated', 2000], ['created', 1000]]);
  assert.deepEqual([events[0].kind, events[0].note], ['imported', 'Copied from acme.example.com.']);
});

test('copying again keeps changes made on the phone; a copy deleted here can be made again', async () => {
  const s = await open();
  const { uuid } = await s.importDocument(ACME, from);
  await s.updateDocument(uuid, { title: 'Better letter' });
  assert.deepEqual(await s.importDocument(`${ACME}/`, from), { uuid, added: false });
  assert.equal((await s.getDocument(uuid)).document.title, 'Better letter');
  assert.deepEqual(await s.importedDocuments(ACME), [{ sourceId: 'srv1', uuid }]);
  assert.equal((await s.importDocument('https://beta.example.com', from)).added, true, 'the same id elsewhere is another document');
  await s.removeDocument(uuid);
  assert.deepEqual(await s.importedDocuments(ACME), []);
  assert.equal((await s.importDocument(ACME, from)).added, true);
});

test('an incomplete document is refused and leaves nothing behind', async () => {
  const s = await open();
  for (const bad of [{ content: undefined }, { events: undefined }, { version: NaN }, { events: [{ kind: 'created', at: NaN, note: '' }] }, { events: [{ kind: 'moved', at: 1, note: '' }] }]) {
    await assert.rejects(s.importDocument(ACME, { ...from, ...bad } as never));
  }
  assert.deepEqual([await s.listDocuments(), await s.importedDocuments(ACME)], [[], []]);
});
