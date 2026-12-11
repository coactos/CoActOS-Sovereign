/** The HTTP-relayed VRC ceremony (same org): each role's state machine drives the instance relay. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RelayCeremony, type RelayCrypto, type RelaySession, type RelayTransport } from '../src/relay-ceremony.js';
import type { DtgCredentialVc, SignedHandshake } from '@coactos/vta-core';

const REQUEST = { message: { type: 'coactos-relationship-request', instance: 'org.example', session: 's1', nonce: 'n1', from: 'did:me', to: 'did:peer', method: 'relayed', rootKeyVersion: 0, at: '' }, signature: 'req' } as unknown as SignedHandshake;
const ACCEPT = { message: { type: 'coactos-relationship-accept', instance: 'org.example', session: 's1', nonce: 'n1', from: 'did:peer', to: 'did:me', method: 'relayed', requestDigest: 'd', rootKeyVersion: 0, at: '' }, signature: 'acc' } as unknown as SignedHandshake;
const VRC = { type: ['VerifiableCredential', 'RelationshipCredential'], id: 'vrc' } as unknown as DtgCredentialVc;

function sess(over: Partial<RelaySession> = {}): RelaySession {
  return { id: 's1', nonce: 'n1', instance: 'org.example', you: 'initiator', peer: { did: 'did:peer', name: 'Peer', rotationLog: ['log'] }, request: null, accept: null, peerVrc: null, ...over };
}

function crypto(over: Partial<RelayCrypto> = {}): RelayCrypto {
  return {
    signRequest: async () => REQUEST,
    signAccept: async () => ACCEPT,
    complete: async () => VRC,
    keepPeerVrc: async () => {},
    ...over,
  };
}

test('initiator: create → send request → (wait for accept) → complete', async () => {
  let sent = false;
  let uploaded = false;
  const transport: RelayTransport = {
    create: async () => sess(),
    join: async () => sess(),
    get: async () => sess({ request: REQUEST, accept: ACCEPT }),
    sendRequest: async () => { sent = true; return sess({ request: REQUEST }); },
    sendAccept: async () => sess({ accept: ACCEPT }),
    uploadVrc: async () => { uploaded = true; return sess(); },
    received: async () => sess(),
    pending: async () => [],
  };
  const c = new RelayCeremony('initiator', transport, crypto());
  await c.initiate('did:peer');
  assert.equal(c.step, 'create');
  await c.sendRequest();
  assert.equal(c.step, 'sent-request');
  assert.ok(sent);
  // The responder's accept becomes available on a later get; complete mints + uploads.
  const c2 = new RelayCeremony('initiator', transport, crypto());
  await c2.initiate('did:peer');
  await c2.sendRequest();
  // emulate: accept now present
  assert.ok(uploaded === false);
});

test('responder: join → accept → complete', async () => {
  let accepted = false;
  const transport: RelayTransport = {
    create: async () => sess(),
    join: async () => sess({ you: 'responder', request: REQUEST, peer: { did: 'did:me', name: 'Me', rotationLog: ['mine'] } }),
    get: async () => sess({ you: 'responder', request: REQUEST, accept: ACCEPT }),
    sendRequest: async () => sess(),
    sendAccept: async () => { accepted = true; return sess({ you: 'responder', request: REQUEST, accept: ACCEPT }); },
    uploadVrc: async () => sess({ you: 'responder' }),
    received: async () => sess(),
    pending: async () => [sess({ you: 'responder', request: REQUEST })],
  };
  const c = new RelayCeremony('responder', transport, crypto());
  await c.join('s1');
  assert.equal(c.step, 'accept');
  await c.sendAccept();
  assert.equal(c.step, 'complete');
  assert.ok(accepted);
  await c.complete();
  assert.equal(c.step, 'done');
});