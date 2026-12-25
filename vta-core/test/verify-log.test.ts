/** An identity is only accepted with its own log, and only when every entry of it is valid. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScidVhMethod } from '@p2p-trust-stack/core/did/scid-vh-method.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { createScidVhFromSeed } from '../src/identity/create-from-seed.ts';
import { rotationKeyPair } from '../src/identity/seed-keys.ts';
import { verifyVtaLog, VtaVerificationError } from '../src/identity/verify-log.ts';
import { requireSeedControls } from '../src/identity/vta-layer.ts';
import { encodeLog, forgedGenesis, forgedLastEntry } from './forged-logs.ts';

const seed = new Uint8Array(32).fill(41);
const g = createScidVhFromSeed(seed);
const rotated = async (times: number): Promise<RotationLogEntry[]> => {
  const log = [...g.log];
  for (let i = 0; i < times; i++) {
    log.push(await new ScidVhMethod().rotate({
      currentLog: log, outgoingSigningKeyPair: rotationKeyPair(seed, i), newSigningKeyPair: rotationKeyPair(seed, i + 1),
      nextSigningPublicKey: rotationKeyPair(seed, i + 2).publicKey, witnessAttestations: [],
    }));
  }
  return log;
};

test('genuine logs verify: new, rotated, made by the stack, and with a name claimed', async () => {
  assert.equal(verifyVtaLog(g.did, encodeLog(g.log)).log.length, 1);
  const twice = verifyVtaLog(g.did, encodeLog(await rotated(2)));
  assert.equal(twice.log.length, 3);
  assert.deepEqual(twice.signingPublicKey, rotationKeyPair(seed, 2).publicKey);

  const method = new ScidVhMethod();
  const made = await method.create();
  assert.deepEqual(verifyVtaLog(made.did, encodeLog(made.log)).signingPublicKey, made.signingKeyPair.publicKey);
  const named = await method.claimName({
    currentLog: made.log, nameUri: 'name:ada', outgoingSigningKeyPair: made.signingKeyPair, newSigningKeyPair: made.signingKeyPair,
    nextSigningPublicKey: made.nextSigningKeyPairs[0].publicKey,
  } as Parameters<ScidVhMethod['claimName']>[0]);
  assert.equal(verifyVtaLog(made.did, encodeLog([...made.log, named])).log.length, 2);
});

test('a log that the DID was not made from is refused', async () => {
  const f = forgedGenesis(g.did);
  assert.throws(() => verifyVtaLog(g.did, encodeLog(f.log)), VtaVerificationError);
  const other = createScidVhFromSeed(new Uint8Array(32).fill(42));
  assert.throws(() => verifyVtaLog(g.did, encodeLog(other.log)), VtaVerificationError, 'someone else’s genuine log');
});

test('a log with any invalid entry is refused, not read up to it', async () => {
  for (const real of [g.log, await rotated(2)]) {
    assert.throws(() => verifyVtaLog(g.did, encodeLog(forgedLastEntry(g.did, real).log)), VtaVerificationError);
  }
  const log = await rotated(2);
  const badSignature = log.map((e, i) => (i === 1 ? { ...e, signature: new Uint8Array(64) } : e));
  assert.throws(() => verifyVtaLog(g.did, encodeLog(badSignature)), VtaVerificationError, 'in the middle');
  assert.throws(() => verifyVtaLog(g.did, encodeLog([log[0], log[2]])), VtaVerificationError, 'one left out');
  assert.throws(() => verifyVtaLog(g.did, encodeLog([...log, log[2]])), VtaVerificationError, 'one repeated');
});

test('restoring from the 24 words refuses the same logs', async () => {
  requireSeedControls(seed, g.did, await rotated(1));
  // The same keys, but a DID that was not made from this log.
  const did = createScidVhFromSeed(new Uint8Array(32).fill(43)).did;
  assert.throws(() => requireSeedControls(seed, did, g.log));
  const f = forgedLastEntry(g.did, g.log);
  // Claiming the version the words' key has does not help.
  assert.throws(() => requireSeedControls(seed, g.did, [...g.log, { ...f.log[1], version: 0 }]));
});
