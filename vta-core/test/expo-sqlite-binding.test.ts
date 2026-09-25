/**
 * Regression: on devices, binding a Buffer (the `buffer` polyfill's Uint8Array
 * subclass) through expo-sqlite blocked the JS thread during createVta. The
 * adapter must hand expo-sqlite plain, exact-size Uint8Arrays instead.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExpoSqliteDataSource } from '../src/db/expo-sqlite-data-source.ts';

function fakeDb() {
  const bound: unknown[][] = [];
  const db = {
    execAsync: async () => {},
    runAsync: async (_sql: string, params: unknown[]) => { bound.push(params); return { changes: 1, lastInsertRowId: 1 }; },
    getAllAsync: async (_sql: string, params: unknown[]) => { bound.push(params); return []; },
    getFirstAsync: async (_sql: string, params: unknown[]) => { bound.push(params); return null; },
    withExclusiveTransactionAsync: async (task: (t: unknown) => Promise<void>) => task(db),
    closeAsync: async () => {},
  };
  return { db, bound };
}

test('binary parameters reach expo-sqlite as plain, exact-size Uint8Arrays', async () => {
  const { db, bound } = fakeDb();
  const ds = await ExpoSqliteDataSource.open(async () => db as never, 'x.db');

  const pooled = Buffer.from('0123456789abcdef', 'utf8');          // Buffer (Uint8Array subclass)
  const view = new Uint8Array(new ArrayBuffer(64), 8, 4).fill(7);  // view into a larger buffer
  await ds.run('INSERT', pooled, view, 'text', 42, true, undefined, null);

  const [b0, b1, ...rest] = bound[0];
  for (const [b, src] of [[b0, pooled], [b1, view]] as const) {
    assert.equal(Object.getPrototypeOf(b), Uint8Array.prototype, 'must be a plain Uint8Array');
    assert.equal((b as Uint8Array).buffer.byteLength, src.byteLength, 'must not expose the surrounding buffer');
    assert.deepEqual([...(b as Uint8Array)], [...src]);
  }
  assert.deepEqual(rest, ['text', 42, 1, null, null]);
});

test('transactions pass the same conversion through', async () => {
  const { db, bound } = fakeDb();
  const ds = await ExpoSqliteDataSource.open(async () => db as never, 'x.db');
  await ds.transaction(async (tx) => { await tx.run('INSERT', Buffer.from([1, 2, 3])); });
  assert.equal(Object.getPrototypeOf(bound[0][0]), Uint8Array.prototype);
});
