/** Agreements: drafting, publishing, ratification by a live signer set, joiners, leavers, versions, withdrawal. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { artifactDigest, verifySignatureCredential, verifyVtaLog } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // admin of the Kitchen group
let alan: Dev;
let joinUrl: string;
let kitchen: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number, msg?: RegExp) =>
  assert.rejects(p, (e) => status(e) === code && (!msg || msg.test((e as Error).message)));
const signerStatus = (d: Awaited<ReturnType<InstanceClient['agreement']>>, version: number) =>
  Object.fromEntries(d.versions.find((v) => v.version === version)!.signers.map((s) => [s.displayName, s.status]));

before(async () => {
  inst = await startInstance('agree.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(joinUrl, 'Grace');
  await alan.client.useLink(joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(grace), kitchen, alan.did);
});
after(async () => { await inst.close(); });

test('a group agreement ratifies; a joiner is prompted and signs; a leaver drops off', async () => {
  const g = await tok(grace);
  await rejectsWith(api().createAgreement(await tok(alan), { circleId: kitchen, kind: 'working_agreement', title: 'x', content: 'y' }), 403, /manage agreements/i);
  let d = await api().createAgreement(g, { circleId: kitchen, kind: 'working_agreement', title: 'Kitchen working agreement', content: 'We clean as we go.' });
  const id = d.agreement.id;
  assert.equal(d.agreement.signerScope, 'group');
  assert.equal(d.versions[0].status, 'draft');
  await rejectsWith(api().requestAgreementSignature(await tok(alan), id), 409, /not been published/);
  d = await api().editAgreementDraft(g, id, { content: 'We clean as we go and label leftovers.' });
  d = await api().agreementAction(g, id, 'publish');
  const v1 = d.versions[0];
  assert.equal(v1.status, 'pending');
  assert.deepEqual(v1.ratification, { required: 2, signed: 0, needed: 2, ratified: false });
  await rejectsWith(api().editAgreementDraft(g, id, { content: 'changed after publishing' }), 409, /no draft/);
  assert.deepEqual((await api().agreementsToSign(await tok(alan))).agreements.map((a) => a.title), ['Kitchen working agreement']);
  await rejectsWith(api().requestAgreementSignature(await tok(ada), id), 403, /not one of the people/);

  // Both members sign on their phones: it becomes active.
  const graceSigned = await grace.client.signAgreement(inst.url, id);
  assert.equal(graceSigned.signers[0].intent, 'assent');
  d = await api().agreement(g, id);
  assert.equal(d.versions[0].status, 'pending');
  await alan.client.signAgreement(inst.url, id);
  d = await api().agreement(g, id);
  assert.equal(d.versions[0].status, 'active');
  assert.ok(d.versions[0].ratifiedAt);
  assert.deepEqual(signerStatus(d, 1), { Alan: 'signed', Grace: 'signed' });
  await rejectsWith(api().requestAgreementSignature(g, id), 409, /already signed/);

  // Each signature verifies against exactly the published text.
  const vc = graceSigned.signers[0].vc!;
  verifySignatureCredential(vc, {
    log: verifyVtaLog(grace.did, (await api().didLog(g, grace.did)).rotationLog).log,
    expect: { signedDigest: artifactDigest(d.versions[0].artifact), intent: 'assent', artifactId: d.versions[0].artifactId! },
  });
  assert.equal(d.versions[0].artifact!.content, 'We clean as we go and label leftovers.');

  // A newcomer joins the group: they are prompted and sign the agreement in force.
  const lin = await deviceWithVta('Lin');
  await lin.client.useLink(joinUrl, 'Lin');
  await api().addCircleMember(g, kitchen, lin.did);
  d = await api().agreement(await tok(lin), id);
  assert.equal(d.you.needToSign, true);
  assert.equal(signerStatus(d, 1).Lin, 'outstanding');
  assert.deepEqual((await api().agreementsToSign(await tok(lin))).agreements.map((a) => a.id), [id]);
  await lin.client.signAgreement(inst.url, id);
  assert.equal(signerStatus(await api().agreement(g, id), 1).Lin, 'signed');

  // Alan leaves: no longer asked, but his signature stays in the history.
  await api().removeCircleMember(await tok(alan), kitchen, alan.did);
  d = await api().agreement(g, id);
  const alanRow = d.versions[0].signers.find((s) => s.displayName === 'Alan')!;
  assert.deepEqual([alanRow.status, alanRow.currentMember], ['signed', false]);
  assert.equal((await api().agreementsToSign(await tok(alan))).agreements.length, 0);
});

test('a new version stays pending (old one in force) until ratified; leavers drop off its ratifiers', async () => {
  const g = await tok(grace);
  const c = (await api().createCircle(g, { name: 'Garden', kind: 'team' })).circle.id;
  await api().addCircleMember(g, c, alan.did);
  await api().addCircleMember(g, c, ada.did);
  let d = await api().createAgreement(g, { circleId: c, kind: 'code_of_conduct', title: 'Garden code', content: 'Be kind.' });
  const id = d.agreement.id;
  await api().agreementAction(g, id, 'publish');
  for (const who of [grace, alan, ada]) await who.client.signAgreement(inst.url, id);
  d = await api().agreementAction(g, id, 'new-version');
  assert.deepEqual(d.versions.map((v) => [v.version, v.status]), [[1, 'active'], [2, 'draft']]);
  d = await api().editAgreementDraft(g, id, { content: 'Be kind. Close the gate.', changeNote: 'Gate' });
  d = await api().agreementAction(g, id, 'publish');
  assert.equal(d.focusVersion, 2);
  await grace.client.signAgreement(inst.url, id);
  await alan.client.signAgreement(inst.url, id);
  d = await api().agreement(g, id);
  assert.deepEqual(d.versions.map((v) => v.status), ['active', 'pending'], 'v1 stays in force while v2 is being ratified');
  // Ada leaves the group before signing: the rest have all signed, so v2 is ratified.
  await api().removeCircleMember(await tok(ada), c, ada.did);
  d = await api().agreement(g, id);
  assert.deepEqual(d.versions.map((v) => v.status), ['superseded', 'active']);
  assert.equal(d.versions[1].changeNote, 'Gate');
});

test('named signers with a majority threshold; withdrawing revokes the signature', async () => {
  const a = await tok(ada);
  let d = await api().createAgreement(a, {
    kind: 'charter', title: 'Board charter', content: 'The board meets monthly.', signerScope: 'people', people: [ada.did, grace.did, alan.did], threshold: 'majority',
  });
  const id = d.agreement.id;
  assert.equal(d.agreement.circleId, null);
  await api().agreementAction(a, id, 'publish');
  await ada.client.signAgreement(inst.url, id);
  d = await api().agreement(a, id);
  assert.deepEqual(d.versions[0].ratification, { required: 3, signed: 1, needed: 2, ratified: false });
  await grace.client.signAgreement(inst.url, id);
  d = await api().agreement(a, id);
  assert.equal(d.versions[0].status, 'active', 'a majority is enough');
  assert.equal(signerStatus(d, 1).Alan, 'outstanding');

  const graceSig = d.versions[0].signers.find((s) => s.displayName === 'Grace')!;
  d = await api().withdrawAgreementSignature(await tok(grace), id, 'I left the board');
  assert.equal(signerStatus(d, 1).Grace, 'withdrawn');
  assert.equal(d.you.needToSign, true);
  const uuid = (await inst.env.db.query('SELECT credential_uuid FROM app.ceremony_signers WHERE ceremony_id = $1', [graceSig.ceremonyId])).rows[0].credential_uuid;
  assert.equal((await credentialsRepo.findByUuid(inst.env.trust.ds, uuid))?.status, 'revoked');
});

test('retiring an agreement revokes all its signatures', async () => {
  const a = await tok(ada);
  const id = (await api().createAgreement(a, { kind: 'other', title: 'Temporary rule', content: 'No music after 10.' })).agreement.id;
  await api().agreementAction(a, id, 'publish');
  await ada.client.signAgreement(inst.url, id);
  const d = await api().agreementAction(a, id, 'retire');
  assert.equal(d.agreement.retired, true);
  assert.equal(d.versions[0].status, 'retired');
  const cer = await api().ceremony(a, d.versions[0].signers.find((s) => s.displayName === 'Ada')!.ceremonyId!);
  assert.equal(cer.signers[0].revokeReason, 'agreement retired');
  assert.equal((await api().agreementsToSign(await tok(alan))).agreements.some((x) => x.id === id), false);
});
