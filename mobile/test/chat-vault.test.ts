/** What chat keeps on the phone is locked, also what was there before. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatVault } from '../src/chat-vault.js';

function storage(from: Record<string, string> = {}): Storage & { all: Map<string, string> } {
  const all = new Map(Object.entries(from));
  return {
    all, get length() { return all.size; }, key: (i: number) => [...all.keys()][i] ?? null, getItem: (k: string) => all.get(k) ?? null,
    setItem: (k: string, v: string) => void all.set(k, v), removeItem: (k: string) => void all.delete(k), clear: () => all.clear(),
  } as never;
}
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ORG = 'https://a.example.com';
const at = (k: string) => `coactos-shell:chat:${ORG}:${k}`;

test('chat keys are stored locked, those from before too, and nothing else is touched', async () => {
  const s = storage({ [at('in:7')]: '{"secret":"old"}', [at('keys:cursor')]: '12', 'coactos:theme': 'dark' });
  let asked = 0;
  const v = new ChatVault(async () => { asked++; return KEY; }, () => s).store(ORG);
  assert.deepEqual(await Promise.all([v.get('in:7'), v.get('keys:cursor'), v.get('none')]), ['{"secret":"old"}', '12', null]);
  await v.set('own:1', '{"secret":"ünïcode"}');
  assert.equal(await v.get('own:1'), '{"secret":"ünïcode"}');
  assert.equal(asked, 1);
  assert.equal(s.all.get('coactos:theme'), 'dark');
  for (const [k, x] of s.all) if (k.startsWith('coactos-shell:chat:')) assert.ok(x.startsWith('locked1:') && !x.includes('secret'), k);
  const again = new ChatVault(async () => KEY, () => s).store(ORG);
  assert.equal(await again.get('in:7'), '{"secret":"old"}');
});

test('without the key nothing is read or stored, and it is asked for again', async () => {
  const s = storage({ [at('in:7')]: 'old' });
  let locked = true;
  const v = new ChatVault(async () => { if (locked) throw new Error('Unlock the app first.'); return KEY; }, () => s).store(ORG);
  await assert.rejects(v.get('in:7'), /Unlock/);
  await assert.rejects(v.set('own:1', 'x'), /Unlock/);
  assert.deepEqual([...s.all], [[at('in:7'), 'old']]);
  locked = false;
  assert.equal(await v.get('in:7'), 'old');
});

test('a value locked with another key, or moved to another place, reads as not there', async () => {
  const s = storage();
  await new ChatVault(async () => KEY, () => s).store(ORG).set('in:7', 'a');
  s.all.set(at('in:8'), s.all.get(at('in:7'))!);
  const other = btoa(String.fromCharCode(...new Uint8Array(32).fill(6)));
  assert.equal(await new ChatVault(async () => KEY, () => s).store(ORG).get('in:8'), null);
  assert.equal(await new ChatVault(async () => other, () => s).store(ORG).get('in:7'), null);
});
