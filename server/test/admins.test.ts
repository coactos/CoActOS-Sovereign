/** Admins: the credential decides, changes need the agreement the rule asks for, and all of it is on a record nobody can alter. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, type AdminRule } from '@coactos/client-core';
import { verifySignatureCredential } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import { MembershipRegistry } from '../src/trust/membership-registry.ts';
import { readSecret } from '../src/secrets.ts';
import { storedLog } from '../src/identity/member-identity.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev, grace: Dev, alan: Dev, eve: Dev, bo: Dev;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const db = () => inst.env.db;
const isAdmin = async (d: Dev) => (await api().me(await tok(d))).isOrgAdmin;
const log = async (d: Dev = ada, opts = {}) => api().membershipLog(await tok(d), opts);
const sign = (d: Dev, ceremonyId: string) => d.client.signRequest(inst.url, ceremonyId);
const fails = (status: number, words?: RegExp) => (e: unknown) => {
  const x = e as { status?: number; message: string };
  assert.equal(x.status, status, x.message);
  if (words) assert.match(x.message, words);
  return true;
};
const propose = async (d: Dev, body: Parameters<InstanceClient['startAdminChange']>[1]) => {
  const c = await api().startAdminChange(await tok(d), body);
  await sign(d, c.ceremonyId);
  return c.id;
};
const approve = async (d: Dev, id: string) => sign(d, (await api().approveAdminChange(await tok(d), id)).ceremonyId);
const status = async (d: Dev, id: string) => (await api().adminChange(await tok(d), id)).change;
const setRule = async (rule: AdminRule, ...others: Dev[]) => {
  const id = await propose(ada, { change: 'rule', rule });
  for (const o of others) await approve(o, id);
  assert.deepEqual((await api().orgAdmins(await tok(ada))).rule, rule);
};
async function connect(a: Dev, b: Dev) {
  const s = await a.client.connectWith(inst.url, b.did);
  await b.client.confirmConnection(inst.url, s.id);
  await a.client.confirmConnection(inst.url, s.id);
  await b.client.confirmConnection(inst.url, s.id);
}

before(async () => {
  inst = await startInstance('admins.example.com');
  [ada, grace, alan, eve, bo] = await Promise.all(['Ada', 'Grace', 'Alan', 'Eve', 'Bo'].map((n) => deviceWithVta(n)));
  await ada.client.useLink(await inst.setupLink('Admin Co-op'), 'Ada');
  const url = (await api().createInvite(await tok(ada), { maxUses: 9 })).joinUrl;
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [eve, 'Eve'], [bo, 'Bo']] as const) await d.client.useLink(url, n);
});
after(async () => { await inst.close(); });

test('the credential decides: a table that says otherwise makes nobody an admin', async () => {
  await db().query('UPDATE app.members SET is_org_admin = true WHERE did = $1', [grace.did]);
  assert.equal(await isAdmin(grace), false);
  await assert.rejects(api().createInvite(await tok(grace)), fails(403));
  await (inst.app as unknown as { registry: MembershipRegistry }).registry.start();
  assert.equal((await db().query('SELECT is_org_admin FROM app.members WHERE did = $1', [grace.did])).rows[0].is_org_admin, false, 'put right at the next start');
});

test('to begin with one admin agrees and the new one accepts, each with a signature', async () => {
  await assert.rejects(api().startAdminChange(await tok(grace), { change: 'add', did: alan.did }), fails(403));
  await assert.rejects(api().startAdminChange(await tok(ada), { change: 'step_down' }), fails(409, /at least one admin/));
  await assert.rejects(api().leaveOrganization(await tok(ada)), fails(409, /only admin/));

  const c = await api().startAdminChange(await tok(ada), { change: 'add', did: grace.did });
  await assert.rejects(api().acceptAdminChange(await tok(grace), c.id), fails(409, /signed yet/));
  await assert.rejects(api().adminChange(await tok(alan), c.id), fails(404));
  await sign(ada, c.ceremonyId);
  assert.equal(await isAdmin(grace), false, 'not before she accepts');
  assert.ok((await status(grace, c.id)).you.canAccept);
  await assert.rejects(api().acceptAdminChange(await tok(alan), c.id), fails(404));
  await grace.client.acceptAdminChange(inst.url, c.id);
  assert.equal(await isAdmin(grace), true);
  assert.equal((await status(ada, c.id)).status, 'done');

  await grace.client.syncCredentials(inst.url);
  const held = await grace.vta.listCredentials();
  assert.deepEqual(held.map((h) => [h.role, h.status]).sort(), [['admin', 'issued'], ['member', 'revoked']]);

  const [entry] = (await log()).entries;
  assert.deepEqual([entry.kind, entry.subject?.name, entry.by?.name, entry.signatures.map((s) => s.as)], ['admin_added', 'Grace', 'Ada', ['admin', 'person']]);
  for (const s of entry.signatures) {
    const v = verifySignatureCredential(s.vc, { log: await storedLog(inst.env.trust.ds, s.did), contextId: 'coactos' });
    assert.equal(v.signerDid, s.did);
  }
});

test('the rule can ask for more people, and only those still here count', async () => {
  await setRule({ admins: 2, members: 2, connection: false }); // the rule until now: one admin
  const id = await propose(grace, { change: 'add', did: alan.did });
  await assert.rejects(api().approveAdminChange(await tok(alan), id), fails(403));
  await approve(ada, id);
  await approve(eve, id);
  assert.deepEqual((await status(eve, id)).missing, { admins: 0, members: 1 });
  await assert.rejects(api().acceptAdminChange(await tok(alan), id), fails(409));
  await assert.rejects(api().approveAdminChange(await tok(eve), id), fails(403));

  // Bo signs, then leaves: what remains is everyone there is.
  const waiting = await api().approveAdminChange(await tok(bo), id);
  await api().removeMember(await tok(ada), bo.did);
  assert.deepEqual((await status(ada, id)).missing, { admins: 0, members: 0 }, 'Eve is the only other member left');
  await assert.rejects(sign(bo, waiting.ceremonyId));
  await alan.client.acceptAdminChange(inst.url, id);
  assert.equal(await isAdmin(alan), true);
});

test('changing the rule takes what the rule asks, and replaces what was proposed under the old one', async () => {
  const open = await propose(ada, { change: 'add', did: eve.did });
  const id = await propose(ada, { change: 'rule', rule: { admins: 1, members: 0, connection: true } });
  assert.equal((await status(ada, id)).status, 'open', 'one admin alone cannot loosen it');
  await assert.rejects(api().startAdminChange(await tok(alan), { change: 'rule', rule: { admins: 1, members: 0, connection: false } }), fails(409));
  await approve(grace, id);
  await approve(eve, id);
  assert.equal((await status(ada, id)).status, 'done');
  assert.equal((await status(ada, open)).status, 'replaced');
  assert.equal((await log()).entries[0].kind, 'admin_rule');
  await assert.rejects(api().startAdminChange(await tok(ada), { change: 'rule', rule: { admins: 0, members: 3, connection: false } }), fails(400));
});

test('where the rule asks for it, the new admin shows a connection with a current one', async () => {
  const id = await propose(ada, { change: 'add', did: eve.did });
  await assert.rejects(eve.client.acceptAdminChange(inst.url, id), /connected with a current admin/);
  await assert.rejects(api().acceptAdminChange(await tok(eve), id), fails(409));
  await connect(grace, eve);
  const received = (await eve.vta.listRelationships()).find((r) => r.peerDid === grace.did)!.received!;
  const forged = { ...received, issuer: ada.did };
  await assert.rejects(api().acceptAdminChange(await tok(eve), id, forged), fails(409, /could not be checked/));
  const others = (await grace.vta.listRelationships())[0].received!;
  await assert.rejects(api().acceptAdminChange(await tok(eve), id, others), fails(409));
  await eve.client.acceptAdminChange(inst.url, id);
  assert.equal(await isAdmin(eve), true);
  const [entry] = (await log()).entries;
  assert.equal(entry.knownBy?.name, 'Grace');
  const kept = JSON.stringify([(await db().query('SELECT * FROM app.admin_changes')).rows, entry]);
  assert.ok(!kept.includes(received.proof.proofValue), 'the connection itself is not kept');
});

test('an admin can be stopped by the others, step down, decline and leave, but never the last one', async () => {
  await assert.rejects(api().removeMember(await tok(ada), grace.did), fails(409, /stop being one/));
  const out = await propose(ada, { change: 'remove', did: grace.did });
  assert.equal((await status(ada, out)).status, 'done');
  assert.equal(await isAdmin(grace), false);
  await assert.rejects(api().createInvite(await tok(grace)), fails(403));

  const again = await propose(ada, { change: 'add', did: grace.did });
  await api().closeAdminChange(await tok(grace), again, 'decline');
  assert.equal((await status(ada, again)).status, 'declined');
  const third = await propose(ada, { change: 'add', did: grace.did });
  await assert.rejects(api().closeAdminChange(await tok(alan), third, 'withdraw'), fails(403));
  await api().closeAdminChange(await tok(ada), third, 'withdraw');
  assert.equal((await api().orgAdmins(await tok(ada))).changes.length, 0);

  await api().leaveOrganization(await tok(eve)); // an admin, but not the only one
  // The last two both start to step down; only one can.
  const [a, b] = [await api().startAdminChange(await tok(ada), { change: 'step_down' }), await api().startAdminChange(await tok(alan), { change: 'step_down' })];
  const r = await Promise.allSettled([sign(ada, a.ceremonyId), sign(alan, b.ceremonyId)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal((await db().query('SELECT count(*)::int AS n FROM app.members WHERE is_org_admin')).rows[0].n, 1);
});

test('the record is complete, in order, signed, and cannot be changed', async () => {
  const left = (await isAdmin(ada)) ? ada : alan;
  const page = await log(left);
  assert.ok(page.intact);
  assert.deepEqual(page.entries.map((e) => e.seq), page.entries.map((_, i) => page.entries.length - i));
  const kinds = new Set(page.entries.map((e) => e.kind));
  for (const k of ['founded', 'joined', 'removed', 'left', 'admin_added', 'admin_removed', 'admin_stepped_down', 'admin_rule'] as const) assert.ok(kinds.has(k), k);
  assert.ok(!(await log(grace)).entries.some((e) => e.kind === 'removed' || e.kind === 'joined'), 'who came and went is for admins');
  await assert.rejects(db().query("UPDATE app.membership_log SET entry_kind = 'joined' WHERE seq = 1"), /cannot be changed/);
  await assert.rejects(db().query('DELETE FROM app.membership_log'), /cannot be changed/);
  // Someone with the database file in hand gets past that, but not past the digests and signatures.
  await db().query('DROP TRIGGER membership_log_no_update');
  await db().query("UPDATE app.membership_log SET entry_body = replace(entry_body, 'Grace', 'Mallory') WHERE seq = 2");
  assert.equal((await log(left)).intact, false);
});

test('a formal group reissues the credential too, and an older server gets its record at the first start', async () => {
  const other = await startInstance('older.example.com');
  try {
    const [x, y] = [await deviceWithVta('Xi'), await deviceWithVta('Yo')];
    await x.client.useLink(await other.setupLink('Older Co-op'), 'Xi');
    const c = new InstanceClient(other.url);
    const t = await x.client.accessToken(other.url);
    await y.client.useLink((await c.createInvite(t)).joinUrl, 'Yo');
    const { id } = (await c.createCircle(t, { name: 'Core', kind: 'team' })).circle;
    await c.addCircleMember(t, id, y.did);
    await x.client.formalizeGroup(other.url, id);
    await c.setCircleAdmin(t, id, y.did, true);
    const { entries } = await c.membershipLog(t, { circleId: id });
    assert.deepEqual(entries.map((e) => [e.kind, e.subject?.name]), [['admin_added', 'Yo'], ['joined', 'Yo'], ['founded', 'Xi']]);

    // As it was before: a group admin whose credential still says member, and no record.
    const raw = other.env.db;
    await raw.query('DROP TRIGGER membership_log_no_delete');
    await raw.query('DELETE FROM app.membership_log');
    await c.setCircleAdmin(t, id, y.did, false);
    await raw.query('DELETE FROM app.membership_log');
    await raw.query('UPDATE app.circle_members SET is_admin = true WHERE circle_id = $1', [id]);
    const fresh = new MembershipRegistry({ db: raw, trust: other.env.trust, communityKeySecret: () => readSecret(other.env.secretsDir, 'community_key_secret') });
    await fresh.start();
    assert.equal((await fresh.standing((await c.me(await y.client.accessToken(other.url))).identityUuid, id))?.admin, true);
    const before = await fresh.page({ circleId: null });
    assert.deepEqual(before.entries.map((e) => e.kind), ['recorded', 'recorded']);
    await fresh.start();
    assert.equal((await fresh.page({ circleId: null })).entries.length, 2, 'nothing twice');
    assert.ok(await fresh.intact());
  } finally { await other.close(); }
});
