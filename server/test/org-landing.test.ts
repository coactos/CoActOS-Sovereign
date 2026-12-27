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
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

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
  assert.doesNotMatch(html, /Browse public Spaces/, 'no public directory link');
  assert.match(html, /Organization identity/, 'the org DID footer is present');
  assert.doesNotMatch(html, /class="desc"/, 'no description yet');
  assert.match(html, /<svg class="scene"/, 'a landscape stands in for a logo');
  assert.ok(html.indexOf('href="/link"') < html.indexOf('<main>'), 'Log in is in the bar at the top');
  assert.doesNotMatch(html, /class="panel"/, 'nothing about joining when the organization says nothing');
  assert.match(html, /<link rel="icon"/);
});

test('an org admin reads and writes the landing config, and the page reflects it', async () => {
  const cfg = await api().orgLanding(await tok(ada));
  assert.deepEqual(
    { orgName: cfg.orgName, description: cfg.description, hideName: cfg.hideName, hideDescription: cfg.hideDescription, joinText: cfg.joinText, joinButton: cfg.joinButton, showMembers: cfg.showMembers, memberCount: cfg.memberCount, logoUrl: cfg.logoUrl },
    { orgName: 'Acme Co-op', description: '', hideName: false, hideDescription: false, joinText: '', joinButton: 'none', showMembers: true, memberCount: 2, logoUrl: null },
  );

  const updated = await api().setOrgLanding(await tok(ada), {
    description: 'A worker co-op in the valley.',
    joinText: 'Write to membership@acme.example to ask to join.',
    joinButton: 'apply',
  });
  assert.equal(updated.description, 'A worker co-op in the valley.');
  assert.equal(updated.joinButton, 'apply');

  const html = await page('/');
  assert.match(html, /A worker co-op in the valley/);
  assert.match(html, /Write to membership@acme.example to ask to join/);
  assert.match(html, /Apply to join/);
  assert.match(html, /href="\/apply"/);
  const panel = html.slice(html.indexOf('class="panel"'), html.indexOf('</section>', html.indexOf('class="panel"')));
  assert.ok(panel.includes('membership@acme.example') && panel.includes('href="/apply"'), 'the words and the button are together');
});

test('name and description can each be hidden', async () => {
  await api().setOrgLanding(await tok(ada), { hideName: true, hideDescription: true });
  const html = await page('/');
  assert.doesNotMatch(html, /Acme Co-op/, 'name hidden everywhere');
  assert.doesNotMatch(html, /A worker co-op in the valley/, 'description hidden');
  assert.match(html, /Log in/, 'log in stays');

  await api().setOrgLanding(await tok(ada), { hideName: false, hideDescription: false });
});

test('the Join button opens the built-in /join page, and non-admins cannot edit', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'join' });
  const html = await page('/');
  assert.match(html, /Join this organization/);
  assert.match(html, /href="\/join"/);

  await assert.rejects(api().setOrgLanding(await tok(grace), { description: 'nope' }), (e) => status(e) === 403);
});

test('the member count line and the logo (upload, link, remove)', async () => {
  let html = await page('/');
  assert.match(html, /Number of members: <strong>2<\/strong>/);

  await api().setOrgLanding(await tok(ada), { showMembers: false });
  html = await page('/');
  assert.doesNotMatch(html, /Number of members:/);

  // A valid PNG (generated server-side) uploads, is resized, and is served by the instance.
  const Jimp = require('jimp-compact');
  const png = (await new Jimp(24, 24, 0xff8090ff).getBufferAsync('image/png')).toString('base64');
  const cfg = await api().setOrgLogo(await tok(ada), { data: png, mime: 'image/png' });
  assert.equal(cfg.logoUrl, '/org-logo');
  html = await page('/');
  assert.match(html, /<img class="logo-img"/);
  assert.doesNotMatch(html, /class="scene"/);
  const logoRes = await fetch(`${inst.url}/org-logo`);
  assert.equal(logoRes.status, 200);
  assert.ok((logoRes.headers.get('content-type') ?? '').startsWith('image/'));

  // A link replaces the upload; only http(s) links are accepted.
  await api().setOrgLogoUrl(await tok(ada), { url: 'https://example.com/logo.png' });
  html = await page('/');
  assert.match(html, /example\.com\/logo\.png/);
  await assert.rejects(api().setOrgLogoUrl(await tok(ada), { url: 'javascript:alert(1)' }), (e) => status(e) === 400);

  await api().removeOrgLogo(await tok(ada));
  html = await page('/');
  assert.doesNotMatch(html, /<img class="logo-img"/, 'no logo after removal');
  await api().setOrgLanding(await tok(ada), { showMembers: true });
});

test('the /apply page renders a QR and an open-in-app link', async () => {
  await api().setOrgLanding(await tok(ada), { joinButton: 'apply' });
  const html = await page('/apply');
  assert.match(html, /<svg /, 'the QR code is rendered inline');
  assert.match(html, /Open in the CoActOS app/);
  assert.match(html, /coactos:\/\/apply\?/);
});