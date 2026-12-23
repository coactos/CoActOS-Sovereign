/** Roles: definition, offer → accept/decline (signed on the phone), ending, interest, and permissions. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // admin of the garden team
let alan: Dev;
let teamId: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

/** Offer a role and sign the offer on the offering person's phone. */
async function offer(by: Dev, roleId: string, to: Dev, note = '') {
  const d = await api().offerRole(await tok(by), roleId, to.did, note);
  await by.client.signRequest(inst.url, d.offer.ceremonyId);
  return { ...d.offer, detail: await api().role(await tok(by), roleId) };
}
const accept = (d: Dev, ceremonyId: string) => d.client.signRequest(inst.url, ceremonyId);

before(async () => {
  inst = await startInstance('roles.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  await alan.client.useLink(inv.joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
  teamId = (await api().createCircle(await tok(grace), { name: 'Garden', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(grace), teamId, alan.did);
});
after(async () => { await inst.close(); });

test('a group admin defines a role; members can see it', async () => {
  const d = await api().createRole(await tok(grace), {
    circleId: teamId, name: 'Water steward', purpose: 'Keep the beds watered',
    responsibilities: ['Water on dry days', 'Fix the hose'], accountabilities: ['Plants survive heat waves'], decisionRights: 'Buys hose parts under $50',
  });
  assert.equal(d.role.circleName, 'Garden');
  assert.deepEqual(d.role.responsibilities, ['Water on dry days', 'Fix the hose']);
  assert.ok((await api().roles(await tok(alan), { circleId: teamId })).roles.some((r) => r.name === 'Water steward'));
  await assert.rejects(api().createRole(await tok(alan), { circleId: teamId, name: 'Boss' }), (e) => status(e) === 403, 'members cannot define roles');
  await assert.rejects(api().createRole(await tok(grace), { name: 'Treasurer' }), (e) => status(e) === 403, 'org-wide roles need an org admin');
  assert.equal((await api().createRole(await tok(ada), { name: 'Treasurer' })).role.circleId, null);
});

test('offer → accept makes a holder; the holder or an admin can end it', async () => {
  const { role } = await api().createRole(await tok(grace), { circleId: teamId, name: 'Compost lead' });
  const offered = await offer(grace, role.id, alan, 'You know compost');
  const a = offered.detail.assignments[0];
  assert.equal(a.status, 'offered');
  await assert.rejects(api().offerRole(await tok(grace), role.id, alan.did), (e) => status(e) === 409, 'no double offer');
  await assert.rejects(accept(grace, offered.ceremonyId), (e) => status(e) === 403, 'only the offeree answers');

  await accept(alan, offered.ceremonyId);
  const accepted = await api().role(await tok(alan), role.id);
  assert.deepEqual(accepted.role.holders.map((h) => h.displayName), ['Alan']);
  assert.deepEqual((await api().myRoles(await tok(alan))).roles.map((r) => [r.name, r.status]), [['Compost lead', 'accepted']]);
  await assert.rejects(api().respondToRoleOffer(await tok(alan), a.id, false), (e) => status(e) === 409, 'already answered');

  const ended = await api().endRoleAssignment(await tok(alan), a.id);
  assert.equal(ended.role.holders.length, 0);
  assert.equal(ended.assignments[0].status, 'ended');
});

test('group roles can only go to members of that group', async () => {
  const { role } = await api().createRole(await tok(grace), { circleId: teamId, name: 'Tool keeper' });
  await assert.rejects(api().offerRole(await tok(grace), role.id, ada.did), (e) => status(e) === 409);
});

test('interest: a member asks, an admin offers or declines, the asker can withdraw', async () => {
  const { role } = await api().createRole(await tok(grace), { circleId: teamId, name: 'Seed librarian' });
  const asked = await api().expressRoleInterest(await tok(alan), role.id, 'I save seeds already');
  assert.equal(asked.interests[0].status, 'open');
  await assert.rejects(api().expressRoleInterest(await tok(alan), role.id), (e) => status(e) === 409);
  const offered = await offer(grace, role.id, alan);
  assert.equal(offered.detail.interests[0].status, 'offered', 'a signed offer closes the request');

  const { role: r2 } = await api().createRole(await tok(grace), { circleId: teamId, name: 'Bee keeper' });
  const i2 = (await api().expressRoleInterest(await tok(alan), r2.id)).interests[0];
  await assert.rejects(api().declineRoleInterest(await tok(alan), i2.id), (e) => status(e) === 403);
  assert.equal((await api().declineRoleInterest(await tok(grace), i2.id, 'Not this season')).interests[0].status, 'declined');
  const i3 = (await api().expressRoleInterest(await tok(alan), r2.id)).interests[0];
  assert.equal((await api().withdrawRoleInterest(await tok(alan), i3.id)).interests[0].status, 'withdrawn');
});

test('archiving a role ends its assignments and open requests', async () => {
  const { role } = await api().createRole(await tok(grace), { circleId: teamId, name: 'Temporary' });
  await accept(alan, (await offer(grace, role.id, alan)).ceremonyId);
  const d = await api().archiveRole(await tok(grace), role.id);
  assert.equal(d.role.archived, true);
  assert.equal(d.role.holders.length, 0);
  await assert.rejects(api().offerRole(await tok(grace), role.id, alan.did), (e) => status(e) === 409);
});
