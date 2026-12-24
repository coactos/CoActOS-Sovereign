/** Restoring: finding the identity at an organization, what is asked before anything is sent, and when to suggest a backup. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findIdentity, orgAddress, organizationAt, toSettle } from '../src/restore-rules.js';
import { backupFileName, backupReminder, destinationOf, lastBackupText } from '../src/backup-reminder.js';

const failing = (status: number) => async () => { throw Object.assign(new Error(`status ${status}`), { status }); };
const says = (re: RegExp) => (e: Error) => { assert.match(e.message, re); return true; };

test('an address is taken as people type it', () => {
  assert.equal(orgAddress(' acme.example.com '), 'https://acme.example.com');
  assert.equal(orgAddress('https://acme.example.com/spaces?x=1'), 'https://acme.example.com');
  assert.equal(orgAddress('http://localhost:4000/'), 'http://localhost:4000');
  for (const bad of ['', 'coactos://join?t=1', 'not an address', 'not%20an%20address', 'https://']) assert.throws(() => orgAddress(bad), /does not look like an address/);
});

test('an unreachable server, another website, an unknown identity and too many tries each say what to do', async () => {
  const at = 'https://acme.example.com';
  for (const s of [0, 502]) await assert.rejects(organizationAt({ info: failing(s) }, at), says(/acme.example.com could not be reached/));
  await assert.rejects(organizationAt({ info: failing(404) }, at), says(/no CoActOS organization at/));
  await assert.rejects(organizationAt({ info: (async () => null) as never }, at), says(/no CoActOS organization at/));
  assert.deepEqual(await organizationAt({ info: (async () => ({ domain: 'x', orgName: 'Acme' })) as never }, at), { orgName: 'Acme' });

  const signed: unknown[] = [];
  const prove = async (ch: { domain: string; nonce: string }) => { signed.push(ch); return { proofs: [{ publicKey: 'k', signature: 's' }] }; };
  const api = {
    restoreChallenge: async () => ({ nonce: 'n', domain: 'acme.example.com', expiresAt: '' }),
    restoreIdentity: async (b: unknown) => { assert.deepEqual(b, { nonce: 'n', proofs: [{ publicKey: 'k', signature: 's' }] }); return { did: 'did:x', rotationLog: ['e'] }; },
  };
  assert.deepEqual(await findIdentity(api, prove, at, 'Acme'), { did: 'did:x', log: ['e'] });
  assert.deepEqual(signed, [{ nonce: 'n', domain: 'acme.example.com' }]);
  await assert.rejects(findIdentity({ ...api, restoreIdentity: failing(404) }, prove, at, 'Acme'), says(/Acme does not know an identity with these words/));
  await assert.rejects(findIdentity({ ...api, restoreChallenge: failing(429) }, prove, at, 'Acme'), says(/Wait a minute/));
  await assert.rejects(findIdentity({ ...api, restoreIdentity: failing(0) }, prove, at, 'Acme'), says(/Nothing was changed/));

  // Nothing is signed for an older server, or for one that names another organization.
  signed.length = 0;
  await assert.rejects(findIdentity({ ...api, restoreChallenge: failing(404) }, prove, at, 'Acme'), says(/newer version of CoActOS/));
  await assert.rejects(findIdentity(api, prove, 'https://other.example.com', 'Other'), says(/answers for another address, acme.example.com/));
  assert.deepEqual(signed, []);
  const dev = { ...api, restoreChallenge: async () => ({ nonce: 'n', domain: 'localhost', expiresAt: '' }) };
  assert.ok(await findIdentity(dev, prove, 'http://192.168.1.5:3001', 'Acme'), 'a development server');
});

test('the person is asked only when an organization has something newer that differs', () => {
  const skill = (name: string, mastery = 'mid') => ({ uuid: name, name, mastery, category: '', description: '' }) as never;
  const prof = (label: string, uuid = '1') => ({ uuid, label, purpose: '', details: [{ key: 'role', value: 'Baker' }] });
  const held = (rev: number, skills: never[], profRev: number, profile: ReturnType<typeof prof> | null) =>
    ({ skills: { revision: rev, skills }, profile: { revision: profRev, profile } }) as never;
  const words = { skillRevision: 0 };
  const empty = { skills: [], profile: null, profileRevision: 0 };
  assert.deepEqual(toSettle(words, held(0, [], 0, null), empty), { skills: false, profile: false });
  assert.deepEqual(toSettle(words, held(9, [skill('Baking')], 9, prof('Work')), empty), { skills: true, profile: true });
  const backup = { skillRevision: 9 };
  const here = { skills: [skill('baking ')], profile: prof('Work', '2'), profileRevision: 9 };
  assert.deepEqual(toSettle(backup, held(9, [], 9, prof('Old')), here), { skills: false, profile: false }, 'the phone is as new or newer');
  assert.deepEqual(toSettle(backup, held(10, [skill('Baking')], 10, prof('Work')), here), { skills: false, profile: false }, 'newer but the same');
  assert.deepEqual(toSettle(backup, held(10, [skill('Baking', 'expert')], 10, prof('New')), here), { skills: true, profile: true });
});

test('a reminder comes only when something changed, and not at once', () => {
  const day = 86_400_000, now = new Date(2026, 11, 23, 9, 5).getTime();
  const at = (days: number, changed: boolean) => backupReminder({ madeAt: now - days * day, changed }, now);
  assert.equal(backupReminder({ madeAt: null, changed: true }, now), 'never');
  assert.deepEqual([at(400, false), at(6, true), at(7, true), at(30, true)], ['none', 'none', 'changed', 'old']);
  assert.match(lastBackupText(now - 3 * day, now), /3 days ago/);
  assert.equal(lastBackupText(null, now), 'No backup yet.');
  assert.equal(backupFileName(now), 'CoActOS-backup-2026-12-23-0905.coactosbackup');
});

test('copying the file is not saving it, and what is not known is not claimed', () => {
  assert.equal(destinationOf('com.apple.UIKit.activity.CopyToPasteboard'), 'copied');
  assert.equal(destinationOf('com.apple.UIKit.activity.AirDrop'), 'airdrop');
  assert.equal(destinationOf('com.apple.DocumentManagerUICore.SaveToFiles'), 'files');
  for (const other of ['com.google.android.apps.docs', '', undefined]) assert.equal(destinationOf(other), 'app');
});
