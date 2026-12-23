/** Copying personal documents from an organization's server to the phone: complete or not counted. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentDetail, DocumentEvent } from '@coactos/client-core';
import { importDocuments, toImport, type DocumentToImport } from '../src/document-import.js';

const doc = (id: string, version = 2): DocumentDetail => ({
  id, circleId: null, title: `Title ${id}`, description: '', docType: 'note', tags: ['a'], version, content: `text of ${id}`,
  createdBy: 'me', updatedBy: 'me', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T10:00:00.000Z',
});
const log = (id: string, n = 2): DocumentEvent[] => Array.from({ length: n }, (_, i) => ({
  id: n - i, documentId: id, actorDisplayName: 'Pat', kind: i === n - 1 ? 'created' as const : 'updated' as const, at: `2026-11-0${n - i}T10:00:00.000Z`, note: `n${n - i}`,
}));

function world(ids: string[]) {
  const phone = new Map<string, DocumentToImport>();
  const w = {
    phone, ids, read: async (id: string) => ({ document: doc(id), events: log(id) }), storeFails: '',
    ports: {
      list: async () => w.ids.map((id) => doc(id)),
      read: (id: string) => w.read(id),
      imported: async () => [...phone.keys()],
      store: async (d: DocumentToImport) => { if (d.id === w.storeFails) throw new Error('disk full'); phone.set(d.id, d); },
    },
  };
  return w;
}

test('everything is copied, with its history oldest first, and a second time adds nothing', async () => {
  const w = world(['a', 'b']);
  assert.deepEqual(await importDocuments(w.ports), { onServer: 2, copied: 2, alreadyHere: 0, failed: [], complete: true });
  assert.deepEqual(w.phone.get('a')!.events.map((e) => [e.kind, e.note]), [['created', 'n1'], ['updated', 'n2']]);
  assert.equal(w.phone.get('a')!.updatedAt, Date.parse('2026-11-02T10:00:00Z'));
  assert.deepEqual(await importDocuments(w.ports), { onServer: 2, copied: 0, alreadyHere: 2, failed: [], complete: true });
});

test('one that cannot be read or stored is reported, the rest is copied, and it is not called complete', async () => {
  const w = world(['a', 'b', 'c']);
  w.storeFails = 'b';
  w.read = async (id) => { if (id === 'c') throw new Error('offline'); return { document: doc(id), events: log(id) }; };
  const r = await importDocuments(w.ports);
  assert.deepEqual([r.copied, r.complete, r.failed.map((f) => f.error)], [1, false, ['disk full', 'offline']]);
});

test('a document that appears meanwhile means it is not complete', async () => {
  const w = world(['a']);
  w.read = async (id) => { w.ids = ['a', 'late']; return { document: doc(id), events: log(id) }; };
  assert.equal((await importDocuments(w.ports)).complete, false);
});

test('a list that cannot be read fails instead of claiming there is nothing', async () => {
  const w = world([]);
  await assert.rejects(importDocuments({ ...w.ports, list: async () => { throw new Error('offline'); } }), /offline/);
});

test('incomplete answers are refused', () => {
  assert.throws(() => toImport(doc('a'), doc('a', 3), log('a', 3)), /changed or arrived incomplete/);
  assert.throws(() => toImport(doc('a'), doc('a'), []), /history arrived incomplete/);
  assert.throws(() => toImport(doc('a'), doc('a'), log('b')), /history/);
  assert.throws(() => toImport(doc('a'), { ...doc('a'), createdAt: 'soon' }, log('a')), /date/);
});
