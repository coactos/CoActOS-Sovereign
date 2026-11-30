/**
 * Peer relationships (D17): a signed request and acceptance, then each person
 * mints a peer VRC about the other and keeps the other's VRC about them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { encodeRotationLogEntry } from '@p2p-trust-stack/core/did/rotation-codec.js';
import { sha256 } from '@p2p-trust-stack/core/crypto/primitives.js';
import { EmbeddedVtaLayer, type SecretStore } from '../src/identity/vta-layer.ts';
import { verifyVtaLog } from '../src/identity/verify-log.ts';
import { handshakeDigest, safetyCode, verifyPeerVrc } from '../src/credentials/relationship-credential.ts';

const memoryStore = (): SecretStore => {
  const map = new Map<string, string>();
  return { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), delete: async (k) => void map.delete(k) };
};

async function person(name: string) {
  const vta = await EmbeddedVtaLayer.open(new SqliteDataSource(':memory:'), memoryStore());
  const me = await vta.createVta(name);
  return { vta, name, did: me.did, log: async () => (await vta.rotationLog()).map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64')) };
}

const base = { instance: 'coop.example.org', session: 'sess-1', nonce: 'n0nce', method: 'in_person' as const };

test('two people make mutual peer VRCs through a relayed handshake', async () => {
  const ada = await person('Ada');
  const bo = await person('Bo');
  const request = await ada.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-request', to: bo.did });
  const accept = await bo.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-accept', to: ada.did, requestDigest: handshakeDigest(request.message) });

  const adaVrc = await ada.vta.completeRelationship({ ...base, peer: { did: bo.did, name: 'Bo', rotationLog: await bo.log() }, request, accept });
  const boVrc = await bo.vta.completeRelationship({ ...base, peer: { did: ada.did, name: 'Ada', rotationLog: await ada.log() }, request, accept });
  assert.deepEqual(await ada.vta.completeRelationship({ ...base, peer: { did: bo.did, name: 'Bo', rotationLog: await bo.log() }, request, accept }), adaVrc, 'idempotent');

  // Same claim fields as upstream's mintPeerVrc, signed with the VTA key.
  assert.ok(adaVrc.type.includes('RelationshipCredential'));
  assert.equal(adaVrc.issuer, ada.did);
  assert.equal((adaVrc.credentialSubject as { id: string }).id, bo.did);
  const v = verifyPeerVrc(adaVrc, verifyVtaLog(ada.did, await ada.log()).log, { subject: bo.did });
  assert.equal(v.claim.rfiDigest, handshakeDigest(request.message));
  assert.equal(v.claim.rfaReplyDigest, handshakeDigest(accept.message));
  assert.equal(v.claim.method, 'in_person');

  // Before the swap: established but not yet verified.
  let rel = (await ada.vta.listRelationships())[0];
  assert.equal(rel.peerName, 'Bo');
  assert.equal(rel.verified, false);

  await ada.vta.keepPeerVrc(boVrc, await bo.log());
  await bo.vta.keepPeerVrc(adaVrc, await ada.log());
  await ada.vta.keepPeerVrc(boVrc, await bo.log());
  rel = (await ada.vta.listRelationships())[0];
  assert.deepEqual([rel.peerDid, rel.verified, rel.method], [bo.did, true, 'in_person']);
  assert.equal(rel.received!.issuer, bo.did);
  assert.equal((await bo.vta.listRelationships())[0].peerName, 'Ada');
});

test('forged or mismatched handshakes and credentials are refused', async () => {
  const ada = await person('Ada');
  const bo = await person('Bo');
  const eve = await person('Eve');
  const request = await ada.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-request', to: bo.did });
  const accept = await bo.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-accept', to: ada.did, requestDigest: handshakeDigest(request.message) });
  const peerBo = { did: bo.did, name: 'Bo', rotationLog: await bo.log() };

  // An acceptance that answers another request.
  const other = await bo.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-accept', to: ada.did, requestDigest: 'sha256:00' });
  await assert.rejects(ada.vta.completeRelationship({ ...base, peer: peerBo, request, accept: other }), /different request/);
  // Eve signs "as Bo".
  const forged = { ...accept, signature: (await eve.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-accept', to: ada.did, requestDigest: handshakeDigest(request.message) })).signature };
  await assert.rejects(ada.vta.completeRelationship({ ...base, peer: peerBo, request, accept: forged }), /does not verify/);
  // A tampered message (the relay changing the method).
  await assert.rejects(ada.vta.completeRelationship({ ...base, peer: peerBo, request: { ...request, message: { ...request.message, method: 'relayed' } }, accept }), /does not verify/);
  // Another session.
  await assert.rejects(ada.vta.completeRelationship({ ...base, session: 'other', peer: peerBo, request, accept }), /session does not match/);
  await assert.rejects(ada.vta.signRelationshipMessage({ ...base, type: 'coactos-relationship-request', to: ada.did }), /yourself/);

  const boVrc = await bo.vta.completeRelationship({ ...base, peer: { did: ada.did, name: 'Ada', rotationLog: await ada.log() }, request, accept });
  // Ada has not completed her side: Bo's VRC is not about a connection her phone made.
  await assert.rejects(ada.vta.keepPeerVrc(boVrc, await bo.log()), /not about a connection/);
  // Eve cannot hand Ada Bo's credential as hers, nor one about someone else.
  await ada.vta.completeRelationship({ ...base, peer: peerBo, request, accept });
  await assert.rejects(ada.vta.keepPeerVrc({ ...boVrc, issuer: eve.did }, await eve.log()), /could not be verified/);
  await assert.rejects(eve.vta.keepPeerVrc(boVrc, await bo.log()), /about someone else/);
});

test('the safety code is the same on both screens and changes with the session', () => {
  const a = safetyCode(sha256, 'n1', 'did:scid:vh:1:A', 'did:scid:vh:1:B');
  assert.equal(a, safetyCode(sha256, 'n1', 'did:scid:vh:1:B', 'did:scid:vh:1:A'));
  assert.match(a, /^\d{3} \d{3}$/);
  assert.notEqual(a, safetyCode(sha256, 'n2', 'did:scid:vh:1:A', 'did:scid:vh:1:B'));
});
