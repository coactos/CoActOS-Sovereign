/** Governance rules: org defaults, org changes, group overrides, inheritance, and who may change them. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev;
let alan: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number, msg?: RegExp) =>
  assert.rejects(p, (e) => status(e) === code && (!msg || msg.test((e as Error).message)));

before(async () => {
  inst = await startInstance('rules.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  await alan.client.useLink(inv.joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
});
after(async () => { await inst.close(); });

test('defaults apply and are described in plain words', async () => {
  const v = await api().governance(await tok(grace));
  assert.equal(v.group, null);
  assert.equal(v.canEdit, false);
  const invite = v.rules.find((r) => r.action === 'org.invite')!;
  assert.deepEqual([invite.summary, invite.source, invite.setHere, invite.allowedForYou], ['Organization admins', { kind: 'default' }, false, false]);
  assert.equal((await api().me(await tok(grace))).can['org.invite'], false);
  assert.equal((await api().me(await tok(ada))).can['org.invite'], true);
  await rejectsWith(api().createInvite(await tok(grace)), 403, /invite people.*organization admins/i);
});

test('an org admin changes an org rule; the change is enforced, recorded and can be undone', async () => {
  const v = await api().setRule(await tok(ada), null, 'org.invite', { actor_is_verified_member: true });
  const invite = v.rules.find((r) => r.action === 'org.invite')!;
  assert.deepEqual([invite.summary, invite.source, invite.setHere], ['Any member of the organization', { kind: 'org' }, true]);
  await api().createInvite(await tok(grace)); // now allowed

  const back = await api().setRule(await tok(ada), null, 'org.invite', null);
  assert.equal(back.rules.find((r) => r.action === 'org.invite')!.source.kind, 'default');
  await rejectsWith(api().createInvite(await tok(grace)), 403);
  assert.deepEqual(back.history.slice(0, 2).map((h) => [h.label, h.actor, h.from, h.to]), [
    ['Invite people', 'Ada', 'Any member of the organization', null],
    ['Invite people', 'Ada', null, 'Any member of the organization'],
  ]);
  // Members cannot change organization rules.
  await rejectsWith(api().setRule(await tok(grace), null, 'org.invite', { actor_is_verified_member: true }), 403);
});

test('a group overrides a rule for itself and the groups inside it', async () => {
  const kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team' })).circle;
  await api().addCircleMember(await tok(grace), kitchen.id, alan.did);
  const coordinator = (await api().createRole(await tok(grace), { circleId: kitchen.id, name: 'Coordinator' })).role;
  const { offer } = await api().offerRole(await tok(grace), coordinator.id, alan.did);
  await grace.client.signRequest(inst.url, offer.ceremonyId);
  await alan.client.signRequest(inst.url, offer.ceremonyId);

  // By default only the Space's own admins add members.
  await rejectsWith(api().addCircleMember(await tok(alan), kitchen.id, ada.did), 403, /is for Space admins\./);
  assert.equal((await api().circle(await tok(alan), kitchen.id)).can['group.members'], false);

  // Grace (a group admin) lets the Coordinator add members too — in this group only.
  const v = await api().setRule(await tok(grace), kitchen.id, 'group.members',
    { any: [{ actor_is_group_admin: true }, { actor_holds_role: coordinator.id }] });
  const rule = v.rules.find((r) => r.action === 'group.members')!;
  assert.equal(rule.summary, 'Space admins or holders of Coordinator');
  assert.deepEqual(rule.source, { kind: 'group', groupId: kitchen.id, groupName: 'Kitchen' });
  assert.ok(v.roles.some((r) => r.id === coordinator.id), 'the group’s roles are offered to the editor');
  assert.equal((await api().circle(await tok(alan), kitchen.id)).can['group.members'], true);
  await api().addCircleMember(await tok(alan), kitchen.id, ada.did);

  // A group inside Kitchen inherits it…
  const baking = (await api().createCircle(await tok(grace), { name: 'Baking', kind: 'team', parentId: kitchen.id })).circle;
  const inherited = (await api().governance(await tok(grace), baking.id)).rules.find((r) => r.action === 'group.members')!;
  assert.deepEqual([inherited.source.kind, inherited.setHere], ['group', false]);
  // …for the people in it: the role in Kitchen does not let Alan into Baking.
  await rejectsWith(api().addCircleMember(await tok(alan), baking.id, alan.did), 403, /not a member of this group/);
  await api().addCircleMember(await tok(grace), baking.id, alan.did);
  await api().addCircleMember(await tok(alan), baking.id, ada.did);
  // …but other groups do not.
  const other = (await api().createCircle(await tok(grace), { name: 'Library', kind: 'team' })).circle;
  await rejectsWith(api().addCircleMember(await tok(alan), other.id, alan.did), 403);

  // Alan is not a Kitchen admin, so he cannot change its rules.
  await rejectsWith(api().setRule(await tok(alan), kitchen.id, 'group.members', { actor_is_group_member: true }), 403);
});

test('a group can tighten a rule, even for its own admins', async () => {
  const garden = (await api().createCircle(await tok(grace), { name: 'Garden', kind: 'team' })).circle;
  await api().setRule(await tok(grace), garden.id, 'role.define', { actor_is_org_admin: true });
  await rejectsWith(api().createRole(await tok(grace), { circleId: garden.id, name: 'Waterer' }), 403, /define roles.*organization admins/i);
  // Naming organization admins in the rule does not let one from outside the group in on its roles.
  await rejectsWith(api().createRole(await tok(ada), { circleId: garden.id, name: 'Waterer' }), 403, /Being an organization admin is not enough/);
  await api().addCircleMember(await tok(grace), garden.id, ada.did);
  await api().createRole(await tok(ada), { circleId: garden.id, name: 'Waterer' });
  const detail = await api().circle(await tok(grace), garden.id);
  assert.equal(detail.can['role.define'], false);
  assert.equal(detail.can['group.members'], true, 'other rules are untouched');
});

test('organization-only rules cannot be set per group; bad rules are refused', async () => {
  const g = (await api().createCircle(await tok(grace), { name: 'Tools', kind: 'team' })).circle;
  await rejectsWith(api().setRule(await tok(grace), g.id, 'org.invite', { actor_is_group_member: true }), 409, /set by the organization/);
  await rejectsWith(api().setRule(await tok(ada), g.id, 'group.formalize', { actor_is_group_admin: true }), 409);
  await rejectsWith(api().setRule(await tok(ada), null, 'org.invite', { actor_is_group_admin: true }), 400, /doesn’t happen in a group/);
  await rejectsWith(api().setRule(await tok(grace), g.id, 'group.members', { any: [] } as never), 400);
  await rejectsWith(api().setRule(await tok(grace), g.id, 'group.members', { actor_is_wizard: true } as never), 400, /Unknown condition/);
  await rejectsWith(api().setRule(await tok(grace), g.id, 'group.members', { actor_holds_role: 'no-such-role' }), 400, /role/);
  await rejectsWith(api().setRule(await tok(grace), g.id, 'not.an.action' as never, { actor_is_group_admin: true }), 404);
});

test('organization admins can always change rules, whatever the rules say', async () => {
  await api().setRule(await tok(ada), null, 'rules.edit', { actor_holds_role: (await api().createRole(await tok(ada), { name: 'Rule keeper' })).role.id });
  const v = await api().governance(await tok(ada));
  assert.equal(v.canEdit, true);
  assert.equal(v.rules.find((r) => r.action === 'rules.edit')!.allowedForYou, false, 'the rule itself does not include Ada');
  await api().setRule(await tok(ada), null, 'rules.edit', null);
});

test('who may make a group formal follows the organization rule', async () => {
  const g = (await api().createCircle(await tok(grace), { name: 'Food bank', kind: 'team' })).circle;
  await rejectsWith(grace.client.formalizeGroup(inst.url, g.id), 403, /make a group formal/i);
  await api().setRule(await tok(ada), null, 'group.formalize', { actor_is_group_admin: true });
  const d = await grace.client.formalizeGroup(inst.url, g.id);
  assert.equal(d.circle.formality, 'formal');
  await api().setRule(await tok(ada), null, 'group.formalize', null);
});
