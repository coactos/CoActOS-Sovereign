/**
 * Verified Signature Credentials: built on the device with the context key,
 * verifiable by anyone from the signer's rotation log alone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { createDidPeer4 } from '@p2p-trust-stack/core/did/create.js';
import { buildDtgCredential } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { encodeRotationLogEntry } from '@p2p-trust-stack/core/did/rotation-codec.js';
import { EmbeddedVtaLayer, type SecretStore } from '../src/identity/vta-layer.ts';
import { verifyVtaLog } from '../src/identity/verify-log.ts';
import { verifyContextDelegation } from '../src/identity/delegation.ts';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import {
  artifactDigest, canonicalJson, credentialDigest, verifySignatureCredential, SignatureCredentialError,
} from '../src/credentials/signature-credential.ts';

const memoryStore = (): SecretStore => {
  const map = new Map<string, string>();
  return { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), delete: async (k) => void map.delete(k) };
};

async function person(name: string) {
  const vta = await EmbeddedVtaLayer.open(new SqliteDataSource(':memory:'), memoryStore());
  const me = await vta.createVta(name);
  return { vta, did: me.did, encodedLog: async () => (await vta.rotationLog()).map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64')) };
}

/** A community (did:peer:4) issuing a VMC to the person, as an instance does. */
async function giveMembership(p: Awaited<ReturnType<typeof person>>) {
  const community = await createDidPeer4();
  const vc = buildDtgCredential({
    subtype: 'MembershipCredential', id: 'urn:uuid:test-vmc', issuerDid: community.did, subjectDid: p.did,
    claim: { memberOf: community.did, membershipRole: 'member' }, validFrom: Math.floor(Date.now() / 1000),
    verificationMethod: `${community.did}#key-1`, signerSecretKey: community.signingKeyPair.secretKey,
  });
  await p.vta.saveMembershipCredential(vc, 'issued');
  return { communityDid: community.did, vmc: vc };
}

const artifact = { type: 'role-assignment', role: { name: 'Seed steward' }, assignee: 'did:x', note: 'Thanks!' };
const request = (community: string) => ({
  artifactId: 'urn:coactos:test:role-assignment:1', artifact, artifactType: 'role-assignment', intent: 'accept' as const, community,
});

test('digests are canonical: key order and undefined values do not matter', () => {
  assert.equal(artifactDigest({ b: 1, a: [1, { d: 2, c: 3 }], u: undefined }), artifactDigest({ a: [1, { c: 3, d: 2 }], b: 1 }));
  assert.equal(canonicalJson({ b: 'x', a: 1 }), '{"a":1,"b":"x"}');
  assert.match(artifactDigest(artifact), /^sha256:[0-9a-f]{64}$/);
});

test('a device signs an artifact; anyone verifies it from the signer’s rotation log alone', async () => {
  const ada = await person('Ada');
  const { communityDid, vmc } = await giveMembership(ada);
  const vc = await ada.vta.signArtifact('coactos', { ...request(communityDid), expectedDigest: artifactDigest(artifact), taskContext: 'ceremony-1' });

  assert.deepEqual(vc.type, ['VerifiableCredential', 'DTGCredential', 'SignatureCredential']);
  assert.equal(vc.issuer, ada.did);
  assert.equal(vc.credentialSubject.id, 'urn:coactos:test:role-assignment:1');
  assert.match(vc.proof.verificationMethod, /^did:key:z6Mk/);

  // A stranger: only the encoded log and the credential.
  const log = verifyVtaLog(ada.did, await ada.encodedLog()).log;
  const v = verifySignatureCredential(JSON.parse(JSON.stringify(vc)), {
    log, contextId: 'coactos', expect: { signedDigest: artifactDigest(artifact), intent: 'accept' },
  });
  assert.equal(v.signerDid, ada.did);
  assert.equal(v.community, communityDid);
  assert.equal(v.membershipDigest, credentialDigest(vmc));
  assert.equal(v.taskContext, 'ceremony-1');

  // The signer's own device keeps it.
  assert.equal((await ada.vta.listSignatures('urn:coactos:test:role-assignment:1')).length, 1);
});

test('tampering, wrong expectations and foreign logs are refused', async () => {
  const ada = await person('Ada');
  const grace = await person('Grace');
  const { communityDid } = await giveMembership(ada);
  const vc = await ada.vta.signArtifact('coactos', request(communityDid));
  const log = verifyVtaLog(ada.did, await ada.encodedLog()).log;

  const tampered = structuredClone(vc);
  (tampered.credentialSubject as Record<string, unknown>).intent = 'assign';
  assert.throws(() => verifySignatureCredential(tampered, { log }), /does not verify/);
  assert.throws(() => verifySignatureCredential(vc, { log, expect: { signedDigest: artifactDigest({ other: true }) } }), /signedDigest does not match/);
  assert.throws(() => verifySignatureCredential(vc, { log, contextId: 'other-app' }), /delegation/);
  const graceLog = verifyVtaLog(grace.did, await grace.encodedLog()).log;
  assert.throws(() => verifySignatureCredential(vc, { log: graceLog }), SignatureCredentialError);
});

test('the device refuses to sign without a membership credential, or when the artifact differs', async () => {
  const ada = await person('Ada');
  await assert.rejects(ada.vta.signArtifact('coactos', request('did:peer:4:unknown')), /no membership credential/);
  const { communityDid } = await giveMembership(ada);
  await assert.rejects(ada.vta.signArtifact('coactos', { ...request(communityDid), expectedDigest: artifactDigest({ other: 1 }) }), /does not match/);
});

test('a person attests their own asset: self-issued, no community behind it', async () => {
  const ada = await person('Ada');
  const asset = { uuid: 'asset-1', kind: 'file', name: 'Field notes.pdf', contentRef: '/docs/field-notes.pdf', mime: 'application/pdf', size: 1234 };
  const vc = await ada.vta.attestArtifact({
    contextId: 'coactos', artifactId: 'urn:coactos:asset:asset-1', artifact: asset, artifactType: 'coactos:asset',
  });

  assert.deepEqual(vc.type, ['VerifiableCredential', 'DTGCredential', 'SignatureCredential']);
  assert.equal(vc.issuer, ada.did);
  assert.equal(vc.credentialSubject.id, 'urn:coactos:asset:asset-1');

  // Anyone holding only the person's rotation log can verify it.
  const log = verifyVtaLog(ada.did, await ada.encodedLog()).log;
  const v = verifySignatureCredential(JSON.parse(JSON.stringify(vc)), { log, contextId: 'coactos' });
  assert.equal(v.intent, 'self-attest');
  assert.equal(v.signedDigest, artifactDigest(asset));
  // Self-attested: the "community" is the signer themselves, and the credential
  // digested is the delegation they issued to their own app context.
  assert.equal(v.community, ada.did);
  assert.equal(v.membershipDigest, credentialDigest((await ada.vta.provisionContext('coactos')).delegation));

  // Kept on the signer's device, and re-readable by artifact.
  assert.equal((await ada.vta.listSignatures('urn:coactos:asset:asset-1')).length, 1);
});

test('a self-attestation needs no membership credential, and binds the exact artifact', async () => {
  const ada = await person('Ada'); // holds no membership at all
  const vc = await ada.vta.attestArtifact({
    contextId: 'coactos', artifactId: 'urn:coactos:asset:x', artifact: { a: 1 }, artifactType: 'coactos:asset',
  });
  const log = verifyVtaLog(ada.did, await ada.encodedLog()).log;
  assert.equal(verifySignatureCredential(vc, { log }).signedDigest, artifactDigest({ a: 1 }));
  assert.throws(
    () => verifySignatureCredential(vc, { log, expect: { signedDigest: artifactDigest({ a: 2 }) } }),
    /signedDigest does not match/,
  );
});

test('the VTA delegates a device’s own keys: a verifiable credential, not a server flag', async () => {
  const ada = await person('Ada');
  const device = await createDidPeer4(); // stands in for a browser's own key pair
  const chatAgreement = await createDidPeer4();
  const validUntil = Math.floor(Date.now() / 1000) + 90 * 86_400;

  const delegation = await ada.vta.delegateDeviceKeys({
    contextId: 'coactos',
    signingPublicKey: device.signingKeyPair.publicKey,
    agreementPublicKey: chatAgreement.agreementKeyPair.publicKey,
    validUntil,
  });

  assert.deepEqual(delegation.type, ['VerifiableCredential', 'DTGCredential', 'DelegationCredential']);
  // Issued by and about the VTA, signed with its ROOT key — not by the device.
  assert.equal(delegation.issuer, ada.did);
  assert.equal((delegation.credentialSubject as { id?: string }).id, ada.did);

  // Anyone with the VTA's rotation log alone can verify it, and learns exactly which
  // key may act for the person in that context.
  const log = verifyVtaLog(ada.did, await ada.encodedLog()).log;
  const rootPublicKey = extractEd25519PublicKey(log[log.length - 1].didDocument);
  const verified = verifyContextDelegation(delegation, {
    vtaDid: ada.did, rootPublicKey, contextId: 'coactos', requirePurposes: ['authentication'],
  });
  assert.deepEqual([...verified.signingPublicKey], [...device.signingKeyPair.publicKey]);
  assert.deepEqual([...verified.agreementPublicKey], [...chatAgreement.agreementKeyPair.publicKey]);
  assert.equal(verified.validUntil, validUntil);

  // It is not a licence for a different context, and it is refused once past its window.
  assert.throws(() => verifyContextDelegation(delegation, { vtaDid: ada.did, rootPublicKey, contextId: 'other-app' }), /expected "other-app"/);
  assert.throws(() => verifyContextDelegation(delegation, { vtaDid: ada.did, rootPublicKey, now: validUntil + 1 }), /DelegationError|expired/i);
});

test('another person’s device keeps a verified copy', async () => {
  const ada = await person('Ada');
  const grace = await person('Grace');
  const { communityDid } = await giveMembership(ada);
  const vc = await ada.vta.signArtifact('coactos', request(communityDid));
  const v = await grace.vta.keepSignature(vc, await ada.encodedLog());
  assert.equal(v.signerDid, ada.did);
  const kept = await grace.vta.listSignatures();
  assert.equal(kept.length, 1);
  await grace.vta.keepSignature(vc, await ada.encodedLog()); // idempotent
  assert.equal((await grace.vta.listSignatures()).length, 1);
  await assert.rejects(grace.vta.keepSignature(vc, await grace.encodedLog()), /rotation log|does not/);
});
