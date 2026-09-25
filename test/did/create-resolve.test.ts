/**
 * Tests for createDidPeer4() / resolveDidPeer4() / verifyDidPeer4().
 *
 * Covers:
 *   - createDidPeer4() produces a valid long-form DID string
 *   - resolveDidPeer4() recovers the original document
 *   - verifyDidPeer4() confirms self-certification
 *   - document round-trip: resolved document matches constructed document
 *   - with and without transport service entry
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test test/did/create-resolve.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDidPeer4 } from '../../src/did/create.js';
import { resolveDidPeer4 } from '../../src/did/resolve.js';
import { verifyDidPeer4 } from '../../src/did/verify.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('createDidPeer4: returns a valid long-form did:peer:4 string', async () => {
  const result = await createDidPeer4();

  assert.ok(result.did.startsWith('did:peer:4'), 'DID must start with did:peer:4');
  assert.ok(result.did.includes(':'), 'long-form DID must contain a colon separator after the hash');
  assert.ok(result.shortFormDid.startsWith('did:peer:4'), 'short-form DID must start with did:peer:4');
  assert.ok(!result.shortFormDid.includes(':', 9), 'short-form DID must not contain a second colon');
});

test('createDidPeer4: returns Ed25519 and X25519 key pairs', async () => {
  const result = await createDidPeer4();

  assert.equal(result.signingKeyPair.secretKey.length, 32, 'Ed25519 secret key must be 32 bytes');
  assert.equal(result.signingKeyPair.publicKey.length, 32, 'Ed25519 public key must be 32 bytes');
  assert.equal(result.agreementKeyPair.secretKey.length, 32, 'X25519 secret key must be 32 bytes');
  assert.equal(result.agreementKeyPair.publicKey.length, 32, 'X25519 public key must be 32 bytes');
});

test('createDidPeer4: document has correct structure', async () => {
  const result = await createDidPeer4();
  const doc = result.document;

  assert.ok(Array.isArray(doc['@context']), 'document must have @context array');
  assert.ok(doc['@context'].includes('https://www.w3.org/ns/did/v1'), 'document must include W3C DID context');
  assert.equal(doc.verificationMethod.length, 2, 'document must have 2 verification methods');
  assert.equal(doc.verificationMethod[0].type, 'Multikey', 'verification method type must be Multikey');
  assert.ok(doc.verificationMethod[0].publicKeyMultibase.startsWith('z6Mk'), 'Ed25519 key must start with z6Mk');
  assert.ok(doc.verificationMethod[1].publicKeyMultibase.startsWith('z6LS'), 'X25519 key must start with z6LS');
  assert.deepEqual(doc.authentication, ['#key-1'], 'authentication must reference #key-1');
  assert.deepEqual(doc.keyAgreement, ['#key-2'], 'keyAgreement must reference #key-2');
  assert.ok(!doc.id, 'document must not have an id field (set after resolution)');
});

test('createDidPeer4: document includes TSP service entry when transport is provided', async () => {
  const result = await createDidPeer4({
    peerId: '12D3KooWfakePeerId',
    multiaddrs: ['/ip4/127.0.0.1/tcp/4001'],
  });

  assert.ok(Array.isArray(result.document.service), 'document must have service array');
  assert.equal(result.document.service!.length, 1, 'document must have exactly one service entry');
  assert.equal(result.document.service![0].id, '#tsp', 'service id must be #tsp');
  assert.equal(result.document.service![0].type, 'TSPTransport', 'service type must be TSPTransport');
});

test('createDidPeer4: document has no service entry when transport is omitted', async () => {
  const result = await createDidPeer4();
  assert.ok(!result.document.service || result.document.service.length === 0, 'document must not have service entry when transport is omitted');
});

test('resolveDidPeer4: recovers the original document', async () => {
  const result = await createDidPeer4();
  const resolved = resolveDidPeer4(result.did);

  // The resolved document should match the original, plus have the id field set
  assert.equal(resolved.id, result.did, 'resolved document id must equal the full long-form DID');
  assert.deepEqual(resolved.verificationMethod, result.document.verificationMethod, 'verification methods must match');
  assert.deepEqual(resolved.authentication, result.document.authentication, 'authentication must match');
  assert.deepEqual(resolved.keyAgreement, result.document.keyAgreement, 'keyAgreement must match');
});

test('resolveDidPeer4: resolved document has id set to the full DID', async () => {
  const result = await createDidPeer4();
  const resolved = resolveDidPeer4(result.did);

  assert.equal(resolved.id, result.did, 'resolved document id must be the full long-form DID string');
});

test('verifyDidPeer4: returns true for a freshly created DID', async () => {
  const result = await createDidPeer4();
  const ok = await verifyDidPeer4(result.did);
  assert.equal(ok, true, 'verifyDidPeer4 must return true for a freshly created DID');
});

test('verifyDidPeer4: returns false for a tampered DID', async () => {
  const result = await createDidPeer4();
  // Flip the last character of the DID
  const tampered = result.did.slice(0, -1) + (result.did.endsWith('A') ? 'B' : 'A');
  const ok = await verifyDidPeer4(tampered);
  assert.equal(ok, false, 'verifyDidPeer4 must return false for a tampered DID');
});

test('createDidPeer4: two calls produce different DIDs', async () => {
  const result1 = await createDidPeer4();
  const result2 = await createDidPeer4();
  assert.notEqual(result1.did, result2.did, 'two createDidPeer4 calls must produce different DIDs');
});
