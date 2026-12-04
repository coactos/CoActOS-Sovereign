/**
 * P10 — the directory (opt-in, Space-signed listings) and the requester side of join
 * petitions. Two things to keep in view while reading: the listing is signed by the
 * **Space** (so a reader can check it), and a petition is decided by the Space's own
 * governance and then admits through the ordinary credentialled path.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { primitives } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin: founds the Spaces and is their admin
let grace: Dev; // in the Spaces
let mara: Dev; // in the Spaces (so two members can endorse)
let bob: Dev; // on this instance, in none of these Spaces: the petitioner

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

/** The CoActOS join rule, as this node's catalog defines it. */
const JOIN_RULE = 'task:coactos:rule:join-request-endorsed:0.1';

before(async () => {
  inst = await startInstance('directory.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  mara = await deviceWithVta('Mara');
  bob = await deviceWithVta('Bob');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  await mara.client.useLink(inv.joinUrl, 'Mara');
  await bob.client.useLink(inv.joinUrl, 'Bob');
});
after(async () => { await inst.close(); });

/** A formal Space (a VTC inside the org VTN), with Ada as admin and Grace + Mara in it. */
async function formalSpace(name: string): Promise<{ id: string; vtcDid: string }> {
  const { circle } = await api().createCircle(await tok(ada), { name, kind: 'team' });
  for (const who of [grace, mara]) await api().addCircleMember(await tok(ada), circle.id, who.did);
  const detail = await ada.client.formalizeGroup(inst.url, circle.id);
  return { id: circle.id, vtcDid: String(detail.circle.vtcDid) };
}

/** Fetch a page as a browser would (the landing page is HTML, not JSON). */
async function page(path: string): Promise<{ status: number; html: string }> {
  const res = await fetch(`${inst.url}${path}`, { headers: { accept: 'text/html' } });
  return { status: res.status, html: await res.text() };
}

test('a Space opts in: the directory lists it, and the Space itself signed the listing', async () => {
  const space = await formalSpace('Stewardship council');
  assert.deepEqual((await api().directory()).spaces, [], 'nothing is listed until a Space opts in');

  const listing = await ada.client.listSpace(inst.url, space.id, { title: 'Stewardship council', purpose: 'Tends the commons.' });
  assert.deepEqual([listing.did, listing.title, listing.purpose, listing.memberCount], [space.vtcDid, 'Stewardship council', 'Tends the commons.', 3]);

  // The signature covers the descriptor the Space wrote, and only the Space's key makes it.
  const descriptor = JSON.stringify(listing.listing);
  const signature = new Uint8Array(Buffer.from(listing.signature, 'base64'));
  const key = new Uint8Array(Buffer.from(listing.signerKey, 'base64'));
  const utf8 = (s: string) => new TextEncoder().encode(s);
  assert.ok(primitives.verifyEd25519(signature, utf8(descriptor), key), 'verifies against the key the listing carries');
  assert.ok(!primitives.verifyEd25519(signature, utf8(descriptor.replace('Tends the commons.', 'Tends nothing')), key), 'one changed word breaks it');
  assert.equal(signature.length, 64);

  const dir = await api().directory();
  assert.deepEqual(dir.spaces.map((s) => [s.did, s.title]), [[space.vtcDid, 'Stewardship council']]);
  assert.equal((await api().spaceListing(space.vtcDid)).title, 'Stewardship council');
});

test('only a Space admin can list it, and only a formal Space can be listed', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Quiet team', kind: 'team' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);
  await assert.rejects(grace.client.listSpace(inst.url, circle.id), (e) => status(e) === 403, 'not an admin');

  // Grace's own (informal) team: she is its admin, but a listing is signed BY the Space.
  const mine = await api().createCircle(await tok(grace), { name: 'Garden crew', kind: 'team' });
  await assert.rejects(grace.client.listSpace(inst.url, mine.circle.id), (e) => status(e) === 409, 'informal: nothing to sign with');
  assert.deepEqual((await api().directory()).spaces.map((s) => s.title), ['Stewardship council']);
});

test('with no join rule bound, a Space is invitation only and refuses petitions', async () => {
  const space = await formalSpace('Closed collective');
  const listing = await ada.client.listSpace(inst.url, space.id);
  assert.deepEqual(listing.join, { mode: 'invitation', minApprovals: null, rule: null });
  assert.match((await page(`/s/${space.id}`)).html, /Invitation only/);
  await assert.rejects(bob.client.petitionToJoin(inst.url, space.id, 'I would like to help.'), (e) => status(e) === 409);
});

test('a Space that binds the join rule takes petitions: endorsements to the bar admit', async () => {
  const space = await formalSpace('Open collective');
  // The Space's governance: it takes petitions, and two members must endorse one.
  await api().setPolicyBinding(await tok(ada), { did: space.vtcDid, ruleType: JOIN_RULE, params: { min_approvals: 2 } });
  const listing = await ada.client.listSpace(inst.url, space.id, { purpose: 'Open to newcomers.' });
  assert.deepEqual(listing.join, { mode: 'petition', minApprovals: 2, rule: 'task:coactos:rule:join-request-endorsed:0.1' });
  assert.match((await page(`/s/${space.id}`)).html, /Open to petitions/);

  // Bob is on this instance but not in the Space. He asks, signing the act.
  const petition = await bob.client.petitionToJoin(inst.url, space.id, 'I would like to help.');
  assert.deepEqual([petition.status, petition.threshold, petition.requesterName], ['pending', 2, 'Bob']);
  assert.deepEqual(petition.endorsements, []);
  await assert.rejects(bob.client.petitionToJoin(inst.url, space.id), (e) => status(e) === 409, 'one open petition at a time');
  const asPetitioner = await api().spacePetitions(await tok(bob), space.id);
  assert.deepEqual([asPetitioner.youAreAMember, asPetitioner.youAreAnAdmin], [false, false], 'a petitioner is not a member');

  // Members see it; a petitioner cannot endorse their own; an unknown petition is a 404.
  const asMember = await api().spacePetitions(await tok(grace), space.id);
  assert.deepEqual([asMember.youAreAMember, asMember.youAreAnAdmin, asMember.petitions.map((p) => p.id)], [true, false, [petition.id]]);
  await assert.rejects(bob.client.endorsePetition(inst.url, petition.id), (e) => status(e) === 403);
  await assert.rejects(mara.client.endorsePetition(inst.url, 'no-such-petition'), (e) => status(e) === 404);

  const first = await grace.client.endorsePetition(inst.url, petition.id);
  assert.deepEqual([first.endorsements, first.admitted], [[grace.did], false], 'one of two is not the bar');
  const second = await mara.client.endorsePetition(inst.url, petition.id);
  assert.deepEqual([second.endorsements.length, second.admitted, second.status], [2, true, 'accepted']);

  // Bob is now in the Space, exactly as if an admin had added him.
  const detail = await api().circle(await tok(ada), space.id);
  assert.ok(detail.members.some((m) => m.did === bob.did), 'admitted by the Space, through its credentials');
  assert.equal((await api().spacePetitions(await tok(bob), space.id)).youAreAMember, true);
  await assert.rejects(bob.client.petitionToJoin(inst.url, space.id), (e) => status(e) === 409, 'already in');

  // Endorsing a closed petition changes nothing.
  await assert.rejects(grace.client.endorsePetition(inst.url, petition.id), (e) => status(e) === 409);
});

test('a petition can be declined or withdrawn; a listing can be withdrawn', async () => {
  const space = await formalSpace('Friendly collective');
  await api().setPolicyBinding(await tok(ada), { did: space.vtcDid, ruleType: JOIN_RULE, params: { min_approvals: 3 } });
  const listed = await ada.client.listSpace(inst.url, space.id, { title: 'Friendly collective', purpose: 'Come help.' });

  const declined = await grace.client.declinePetition(inst.url, (await bob.client.petitionToJoin(inst.url, space.id)).id);
  assert.deepEqual([declined.status, declined.endorsements], ['declined', []]);

  const withdrawn = await bob.client.petitionToJoin(inst.url, space.id, 'Second thoughts.');
  assert.equal((await bob.client.withdrawPetition(inst.url, withdrawn.id)).status, 'withdrawn');
  await assert.rejects(grace.client.withdrawPetition(inst.url, withdrawn.id), (e) => status(e) === 403, 'not theirs to withdraw');
  assert.equal((await api().spacePetitions(await tok(grace), space.id)).petitions.length, 0, 'closed petitions are not waiting');

  // The landing page is server-rendered: a link works for anyone, and it says how to join.
  const html = await page(`/s/${space.id}`);
  assert.equal(html.status, 200);
  assert.match(html.html, /Friendly collective/);
  assert.match(html.html, /Come help\./);
  assert.match(html.html, /Ask to join/);
  assert.match(html.html, /3<\/strong> members of this Space must endorse/);
  const missing = await page('/s/does-not-exist');
  assert.equal(missing.status, 404);
  assert.match(missing.html, /No Space is listed/);

  // Withdrawing the listing takes it out of the directory and off the web.
  assert.deepEqual(await ada.client.unlistSpace(inst.url, space.id), { listed: false, did: listed.did });
  assert.ok(!(await api().directory()).spaces.some((s) => s.did === space.vtcDid));
  assert.equal((await page(`/s/${space.id}`)).status, 404);
  await assert.rejects(ada.client.unlistSpace(inst.url, space.id), (e) => status(e) === 404, 'already withdrawn');
});


test('the public directory page lists every listed Space', async () => {
  const res = await page('/directory');
  assert.equal(res.status, 200);
  assert.match(res.html, /Spaces/);
  assert.match(res.html, /Stewardship council/);
  assert.match(res.html, /No purpose given yet|Tends the commons/);
});
