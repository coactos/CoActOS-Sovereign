/** Peer VRCs: two people confirm they know each other, in person or relayed; the instance only relays. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, parseCoactosLink } from '@coactos/client-core';
import { primitives, safetyCode, verifyPeerVrc, verifyVtaLog } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let bo: Dev;
let eve: Dev;
let lin: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number, msg?: RegExp) =>
  assert.rejects(p, (e) => status(e) === code && (!msg || msg.test((e as Error).message)));
const titles = async (d: Dev) => (await api().notifications(await tok(d))).notifications.map((n) => `${n.kind}: ${n.title}`);

before(async () => {
  inst = await startInstance('people.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  bo = await deviceWithVta('Bo');
  eve = await deviceWithVta('Eve');
  lin = await deviceWithVta('Lin');
  for (const [d, n] of [[bo, 'Bo'], [eve, 'Eve'], [lin, 'Lin']] as const) await d.client.useLink(joinUrl, n);
});
after(async () => { await inst.close(); });

test('in person: scan, compare the code, both confirm, each holds the other’s VRC', async () => {
  const { session: started, link } = await ada.client.startInPersonConnection(inst.url);
  assert.equal(started.status, 'open');
  assert.equal(parseCoactosLink(link!).kind, 'connect');
  await assert.rejects(ada.client.joinConnection(link!), /your own code/);

  const { session: joined } = await bo.client.joinConnection(link!);
  assert.equal(joined.peer!.displayName, 'Ada');
  await assert.rejects(eve.client.joinConnection(link!), /expired|already used/, 'the code works once');
  const adaView = (await api().connection(await tok(ada), joined.id)).session;
  assert.equal(adaView.peer!.displayName, 'Bo');
  // Both screens show the same safety code.
  const code = (s: typeof joined) => safetyCode(primitives.sha256, s.nonce, s.me.did, s.peer!.did);
  assert.equal(code(joined), code(adaView));

  // Bo cannot confirm before Ada: nothing happens yet.
  assert.equal((await bo.client.confirmConnection(inst.url, joined.id)).status, 'paired');
  assert.equal((await ada.client.confirmConnection(inst.url, joined.id)).status, 'requested');
  let s = await bo.client.confirmConnection(inst.url, joined.id);
  assert.equal(s.status, 'accepted');
  assert.equal(s.youUploaded, true, 'Bo’s phone minted and handed over its VRC');
  s = await ada.client.syncConnection(inst.url, joined.id);
  assert.equal(s.youReceived, true);
  s = await bo.client.syncConnection(inst.url, joined.id);
  assert.equal(s.status, 'completed');

  // Each wallet holds both credentials; each verifies from the issuer's rotation log.
  const [rel] = await ada.client.relationships();
  assert.deepEqual([rel.peerName, rel.verified, rel.method], ['Bo', true, 'in_person']);
  const boLog = verifyVtaLog(bo.did, (await api().didLog(await tok(ada), bo.did)).rotationLog).log;
  const v = verifyPeerVrc(rel.received, boLog, { issuer: bo.did, subject: ada.did });
  assert.equal(v.claim.relationshipType, 'peer-relationship');
  assert.equal(v.claim.rfiDigest, (verifyPeerVrc(rel.issued, verifyVtaLog(ada.did, (await api().didLog(await tok(bo), ada.did)).rotationLog).log)).claim.rfiDigest);
  assert.deepEqual((await bo.client.relationships()).map((r) => [r.peerName, r.verified]), [['Ada', true]]);

  // The instance kept nothing: no handshake and no credentials left.
  const row = (await inst.env.db.query('SELECT request, accept, initiator_vrc, responder_vrc FROM app.relationship_sessions WHERE id = $1', [joined.id])).rows[0];
  assert.deepEqual(row, { request: null, accept: null, initiator_vrc: null, responder_vrc: null });
  assert.ok((await titles(ada)).includes('relationship.completed: You and Bo are connected'));
  await rejectsWith(api().connection(await tok(eve), joined.id), 404);
});

test('relayed: a request from someone’s member page; decline or accept', async () => {
  const s = await ada.client.connectWith(inst.url, eve.did);
  assert.equal(s.status, 'requested');
  assert.ok((await titles(eve)).includes('relationship.requested: Ada says you know each other'));
  assert.equal((await api().pendingConnections(await tok(eve))).sessions[0].id, s.id);
  await api().declineConnection(await tok(eve), s.id);
  assert.equal((await api().connection(await tok(ada), s.id)).session.status, 'declined');
  await assert.rejects(eve.client.confirmConnection(inst.url, s.id), /closed/);

  const r = await ada.client.connectWith(inst.url, lin.did);
  await lin.client.confirmConnection(inst.url, r.id);
  assert.ok((await titles(ada)).includes('relationship.accepted: Lin confirmed you know each other'));
  await ada.client.syncConnection(inst.url, r.id);
  assert.equal((await lin.client.syncConnection(inst.url, r.id)).status, 'completed');
  assert.deepEqual((await ada.client.relationships()).map((x) => [x.peerName, x.method, x.verified]).sort(), [['Bo', 'in_person', true], ['Lin', 'relayed', true]]);
  await rejectsWith(api().createConnection(await tok(ada), ada.did), 400, /yourself/);
});

test('the relay refuses forged confirmations and credentials, and expired attempts', async () => {
  const { session } = await api().createConnection(await tok(eve), bo.did);
  // Eve's phone signs a request that claims to come from Ada.
  const forged = await eve.vta.signRelationshipMessage({
    instance: session.instance, session: session.id, nonce: session.nonce, method: 'relayed', type: 'coactos-relationship-request', to: bo.did,
  });
  await rejectsWith(api().connectionStep(await tok(eve), session.id, 'request', { ...forged, message: { ...forged.message, from: ada.did } }), 400, /does not check out/);
  // A request with a different nonce than the session's.
  await rejectsWith(api().connectionStep(await tok(eve), session.id, 'request', { message: { type: 'coactos-relationship-request', instance: 'people.example.com', session: session.id, nonce: 'x', from: eve.did, to: bo.did, method: 'relayed', rootKeyVersion: 0, at: '' }, signature: 'AA' }), 400);
  await rejectsWith(api().connectionStep(await tok(bo), session.id, 'accept', {}), 409, /Wait for them/);

  // A VRC about someone else is not relayed.
  await eve.client.confirmConnection(inst.url, session.id);
  await bo.client.confirmConnection(inst.url, session.id);
  await eve.client.syncConnection(inst.url, session.id);
  const [eveRel] = (await eve.client.relationships()).filter((x) => x.peerDid === bo.did);
  await rejectsWith(api().uploadConnectionVrc(await tok(ada), session.id, eveRel.issued), 404);

  // Expired attempts cannot continue.
  const late = await api().createConnection(await tok(bo), lin.did);
  await inst.env.db.query("UPDATE app.relationship_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1", [late.session.id]);
  assert.equal((await api().connection(await tok(bo), late.session.id)).session.status, 'expired');
  await assert.rejects(bo.client.confirmConnection(inst.url, late.session.id), /expired/);
});
