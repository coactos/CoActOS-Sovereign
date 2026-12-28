import assert from 'node:assert/strict';
import { test } from 'node:test';
import { argon2id } from '@noble/hashes/argon2.js';
import { answer } from '../src/passphrase-key.js';
import { passphraseKeys } from '../../device-shell/www/nodejs/passphrase-key.js';

const P = { m: 256, t: 2, p: 1, dkLen: 32 };
const salt = new Uint8Array(16).fill(3);
type Derive = (pass: string, salt: Uint8Array, p: typeof P) => Promise<Uint8Array | null>;
const derive = () => (globalThis as unknown as { coactosDeriveKey: Derive }).coactosDeriveKey;

/** The agent and the WebView, joined the way the bridge joins them. */
function joined(webview: (ask: any) => Promise<any> | null) {
  const on = new Map<string, (a: any) => void>();
  const asked: any[] = [];
  const during = passphraseKeys({ on: (e: string, f: (a: any) => void) => on.set(e, f) }, (event: string, ask: any) => {
    assert.equal(event, 'derive');
    asked.push(ask);
    void webview(ask)?.then((a) => on.get('derived')!(a));
  }, { slow: true, patience: 50 }) as (pass: string, fn: () => Promise<unknown>) => Promise<unknown>;
  return { during, asked };
}

test('the WebView gives the key the agent would have made, and is never sent the passphrase', async () => {
  const { during, asked } = joined((ask) => answer(ask, 'my long phrase é'));
  await during('my long phrase é', async () => {
    assert.deepEqual(await derive()('my long phrase é', salt, P), argon2id('my long phrase é', salt, P));
    assert.equal(await derive()('another one', salt, P), null);
  });
  assert.equal(asked.length, 1);
  assert.ok(!JSON.stringify(asked).includes('phrase'));
  assert.equal(await derive()('my long phrase é', salt, P), null, 'only while unlocking');
});

test('without an answer the agent does it itself, and waits only once', async () => {
  for (const webview of [() => null, (ask: any) => answer(ask, null), async (ask: any) => ({ id: ask.id, key: 'AAAA' })]) {
    const { during, asked } = joined(webview);
    await during('x', async () => { assert.equal(await derive()('x', salt, P), null); assert.equal(await derive()('x', salt, P), null); });
    assert.equal(asked.length, 1);
  }
});
