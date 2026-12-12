/**
 * The organization landing page: the public face of a deployed instance. It is
 * server-rendered (works for anyone) and admin-editable — name + description (each
 * hide-able), join instructions with an optional Apply/Join button, and a "Log in"
 * link into the QR sign-in page.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // member, not admin

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

const page = async (path: string): Promise<string> => {
  const r = await fetch(`${inst.url}${path}`, { headers: { accept: 'text/html' } });
  assert.equal(r.status, 200, path);
  return r.text();
};

before(async () => {
  inst = await startInstance('landing.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  grace = await deviceWithVta('Grace');
  await grace.client.useLink((await api().createInvite(await tok(ada), { maxUses: 5 })).joinUrl, 'Grace');
});
after(async () => { await inst.close(); });

test('by default the landing shows the name, hides nothing, and links to log in', async () => {
  const html = await page('/');
  assert.match(html, /Acme Co-op/);
  assert.match(html, /Log in/);
  assert.match(html, /href="\/link"/);
  assert.match(html, /Browse public Spaces/);
  assert.doesNotMatch(html, /class="desc"/, 'no description yet');
});

test('an org admin reads and writes the landing config, and the page reflects it', async () => {
  const cfg = await api().orgLanding(await tok(ada));
  assert.deepEqual(
    { orgName: cfg.orgName, description: cfg.description, hideName: cfg.hideName, hideDescription: cfg.hideDescription, joinText: cfg.joinText, joinButton: cfg.joinButton, joinUrl: cfg.joinUrl },
    { orgName: 'Acme Co-op', description: '', hideName: false, hideDescription: false, joinText: '', joinButton: 'none', joinUrl: '' },
  );

  const updated = await api().setOrgLanding(await tok(ada), {
    description: 'A worker co-op in the valley.',
    joinText: 'Write to membership@acme.example to ask to join.',
    joinButton: 'apply',
    joinUrl: 'https://apply.example.com',
  });
  assert.equal(updated.description, 'A worker co-op in the valley.');
  assert.equal(updated.joinButton, 'apply');

  const html = await page('/');
  assert.match(html, /A worker co-op in the valley/);
  assert.match(html, /Write to membership@acme.example to ask to join/);
  assert.match(html, /Apply to join/);
  assert.match(html, /href="https:\/\/apply.example.com"/);
});

test('name and description can each be hidden', async () => {
  await api().setOrgLanding(await tok(ada), { hideName: true, hideDescription: true });
  const html = await page('/');
  assert.doesNotMatch(html, /Acme Co-op/, 'name hidden everywhere');
  assert.doesNotMatch(html, /A worker co-op in the valley/, 'description hidden');
  assert.match(html, /Log in/, 'log in stays');

  await api().setOrgLanding(await tok(ada), { hideName: false, hideDescription: false });
});

test('an unsafe join URL is not linked, and non-admins cannot edit', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'join', joinUrl: 'javascript:alert(1)' });
  const html = await page('/');
  assert.match(html, /Join this organization/);
  assert.doesNotMatch(html, /href="javascript:/);

  await assert.rejects(api().setOrgLanding(await tok(grace), { description: 'nope' }), (e) => status(e) === 403);
});