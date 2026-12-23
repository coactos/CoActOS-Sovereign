/** The profile a member shows in an organization: sent by their phone, seen by every member, and by nobody else. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { InstanceClient, LinkedBrowserClient, newAgreementKeyPair, parseCoactosLink, type LinkStore, type ProfileSend } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;
let uuid = '';
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const refused = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: Error & { status?: number }) => { assert.equal(e.status, status, e.message); return true; });
const work = (value = 'Facilitator') => ({ uuid: 'work', label: 'Work', purpose: 'Co-op', details: [{ key: 'role', value }] });
const raw = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  (await fetch(inst.url + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })).status;

before(async () => {
  inst = await startInstance('profiles.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  uuid = (await inst.env.db.query("SELECT identity_uuid FROM app.members WHERE display_name = 'Grace'")).rows[0].identity_uuid;
  // What an earlier app copied here: every profile, private details and agent names.
  const claim = (claimKey: string, claimValue: string, disclosure: string) => ({ uuid: claimKey, claimKey, claimValue, disclosure });
  await inst.env.db.query('INSERT INTO app.profile_mirrors (identity_uuid, profiles, names) VALUES ($1, $2, $3)', [uuid, JSON.stringify([
    { uuid: 'work', label: 'Work', purpose: null, visibility: 'private', isDefault: true, claims: [claim('role', 'Facilitator', 'always'), claim('phone', '555-0100', 'discretionary')] },
    { uuid: 'lost', label: 'Old phone', purpose: null, visibility: 'private', isDefault: false, claims: [claim('nick', 'Gee', 'discretionary')] },
  ]), JSON.stringify([{ name: 'grace', namespace: 'coactos' }])]);
});
after(async () => { await inst.close(); });

test('earlier copies are never shown to other members', async () => {
  const m = await api().member(await tok(ada), grace.did);
  assert.equal(m.profile, null);
  assert.doesNotMatch(JSON.stringify([m, await api().members(await tok(ada))]), /555-0100|Old phone|coactos/);
  assert.deepEqual((await api().myProfile(await tok(ada))).earlier, []);
  assert.deepEqual((await api().myProfile(await tok(grace))).earlier.map((e) => e.label), ['Work', 'Old phone']);
});

test('a refused send removes nothing', async () => {
  const g = await tok(grace);
  for (const body of [
    { profile: work(), held: [] }, { revision: 0, profile: work(), held: [] }, { revision: 5, held: ['work'] }, { revision: 5, profile: work() },
    { revision: 5, profile: { ...work(), details: null }, held: ['work'] }, { revision: 5, profile: { ...work(), label: ' ' }, held: ['work'] },
    { revision: 5, profile: { ...work(), details: [{ key: 'x', value: 5 }] }, held: ['work'] },
  ]) await refused(api().setMyProfile(g, body as never), 400);
  const mine = await api().myProfile(g);
  assert.deepEqual([mine.revision, mine.profile, mine.earlier.length], [0, null, 2]);
});

test('the chosen profile replaces the copies whose originals are on the phone; the rest is kept for its owner', async () => {
  const g = await tok(grace);
  assert.deepEqual(await api().setMyProfile(g, { revision: 10, profile: work(), held: ['work'] }), { applied: true, revision: 10 });
  const mine = await api().myProfile(g);
  assert.deepEqual(mine.profile, work());
  assert.deepEqual(mine.earlier, [{ uuid: 'lost', label: 'Old phone', purpose: '', details: [{ key: 'nick', value: 'Gee' }] }]);
  const row = (await inst.env.db.query('SELECT profiles, names FROM app.profile_mirrors WHERE identity_uuid = $1', [uuid])).rows[0];
  assert.doesNotMatch(JSON.stringify(row), /555-0100/);
  assert.deepEqual(row.names, [{ name: 'grace', namespace: 'coactos' }], 'stored names are left alone');

  for (const who of [ada, grace]) {
    assert.deepEqual((await api().member(await tok(who), grace.did)).profile, work());
    assert.deepEqual((await api().members(await tok(who))).members.map((m) => m.profile?.label ?? null), [null, 'Work']);
  }
});

test('a late, older send changes nothing', async () => {
  const g = await tok(grace);
  assert.deepEqual(await api().setMyProfile(g, { revision: 9, profile: work('Secret'), held: ['work', 'lost'] }), { applied: false, revision: 10 });
  const mine = await api().myProfile(g);
  assert.deepEqual([mine.profile, mine.earlier.length], [work(), 1]);
});

test('switching profiles leaves the previous one only if the phone does not have it', async () => {
  const g = await tok(grace);
  const club = { uuid: 'club', label: 'Club', purpose: '', details: [] };
  await api().setMyProfile(g, { revision: 11, profile: club, held: ['work'] });
  assert.deepEqual((await api().myProfile(g)).earlier.map((e) => e.uuid), ['lost']);
  await api().setMyProfile(g, { revision: 12, profile: work(), held: [] });
  assert.deepEqual((await api().myProfile(g)).earlier.map((e) => e.uuid), ['lost', 'club']);
  assert.equal((await api().member(await tok(ada), grace.did)).profile?.label, 'Work');
});

test('outsiders see nothing; earlier apps are told to update and change nothing', async () => {
  for (const [method, path] of [['GET', '/api/v1/org/members'], ['GET', `/api/v1/org/members/${encodeURIComponent(grace.did)}`], ['GET', '/api/v1/me/org-profile'], ['PUT', '/api/v1/me/org-profile']] as const) {
    assert.equal(await raw(method, path, method === 'PUT' ? { revision: 99, profile: work(), held: [] } : undefined), 401, path);
  }
  const auth = { authorization: `Bearer ${await tok(grace)}` };
  await inst.env.db.query("INSERT INTO app.member_relationships (identity_uuid, peer_did, peer_name, status) VALUES ($1, 'did:x:kay', 'Kay', 'verified')", [uuid]);
  assert.equal(await raw('PUT', '/api/v1/me/profile', { profiles: [], names: [] }, auth), 410);
  assert.equal(await raw('PUT', '/api/v1/me/relationships', { relationships: [] }, auth), 410);
  assert.deepEqual((await api().myRelationships(await tok(grace))).relationships.map((r) => r.peerName), ['Kay']);
  assert.deepEqual((await api().myRelationships(await tok(ada))).relationships, []);
  assert.equal((await api().myProfile(await tok(grace))).revision, 12);
});

test('a linked browser can look but not change', async () => {
  const secret = ed25519.utils.randomSecretKey();
  let link: { deviceId: string; did: string } | null = null;
  const store: LinkStore = { get: async () => link, set: async (v) => { link = v; }, clear: async () => { link = null; } };
  const browser = new LinkedBrowserClient(inst.url, { publicKey: ed25519.getPublicKey(secret), sign: async (d) => ed25519.sign(d, secret) }, store);
  const start = await browser.startLink('Firefox', newAgreementKeyPair().publicKey);
  await grace.client.approveLink(inst.url, parseCoactosLink(start.linkUrl).token);
  await browser.waitForApproval(start.sessionId, { intervalMs: 10 });
  const t = await browser.accessToken();
  assert.equal((await api().myProfile(t)).profile?.label, 'Work');
  await refused(api().setMyProfile(t, { revision: 99, profile: work(), held: [] } satisfies ProfileSend), 403);
});
