import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { GOVERNED_ACTIONS, type Permissions } from '@coactos/client-core';
import { orgFunctions } from '../src/org-functions.js';

const viewer = (isOrgAdmin: boolean, allowed: string[] = []) => ({
  isOrgAdmin, can: Object.fromEntries(GOVERNED_ACTIONS.map((a) => [a.action, isOrgAdmin || allowed.includes(a.action)])) as Permissions,
});
const keys = (v: Parameters<typeof orgFunctions>[0]) => orgFunctions(v).flatMap((g) => g.items.map((i) => i.key));

test('every member finds the directory, organization roles and their own skills', () => {
  const member = keys(viewer(false));
  for (const k of ['info', 'members', 'roles', 'profile', 'skills', 'rules', 'purpose', 'membership'] as const) assert.ok(member.includes(k), k);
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

test('payments stay out of sight until they are switched on; their settings are for those who manage them', () => {
  const off = { members: false, org: false, mine: false };
  assert.ok(!keys(viewer(true)).includes('paymentSettings'), 'a server from before payments');
  assert.deepEqual(keys({ ...viewer(false), payments: off }).filter((k) => /payment/.test(k)), []);
  assert.deepEqual(keys({ ...viewer(false), payments: { ...off, members: true } }).filter((k) => /payment/.test(k)), ['payments']);
  assert.deepEqual(keys({ ...viewer(false), payments: { ...off, mine: true } }).filter((k) => /payment/.test(k)), ['payments'], 'to stop a renewal after an admin switched payments off');
  assert.deepEqual(keys({ ...viewer(false, ['payments.manage']), payments: off }).filter((k) => /payment/.test(k)), ['paymentSettings']);
});

test('recognition is there once the server has it', () => {
  assert.ok(!keys(viewer(false)).includes('recognition'));
  assert.ok(keys({ ...viewer(false), recognition: { waiting: 0 } }).includes('recognition'));
});

test('every entry leads to a screen', () => {
  for (const { path } of orgFunctions({ ...viewer(true), recognition: { waiting: 1 }, adminRule: { admins: 1, members: 0, connection: false }, payments: { members: true, org: true, mine: false } }).flatMap((g) => g.items)) {
    assert.ok(existsSync(new URL(`../src/app/org/[instance]/${path || 'index'}.tsx`, import.meta.url)), path);
  }
});

test('admins are listed for everyone, but not on a server where they could not be changed', () => {
  assert.ok(!keys(viewer(true)).includes('admins'));
  assert.ok(keys({ ...viewer(false), adminRule: { admins: 1, members: 0, connection: false } }).includes('admins'));
});

test('AI agents are listed for everyone, but not on a server from before them', () => {
  assert.ok(keys(viewer(false)).includes('agents'));
  const { 'agent.sponsor': _, ...before } = viewer(false).can;
  assert.ok(!keys({ isOrgAdmin: false, can: before as Permissions }).includes('agents'));
});
