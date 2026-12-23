/** Skills belong to the person: their phone sends each organization what it may see; every member sees it, and Spaces show their members'. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  InstanceClient, LinkedBrowserClient, newAgreementKeyPair, parseCoactosLink, type LinkStore, type SharedSkill, type SpaceSkills,
} from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // organization admin, in no Space
let grace: Dev; // Space admin
let alan: Dev; // Space member
let oscar: Dev; // in the organization only
let space = '';
const uuid: Record<string, string> = {};

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const refused = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: Error & { status?: number }) => {
  assert.equal(e.status, status, e.message);
  return true;
});
const skill = (name: string, mastery: SharedSkill['mastery'], more: Partial<SharedSkill> = {}): SharedSkill => ({ uuid: `s-${name}`, name, description: '', category: '', mastery, ...more });
/** `name: who level, …`, with a * on the ones the Space needs. */
const page = (r: SpaceSkills) => r.skills.map((s) => `${s.name}${s.needed ? '*' : ''}: ${s.members.map((m) => `${m.displayName} ${m.mastery}`).join(', ')}`);

before(async () => {
  inst = await startInstance('skills.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const { joinUrl } = await api().createInvite(await tok(ada), { maxUses: 10 });
  [grace, alan, oscar] = await Promise.all(['Grace', 'Alan', 'Oscar'].map((n) => deviceWithVta(n)));
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [oscar, 'Oscar']] as const) await d.client.useLink(joinUrl, n);
  for (const r of (await inst.env.db.query('SELECT identity_uuid, display_name FROM app.members')).rows) uuid[r.display_name] = r.identity_uuid;
  const a = await tok(ada);
  space = (await api().createCircle(a, { name: 'Kitchen', kind: 'team' })).circle.id;
  await api().addCircleMember(a, space, grace.did, true);
  await api().addCircleMember(a, space, alan.did);
  await api().removeCircleMember(a, space, ada.did);
});
after(async () => { await inst.close(); });

test('levels recorded in a Space before stay until the member’s phone sends its own', async () => {
  const g = await tok(grace);
  await api().createSpaceSkill(g, space, { name: 'Baking', category: 'food' });
  await refused(api().createSpaceSkill(g, space, { name: ' BAKING ' }), 409);
  const id = (await inst.env.db.query('SELECT id FROM app.space_skills WHERE circle_id = $1', [space])).rows[0].id;
  for (const [i, [who, level]] of ([['Grace', 'expert'], ['Alan', 'beginner']] as const).entries()) {
    await inst.env.db.query('INSERT INTO app.space_skill_members (id, circle_id, skill_id, identity_uuid, mastery) VALUES ($1, $2, $3, $4, $5)', [`old${i}`, space, id, uuid[who], level]);
  }
  assert.deepEqual(page(await api().spaceSkills(g, space)), ['Baking*: Alan beginner, Grace expert']);
  const mine = await api().mySkills(g);
  assert.deepEqual([mine.revision, mine.syncedAt, mine.skills], [0, null, []]);
  assert.deepEqual(mine.earlier, [{ name: 'Baking', description: '', category: 'food', mastery: 'expert', spaceName: 'Kitchen' }]);

  // Grace's phone sends: hers replace the old level; Alan's stays. Same name in other letters is the same skill.
  assert.deepEqual(await api().setMySkills(g, { revision: 10, skills: [skill('baking', 'mid', { description: 'Bread' }), skill('Accounts', 'expert')] }), { applied: true, revision: 10 });
  const after = await api().spaceSkills(g, space);
  assert.deepEqual(page(after), ['Accounts: Grace expert', 'Baking*: Alan beginner, Grace mid']);
  assert.equal(after.skills[1].members[1].description, 'Bread');
  // Nothing recorded earlier was changed, and it is still offered.
  assert.equal((await api().mySkills(g)).earlier[0].mastery, 'expert');
  assert.equal((await inst.env.db.query('SELECT count(*)::int AS n FROM app.space_skill_members')).rows[0].n, 2);
});

test('each send replaces the whole set; an older one changes nothing', async () => {
  const g = await tok(grace);
  assert.equal((await api().setMySkills(g, { revision: 20, skills: [skill('Accounts', 'expert')] })).applied, true);
  assert.deepEqual((await api().mySkills(g)).skills.map((s) => s.name), ['Accounts']);
  assert.deepEqual(await api().setMySkills(g, { revision: 15, skills: [skill('Secret', 'mid')] }), { applied: false, revision: 20 });
  assert.deepEqual((await api().mySkills(g)).skills.map((s) => s.name), ['Accounts']);
  // Sending the same revision again is harmless; so is a real empty set, after which the old level stays gone.
  assert.equal((await api().setMySkills(g, { revision: 20, skills: [skill('Accounts', 'expert')] })).applied, true);
  assert.equal((await api().setMySkills(g, { revision: 21, skills: [] })).applied, true);
  assert.deepEqual(page(await api().spaceSkills(g, space)), ['Baking*: Alan beginner']);
  await api().setMySkills(g, { revision: 22, skills: [skill('Accounts', 'expert')] });
});

test('a malformed send is refused whole and keeps what was there', async () => {
  const g = await tok(grace);
  for (const body of [
    { revision: 30 }, { revision: 30, skills: null }, { revision: 0, skills: [] }, { skills: [] }, { revision: 1.5, skills: [] },
    { revision: 30, skills: [skill('A', 'mid'), skill('a', 'mid', { uuid: 'other' })] }, { revision: 30, skills: [skill('A', 'guru' as never)] },
    { revision: 30, skills: [skill('Fine', 'mid'), { name: '' }] },
  ]) await refused(api().setMySkills(g, body as never), 400);
  assert.deepEqual([(await api().mySkills(g)).revision, (await api().mySkills(g)).skills.map((s) => s.name)], [22, ['Accounts']]);
});

test('a Space’s Skills page shows its members’ skills, to its members and organization admins', async () => {
  assert.ok(page(await api().spaceSkills(await tok(alan), space)).includes('Accounts: Grace expert'));
  assert.ok(page(await api().spaceSkills(await tok(ada), space)).includes('Accounts: Grace expert'));
  await refused(api().spaceSkills(await tok(oscar), space), 403);
  // Your own is only ever your own: a set is bound to whoever is signed in.
  assert.deepEqual((await api().mySkills(await tok(oscar))).skills, []);
  await api().setMySkills(await tok(oscar), { revision: 5, skills: [skill('Juggling', 'expert')] });
  assert.ok(!page(await api().spaceSkills(await tok(ada), space)).some((l) => l.startsWith('Juggling')), 'Oscar is not in the Space');
  assert.deepEqual((await api().mySkills(await tok(grace))).skills.map((s) => s.name), ['Accounts']);
});

test('every member of the organization sees what someone shows it, and only that', async () => {
  const seen = (await api().member(await tok(oscar), grace.did)).skills!;
  assert.deepEqual(seen.map((s) => `${s.name} ${s.mastery}`), ['Accounts expert'], 'Oscar shares no Space with Grace');
  // Alan's phone has sent nothing: a level recorded inside a Space stays inside it.
  const { members } = await api().members(await tok(oscar));
  assert.deepEqual(members.map((m) => [m.displayName, m.skills!.map((s) => s.name)]), [['Ada', []], ['Grace', ['Accounts']], ['Alan', []], ['Oscar', ['Juggling']]]);
  // Hiding one is the phone leaving it out of the next send.
  await api().setMySkills(await tok(oscar), { revision: 6, skills: [] });
  assert.deepEqual((await api().member(await tok(alan), oscar.did)).skills, []);
  assert.equal((await fetch(`${inst.url}/api/v1/org/members/${encodeURIComponent(grace.did)}`)).status, 401);
});

test('only people allowed to edit the Space list what it needs, and nobody sets levels there', async () => {
  assert.equal((await api().spaceSkills(await tok(grace), space)).canEdit, true);
  assert.equal((await api().spaceSkills(await tok(ada), space)).canEdit, true);
  assert.equal((await api().spaceSkills(await tok(alan), space)).canEdit, false);
  await refused(api().createSpaceSkill(await tok(alan), space, { name: 'x' }), 403);
  const old = await fetch(`${inst.url}/api/v1/circles/${space}/skills/any/members/${uuid.Grace}`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${await tok(grace)}` }, body: JSON.stringify({ mastery: 'expert' }),
  });
  assert.equal(old.status, 410);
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
  assert.deepEqual((await api().mySkills(t)).skills.map((s) => s.name), ['Accounts']);
  await refused(api().setMySkills(t, { revision: 99, skills: [] }), 403);
});

test('leaving a Space takes your skills off its page; leaving the organization removes them', async () => {
  const g = await tok(grace);
  await api().setMySkills(await tok(alan), { revision: 7, skills: [skill('Knife work', 'mid')] });
  assert.ok(page(await api().spaceSkills(g, space)).includes('Knife work: Alan mid'));
  await api().removeCircleMember(await tok(alan), space, alan.did);
  assert.deepEqual(page(await api().spaceSkills(g, space)), ['Accounts: Grace expert', 'Baking*: ']);
  // There is no way to leave an organization yet; when a member's row goes, their skills go with it.
  await inst.env.db.query("INSERT INTO app.members (identity_uuid, did, display_name) VALUES ('gone', 'did:x:gone', 'Gone')");
  await inst.env.db.query("INSERT INTO app.member_skills (identity_uuid, skill_uuid, name, name_key, mastery) VALUES ('gone', 'k', 'Welding', 'welding', 'mid')");
  await inst.env.db.query("INSERT INTO app.member_skill_syncs (identity_uuid, revision) VALUES ('gone', 1)");
  await inst.env.db.query("DELETE FROM app.members WHERE identity_uuid = 'gone'");
  for (const table of ['member_skills', 'member_skill_syncs']) {
    assert.equal((await inst.env.db.query(`SELECT count(*)::int AS n FROM app.${table} WHERE identity_uuid = 'gone'`)).rows[0].n, 0, table);
  }
});
