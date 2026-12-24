/**
 * Verified Signature Credentials through a signing ceremony: a role offer
 * (signed "assign") and its acceptance (signed "accept"), verified by the
 * instance, stored in its trust DB, kept and re-verifiable on the phones.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { artifactDigest, verifySignatureCredential, verifyVtaLog } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
import { isRevoked } from '../src/trust/membership-credentials.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev;
let alan: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

before(async () => {
  inst = await startInstance('sign.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  await alan.client.useLink(inv.joinUrl, 'Alan');
});
after(async () => { await inst.close(); });

const credentialRow = (uuid: string) => credentialsRepo.findByUuid(inst.env.trust.ds, uuid);

test('a role assignment produces two signatures, verifiable offline from the phone’s copy', async () => {
  const { role } = await api().createRole(await tok(ada), { name: 'Treasurer', purpose: 'Keep the books' });
  const { offer, assignments } = await api().offerRole(await tok(ada), role.id, grace.did, 'You like spreadsheets');
  assert.equal(assignments[0].status, 'draft', 'not an offer until signed');
  assert.equal((await api().myRoles(await tok(grace))).roles.length, 0, 'Grace does not see an unsigned draft');
  assert.deepEqual((await api().signatureRequests(await tok(ada))).requests.map((r) => [r.intent, r.artifact.role.name]), [['assign', 'Treasurer']]);
  assert.equal((await api().signatureRequests(await tok(grace))).requests.length, 0, 'not Grace’s turn yet');
  await assert.rejects(grace.client.signRequest(inst.url, offer.ceremonyId), (e) => status(e) === 409, 'order is enforced');

  // Ada signs the offer on her phone; Grace now has an offer and a request to sign.
  const afterAssign = await ada.client.signRequest(inst.url, offer.ceremonyId);
  assert.deepEqual(afterAssign.waitingFor, { did: grace.did, displayName: 'Grace', intent: 'accept' });
  assert.equal((await api().role(await tok(grace), role.id)).assignments[0].status, 'offered');
  const [req] = (await api().signatureRequests(await tok(grace))).requests;
  assert.equal(req.artifact.assignee.did, grace.did);
  assert.equal(req.artifact.note, 'You like spreadsheets');

  // Grace accepts by signing the same artifact.
  const done = await grace.client.signRequest(inst.url, offer.ceremonyId);
  assert.equal(done.status, 'complete');
  const detail = await api().role(await tok(grace), role.id);
  assert.equal(detail.assignments[0].status, 'accepted');
  assert.deepEqual(detail.assignments[0].signatures.map((s) => [s.displayName, s.intent, Boolean(s.signedAt)]), [['Ada', 'assign', true], ['Grace', 'accept', true]]);

  // Both are in the instance trust DB, each with a revocation slot.
  const uuids = (await inst.env.db.query('SELECT credential_uuid FROM app.ceremony_signers WHERE ceremony_id = $1 ORDER BY position', [offer.ceremonyId])).rows;
  for (const { credential_uuid } of uuids) {
    const row = await credentialRow(credential_uuid);
    assert.equal(row?.vcType, 'custom_endorsement');
    assert.equal(row?.status, 'issued');
    assert.notEqual(row?.statusListIndex, null);
  }

  // Grace's phone kept both; verify them from the phone's copy with nothing but the signers' logs.
  const kept = await grace.vta.listSignatures(done.artifactId);
  assert.equal(kept.length, 2);
  for (const k of kept) {
    const log = verifyVtaLog(k.vc.issuer, (await api().didLog(await tok(grace), k.vc.issuer)).rotationLog).log;
    const v = verifySignatureCredential(k.vc, { log, expect: { signedDigest: artifactDigest(done.artifact), artifactId: done.artifactId } });
    assert.ok([ada.did, grace.did].includes(v.signerDid));
  }
  assert.deepEqual(kept.map((k) => (k.vc.credentialSubject as { intent: string }).intent).sort(), ['accept', 'assign']);
});

test('the instance refuses signatures that are not exactly right', async () => {
  const { role } = await api().createRole(await tok(ada), { name: 'Scribe' });
  const { offer } = await api().offerRole(await tok(ada), role.id, alan.did);
  const token = await tok(ada);
  const req = await api().signingRequest(token, offer.ceremonyId);
  await ada.client.syncCredentials(inst.url);
  const sign = (over: Partial<Parameters<typeof ada.vta.signArtifact>[1]>) => ada.vta.signArtifact('coactos', {
    artifactId: req.artifactId, artifact: req.artifact, artifactType: req.artifactType, intent: req.intent,
    community: req.community, taskContext: req.taskContext, credentialStatus: req.credentialStatus, ...over,
  });

  // A different artifact, the wrong intent, or a missing/wrong status slot.
  await assert.rejects(api().submitSignature(token, offer.ceremonyId, await sign({ artifact: { ...req.artifact, note: 'changed' } })), /signedDigest does not match/);
  await assert.rejects(api().submitSignature(token, offer.ceremonyId, await sign({ intent: 'accept' })), /intent does not match/);
  await assert.rejects(api().submitSignature(token, offer.ceremonyId, await sign({ credentialStatus: undefined })), /status entry/);
  // Someone else's valid signature submitted as Ada's.
  const good = await sign({});
  await assert.rejects(api().submitSignature(await tok(alan), offer.ceremonyId, good), (e) => status(e) === 409 || status(e) === 403);
  // The right one goes through.
  assert.equal((await api().submitSignature(token, offer.ceremonyId, good)).waitingFor?.did, alan.did);
});

test('declining revokes the offer’s signature; stepping down revokes both', async () => {
  const { role } = await api().createRole(await tok(ada), { name: 'Greeter' });
  const first = (await api().offerRole(await tok(ada), role.id, alan.did)).offer;
  await ada.client.signRequest(inst.url, first.ceremonyId);
  await assert.rejects(api().respondToRoleOffer(await tok(alan), first.assignmentId, true), /by signing it on your phone/);
  await api().respondToRoleOffer(await tok(alan), first.assignmentId, false);
  let c = await api().ceremony(await tok(ada), first.ceremonyId);
  assert.equal(c.status, 'cancelled');
  assert.equal(c.signers[0].revokeReason, 'offer declined');
  const assignUuid = (await inst.env.db.query('SELECT credential_uuid FROM app.ceremony_signers WHERE ceremony_id = $1 AND position = 0', [first.ceremonyId])).rows[0].credential_uuid;
  const cred = await credentialRow(assignUuid);
  assert.equal(cred?.status, 'revoked');
  assert.equal(await isRevoked(inst.env.trust.ds, cred!.uuid), true, 'flipped on the status list');

  const second = (await api().offerRole(await tok(ada), role.id, alan.did)).offer;
  await ada.client.signRequest(inst.url, second.ceremonyId);
  await alan.client.signRequest(inst.url, second.ceremonyId);
  await api().endRoleAssignment(await tok(alan), second.assignmentId);
  c = await api().ceremony(await tok(alan), second.ceremonyId);
  assert.deepEqual(c.signers.map((s) => s.revokeReason), ['stepped down', 'stepped down']);
});

test('the person offering can withdraw an unsigned draft', async () => {
  const { role } = await api().createRole(await tok(ada), { name: 'Archivist' });
  const { offer } = await api().offerRole(await tok(ada), role.id, alan.did);
  const d = await api().endRoleAssignment(await tok(ada), offer.assignmentId);
  assert.equal(d.assignments[0].status, 'withdrawn');
  assert.equal((await api().signatureRequests(await tok(ada))).requests.length, 0);
});

test('in a formal group, people sign under the group’s membership; leaving it stops a pending signature', async () => {
  const g = (await api().createCircle(await tok(ada), { name: 'Finance', kind: 'team' })).circle;
  await api().addCircleMember(await tok(ada), g.id, alan.did);
  const formal = await ada.client.formalizeGroup(inst.url, g.id);
  const { role } = await api().createRole(await tok(ada), { circleId: g.id, name: 'Bookkeeper' });
  const { offer } = await api().offerRole(await tok(ada), role.id, alan.did);
  const signed = await ada.client.signRequest(inst.url, offer.ceremonyId);
  assert.equal(signed.signers[0].community, formal.circle.vtcDid, 'Ada signs as a member of the formal group');
  assert.equal(signed.signers[1].community, formal.circle.vtcDid);

  // Signing under a membership that has since been revoked is refused…
  const req = await api().signingRequest(await tok(alan), offer.ceremonyId);
  await alan.client.syncCredentials(inst.url);
  const vc = await alan.vta.signArtifact('coactos', {
    artifactId: req.artifactId, artifact: req.artifact, artifactType: req.artifactType, intent: req.intent,
    community: req.community, taskContext: req.taskContext, credentialStatus: req.credentialStatus,
  });
  await api().removeCircleMember(await tok(ada), g.id, alan.did); // revokes Alan's VTC membership credential
  // …and leaving the group withdraws the offer and revokes Ada's signature on it.
  await assert.rejects(api().submitSignature(await tok(alan), offer.ceremonyId, vc), /no longer waiting|not a current member/);
  const c = await api().ceremony(await tok(ada), offer.ceremonyId);
  assert.deepEqual([c.status, c.signers[0].revokeReason], ['cancelled', 'left the group']);
  assert.equal((await api().role(await tok(ada), role.id)).assignments[0].status, 'withdrawn');
});
