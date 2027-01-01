import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RULES, GOVERNED_ACTIONS, MEMBER_CHOICES, choiceRule, describeRule, evaluateRule, fromSimpleRule, inheritedChoice, resolveRule, toSimpleRule, validateRule,
  type RuleFacts,
} from '../src/governance.ts';

const facts = (over: Partial<RuleFacts> = {}): RuleFacts => ({
  verifiedMember: true, groupMember: false, groupAdmin: false, orgAdmin: false, roleIds: new Set(), ...over,
});

test('by default people act in the groups they belong to; being in the organization alone gives nothing', () => {
  const member = facts();
  const groupAdmin = facts({ groupMember: true, groupAdmin: true });
  const orgAdmin = facts({ orgAdmin: true });
  const groupMember = facts({ groupMember: true });
  for (const a of ['group.create', 'decision.start', 'vote.start', 'tension.raise', 'meeting.schedule', 'finance.view'] as const) {
    assert.equal(evaluateRule(DEFAULT_RULES[a], member), false, a);
    assert.equal(evaluateRule(DEFAULT_RULES[a], groupMember), true, a);
    assert.equal(evaluateRule(DEFAULT_RULES[a], orgAdmin), true, a);
  }
  assert.equal(evaluateRule(DEFAULT_RULES['org.invite'], member), false);
  assert.equal(evaluateRule(DEFAULT_RULES['org.invite'], orgAdmin), true);
  // Letting people in is up to the group itself.
  for (const a of ['group.members', 'group.admins'] as const) {
    assert.deepEqual([member, groupMember, groupAdmin, orgAdmin].map((f) => evaluateRule(DEFAULT_RULES[a], f)), [false, false, true, false], a);
  }
  for (const a of ['group.edit', 'role.define', 'role.assign', 'rules.edit'] as const) {
    assert.equal(evaluateRule(DEFAULT_RULES[a], member), false, a);
    assert.equal(evaluateRule(DEFAULT_RULES[a], groupAdmin), true, a);
    assert.equal(evaluateRule(DEFAULT_RULES[a], orgAdmin), true, a);
  }
  // Formalizing needs both.
  assert.equal(evaluateRule(DEFAULT_RULES['group.formalize'], groupAdmin), false);
  assert.equal(evaluateRule(DEFAULT_RULES['group.formalize'], orgAdmin), false);
  assert.equal(evaluateRule(DEFAULT_RULES['group.formalize'], facts({ orgAdmin: true, groupAdmin: true })), true);
  // Every action has a default.
  for (const a of GOVERNED_ACTIONS) assert.ok(DEFAULT_RULES[a.action], a.action);
});

test('all / any / not and role facts', () => {
  const c = { all: [{ actor_is_group_member: true as const }, { not: { actor_holds_role: 'r1' } }] };
  assert.equal(evaluateRule(c, facts({ groupMember: true })), true);
  assert.equal(evaluateRule(c, facts({ groupMember: true, roleIds: new Set(['r1']) })), false);
  assert.equal(evaluateRule({ actor_holds_role: 'r2' }, facts({ roleIds: new Set(['r2']) })), true);
});

test('the nearest scope wins; organization-only rules skip groups', () => {
  const chain = [
    { groupId: 'child', rules: {} },
    { groupId: 'parent', groupName: 'Parent', rules: { 'group.members': { actor_is_group_member: true as const }, 'org.invite': { actor_is_verified_member: true as const } } },
    { groupId: null, rules: { 'group.members': { actor_is_org_admin: true as const } } },
  ];
  assert.deepEqual(resolveRule('group.members', chain), {
    condition: { actor_is_group_member: true }, source: { kind: 'group', groupId: 'parent', groupName: 'Parent' },
  });
  // A group cannot loosen an organization-only rule, even if one is stored.
  assert.deepEqual(resolveRule('org.invite', chain), { condition: DEFAULT_RULES['org.invite'], source: { kind: 'default' } });
  assert.deepEqual(resolveRule('group.members', chain.slice(2)).source, { kind: 'org' });
  // A group's roles default to its own admins; organization-wide ones to organization admins too.
  assert.deepEqual(resolveRule('role.define', chain).condition, { actor_is_group_admin: true });
  assert.deepEqual(resolveRule('role.define', chain.slice(2)).condition, DEFAULT_RULES['role.define']);
});

test('validation cleans input and rejects anything unexpected', () => {
  assert.deepEqual(validateRule({ any: [{ actor_is_org_admin: true }, { actor_holds_role: 'abc' }] }), {
    condition: { any: [{ actor_is_org_admin: true }, { actor_holds_role: 'abc' }] }, roleIds: ['abc'],
  });
  for (const bad of [null, [], {}, { any: [] }, { actor_is_org_admin: false }, { foo: true },
    { actor_is_org_admin: true, actor_is_group_admin: true }, { actor_holds_role: 5 }]) {
    assert.throws(() => validateRule(bad), undefined, JSON.stringify(bad));
  }
  let deep: object = { actor_is_org_admin: true };
  for (let i = 0; i < 10; i++) deep = { not: deep };
  assert.throws(() => validateRule(deep), /nested too deeply/);
});

test('rules read as plain words', () => {
  assert.equal(describeRule(DEFAULT_RULES['group.edit']), 'Group admins or organization admins');
  assert.equal(describeRule(DEFAULT_RULES['group.formalize']), 'Group admins who are also organization admins');
  assert.equal(describeRule({ any: [{ actor_is_group_admin: true }, { actor_holds_role: 'r' }, { actor_is_org_admin: true }] }, () => 'Treasurer'),
    'Group admins, holders of Treasurer or organization admins');
  assert.equal(describeRule(DEFAULT_RULES['group.members'], undefined, 'Space'), 'Space admins');
  assert.equal(describeRule({ actor_is_group_member: true }, undefined, 'team'), 'Members of the team');
});

test('the simple editor form round-trips and flags rules it cannot show', () => {
  for (const c of Object.values(DEFAULT_RULES)) assert.deepEqual(fromSimpleRule(toSimpleRule(c)!), c);
  assert.equal(toSimpleRule({ not: { actor_is_org_admin: true } }), null);
  assert.equal(fromSimpleRule({ mode: 'any', verifiedMember: false, groupMember: false, groupAdmin: false, orgAdmin: false, roleIds: [] }), null);
});

test('what a new group’s members can do: shown as inherited, and set when chosen otherwise', () => {
  const above = (rules: Record<string, unknown>, kind: 'default' | 'org' | 'group' = 'org') => GOVERNED_ACTIONS.map(({ action }) => ({
    action, condition: (rules[action] ?? DEFAULT_RULES[action]) as never, source: (rules[action] ? (kind === 'group' ? { kind, groupId: 'g' } : { kind }) : { kind: 'default' }) as never,
  }));
  const choice = (key: string) => MEMBER_CHOICES.find((c) => c.key === key)!;
  assert.equal(inheritedChoice(choice('share'), above({})), 'members');
  assert.equal(inheritedChoice(choice('people'), above({})), 'admins');
  assert.equal(inheritedChoice(choice('people'), above({ 'group.members': { actor_is_group_member: true } })), 'admins', 'the organization’s rule does not open a group from outside');
  assert.equal(inheritedChoice(choice('people'), above({ 'group.members': { actor_is_group_member: true } }, 'group')), 'members');
  assert.equal(inheritedChoice(choice('share'), above({ 'content.share': { actor_holds_role: 'r1' } })), 'other');
  assert.equal(inheritedChoice(choice('propose'), above({ 'vote.start': choiceRule('vote.start', 'admins') })), 'other', 'three rules that differ');
  assert.equal(inheritedChoice(choice('share'), above({}).filter((r) => r.action !== 'content.share')), null, 'a server that does not know the rule');
  for (const c of MEMBER_CHOICES) for (const v of ['members', 'admins'] as const) {
    assert.equal(inheritedChoice(c, c.actions.map((action) => ({ action, condition: choiceRule(action, v), source: { kind: 'group', groupId: 'g' } }))), v);
  }
});
