/**
 * The subtle shim must agree with real WebCrypto for the HMAC/HKDF calls HPKE
 * makes, and the trust stack's HPKE/TSP must work with ONLY the shim present.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { subtleHmacHkdf } from '../src/shims/subtle-hmac-hkdf.ts';

const real = webcrypto.subtle;
const rand = (n: number) => webcrypto.getRandomValues(new Uint8Array(n));

test('HMAC-SHA256 sign/verify matches WebCrypto', async () => {
  for (const [kLen, dLen] of [[0, 0], [32, 17], [64, 1000]]) {
    const k = rand(kLen), d = rand(dLen);
    const alg = { name: 'HMAC', hash: 'SHA-256' };
    const ours = new Uint8Array(await subtleHmacHkdf.sign('HMAC', await subtleHmacHkdf.importKey('raw', k, alg, false, ['sign']), d));
    const theirs = new Uint8Array(await real.sign('HMAC', await real.importKey('raw', kLen ? k : new Uint8Array(1), alg, false, ['sign']), d));
    if (kLen) assert.deepEqual(ours, theirs);
    assert.equal(ours.length, 32);
    const key = await subtleHmacHkdf.importKey('raw', k, alg, false, ['verify']);
    assert.equal(await subtleHmacHkdf.verify('HMAC', key, ours, d), true);
  }
});

test('HKDF-SHA256 deriveBits matches WebCrypto', async () => {
  const ikm = rand(32), salt = rand(16), info = rand(10);
  const params = { name: 'HKDF', hash: 'SHA-256', salt, info };
  const ours = await subtleHmacHkdf.deriveBits(params, await subtleHmacHkdf.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), 256);
  const theirs = await real.deriveBits(params, await real.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), 256);
  assert.deepEqual(new Uint8Array(ours), new Uint8Array(theirs));
});

test('digest matches WebCrypto for SHA-256/384/512', async () => {
  const data = rand(333);
  for (const alg of ['SHA-256', 'SHA-384', 'SHA-512']) {
    assert.deepEqual(new Uint8Array(await subtleHmacHkdf.digest(alg, data)), new Uint8Array(await real.digest(alg, data)));
  }
  assert.deepEqual(new Uint8Array(await subtleHmacHkdf.digest({ name: 'SHA-256' }, data)), new Uint8Array(await real.digest('SHA-256', data)));
});

test('anything else fails loudly', async () => {
  await assert.rejects(async () => subtleHmacHkdf.importKey('raw', rand(16), { name: 'AES-GCM' }, false, []), /not implemented/);
  assert.throws(() => subtleHmacHkdf.encrypt(), /not implemented/);
});

test('trust-stack TSP seal/open works with only the shim as crypto.subtle', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto), randomUUID: () => webcrypto.randomUUID(), subtle: subtleHmacHkdf },
  });
  try {
    const p = await import('@p2p-trust-stack/core/crypto/primitives.js');
    const recipient = await p.generateHpkeKeyPair();
    const sender = await p.generateHpkeKeyPair();
    const plaintext = new TextEncoder().encode('consent: safe enough to try');
    const aad = new TextEncoder().encode('ctx');
    const sealed = await p.hpkeAuthSeal(recipient.publicKey, sender, plaintext, aad);
    const opened = await p.hpkeAuthOpen(recipient, sender.publicKey, sealed.enc, sealed.ciphertext, aad);
    assert.equal(new TextDecoder().decode(opened), 'consent: safe enough to try');
  } finally {
    Object.defineProperty(globalThis, 'crypto', original);
  }
});
