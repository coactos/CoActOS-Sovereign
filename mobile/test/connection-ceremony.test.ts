/**
 * The offline, in-person VRC ceremony: two `ConnectionCeremony` instances (one
 * initiator, one responder) drive the full exchange over mocked actions and
 * reach a verified connection on both sides. The QR frame transport is the real
 * `relationship-qr.ts`; only the VTA-layer calls are stubbed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectionCeremony, type CeremonyActions, type IdentityPacket } from '../src/connection-ceremony.js';
import type { DtgCredentialVc, SignedHandshake } from '@coactos/vta-core';

function makeActions(myDid: string): { actions: CeremonyActions; kept: DtgCredentialVc[] } {
  const kept: DtgCredentialVc[] = [];
  const actions: CeremonyActions = {
    async identity(): Promise<IdentityPacket> {
      return { did: myDid, name: `Person ${myDid}`, rotationLog: [`log-${myDid}`] };
    },
    async signRequest(nonce, session, to): Promise<SignedHandshake> {
      return {
        message: { type: 'coactos-relationship-request', instance: '', session, nonce, from: myDid, to, method: 'in_person', rootKeyVersion: 0, at: new Date().toISOString() },
        signature: `sig-request-${myDid}`,
      };
    },
    async signAccept(nonce, session, to, requestDigest): Promise<SignedHandshake> {
      return {
        message: { type: 'coactos-relationship-accept', instance: '', session, nonce, from: myDid, to, method: 'in_person', requestDigest, rootKeyVersion: 0, at: new Date().toISOString() },
        signature: `sig-accept-${myDid}`,
      };
    },
    async complete(): Promise<DtgCredentialVc> {
      return { type: ['VerifiableCredential', 'RelationshipCredential'], id: `vrc-${myDid}` } as unknown as DtgCredentialVc;
    },
    async keepPeerVrc(vc: DtgCredentialVc) { kept.push(vc); },
  };
  return { actions, kept };
}

async function runExchange(a: ConnectionCeremony, b: ConnectionCeremony): Promise<void> {
  await Promise.all([a.start(), b.start()]);
  let guard = 0;
  while (a.step !== 'done' && b.step !== 'done') {
    if (a.step === 'failed' || b.step === 'failed') throw new Error(`failed: ${a.error ?? b.error} (${a.step} / ${b.step})`);
    if (++guard > 1000) throw new Error(`stuck at ${a.step} / ${b.step}`);
    let progressed = false;
    for (const [shower, scanner] of [[a, b], [b, a]] as const) {
      if (shower.showing) {
        for (const f of shower.framesToShow()) await scanner.scan(f);
        await shower.advance();
        progressed = true;
      }
    }
    if (!progressed) await new Promise((r) => setTimeout(r, 0));
  }
}

test('in-person ceremony: both sides reach done and hold each other’s VRC', async () => {
  const a = makeActions('did:scid:vh:1:aaa');
  const b = makeActions('did:scid:vh:1:bbb');
  const initiator = new ConnectionCeremony('initiator', a.actions);
  const responder = new ConnectionCeremony('responder', b.actions);

  await runExchange(initiator, responder);

  assert.equal(initiator.step, 'done');
  assert.equal(responder.step, 'done');
  assert.equal(initiator.error, null);
  assert.equal(responder.error, null);
  // Each side kept the other's VRC (one VRC held per side).
  assert.equal(a.kept.length, 1);
  assert.equal(b.kept.length, 1);
  // A shared nonce/session was agreed on through the request.
  assert.equal(initiator.nonce, responder.nonce);
  assert.ok(initiator.nonce.length > 0);
  // Both sides know the other's DID.
  assert.equal(initiator.theirs?.did, 'did:scid:vh:1:bbb');
  assert.equal(responder.theirs?.did, 'did:scid:vh:1:aaa');
});

test('cycling codes: repeats, back-to-back and out-of-order reads still complete the exchange', async () => {
  // What the live scanner actually sees: the presenter's frames cycle on screen while the
  // other phone keeps reading, so every code is seen again (sometimes twice in a row, and
  // in a different order) before the set is complete. The transport must ignore the
  // repeats and finish the exchange exactly as it does with one clean read per code.
  const a = makeActions('did:scid:vh:1:aaa');
  const b = makeActions('did:scid:vh:1:bbb');
  const initiator = new ConnectionCeremony('initiator', a.actions);
  const responder = new ConnectionCeremony('responder', b.actions);
  await Promise.all([initiator.start(), responder.start()]);

  let guard = 0;
  while (initiator.step !== 'done' || responder.step !== 'done') {
    if (initiator.step === 'failed' || responder.step === 'failed') {
      throw new Error(`failed: ${initiator.error ?? responder.error} (${initiator.step} / ${responder.step})`);
    }
    if (++guard > 500) throw new Error(`stuck at ${initiator.step} / ${responder.step}`);
    for (const [shower, scanner] of [[initiator, responder], [responder, initiator]] as const) {
      if (!shower.showing) continue;
      const frames = shower.framesToShow();
      const reads = [...frames].reverse().concat(frames, frames, frames.slice(0, 1));
      for (const f of reads) await scanner.scan(f);
      await shower.advance();
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  assert.equal(initiator.step, 'done');
  assert.equal(responder.step, 'done');
  assert.equal(initiator.error, null);
  assert.equal(responder.error, null);
  // Each side still holds exactly one VRC — the repeats were not taken as new payloads.
  assert.equal(a.kept.length, 1);
  assert.equal(b.kept.length, 1);
});
test('each step says where it stands in the exchange', async () => {
  const { stepNumber } = await import('../src/connection-ceremony.js');
  assert.equal(stepNumber('initiator', 'show-identity'), 'Step 1 of 5: ');
  assert.equal(stepNumber('responder', 'scan-vrc'), 'Step 5 of 5: ');
  assert.equal(stepNumber('initiator', 'done'), '');
});
