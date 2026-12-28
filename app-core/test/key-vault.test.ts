/** The file with this phone's key: locked with the passphrase, also on phones that had it unlocked. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scryptSync } from 'node:crypto';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer, ROOT_SEED_KEY } from '@coactos/vta-core';
import { KeyVault } from '../src/index.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coactos-vault-test-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const derive = async (p: string, salt: Uint8Array) => scryptSync(p, salt, 32, { N: 2 });
const fresh = () => path.join(fs.mkdtempSync(path.join(root, 'v-')), 'coactos-secrets.json');
const SEED = Buffer.alloc(32, 7).toString('base64');

test('a key is never on the phone unlocked, and only the passphrase opens it', async () => {
  const file = fresh();
  const v = new KeyVault(file, derive);
  await assert.rejects(v.store().set(ROOT_SEED_KEY, SEED), /Unlock the app first/);
  assert.ok(!fs.existsSync(file));
  await v.open('right');
  assert.equal(await v.store().get(ROOT_SEED_KEY), null);
  await v.store().set(ROOT_SEED_KEY, SEED);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(SEED));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['coactos-secrets.json']);
  v.close();
  await assert.rejects(v.store().get(ROOT_SEED_KEY), /Unlock the app first/);

  const next = new KeyVault(file, derive);
  assert.equal(await next.store().has!(ROOT_SEED_KEY), true, 'that there is one shows without the passphrase');
  const before = fs.readFileSync(file);
  await assert.rejects(next.open('wrong'), /does not open the key/);
  assert.equal(next.isOpen, false);
  assert.deepEqual(fs.readFileSync(file), before);
  await next.open('right');
  assert.equal(await next.store().get(ROOT_SEED_KEY), SEED);
});

test('a phone from before gets its key locked at the first unlock, and keeps the same identity', async () => {
  const file = fresh();
  const plain = new Map<string, string>();
  const db = () => new SqliteDataSource(path.join(path.dirname(file), 'vta.db'));
  const first = db();
  const made = await (await EmbeddedVtaLayer.open(first, { get: async (k) => plain.get(k) ?? null, set: async (k, v) => void plain.set(k, v), delete: async () => {} })).createVta('Pat');
  await first.close();
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(plain)));

  const v = new KeyVault(file, derive);
  const second = db();
  const layer = await EmbeddedVtaLayer.open(second, v.store());
  assert.deepEqual([await layer.needsWords(), (await layer.getVta())!.did], [false, made.did]);
  await assert.rejects(layer.exportSeedPhrase(), /Unlock the app first/);
  await v.open('pass');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(plain.get(ROOT_SEED_KEY)!));
  assert.equal(await layer.exportSeedPhrase(), made.mnemonic);
  await second.close();
});

test('a phone that dies while the key is being locked still has it, and a full disk changes nothing', async () => {
  const file = fresh();
  fs.writeFileSync(file, JSON.stringify({ [ROOT_SEED_KEY]: SEED }));
  fs.writeFileSync(`${file}.new`, '{"locked":1,"sa'); // cut short last time
  const v = new KeyVault(file, derive);
  await v.open('pass');
  assert.equal(await v.store().get(ROOT_SEED_KEY), SEED);

  const other = fresh();
  fs.writeFileSync(other, JSON.stringify({ [ROOT_SEED_KEY]: SEED }));
  fs.chmodSync(path.dirname(other), 0o500);
  try { await assert.rejects(new KeyVault(other, derive).open('pass')); } finally { fs.chmodSync(path.dirname(other), 0o700); }
  assert.deepEqual(JSON.parse(fs.readFileSync(other, 'utf8')), { [ROOT_SEED_KEY]: SEED });
});

test('a changed file does not open, and a damaged one asks for the words instead of being written over', async () => {
  const file = fresh();
  const v = new KeyVault(file, derive);
  await v.open('pass');
  await v.store().set(ROOT_SEED_KEY, SEED);
  const f = JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = Buffer.from(f.data, 'base64'); data[3] ^= 1;
  fs.writeFileSync(file, JSON.stringify({ ...f, data: data.toString('base64') }));
  await assert.rejects(new KeyVault(file, derive).open('pass'), /does not open the key/);
  fs.writeFileSync(file, '{"locked":1,"sa');
  const w = new KeyVault(file, derive);
  assert.equal(await w.store().has!(ROOT_SEED_KEY), false);
  await assert.rejects(w.open('pass'), /damaged/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"locked":1,"sa');
});
