import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptMessage, encryptMessage, messageKeyAt, newAgreementKeyPair, newSenderKey, openSenderKey, sealSenderKey,
} from '../src/chat/crypto.ts';

const ctxFor = (k: ReturnType<typeof newSenderKey>) => ({ conversationId: k.conversationId, epoch: k.epoch, senderKeyId: k.id });

test('a message encrypts once and decrypts with the delivered sender key', async () => {
  const alice = newAgreementKeyPair();
  const bob = newAgreementKeyPair();
  const key = newSenderKey('conv1', 3);
  const env = { conversationId: 'conv1', epoch: 3, senderKeyId: key.id, senderDeviceId: 'a', recipientDeviceId: 'b' };
  const sealed = await sealSenderKey(env, key, alice, bob.publicKey);
  const got = await openSenderKey(env, sealed, bob, alice.publicKey);
  const payload = await encryptMessage(key, 0, { t: 'text', body: 'hello kitchen' });
  assert.ok(!payload.includes('hello'));
  assert.deepEqual(await decryptMessage(got, ctxFor(key), payload), { t: 'text', body: 'hello kitchen' });
  assert.deepEqual(await decryptMessage(got, ctxFor(key), await encryptMessage(key, 5, { t: 'text', body: 'later' })), { t: 'text', body: 'later' });
});

test('envelopes only open for the intended device, from the claimed sender, in their context', async () => {
  const alice = newAgreementKeyPair();
  const bob = newAgreementKeyPair();
  const mallory = newAgreementKeyPair();
  const key = newSenderKey('conv1', 1);
  const env = { conversationId: 'conv1', epoch: 1, senderKeyId: key.id, senderDeviceId: 'a', recipientDeviceId: 'b' };
  const sealed = await sealSenderKey(env, key, alice, bob.publicKey);
  await assert.rejects(openSenderKey(env, sealed, mallory, alice.publicKey), /does not open/);
  await assert.rejects(openSenderKey(env, sealed, bob, mallory.publicKey), /does not open/, 'wrong sender');
  await assert.rejects(openSenderKey({ ...env, epoch: 2 }, sealed, bob, alice.publicKey), /does not open/, 'other epoch');
  const forged = await sealSenderKey(env, key, mallory, bob.publicKey);
  await assert.rejects(openSenderKey(env, forged, bob, alice.publicKey), /does not open/, 'a server cannot pass off its own key');
});

test('tampered messages, wrong context and keys received later are refused', async () => {
  const key = newSenderKey('conv1', 1);
  const payload = await encryptMessage(key, 2, { t: 'text', body: 'secret' });
  const wire = JSON.parse(payload);
  const flipped = JSON.stringify({ ...wire, ct: wire.ct.replace(/^./, (c: string) => (c === 'A' ? 'B' : 'A')) });
  await assert.rejects(decryptMessage(key, ctxFor(key), flipped), /signature/);
  await assert.rejects(decryptMessage(key, { ...ctxFor(key), epoch: 2 }, payload), /signature/);
  // A joiner receives the chain from iteration 3 on: earlier messages cannot be read.
  const joiner = { ...key, chainKey: Buffer.from(ratchet(key, 3)).toString('base64'), iteration: 3 };
  await assert.rejects(decryptMessage(joiner, ctxFor(key), payload), /predates/);
  assert.deepEqual(await decryptMessage(joiner, ctxFor(key), await encryptMessage(key, 3, { t: 'text', body: 'welcome' })), { t: 'text', body: 'welcome' });
  assert.notDeepEqual(messageKeyAt(key, 3), messageKeyAt(key, 4));
});

// chainKey(n): step the chain like the sender does (for simulating a late joiner).
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
function ratchet(k: { chainKey: string }, n: number): Uint8Array {
  let c = new Uint8Array(Buffer.from(k.chainKey, 'base64'));
  for (let i = 0; i < n; i++) c = hmac(sha256, c, Uint8Array.of(0x02));
  return c;
}
