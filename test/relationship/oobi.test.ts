/**
 * Tests for OOBI encoding/decoding — Step 4, Task 4.1.
 *
 * Covers:
 *   - Round-trip: encodeOobi → decodeOobi → deep-equal original
 *   - Starts with "-TAC" (3-item GenericGroup counter)
 *   - Empty multiaddrs array round-trips correctly
 *   - Malformed input throws SyntaxError
 *   - Different VIDs produce different encoded OOBIs
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test test/relationship/oobi.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateEd25519KeyPair,
} from '../../src/crypto/primitives.js';
import {
  cesrEncode,
  cesrEncodeGroup,
  CESR_CODES,
} from '../../src/crypto/cesr.js';
import {
  encodeOobi,
  decodeOobi,
} from '../../src/relationship/oobi.js';
import type { OobiPayload } from '../../src/relationship/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeVid(): string {
  const kp = generateEd25519KeyPair();
  return cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, kp.publicKey);
}

function makeOobi(overrides?: Partial<OobiPayload>): OobiPayload {
  return {
    vid: makeVid(),
    peerId: '12D3KooWExamplePeerIdABCDEFGHIJKLMNOPQRSTUVWXYZ',
    multiaddrs: ['/ip4/127.0.0.1/tcp/4001', '/ip4/192.168.1.1/udp/4001/quic-v1'],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Round-trip tests
// ---------------------------------------------------------------------------

test('encodeOobi/decodeOobi: round trip — vid, peerId, multiaddrs preserved', () => {
  const oobi = makeOobi();
  const encoded = encodeOobi(oobi);
  const decoded = decodeOobi(encoded);

  assert.equal(decoded.vid, oobi.vid, 'vid must be preserved');
  assert.equal(decoded.peerId, oobi.peerId, 'peerId must be preserved');
  assert.deepEqual(decoded.multiaddrs, oobi.multiaddrs, 'multiaddrs must be preserved');
});

test('encodeOobi/decodeOobi: empty multiaddrs array round-trips correctly', () => {
  const oobi = makeOobi({ multiaddrs: [] });
  const encoded = encodeOobi(oobi);
  const decoded = decodeOobi(encoded);

  assert.deepEqual(decoded.multiaddrs, [], 'empty multiaddrs must round-trip as empty array');
});

test('encodeOobi/decodeOobi: single multiaddr round-trips correctly', () => {
  const oobi = makeOobi({ multiaddrs: ['/ip4/10.0.0.1/tcp/9000'] });
  const encoded = encodeOobi(oobi);
  const decoded = decodeOobi(encoded);

  assert.deepEqual(decoded.multiaddrs, ['/ip4/10.0.0.1/tcp/9000']);
});

test('encodeOobi/decodeOobi: peerId with special characters round-trips correctly', () => {
  const oobi = makeOobi({ peerId: '12D3KooWABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcdefghijklmnop' });
  const encoded = encodeOobi(oobi);
  const decoded = decodeOobi(encoded);

  assert.equal(decoded.peerId, oobi.peerId);
});

// ---------------------------------------------------------------------------
// Wire format properties
// ---------------------------------------------------------------------------

test('encodeOobi: encoded string starts with "-TAD" (3-item GenericGroup)', () => {
  // The cesr library encodes count=3 as base64url(3) = 'D', so the prefix is '-TAD'.
  // (GenericGroup counter: '-T' + base64url(count), where base64url(3) = 'D')
  const oobi = makeOobi();
  const encoded = encodeOobi(oobi);

  assert.ok(encoded.startsWith('-TAD'), `encoded OOBI must start with "-TAD" (3-item GenericGroup), got "${encoded.slice(0, 8)}"`);
});

test('encodeOobi: encoded string is ASCII-safe (CESR is base64url)', () => {
  const oobi = makeOobi();
  const encoded = encodeOobi(oobi);

  // All characters should be ASCII printable (base64url + '-' for counter prefix).
  assert.ok(/^[\x20-\x7E]+$/.test(encoded), 'encoded OOBI must be ASCII-safe');
});

test('encodeOobi: different VIDs produce different encoded OOBIs', () => {
  const oobi1 = makeOobi();
  const oobi2 = makeOobi(); // different VID (fresh key pair)

  const encoded1 = encodeOobi(oobi1);
  const encoded2 = encodeOobi(oobi2);

  assert.notEqual(encoded1, encoded2, 'different VIDs must produce different encoded OOBIs');
});

test('encodeOobi: same OOBI encoded twice produces identical strings (deterministic)', () => {
  const oobi = makeOobi();
  const encoded1 = encodeOobi(oobi);
  const encoded2 = encodeOobi(oobi);

  assert.equal(encoded1, encoded2, 'encodeOobi must be deterministic');
});

// ---------------------------------------------------------------------------
// Error cases
// ---------------------------------------------------------------------------

test('decodeOobi: malformed input throws SyntaxError', () => {
  assert.throws(
    () => decodeOobi('not-a-cesr-string'),
    SyntaxError,
    'malformed input must throw SyntaxError',
  );
});

test('decodeOobi: empty string throws SyntaxError', () => {
  assert.throws(
    () => decodeOobi(''),
    SyntaxError,
    'empty string must throw SyntaxError',
  );
});

test('decodeOobi: wrong item count throws SyntaxError', () => {
  // A 2-item group (not 3) should throw.
  const twoItemGroup = cesrEncodeGroup([
    { code: CESR_CODES.ED25519_PUBLIC_KEY, bytes: new Uint8Array(32).fill(1) },
    { code: CESR_CODES.VARIABLE_BYTES, bytes: new TextEncoder().encode('peerId') },
  ]);

  assert.throws(
    () => decodeOobi(twoItemGroup),
    SyntaxError,
    '2-item group must throw SyntaxError (expected 3 items)',
  );
});

test('encodeOobi: non-ED25519_PUBLIC_KEY vid throws TypeError', () => {
  // Construct a fake VID that is not an ED25519_PUBLIC_KEY CESR string.
  // Use a SHA2_256_DIGEST code instead.
  const fakeVid = cesrEncode(CESR_CODES.SHA2_256_DIGEST, new Uint8Array(32).fill(0xab));

  assert.throws(
    () => encodeOobi({ vid: fakeVid, peerId: 'test', multiaddrs: [] }),
    TypeError,
    'non-ED25519_PUBLIC_KEY vid must throw TypeError',
  );
});
