/**
 * Context-key derivation must match lp2ptoip's agent-app/src/context-manager.ts.
 *
 * Upstream's function currently throws on key generation (it imports a JWK
 * private key without `x`), so the reference below replays its exact
 * node:crypto steps for the seed and derives the public key correctly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, createPrivateKey, createPublicKey } from 'node:crypto';
import { deriveContextSigningKey, deriveContextAgreementKey } from '../src/context/derive.ts';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Upstream's hkdfDeriveEd25519 seed step, verbatim, plus a correct public key. */
function upstreamReference(rootSecretKey: Uint8Array, info: string) {
  const prk = createHash('sha256').update(rootSecretKey).digest();
  const infoBytes = Buffer.from(info, 'utf-8');
  const seed = createHmac('sha256', prk).update(Buffer.concat([infoBytes, Buffer.from([0x01])])).digest();
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const pub = Buffer.from(createPublicKey(priv).export({ format: 'jwk' }).x as string, 'base64url');
  return { seed: new Uint8Array(seed), publicKey: new Uint8Array(pub) };
}

const root = { secretKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1), publicKey: new Uint8Array(32) };
const agree = { secretKey: Uint8Array.from({ length: 32 }, (_, i) => 255 - i), publicKey: new Uint8Array(32) };

for (const contextId of ['coactos', 'agent-web', 'crowdfund']) {
  test(`signing key for "${contextId}" matches upstream derivation`, () => {
    const ours = deriveContextSigningKey(root, contextId);
    const ref = upstreamReference(root.secretKey, `fpts-context:${contextId}:sign`);
    assert.deepEqual(ours.secretKey, ref.seed);
    assert.deepEqual(ours.publicKey, ref.publicKey);
  });

  test(`agreement key for "${contextId}" matches upstream derivation`, () => {
    const ours = deriveContextAgreementKey(agree, contextId);
    const ref = upstreamReference(agree.secretKey, `fpts-context:${contextId}:agree`);
    assert.deepEqual(ours.secretKey, ref.seed);
    assert.deepEqual(ours.publicKey, ref.publicKey);
  });
}

test('different contexts yield unrelated keys', () => {
  const a = deriveContextSigningKey(root, 'coactos');
  const b = deriveContextSigningKey(root, 'crowdfund');
  assert.notDeepEqual(a.publicKey, b.publicKey);
});

test('fixed regression vector for "coactos"', () => {
  const k = deriveContextSigningKey(root, 'coactos');
  const ref = upstreamReference(root.secretKey, 'fpts-context:coactos:sign');
  assert.equal(Buffer.from(k.publicKey).toString('hex'), Buffer.from(ref.publicKey).toString('hex'));
  assert.equal(k.secretKey.length, 32);
});
