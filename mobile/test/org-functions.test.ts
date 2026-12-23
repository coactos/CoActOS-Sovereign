import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { GOVERNED_ACTIONS, type Permissions } from '@coactos/client-core';
import { orgFunctions } from '../src/org-functions.js';

const viewer = (isOrgAdmin: boolean, allowed: string[] = []) => ({
  isOrgAdmin, can: Object.fromEntries(GOVERNED_ACTIONS.map((a) => [a.action, isOrgAdmin || allowed.includes(a.action)])) as Permissions,
});
const keys = (v: ReturnType<typeof viewer>) => orgFunctions(v).flatMap((g) => g.items.map((i) => i.key));

test('every member finds the directory, organization roles and their own skills', () => {
  const member = keys(viewer(false));
  for (const k of ['members', 'roles', 'profile', 'skills', 'rules', 'purpose', 'membership'] as const) assert.ok(member.includes(k), k);
});

test('admin functions are left out for members, and follow the rules where a rule decides', () => {
  assert.deepEqual(orgFunctions(viewer(false)).map((g) => g.group), ['Organization', 'Governance']);
  const member = keys(viewer(false));
  for (const k of ['finances', 'applications', 'landing', 'ai', 'audit'] as const) assert.ok(!member.includes(k), k);
  const trusted = keys(viewer(false, ['finance.view', 'org.invite']));
  assert.ok(trusted.includes('finances') && trusted.includes('applications') && !trusted.includes('audit'));
  const admin = keys(viewer(true));
  for (const k of ['finances', 'applications', 'landing', 'ai', 'audit'] as const) assert.ok(admin.includes(k), k);
});

test('every entry leads to a screen', () => {
  for (const { path } of orgFunctions(viewer(true)).flatMap((g) => g.items)) {
    assert.ok(existsSync(new URL(`../src/app/org/[instance]/${path || 'index'}.tsx`, import.meta.url)), path);
  }
});
