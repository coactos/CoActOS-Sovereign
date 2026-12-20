/** Open joining (the /join page) and membership applications (the /apply page). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { InstanceClient, parseCoactosLink } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Insert a ticket exactly as the /join or /apply page would. */
async function ticket(mode: 'join' | 'apply', token: string) {
  await inst.env.db.query('INSERT INTO app.join_tickets (id, mode, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [`t-${mode}-${token}`, mode, sha(token), new Date(Date.now() + 3600_000)]);
}

before(async () => {
  inst = await startInstance('join.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Open Co-op'), 'Ada');
});
after(async () => { await inst.close(); });

test('open join: a /join ticket admits the member and every Space that admits all org members', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'join' });
  const { circle } = await api().createCircle(await tok(ada), { name: 'Community', kind: 'team' });
  await inst.env.db.query('UPDATE app.circles SET auto_admit_members = true WHERE id = $1', [circle.id]);

  await ticket('join', 'opentok');
  const zoe = await deviceWithVta('Zoe');
  await zoe.client.join(inst.url, 'opentok', 'Zoe');

  const members = await api().members(await tok(ada));
  assert.ok(members.members.some((m) => m.displayName === 'Zoe'), 'Zoe is a member');
  const detail = await api().circle(await tok(ada), circle.id);
  assert.ok(detail.members.some((m) => m.displayName === 'Zoe'), 'auto-admitted to the open Space');
});

test('apply: an application is reviewed, a meeting can be requested, and accepting admits the applicant', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'apply' });
  const { circle } = await api().createCircle(await tok(ada), { name: 'Core', kind: 'team' });
  await inst.env.db.query('UPDATE app.circles SET auto_admit_members = true WHERE id = $1', [circle.id]);

  await ticket('apply', 'applytok');
  const mia = await deviceWithVta('Mia');
  const applied = await mia.client.applyToJoin(inst.url, 'applytok', 'Mia');
  assert.equal(applied.applied, true);

  const { requests } = await api().orgJoinRequests(await tok(ada));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requesterName, 'Mia');

  await api().requestJoinMeeting(await tok(ada), requests[0].id);
  const afterMeeting = await api().orgJoinRequests(await tok(ada));
  assert.equal(afterMeeting.requests[0].meetingRequested, true);

  await api().acceptJoinRequest(await tok(ada), requests[0].id);
  const members = await api().members(await tok(ada));
  assert.ok(members.members.some((m) => m.displayName === 'Mia'), 'accepted applicant is a member');
  const detail = await api().circle(await tok(ada), circle.id);
  assert.ok(detail.members.some((m) => m.displayName === 'Mia'), 'accepted applicant joins open Spaces');
});

test('apply: an application can be declined', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'apply' });
  await ticket('apply', 'declinetok');
  const leo = await deviceWithVta('Leo');
  await leo.client.applyToJoin(inst.url, 'declinetok', 'Leo');

  const { requests } = await api().orgJoinRequests(await tok(ada));
  assert.equal(requests.length, 1);
  await api().declineJoinRequest(await tok(ada), requests[0].id);

  const members = await api().members(await tok(ada));
  assert.ok(!members.members.some((m) => m.displayName === 'Leo'), 'declined applicant is not a member');
});

test('the /join page link round-trips end to end: page → parse → join', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'join' });
  const html = await (await fetch(`${inst.url}/join`)).text();
  const m = /coactos:\/\/join\?[^"<>\s]+/.exec(html);
  assert.ok(m, 'the /join page carries a coactos://join link');
  const link = m[0].replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  const { instance, token } = parseCoactosLink(link);
  assert.equal(instance, inst.url);
  assert.equal((await api().joinInfo(token)).mode, 'join', 'the ticket is recognized before committing');
  const mae = await deviceWithVta('Mae');
  await mae.client.join(instance, token, 'Mae');
  const members = await api().members(await tok(ada));
  assert.ok(members.members.some((x) => x.displayName === 'Mae'), 'joined via the page link');
});