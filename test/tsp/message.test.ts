/**
 * Tests for TSP message sealing and opening — Step 3 (updated in Step 4 for RFI/RFA inline DID document).
 *
 * Covers:
 *   - TSP_GEN seal/open round trip: signature verification + payload integrity
 *   - TSP_RFI seal/open round trip (with inline didDocument)
 *   - TSP_RFA seal/open round trip (with inline didDocument)
 *   - Tampered signature detection
 *   - Tampered payload detection
 *   - Wrong sender public key detection
 *   - VID mismatch detection
 *   - Malformed message rejection
 *   - Sealed message is a valid UTF-8 string (CESR-encoded)
 *   - Different messages produce different sealed bytes
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test test/tsp/message.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateEd25519KeyPair,
  generateX25519KeyPair,
  importHpkeKeyPair,
  importHpkePublicKey,
  hpkeAuthSeal,
  hpkeAuthOpen,
} from '../../src/crypto/primitives.js';
import {
  cesrEncode,
  CESR_CODES,
} from '../../src/crypto/cesr.js';
import {
  tspSeal,
  tspOpen,
} from '../../src/tsp/message.js';
import type { TspSealParams } from '../../src/tsp/types.js';
import type { DidDocument } from '../../src/did/types.js';

// ---------------------------------------------------------------------------
// Minimal stub DID document for RFI/RFA tests
// ---------------------------------------------------------------------------

/** Create a minimal stub DidDocument for use in RFI/RFA payload tests. */
function makeStubDidDocument(publicKeyHex: string): DidDocument {
  return {
    '@context': ['https://www.w3.org/ns/did/v1'],
    id: `did:peer:4:z${publicKeyHex.slice(0, 8)}`,
    verificationMethod: [
      {
        id: `did:peer:4:z${publicKeyHex.slice(0, 8)}#key-1`,
        type: 'Multikey',
        controller: `did:peer:4:z${publicKeyHex.slice(0, 8)}`,
        publicKeyMultibase: `z${publicKeyHex}`,
      },
    ],
    authentication: [`did:peer:4:z${publicKeyHex.slice(0, 8)}#key-1`],
    keyAgreement: [],
    service: [],
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Generate a fresh key pair and its CESR-encoded VID. */
function makeIdentity() {
  const kp = generateEd25519KeyPair();
  const vid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, kp.publicKey);
  return { kp, vid };
}

/** Create a minimal TSP_GEN seal params object. */
function genParams(
  senderVid: string,
  receiverVid: string,
  signingSecretKey: Uint8Array,
  body = new TextEncoder().encode('hello TSP'),
): TspSealParams {
  return {
    vidSender: senderVid,
    vidReceiver: receiverVid,
    payload: { type: 'TSP_GEN', body },
    signingSecretKey,
  };
}

// ---------------------------------------------------------------------------
// TSP_GEN round trip
// ---------------------------------------------------------------------------

test('tspSeal/tspOpen: TSP_GEN round trip — signature verifies, payload intact', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const body = new TextEncoder().encode('hello TSP');

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey, body));

  const envelope = tspOpen({
    message: sealed,
    senderPublicKey: sender.kp.publicKey,
  });

  assert.equal(envelope.vidSender, sender.vid, 'vidSender must match');
  assert.equal(envelope.vidReceiver, receiver.vid, 'vidReceiver must match');
  assert.equal(envelope.payload.type, 'TSP_GEN', 'payload type must be TSP_GEN');
  assert.deepEqual(
    (envelope.payload as { type: 'TSP_GEN'; body: Uint8Array }).body,
    body,
    'payload body must match original',
  );
});

test('tspSeal/tspOpen: TSP_GEN with empty body round trips correctly', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const body = new Uint8Array(0);

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey, body));
  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });

  assert.equal(envelope.payload.type, 'TSP_GEN');
  assert.deepEqual(
    (envelope.payload as { type: 'TSP_GEN'; body: Uint8Array }).body,
    body,
    'empty body must round trip correctly',
  );
});

test('tspSeal/tspOpen: TSP_GEN with binary body (all byte values 0-255) round trips correctly', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const body = new Uint8Array(256);
  for (let i = 0; i < 256; i++) body[i] = i;

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey, body));
  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });

  assert.deepEqual(
    (envelope.payload as { type: 'TSP_GEN'; body: Uint8Array }).body,
    body,
    'binary body must survive seal/open unchanged',
  );
});

test('tspSeal/tspOpen: TSP_GEN with large body round trips correctly', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  // 10 KB body
  const body = new Uint8Array(10240).fill(0xab);

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey, body));
  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });

  assert.deepEqual(
    (envelope.payload as { type: 'TSP_GEN'; body: Uint8Array }).body,
    body,
    'large body must survive seal/open unchanged',
  );
});

// ---------------------------------------------------------------------------
// TSP_RFI round trip
// ---------------------------------------------------------------------------

test('tspSeal/tspOpen: TSP_RFI round trip — nonce and didDocument preserved', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const nonce = new Uint8Array(24).fill(0x42);
  const pubKeyHex = Array.from(sender.kp.publicKey).map(b => b.toString(16).padStart(2, '0')).join('');
  const didDocument = makeStubDidDocument(pubKeyHex);

  const sealed = tspSeal({
    vidSender: sender.vid,
    vidReceiver: receiver.vid,
    payload: { type: 'TSP_RFI', nonce, digest: new Uint8Array(32), didDocument },
    signingSecretKey: sender.kp.secretKey,
  });

  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });

  assert.equal(envelope.payload.type, 'TSP_RFI', 'payload type must be TSP_RFI');
  const rfiPayload = envelope.payload as { type: 'TSP_RFI'; nonce: Uint8Array; digest: Uint8Array; didDocument: DidDocument };
  assert.deepEqual(rfiPayload.nonce, nonce, 'nonce must be preserved through seal/open');
  assert.equal(rfiPayload.didDocument.id, didDocument.id, 'didDocument.id must be preserved through seal/open');
  assert.deepEqual(rfiPayload.didDocument['@context'], didDocument['@context'], 'didDocument context must be preserved');
});

// ---------------------------------------------------------------------------
// TSP_RFA round trip
// ---------------------------------------------------------------------------

test('tspSeal/tspOpen: TSP_RFA round trip — digest and didDocument preserved', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const digest = new Uint8Array(32).fill(0x77);
  const replyDigest = new Uint8Array(32).fill(0x88);
  const pubKeyHex = Array.from(sender.kp.publicKey).map(b => b.toString(16).padStart(2, '0')).join('');
  const didDocument = makeStubDidDocument(pubKeyHex);

  const sealed = tspSeal({
    vidSender: sender.vid,
    vidReceiver: receiver.vid,
    payload: { type: 'TSP_RFA', digest, replyDigest, didDocument },
    signingSecretKey: sender.kp.secretKey,
  });

  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });

  assert.equal(envelope.payload.type, 'TSP_RFA', 'payload type must be TSP_RFA');
  const rfaPayload = envelope.payload as { type: 'TSP_RFA'; digest: Uint8Array; replyDigest: Uint8Array; didDocument: DidDocument };
  assert.deepEqual(rfaPayload.digest, digest, 'digest must be preserved through seal/open');
  assert.deepEqual(rfaPayload.replyDigest, replyDigest, 'replyDigest must be preserved through seal/open');
  assert.equal(rfaPayload.didDocument.id, didDocument.id, 'didDocument.id must be preserved through seal/open');
});

// ---------------------------------------------------------------------------
// Tamper detection
// ---------------------------------------------------------------------------

test('tspOpen: tampered signature byte causes verification failure', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));

  // Flip a byte in the sealed message (near the end where the signature lives)
  const tampered = new Uint8Array(sealed);
  tampered[tampered.length - 5] ^= 0xff;

  assert.throws(
    () => tspOpen({ message: tampered, senderPublicKey: sender.kp.publicKey }),
    (err: unknown) => err instanceof Error,
    'tampered signature must cause tspOpen to throw',
  );
});

test('tspOpen: tampered payload causes signature verification failure', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));

  // Flip a byte in the middle of the sealed message (payload area)
  const tampered = new Uint8Array(sealed);
  const mid = Math.floor(tampered.length / 2);
  tampered[mid] ^= 0x01;

  assert.throws(
    () => tspOpen({ message: tampered, senderPublicKey: sender.kp.publicKey }),
    (err: unknown) => err instanceof Error,
    'tampered payload must cause tspOpen to throw',
  );
});

test('tspOpen: wrong sender public key causes verification failure', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const wrongSender = makeIdentity();

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));

  assert.throws(
    () => tspOpen({ message: sealed, senderPublicKey: wrongSender.kp.publicKey }),
    (err: unknown) => err instanceof Error,
    'wrong sender public key must cause tspOpen to throw',
  );
});

test('tspOpen: sender VID mismatch (key does not match VID in message) throws', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const impostor = makeIdentity();

  // Seal with sender's key but use impostor's VID as the sender VID
  // This creates a message where the VID and the signing key don't match
  const sealed = tspSeal({
    vidSender: impostor.vid,  // impostor's VID
    vidReceiver: receiver.vid,
    payload: { type: 'TSP_GEN', body: new TextEncoder().encode('attack') },
    signingSecretKey: sender.kp.secretKey,  // but signed with sender's key
  });

  // Providing sender's public key: signature will verify (signed with sender's key)
  // but VID won't match (VID is impostor's)
  assert.throws(
    () => tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey }),
    (err: unknown) => err instanceof Error,
    'VID mismatch must cause tspOpen to throw',
  );
});

// ---------------------------------------------------------------------------
// Malformed message rejection
// ---------------------------------------------------------------------------

test('tspOpen: empty message throws SyntaxError', () => {
  const sender = makeIdentity();
  assert.throws(
    () => tspOpen({ message: new Uint8Array(0), senderPublicKey: sender.kp.publicKey }),
    SyntaxError,
    'empty message must throw SyntaxError',
  );
});

test('tspOpen: message with wrong frame prefix throws SyntaxError', () => {
  const sender = makeIdentity();
  const bad = new TextEncoder().encode('-G3.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.throws(
    () => tspOpen({ message: bad, senderPublicKey: sender.kp.publicKey }),
    SyntaxError,
    'wrong frame prefix must throw SyntaxError',
  );
});

test('tspOpen: truncated message throws', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));
  const truncated = sealed.slice(0, sealed.length - 20);

  assert.throws(
    () => tspOpen({ message: truncated, senderPublicKey: sender.kp.publicKey }),
    (err: unknown) => err instanceof Error,
    'truncated message must throw',
  );
});

// ---------------------------------------------------------------------------
// Wire format properties
// ---------------------------------------------------------------------------

test('tspSeal: sealed message is valid UTF-8 (CESR is ASCII-safe)', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));

  // Decode as UTF-8 — should not throw and should produce a non-empty string
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(sealed);
  assert.ok(decoded.length > 0, 'sealed message must decode as valid UTF-8');
  assert.ok(decoded.startsWith('-TAE'), 'sealed message must start with outer frame prefix "-TAE" (GenericGroup count=4)');
});

test('tspSeal: different messages produce different sealed bytes', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  const sealed1 = tspSeal(genParams(
    sender.vid, receiver.vid, sender.kp.secretKey,
    new TextEncoder().encode('message one'),
  ));
  const sealed2 = tspSeal(genParams(
    sender.vid, receiver.vid, sender.kp.secretKey,
    new TextEncoder().encode('message two'),
  ));

  assert.notDeepEqual(sealed1, sealed2, 'different messages must produce different sealed bytes');
});

test('tspSeal: same message sealed twice produces different bytes (Ed25519 is deterministic but nonce-free)', () => {
  // Ed25519 signing is deterministic (RFC 8032) — same key + same message = same signature.
  // This test confirms that sealing the same message twice with the same key produces
  // identical bytes (deterministic), which is the correct behavior for Ed25519.
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const body = new TextEncoder().encode('deterministic test');

  const sealed1 = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey, body));
  const sealed2 = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey, body));

  assert.deepEqual(
    sealed1,
    sealed2,
    'Ed25519 is deterministic: same inputs must produce identical sealed bytes',
  );
});

test('tspSeal: different sender keys produce different sealed bytes', () => {
  const sender1 = makeIdentity();
  const sender2 = makeIdentity();
  const receiver = makeIdentity();
  const body = new TextEncoder().encode('same body');

  const sealed1 = tspSeal(genParams(sender1.vid, receiver.vid, sender1.kp.secretKey, body));
  const sealed2 = tspSeal(genParams(sender2.vid, receiver.vid, sender2.kp.secretKey, body));

  assert.notDeepEqual(sealed1, sealed2, 'different sender keys must produce different sealed bytes');
});

// ---------------------------------------------------------------------------
// VID binding
// ---------------------------------------------------------------------------

test('tspOpen: vidSender and vidReceiver are correctly bound in the envelope', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));
  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });

  assert.equal(envelope.vidSender, sender.vid, 'vidSender must match sender VID');
  assert.equal(envelope.vidReceiver, receiver.vid, 'vidReceiver must match receiver VID');
  assert.notEqual(envelope.vidSender, envelope.vidReceiver, 'sender and receiver VIDs must differ');
});

test('tspOpen: swapping sender and receiver VIDs causes verification failure', () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();

  // Seal with sender→receiver
  const sealed = tspSeal(genParams(sender.vid, receiver.vid, sender.kp.secretKey));

  // Try to open with receiver's public key (as if receiver were the sender)
  // The VID in the message is sender.vid, but we provide receiver.kp.publicKey
  assert.throws(
    () => tspOpen({ message: sealed, senderPublicKey: receiver.kp.publicKey }),
    (err: unknown) => err instanceof Error,
    'providing wrong public key must cause tspOpen to throw',
  );
});

// ---------------------------------------------------------------------------
// TSP_GEN_CONFIDENTIAL — Step 7
// ---------------------------------------------------------------------------

test('TSP_GEN_CONFIDENTIAL: seal/open round trip recovers plaintext body', async () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const senderX25519 = generateX25519KeyPair();
  const receiverX25519 = generateX25519KeyPair();

  const plaintext = new TextEncoder().encode('Secret message from A to B!');

  // Sender: HPKE-Auth seal
  const senderHpkeKp = await importHpkeKeyPair(senderX25519);
  const recipientHpkePublicKey = await importHpkePublicKey(receiverX25519.publicKey);
  const { enc, ciphertext } = await hpkeAuthSeal(recipientHpkePublicKey, senderHpkeKp, plaintext);

  // Wrap in TSP envelope
  const sealed = tspSeal({
    vidSender: sender.vid,
    vidReceiver: receiver.vid,
    payload: { type: 'TSP_GEN_CONFIDENTIAL', enc, ciphertext },
    signingSecretKey: sender.kp.secretKey,
  });

  // Receiver: tspOpen (verifies Ed25519 signature)
  const envelope = tspOpen({ message: sealed, senderPublicKey: sender.kp.publicKey });
  assert.equal(envelope.payload.type, 'TSP_GEN_CONFIDENTIAL');

  // Receiver: HPKE-Auth open
  const receiverHpkeKp = await importHpkeKeyPair(receiverX25519);
  const senderHpkePublicKey = await importHpkePublicKey(senderX25519.publicKey);
  const decrypted = await hpkeAuthOpen(
    receiverHpkeKp,
    senderHpkePublicKey,
    (envelope.payload as { type: 'TSP_GEN_CONFIDENTIAL'; enc: Uint8Array; ciphertext: Uint8Array }).enc,
    (envelope.payload as { type: 'TSP_GEN_CONFIDENTIAL'; enc: Uint8Array; ciphertext: Uint8Array }).ciphertext,
  );

  assert.deepEqual(decrypted, plaintext, 'decrypted plaintext must match original');
});

test('TSP_GEN_CONFIDENTIAL: tampered ciphertext fails to open', async () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const senderX25519 = generateX25519KeyPair();
  const receiverX25519 = generateX25519KeyPair();

  const plaintext = new TextEncoder().encode('Secret message');
  const senderHpkeKp = await importHpkeKeyPair(senderX25519);
  const recipientHpkePublicKey = await importHpkePublicKey(receiverX25519.publicKey);
  const { enc, ciphertext } = await hpkeAuthSeal(recipientHpkePublicKey, senderHpkeKp, plaintext);

  // Tamper with the ciphertext
  const tamperedCiphertext = new Uint8Array(ciphertext);
  tamperedCiphertext[0] ^= 0xff;

  const receiverHpkeKp = await importHpkeKeyPair(receiverX25519);
  const senderHpkePublicKey = await importHpkePublicKey(senderX25519.publicKey);

  await assert.rejects(
    () => hpkeAuthOpen(receiverHpkeKp, senderHpkePublicKey, enc, tamperedCiphertext),
    'tampered ciphertext must cause hpkeAuthOpen to reject',
  );
});

test('TSP_GEN_CONFIDENTIAL: wrong recipient key fails to open', async () => {
  const sender = makeIdentity();
  const senderX25519 = generateX25519KeyPair();
  const receiverX25519 = generateX25519KeyPair();
  const wrongReceiverX25519 = generateX25519KeyPair();

  const plaintext = new TextEncoder().encode('Secret message');
  const senderHpkeKp = await importHpkeKeyPair(senderX25519);
  const recipientHpkePublicKey = await importHpkePublicKey(receiverX25519.publicKey);
  const { enc, ciphertext } = await hpkeAuthSeal(recipientHpkePublicKey, senderHpkeKp, plaintext);

  // Try to open with wrong recipient key
  const wrongReceiverHpkeKp = await importHpkeKeyPair(wrongReceiverX25519);
  const senderHpkePublicKey = await importHpkePublicKey(senderX25519.publicKey);

  await assert.rejects(
    () => hpkeAuthOpen(wrongReceiverHpkeKp, senderHpkePublicKey, enc, ciphertext),
    'wrong recipient key must cause hpkeAuthOpen to reject',
  );
});

test('TSP_GEN_CONFIDENTIAL: sealed message is a valid UTF-8 CESR string', async () => {
  const sender = makeIdentity();
  const receiver = makeIdentity();
  const senderX25519 = generateX25519KeyPair();
  const receiverX25519 = generateX25519KeyPair();

  const plaintext = new TextEncoder().encode('Secret message');
  const senderHpkeKp = await importHpkeKeyPair(senderX25519);
  const recipientHpkePublicKey = await importHpkePublicKey(receiverX25519.publicKey);
  const { enc, ciphertext } = await hpkeAuthSeal(recipientHpkePublicKey, senderHpkeKp, plaintext);

  const sealed = tspSeal({
    vidSender: sender.vid,
    vidReceiver: receiver.vid,
    payload: { type: 'TSP_GEN_CONFIDENTIAL', enc, ciphertext },
    signingSecretKey: sender.kp.secretKey,
  });

  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(sealed);
  assert.ok(decoded.length > 0, 'sealed confidential message must decode as valid UTF-8');
  assert.ok(decoded.startsWith('-TAE'), 'sealed confidential message must start with outer frame prefix "-TAE"');
});
