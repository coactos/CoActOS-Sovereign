/** Everything someone needs before they belong here opens for anyone, with no sign-in. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, parseCoactosLink } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
let ada: Awaited<ReturnType<typeof deviceWithVta>>;
let invite: string;
let space: { id: string; did: string };

/** A visitor's request: no token, no cookie, and a redirect counts as not opening. */
async function visit(path: string, init: RequestInit = {}): Promise<string> {
  const r = await fetch(`${inst.url}${path}`, { redirect: 'manual', ...init });
  assert.equal(r.status, 200, `${init.method ?? 'GET'} ${path}`);
  return r.text();
}
const post = (path: string, body: unknown) => visit(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

before(async () => {
  inst = await startInstance('public.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const api = new InstanceClient(inst.url);
  const token = () => ada.client.accessToken(inst.url);
  invite = (await api.createInvite(await token(), { maxUses: 5 })).token;
  const { circle } = await api.createCircle(await token(), { name: 'Garden', kind: 'team' });
  const { circle: formal } = await ada.client.formalizeGroup(inst.url, circle.id);
  await ada.client.listSpace(inst.url, circle.id, { title: 'Garden', purpose: 'Grows food.' });
  space = { id: circle.id, did: String(formal.vtcDid) };
});
after(async () => { await inst.close(); });

const joinButton = async (v: 'join' | 'apply') => new InstanceClient(inst.url).setOrgLanding(await ada.client.accessToken(inst.url), { joinButton: v });
const ticketOn = (html: string) => parseCoactosLink(html.match(/coactos:\/\/(?:join|apply)\?[^"<\s]+/)![0].replaceAll('&amp;', '&'));

test('the landing page opens and leads to log in, join and apply', async () => {
  await joinButton('join');
  const landing = await visit('/');
  assert.match(landing, /Acme Co-op/);
  assert.match(landing, /href="\/link"/);
  assert.match(landing, /href="\/join"/);
  await visit('/landing.js');
  await joinButton('apply');
  assert.match(await visit('/'), /href="\/apply"/);
});

test('the Join and Apply pages open, and their links work for someone who is not a member', async () => {
  const api = new InstanceClient(inst.url);
  for (const mode of ['join', 'apply'] as const) {
    await joinButton(mode);
    const link = ticketOn(await visit(`/${mode}`));
    assert.equal(link.kind, mode);
    assert.equal((await api.joinInfo(link.token)).orgName, 'Acme Co-op');
  }
  assert.equal((await api.inviteInfo(invite)).orgName, 'Acme Co-op');
});

test('a listed Space’s page and the directory open', async () => {
  assert.match(await visit(`/s/${space.id}`), /Grows food/);
  assert.match(await visit('/api/v1/directory'), /Garden/);
  assert.match(await visit(`/api/v1/space?did=${encodeURIComponent(space.did)}`), /Grows food/);
});

test('what the app, a browser and monitoring ask before sign-in is answered', async () => {
  assert.equal(JSON.parse(await visit('/.well-known/coactos')).orgName, 'Acme Co-op');
  await visit('/healthz');
  const { sessionId } = JSON.parse(await post('/api/v1/link/sessions', { publicKey: Buffer.alloc(32, 1).toString('base64'), label: 'A browser' }));
  await visit(`/api/v1/link/sessions/${sessionId}`);
  await post('/api/v1/auth/challenge', { did: 'did:scid:vh:1:anyone' });
  await post('/api/v1/restore/challenge', {});
});
