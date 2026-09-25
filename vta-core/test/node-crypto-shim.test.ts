/** The device shim must behave like node:crypto for what the trust stack uses. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as real from 'node:crypto';
import * as shim from '../src/shims/node-crypto.ts';

test('createHash(sha256) matches node:crypto for bytes and strings', () => {
  for (const input of [new Uint8Array(0), real.randomBytes(1), real.randomBytes(1000)]) {
    assert.deepEqual(new Uint8Array(shim.createHash('sha256').update(input).digest()),
      new Uint8Array(real.createHash('sha256').update(input).digest()));
  }
  assert.equal(shim.createHash('sha256').update('héllo').update('!').digest('hex'),
    real.createHash('sha256').update('héllo').update('!').digest('hex'));
});

test('randomBytes returns a Buffer with Node string encodings', () => {
  const b = shim.randomBytes(32);
  assert.equal(b.length, 32);
  assert.equal(typeof b.toString('base64url'), 'string');
  assert.equal(Buffer.from(b.toString('base64url'), 'base64url').length, 32);
});

test('unsupported algorithms fail loudly', () => {
  assert.throws(() => shim.createHash('md5'), /not supported on device/);
});
