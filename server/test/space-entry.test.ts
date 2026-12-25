/**
 * A Space's own affairs: who is in it, who its admins are, and its roles. Its own
 * admins decide, or its members if its own rule says so. Being an organization
 * admin gives none of it, directly or by changing something that would.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev; // organization admin
let grace: Dev; // the Spaces' own admin
let alan: Dev; // an ordinary member of the Spaces
let oscar: Dev; // in the organization only

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const JOIN_RULE = 'task:coactos:rule:join-request-endorsed:0.1';
const MEMBERS = { actor_is_group_member: true } as const;
const ANYONE = { actor_is_verified_member: true } as const;

async function no(what: string, p: Promise<unknown>, message = /Being an organization admin is not enough|is for Space admins/) {
  await assert.rejects(p, (e: Error & { status?: number }) => {
    assert.equal(e.status, 403, `${what}: ${e.message}`);
    assert.match(e.message, message, what);
    return true;
  }, what);
}
const names = async (id: string) => (await api().circle(await tok(grace), id)).members.map((m) => `${m.displayName}${m.isAdmin ? '*' : ''}`).sort();

/** A Space with Grace as admin and Alan in it, which Ada set up and has left. */
async function space(name: string, opts: { formal?: boolean } = {}) {
  const a = await tok(ada);
  const id = (await api().createCircle(a, { name, kind: 'team' })).circle.id;
  await api().addCircleMember(a, id, grace.did, true);
  await api().addCircleMember(a, id, alan.did);
  const did = opts.formal ? String((await ada.client.formalizeGroup(inst.url, id)).circle.vtcDid) : '';
  await api().removeCircleMember(a, id, ada.did);
  return { id, did };
}

before(async () => {
  inst = await startInstance('entry.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const { joinUrl } = await api().createInvite(await tok(ada), { maxUses: 10 });
  [grace, alan, oscar] = await Promise.all(['Grace', 'Alan', 'Oscar'].map((n) => deviceWithVta(n)));
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [oscar, 'Oscar']] as const) await d.client.useLink(joinUrl, n);
});
after(async () => { await inst.close(); });

test('by default only the Space’s admins add people, organization admins included', async () => {
  const { id } = await space('Kitchen');
  const a = await tok(ada);
  await no('add themselves', api().addCircleMember(a, id, ada.did));
  await no('add themselves as admin', api().addCircleMember(a, id, ada.did, true));
  await no('add someone else', api().addCircleMember(a, id, oscar.did));
  await no('name an admin', api().setCircleAdmin(a, id, alan.did, true));
  await no('a member adds an organization admin', api().addCircleMember(await tok(alan), id, ada.did));
  assert.deepEqual(await names(id), ['Alan', 'Grace*']);
  const seen = await api().circle(a, id);
  assert.deepEqual([seen.can['group.members'], seen.can['group.admins'], seen.can['group.edit']], [false, false, true]);

  // A Space admin adds an organization admin like anyone else: as an ordinary member.
  await api().addCircleMember(await tok(grace), id, ada.did);
  assert.deepEqual(await names(id), ['Ada', 'Alan', 'Grace*']);
  await no('an organization admin who is a member adds someone', api().addCircleMember(a, id, oscar.did));
  await no('…or makes themselves admin', api().setCircleAdmin(a, id, ada.did, true));
  // Made an admin of the Space, they have an admin's powers.
  await api().setCircleAdmin(await tok(grace), id, ada.did, true);
  await api().addCircleMember(a, id, oscar.did);
  assert.deepEqual(await names(id), ['Ada*', 'Alan', 'Grace*', 'Oscar']);
});

test('a Space can let its members add people and name admins; outsiders still cannot', async () => {
  const { id } = await space('Garden');
  const g = await tok(grace);
  await api().setRule(g, id, 'group.members', ANYONE); // the widest there is
  await no('an outside organization admin', api().addCircleMember(await tok(ada), id, ada.did));
  await no('an outside member', api().addCircleMember(await tok(oscar), id, oscar.did), /not a member of this group/);

  await api().setRule(g, id, 'group.members', MEMBERS);
  await no('adding does not include naming admins', api().addCircleMember(await tok(alan), id, ada.did, true));
  await api().addCircleMember(await tok(alan), id, ada.did);
  assert.deepEqual(await names(id), ['Ada', 'Alan', 'Grace*'], 'an organization admin arrives as an ordinary member');
  await api().addCircleMember(await tok(ada), id, oscar.did); // now a member, under the same rule

  await no('naming admins is a rule of its own', api().setCircleAdmin(await tok(alan), id, alan.did, true));
  await api().setRule(g, id, 'group.admins', MEMBERS);
  await api().setCircleAdmin(await tok(alan), id, oscar.did, true);
  assert.deepEqual(await names(id), ['Ada', 'Alan', 'Grace*', 'Oscar*']);
});

test('an outside organization admin cannot change the rules about who gets in', async () => {
  const { id } = await space('Library');
  const a = await tok(ada);
  for (const action of ['group.members', 'group.admins', 'role.define', 'role.assign', 'rules.edit'] as const) {
    await no(`set ${action}`, api().setRule(a, id, action, ANYONE));
    await no(`set ${action} as a member of nothing`, api().setRule(await tok(oscar), id, action, ANYONE), /not a member of this group/);
  }
  const rules = (await api().governance(a, id)).rules;
  assert.deepEqual(rules.filter((r) => r.inGroup && !r.orgOnly && !r.canSet).map((r) => r.action).sort(), ['group.admins', 'group.members', 'role.assign', 'role.define', 'rules.edit']);
  assert.equal(rules.find((r) => r.action === 'group.members')!.summary, 'Space admins');
  // Other rules stay open to them, and none of those is a way in.
  await api().setRule(a, id, 'group.edit', ANYONE);
  await no('still outside', api().addCircleMember(a, id, ada.did));

  // Nor by the organization's rules: only the Space's own can let its members add people.
  await api().setRule(a, null, 'group.members', ANYONE);
  await api().setRule(a, null, 'rules.edit', ANYONE);
  await no('the organization’s rule', api().addCircleMember(a, id, ada.did));
  await no('a member, on the organization’s rule', api().addCircleMember(await tok(alan), id, ada.did));
  await no('a member changing the rule, on the organization’s rule', api().setRule(await tok(alan), id, 'group.members', MEMBERS));
  await api().addCircleMember(await tok(grace), id, oscar.did);
  await api().setRule(a, null, 'group.members', null);
  await api().setRule(a, null, 'rules.edit', null);
});

test('a rule nobody can meet can be put right', async () => {
  const { id } = await space('Workshop');
  const g = await tok(grace);
  const role = (await api().createRole(g, { circleId: id, name: 'Keyholder' })).role.id;
  await api().setRule(g, id, 'group.members', { actor_holds_role: role });
  await api().setRule(g, id, 'rules.edit', { actor_holds_role: role });
  await no('nobody holds the role', api().addCircleMember(g, id, oscar.did), /holders of Keyholder/);
  await api().setRule(g, id, 'group.members', null); // the Space's admin always may
  await api().addCircleMember(g, id, oscar.did);
  await api().setRule(await tok(ada), id, 'rules.edit', null); // going back is not a way in
  await no('but not a new rule', api().setRule(await tok(ada), id, 'rules.edit', MEMBERS));
});

test('automatic admission is a way of adding people, so the same rule decides', async () => {
  const { id } = await space('Commons');
  const a = await tok(ada);
  await no('turn it on', api().updateCircle(a, id, { autoAdmitMembers: true } as never));
  await api().updateCircle(a, id, { description: 'Other edits still work.' });
  await api().updateCircle(await tok(grace), id, { autoAdmitMembers: true } as never);
  const { joinUrl } = await api().createInvite(a);
  const nina = await deviceWithVta('Nina');
  await nina.client.useLink(joinUrl, 'Nina');
  assert.deepEqual(await names(id), ['Alan', 'Grace*', 'Nina']);
  await api().updateCircle(a, id, { autoAdmitMembers: false } as never); // turning it off lets nobody in
});

test('join policy and petitions: the Space opens the door, and nobody endorses themselves', async () => {
  const { id, did } = await space('Council', { formal: true });
  const a = await tok(ada);
  await no('open to petitions', api().setPolicyBinding(a, { did, ruleType: JOIN_RULE, params: { min_approvals: 1 } }));
  await api().setPolicyBinding(await tok(grace), { did, ruleType: JOIN_RULE, params: { min_approvals: 2 } });
  await no('lower the bar', api().setPolicyBinding(a, { did, ruleType: JOIN_RULE, params: { min_approvals: 1 } }));
  await no('lower it through another rule', api().setPolicyBinding(a, { did, ruleType: 'task:p2pts:rule:revoke-membership:0.1', params: { min_approvals: 1 } }));
  // Permitting a kind of credential changes nothing about joining.
  await api().setPolicyBinding(a, { did, ruleType: 'task:p2pts:rule:claim-type-allow:0.1#Card', params: { claim_type: 'Card' } });

  await ada.client.listSpace(inst.url, id); // listing it lets nobody in
  const petition = await ada.client.petitionToJoin(inst.url, id, 'May I?');
  assert.equal(petition.threshold, 2);
  await no('endorse their own', ada.client.endorsePetition(inst.url, petition.id), /does not endorse their own/);
  assert.deepEqual(await names(id), ['Alan', 'Grace*']);
  await grace.client.endorsePetition(inst.url, petition.id);
  assert.equal((await alan.client.endorsePetition(inst.url, petition.id)).admitted, true);
  assert.deepEqual(await names(id), ['Ada', 'Alan', 'Grace*']);
});

test('founding a group inside a Space, moving it, or making the Space formal is not a way in', async () => {
  const { id } = await space('Studio');
  const a = await tok(ada);
  const inner = (await api().createCircle(a, { name: 'Side project', kind: 'project', parentId: id })).circle.id;
  assert.equal((await api().circle(a, inner)).circle.youAreAdmin, true, 'a founder is the first admin of what they found');
  assert.deepEqual(await names(id), ['Alan', 'Grace*']);
  await no('the Space around it', api().addCircleMember(a, id, ada.did));

  // There is no moving a group: a parent sent with an edit is ignored.
  const own = (await api().createCircle(a, { name: 'Ada’s own', kind: 'team' })).circle.id;
  await api().updateCircle(a, id, { description: 'x', parentId: own } as never);
  assert.equal((await api().circle(a, id)).circle.parentId, null);

  // Making it formal names the signer as founding admin, so that is for its admins too.
  await api().setRule(a, null, 'group.formalize', { actor_is_org_admin: true });
  await no('make it formal', ada.client.formalizeGroup(inst.url, id));
  await api().setRule(a, null, 'group.formalize', null);
});

/** Grace offers Alan a role in the Space and both sign, so he holds it. */
async function held(id: string, name: string) {
  const g = await tok(grace);
  const role = (await api().createRole(g, { circleId: id, name })).role.id;
  const { offer } = await api().offerRole(g, role, alan.did);
  await grace.client.signRequest(inst.url, offer.ceremonyId);
  await alan.client.signRequest(inst.url, offer.ceremonyId);
  return { role, assignment: offer.assignmentId };
}

test('removing, demoting and roles are the Space’s: an organization admin gets none of them, outside or as a member', async () => {
  const { id } = await space('Archive');
  const g = await tok(grace);
  const a = await tok(ada);
  const { role, assignment } = await held(id, 'Archivist');
  const spare = (await api().createRole(g, { circleId: id, name: 'Reader' })).role.id;
  const pending = (await api().offerRole(g, spare, alan.did)).offer.assignmentId;
  const interest = (await api().expressRoleInterest(g, role, 'me too')).interests[0].id;
  const acts: Array<[string, () => Promise<unknown>]> = [
    ['remove a member', () => api().removeCircleMember(a, id, alan.did)],
    ['remove an admin', () => api().removeCircleMember(a, id, grace.did)],
    ['demote an admin', () => api().setCircleAdmin(a, id, grace.did, false)],
    ['create a role', () => api().createRole(a, { circleId: id, name: 'x' })],
    ['edit a role', () => api().updateRole(a, role, { name: 'x' })],
    ['archive a role', () => api().archiveRole(a, role)],
    ['offer a role', () => api().offerRole(a, role, grace.did)],
    ['end a role', () => api().endRoleAssignment(a, assignment)],
    ['withdraw another’s offer', () => api().endRoleAssignment(a, pending)],
    ['answer a request', () => api().declineRoleInterest(a, interest)],
    ['draft one with the assistant', () => api().startAiConversation(a, 'role', { circleId: id })],
  ];
  for (const [what, act] of acts) await no(`outside: ${what}`, act());
  // The organization's rules do not open them either.
  for (const action of ['group.members', 'group.admins', 'role.define', 'role.assign'] as const) await api().setRule(a, null, action, ANYONE);
  for (const [what, act] of acts) await no(`outside, on the organization’s rules: ${what}`, act());
  await no('a member, on the organization’s rules', api().createRole(await tok(alan), { circleId: id, name: 'x' }));
  for (const action of ['group.members', 'group.admins', 'role.define', 'role.assign'] as const) await api().setRule(a, null, action, null);

  await api().addCircleMember(g, id, ada.did);
  for (const [what, act] of acts) await no(`as a member: ${what}`, act());
  const can = (await api().role(a, role)).can;
  assert.deepEqual(can, { define: false, assign: false, spend: false });
  assert.equal((await api().governance(a, id)).rules.find((r) => r.action === 'role.assign')!.summary, 'Space admins');
  assert.deepEqual(await names(id), ['Ada', 'Alan', 'Grace*']);
  await api().removeCircleMember(a, id, ada.did); // leaving is always one's own

  // The Space's admin does each of them.
  await api().updateRole(g, role, { purpose: 'Keeps things.' });
  await api().declineRoleInterest(g, interest);
  await api().endRoleAssignment(g, pending);
  await api().endRoleAssignment(g, assignment);
  await api().archiveRole(g, role);
  await api().setCircleAdmin(g, id, alan.did, true);
  await api().setCircleAdmin(g, id, alan.did, false);
  await api().removeCircleMember(g, id, alan.did);
  await assert.rejects(api().removeCircleMember(g, id, grace.did), (e: Error & { status?: number }) => e.status === 409, 'the last admin stays');
});

test('a Space can open removals and roles to its members, and people still step down on their own', async () => {
  const { id } = await space('Orchard');
  const g = await tok(grace);
  const first = await held(id, 'Picker');
  await api().endRoleAssignment(await tok(alan), first.assignment); // stepping down needs no rule
  for (const action of ['group.members', 'group.admins', 'role.define', 'role.assign'] as const) await api().setRule(g, id, action, MEMBERS);
  const l = await tok(alan);
  const role = (await api().createRole(l, { circleId: id, name: 'Pruner' })).role.id;
  await api().offerRole(l, role, grace.did);
  await api().addCircleMember(l, id, oscar.did);
  await api().setCircleAdmin(l, id, oscar.did, true);
  await api().setCircleAdmin(l, id, oscar.did, false);
  await api().removeCircleMember(l, id, oscar.did);
  await no('still not from outside', api().removeCircleMember(await tok(ada), id, alan.did), /for members of the Space/);
  await no('nor a role', api().createRole(await tok(ada), { circleId: id, name: 'x' }), /for members of the Space/);
});

test('an outside organization admin keeps editing and archiving, and organization-wide roles', async () => {
  const { id } = await space('Boathouse');
  const a = await tok(ada);
  const rulesBefore = (await api().governance(a, id)).rules.map((r) => [r.action, r.summary]);
  // An edit carries nothing about members, admins, roles, rules or joining, whatever is sent with it.
  await api().updateCircle(a, id, { name: 'Boat house', members: [ada.did], isAdmin: true, formality: 'formal', rules: { 'group.members': ANYONE } } as never);
  assert.equal((await api().circle(a, id)).circle.name, 'Boat house');
  assert.deepEqual(await names(id), ['Alan', 'Grace*']);
  assert.deepEqual((await api().governance(a, id)).rules.map((r) => [r.action, r.summary]), rulesBefore);
  assert.equal((await api().archiveCircle(a, id)).circle.archived, true);
  assert.deepEqual(await names(id), ['Alan', 'Grace*']);

  const role = (await api().createRole(a, { name: 'Treasurer' })).role.id;
  await api().offerRole(a, role, alan.did);
  await api().archiveRole(a, role);
});
