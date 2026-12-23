/** Notifications: who hears about what, read/unread, live wake-up, and detail-free push. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';
import type { PushMessage } from '../src/push/push.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev;
let alan: Dev;
let joinUrl: string;
let kitchen: string;
const pushed: PushMessage[] = [];

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
/** New notification titles for a person since the last call. */
const seen = new Map<string, number>();
async function inbox(d: Dev) {
  const { notifications } = await api().notifications(await tok(d));
  const since = seen.get(d.did) ?? 0;
  seen.set(d.did, Math.max(since, ...notifications.map((n) => n.id)));
  return notifications.filter((n) => n.id > since).reverse().map((n) => `${n.kind}: ${n.title}`);
}

before(async () => {
  inst = await startInstance('notify.example.com', { push: { send: async (m) => { pushed.push(...m); } } });
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(joinUrl, 'Grace');
  await alan.client.useLink(joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team' })).circle.id;
  for (const d of [ada, grace, alan]) await inbox(d);
});
after(async () => { await inst.close(); });

test('being added to a group', async () => {
  await api().addCircleMember(await tok(grace), kitchen, alan.did);
  assert.deepEqual(await inbox(alan), ['group.added: You were added to Kitchen']);
  assert.deepEqual(await inbox(grace), [], 'the person who acted is not notified');
});

test('roles: offered, accepted, declined, interest', async () => {
  const { role } = await api().createRole(await tok(grace), { circleId: kitchen, name: 'Dishwasher' });
  const { offer } = await api().offerRole(await tok(grace), role.id, alan.did);
  assert.deepEqual(await inbox(alan), [], 'nothing until the offer is signed');
  await grace.client.signRequest(inst.url, offer.ceremonyId);
  assert.deepEqual(await inbox(alan), ['role.offered: Grace offered you the role Dishwasher']);
  await alan.client.signRequest(inst.url, offer.ceremonyId);
  assert.deepEqual(await inbox(grace), ['role.accepted: Alan accepted the role Dishwasher']);

  const { role: r2 } = await api().createRole(await tok(grace), { circleId: kitchen, name: 'Buyer' });
  const o2 = (await api().offerRole(await tok(grace), r2.id, alan.did)).offer;
  await grace.client.signRequest(inst.url, o2.ceremonyId);
  await inbox(alan);
  await api().respondToRoleOffer(await tok(alan), o2.assignmentId, false);
  assert.deepEqual(await inbox(grace), ['role.declined: Alan declined the role Buyer']);

  const { role: r3 } = await api().createRole(await tok(grace), { circleId: kitchen, name: 'Forager' });
  await api().expressRoleInterest(await tok(alan), r3.id, 'I know the woods');
  assert.deepEqual(await inbox(grace), ['role.interest: Alan is interested in the role Forager'], 'group admin');
  assert.deepEqual(await inbox(ada), [], 'not organization admins: the role is the group’s own');
});

test('agreements: to sign on publishing, in force when ratified, and newcomers are asked', async () => {
  const id = (await api().createAgreement(await tok(grace), { circleId: kitchen, kind: 'working_agreement', title: 'Kitchen rules', content: 'Clean as you go.' })).agreement.id;
  await api().agreementAction(await tok(grace), id, 'publish');
  assert.deepEqual(await inbox(alan), ['agreement.to_sign: Please sign “Kitchen rules”']);
  await grace.client.signAgreement(inst.url, id);
  await alan.client.signAgreement(inst.url, id);
  assert.deepEqual(await inbox(alan), ['agreement.in_force: “Kitchen rules” is now in force']);
  assert.deepEqual(await inbox(grace), ['agreement.in_force: “Kitchen rules” is now in force']);

  // Someone joins the group later: asked to sign what is in force there.
  await api().addCircleMember(await tok(grace), kitchen, ada.did);
  assert.deepEqual(await inbox(ada), ['group.added: You were added to Kitchen', 'agreement.to_sign: Please sign “Kitchen rules”']);

  // An org-wide agreement: new members of the organization are asked too.
  const org = (await api().createAgreement(await tok(ada), { kind: 'code_of_conduct', title: 'Code of conduct', content: 'Be kind.' })).agreement.id;
  await api().agreementAction(await tok(ada), org, 'publish');
  assert.deepEqual(await inbox(alan), ['agreement.to_sign: Please sign “Code of conduct”'], 'everyone in the organization');
  await inbox(grace);
  const lin = await deviceWithVta('Lin');
  await lin.client.useLink(joinUrl, 'Lin');
  assert.deepEqual(await inbox(lin), ['agreement.to_sign: Please sign “Code of conduct”']);
});

test('decisions: started, next step, record to sign, decided', async () => {
  const g = await tok(grace);
  const id = (await api().createDecision(g, { circleId: kitchen, title: 'New oven', proposal: 'Buy a new oven.', decisionType: 'consent' })).decision.id;
  await api().decisionAction(g, id, 'start');
  assert.deepEqual(await inbox(alan), ['decision.started: You are part of “New oven”']);
  await api().decisionAction(g, id, 'advance');
  assert.deepEqual(await inbox(alan), ['decision.step: “New oven”: now Discussion']);
  await api().decisionAction(g, id, 'advance');
  await api().decisionAction(g, id, 'advance');
  await inbox(alan);
  const d = await api().finalizeDecision(g, id, 'We buy the oven.');
  assert.deepEqual(await inbox(grace), [], 'the proposer finalized and attests herself: no notice to herself');
  await grace.client.signRequest(inst.url, d.record!.ceremony.id);
  assert.deepEqual(await inbox(alan), ['decision.completed: “New oven” was decided']);
});

test('decisions: a facilitator is asked to sign the record', async () => {
  const g = await tok(grace);
  const id = (await api().createDecision(g, { circleId: kitchen, title: 'Menu', proposal: 'Soup Mondays.', decisionType: 'consensus', facilitator: alan.did })).decision.id;
  await api().decisionAction(g, id, 'start');
  for (let i = 0; i < 3; i++) await api().decisionAction(g, id, 'advance');
  for (const d of [grace, alan, ada]) await api().setPosition(await tok(d), id, 'agree');
  await inbox(alan);
  await api().finalizeDecision(g, id, 'Soup on Mondays.');
  assert.deepEqual(await inbox(alan), ['decision.to_attest: Sign the record of “Menu”']);
});

test('votes and tensions', async () => {
  const v = await api().createVote(await tok(grace), { circleId: kitchen, title: 'Pizza Friday?', voteType: 'yes_no' });
  assert.deepEqual(await inbox(alan), ['vote.opened: Vote: Pizza Friday?']);
  for (const d of [grace, alan, ada]) await api().castVote(await tok(d), v.vote.id, 'yes');
  assert.deepEqual(await inbox(alan), ['vote.closed: Result of “Pizza Friday?”']);

  await api().raiseTension(await tok(alan), { circleId: kitchen, title: 'Dishes left overnight', kind: 'accountability', visibility: 'private', aboutDid: grace.did });
  assert.deepEqual(await inbox(grace), ['vote.closed: Result of “Pizza Friday?”', 'tension.about_you: Alan raised a tension about you']);
});

test('read and unread; live wake-up; push only to devices that are not connected, without details', async () => {
  let r = await api().notifications(await tok(alan));
  assert.ok(r.unread > 0);
  r = { ...r, ...(await api().markNotificationsRead(await tok(alan), { ids: [r.notifications[0].id] })) };
  assert.equal((await api().notifications(await tok(alan))).notifications[0].read, true);
  assert.equal((await api().markNotificationsRead(await tok(alan), { all: true })).unread, 0);

  await api().registerPushToken(await tok(alan), 'alan-token', 'fcm');
  pushed.length = 0;
  // While Alan's phone waits on the live channel it is connected: it wakes up, and gets no push.
  const start = await api().events(await tok(alan), { since: 0, notificationsSince: (await api().notifications(await tok(alan))).notifications[0].id }, 0);
  const waiting = api().events(await tok(alan), { since: start.latestSeq, notificationsSince: start.latestNotification }, 10);
  await new Promise((ok) => setTimeout(ok, 100));
  await api().createVote(await tok(grace), { circleId: kitchen, title: 'Tea or coffee?', voteType: 'yes_no' });
  const woke = await waiting;
  assert.ok(woke.latestNotification > start.latestNotification);
  assert.equal(woke.unreadNotifications, 1);
  assert.equal(pushed.length, 0, 'connected: no push');

  // Not connected: a push that says nothing about what happened.
  await api().createVote(await tok(grace), { circleId: kitchen, title: 'Secret menu item', voteType: 'yes_no' });
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0], { platform: 'fcm', to: 'alan-token', title: 'Acme Co-op', body: 'You have something new to look at', data: { kind: 'notification', instance: 'notify.example.com' } });
});

test('the database holds no plaintext notification content', async () => {
  const dump = JSON.stringify((await inst.env.db.query(
    'SELECT json_agg(title || \'|\' || body || \'|\' || coalesce(link, \'\')) AS x FROM app.notifications',
  )).rows[0]);
  for (const s of ['Kitchen', 'Dishwasher', 'Forager', 'Buyer', 'Code of conduct', 'New oven', 'Pizza Friday', 'Secret menu item', 'Tea or coffee']) assert.ok(!dump.includes(s), s);
});
