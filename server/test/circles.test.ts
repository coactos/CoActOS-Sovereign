/** Teams and projects: informal groups, formal groups (VTCs + VMCs), permissions and nesting. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { InstanceClient, LinkedBrowserClient } from '@coactos/client-core';
import { verifyDtgProof } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { resolveDidPeer4 } from '@p2p-trust-stack/core/did/resolve.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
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

before(async () => {
  inst = await startInstance('groups.example.com');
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

test('a member the rules allow can create an informal team; its creator is its admin', async () => {
  const d = await api().createCircle(await tok(grace), { name: 'Garden crew', kind: 'team', teamType: 'functional', description: 'Weekend garden' });
  assert.equal(d.circle.formality, 'informal');
  assert.equal(d.circle.vtcDid, null);
  assert.deepEqual(d.members.map((m) => [m.displayName, m.isAdmin]), [['Grace', true]]);
  assert.equal(d.history[0].kind, 'created');
  assert.ok((await api().circles(await tok(alan))).circles.some((c) => c.name === 'Garden crew'), 'listed for everyone in the organization');
});

test('circle admins manage members; members can leave; a group keeps at least one admin', async () => {
  const { circle } = await api().createCircle(await tok(grace), { name: 'Book club', kind: 'team' });
  await assert.rejects(api().addCircleMember(await tok(alan), circle.id, alan.did), (e) => status(e) === 403, 'non-admin cannot add');
  const d = await api().addCircleMember(await tok(grace), circle.id, alan.did);
  assert.deepEqual(d.members.map((m) => m.displayName).sort(), ['Alan', 'Grace']);
  await assert.rejects(api().addCircleMember(await tok(grace), circle.id, alan.did), (e) => status(e) === 409, 'no duplicates');
  await assert.rejects(api().addCircleMember(await tok(grace), circle.id, 'did:scid:vh:1:stranger'), (e) => status(e) === 404, 'must be an org member');
  await assert.rejects(api().removeCircleMember(await tok(grace), circle.id, grace.did), (e) => status(e) === 409, 'last admin cannot leave');
  await api().removeCircleMember(await tok(alan), circle.id, alan.did); // leaves on their own
  assert.equal((await api().circle(await tok(grace), circle.id)).members.length, 1);
});

test('projects keep status and dates; updates and archiving are recorded', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Website relaunch', kind: 'project', status: 'planning', startDate: '2026-10-01', endDate: '2026-12-15' });
  assert.deepEqual([circle.status, circle.startDate, circle.endDate], ['planning', '2026-10-01', '2026-12-15']);
  await assert.rejects(api().createCircle(await tok(ada), { name: 'Bad', kind: 'project', startDate: '10/01/2026' }), (e) => status(e) === 400);
  const up = await api().updateCircle(await tok(ada), circle.id, { status: 'active' });
  assert.equal(up.circle.status, 'active');
  const ar = await api().archiveCircle(await tok(ada), circle.id);
  assert.equal(ar.circle.archived, true);
  assert.ok(!(await api().circles(await tok(ada))).circles.some((c) => c.id === circle.id), 'hidden by default');
  assert.ok((await api().circles(await tok(ada), { archived: true })).circles.some((c) => c.id === circle.id));
  assert.deepEqual(ar.history.map((h) => h.kind), ['archived', 'updated', 'created']);
});

test('an org admin formalizes a team: a VTC is founded and every member gets a verifiable VMC', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Stewardship council', kind: 'team' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did, true);
  await api().addCircleMember(await tok(ada), circle.id, alan.did);

  const d = await ada.client.formalizeGroup(inst.url, circle.id);
  assert.equal(d.circle.formality, 'formal');
  assert.ok(d.circle.vtcDid?.startsWith('did:peer:4'));
  assert.equal(d.history[0].kind, 'formalized');

  // The VTC exists in the trust DB, affiliated with the org VTN.
  const { ds } = inst.env.trust;
  const vtc = await identitiesRepo.findByRealDid(ds, d.circle.vtcDid!);
  assert.equal(vtc?.role, 'vtc');
  const gov = await ds.get<{ parent_community_uuid: string }>('SELECT parent_community_uuid FROM governance WHERE community_identity_uuid = ?', vtc!.uuid);
  const vtnUuid = (await inst.env.db.query('SELECT vtn_identity_uuid FROM app.instance')).rows[0].vtn_identity_uuid;
  assert.equal(gov?.parent_community_uuid, vtnUuid);

  for (const [dev, role] of [[ada, 'founding_admin'], [grace, 'admin'], [alan, 'member']] as const) {
    const vmc = (await api().myCredentials(await tok(dev))).credentials.find((c) => c.vc.credentialSubject.memberOf === d.circle.vtcDid);
    assert.ok(vmc, `${role} has a group VMC`);
    assert.equal(vmc.vc.credentialSubject.membershipRole, role);
    assert.ok(verifyDtgProof(vmc.vc as never, extractEd25519PublicKey(resolveDidPeer4(vmc.vc.issuer))));
  }
});

test('in a formal group, joining issues a VMC and leaving revokes it', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Finance', kind: 'team' });
  const f = await ada.client.formalizeGroup(inst.url, circle.id);
  await api().addCircleMember(await tok(ada), circle.id, grace.did);
  const find = async () => (await api().myCredentials(await tok(grace))).credentials.find((c) => c.vc.credentialSubject.memberOf === f.circle.vtcDid);
  assert.equal((await find())?.revoked, false);
  await api().removeCircleMember(await tok(grace), circle.id, grace.did);
  assert.equal((await find())?.revoked, true);
});

test('formalizing requires an org admin, a real CoActOS signature, the phone, and a formal parent', async () => {
  const mine = await api().createCircle(await tok(grace), { name: 'Grace’s team', kind: 'team' });
  await assert.rejects(grace.client.formalizeGroup(inst.url, mine.circle.id), (e) => status(e) === 403, 'not an org admin');

  const { circle } = await api().createCircle(await tok(ada), { name: 'Signed', kind: 'team' });
  const ch = await api().challenge(ada.did);
  const forged = Buffer.from(ed25519.sign(new Uint8Array(8), ed25519.utils.randomSecretKey())).toString('base64');
  await assert.rejects(api().formalizeCircle(await tok(ada), circle.id, { nonce: ch.nonce, signature: forged }), (e) => status(e) === 401);

  // A linked browser cannot formalize.
  const secret = ed25519.utils.randomSecretKey();
  let link: { deviceId: string; did: string } | null = null;
  const browser = new LinkedBrowserClient(inst.url, { publicKey: ed25519.getPublicKey(secret), sign: async (x) => ed25519.sign(x, secret) },
    { get: async () => link, set: async (v) => { link = v; }, clear: async () => { link = null; } });
  // A browser presents its chat (key-agreement) key: the VTA's delegation names it.
  const chatKey = x25519.getPublicKey(x25519.utils.randomSecretKey());
  const s = await browser.startLink('Laptop', chatKey);
  await ada.client.approveLink(inst.url, s.sessionId);
  await browser.waitForApproval(s.sessionId, { intervalMs: 10 });
  const ch2 = await api().challenge(ada.did);
  await assert.rejects(api().formalizeCircle(await browser.accessToken(), circle.id, { nonce: ch2.nonce, signature: forged }), (e) => status(e) === 403);

  // Nesting: a formal group cannot sit under an informal one.
  const parent = await api().createCircle(await tok(ada), { name: 'Informal parent', kind: 'team' });
  const child = await api().createCircle(await tok(ada), { name: 'Child', kind: 'team', parentId: parent.circle.id });
  await assert.rejects(ada.client.formalizeGroup(inst.url, child.circle.id), (e) => status(e) === 409);
  await ada.client.formalizeGroup(inst.url, parent.circle.id);
  assert.equal((await ada.client.formalizeGroup(inst.url, child.circle.id)).circle.formality, 'formal');
  await assert.rejects(ada.client.formalizeGroup(inst.url, child.circle.id), (e) => status(e) === 409, 'already formal');
});
