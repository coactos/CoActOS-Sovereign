import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAdminRule, type AdminChangeStatement, type AdminChangeView } from '@coactos/client-core';
import { changeState, changeTitle, recordLines, recordTitle } from '../src/admin-words.js';

const statement = { change: 'add', person: { name: 'Grace', did: 'g' }, proposedBy: { name: 'Ada', did: 'a' } } as AdminChangeStatement;
const change = (over: Partial<AdminChangeView>) => ({ status: 'open', statement, missing: { admins: 0, members: 0 }, waitingForPerson: false, approvals: [], ...over }) as AdminChangeView;

test('the rule in words', () => {
  assert.equal(describeAdminRule({ admins: 1, members: 0, connection: false }), '1 admin agrees, and the new admin accepts.');
  assert.equal(describeAdminRule({ admins: 2, members: 1, connection: true }), '2 admins and 1 other member agree, and the new admin accepts. The new admin must be connected with a current admin.');
});

test('says who a change waits for', () => {
  assert.equal(changeTitle(statement), 'Grace becomes an admin');
  assert.equal(changeState(change({ missing: { admins: 1, members: 2 } })), 'Waiting for 1 admin and 2 other members to agree');
  assert.equal(changeState(change({ waitingForPerson: true })), 'Waiting for Grace to accept');
  assert.equal(changeState(change({ statement: { ...statement, change: 'step_down' } })), 'Waiting for Ada to sign');
  assert.equal(changeState(change({ status: 'declined' })), 'Grace said no');
});

test('the record names who did it and who signed', () => {
  const e = { kind: 'admin_added' as const, role: 'admin' as const, subject: statement.person, by: statement.proposedBy, note: null, rule: null, knownBy: { did: 'a', name: 'Ada', credentialDigest: 'x' },
    signatures: [{ did: 'a', name: 'Ada', as: 'admin' as const, vc: {} }, { did: 'g', name: 'Grace', as: 'person' as const, vc: {} }] };
  assert.equal(recordTitle(e), 'Grace became an admin');
  assert.deepEqual(recordLines(e), ['By Ada', 'Signed by Ada, Grace', 'Connected with Ada']);
  assert.deepEqual(recordLines({ ...e, by: e.subject, signatures: [], knownBy: null }), []);
});
