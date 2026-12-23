/** Phase 12 hardening: headers, rate limits, the audit log, ceremony access, AI provider addresses. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let bo: Dev;
let cy: Dev;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number) => assert.rejects(p, (e) => status(e) === code);

before(async () => {
  inst = await startInstance('secure.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  bo = await deviceWithVta('Bo');
  cy = await deviceWithVta('Cy');
  await bo.client.useLink(joinUrl, 'Bo');
  await cy.client.useLink(joinUrl, 'Cy');
  await letMembersCreateGroups(inst, await tok(ada));
});
after(async () => { await inst.close(); });

test('pages get a strict Content-Security-Policy; every response the baseline headers', async () => {
  const page = await fetch(`${inst.url}/`, { headers: { accept: 'text/html' } });
  const csp = page.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('strict-transport-security'), null, 'no HSTS on plain http');
  const json = await fetch(`${inst.url}/.well-known/coactos`);
  assert.equal(json.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(json.headers.get('content-security-policy'), null, 'JSON needs no CSP');
  assert.match(json.headers.get('permissions-policy') ?? '', /microphone=\(\)/);
});

test('the setup page’s inline script is allowed by exactly its hash', async () => {
  const fresh = await startInstance('fresh.example.com');
  try {
    const res = await fetch(`${fresh.url}/setup`);
    const html = await res.text();
    const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
    const { createHash } = await import('node:crypto');
    assert.ok((res.headers.get('content-security-policy') ?? '').includes(`'sha256-${createHash('sha256').update(script).digest('base64')}'`));
    // Guessing the setup code is limited per address.
    const codes = [];
    for (let i = 0; i < 12; i++) {
      codes.push((await fetch(`${fresh.url}/setup/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupCode: 'WRONG', orgName: 'X' }) })).status);
    }
    assert.ok(codes.slice(0, 10).every((c) => c !== 429));
    assert.equal(codes.at(-1), 429);
  } finally {
    await fresh.close();
  }
});

test('per-address and per-member limits', async () => {
  const limited = await startInstance('limited.example.com', { requestsPerMinute: 8, writesPerMinute: 3 });
  try {
    const a = await deviceWithVta('Ann');
    await a.client.useLink(await limited.setupLink('Tiny Co-op'), 'Ann');
    const c = new InstanceClient(limited.url);
    const t = await a.client.accessToken(limited.url);
    // Writes: a few changes, then a pause is asked for.
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await c.createCircle(t, { name: `G${i}`, kind: 'team' }).then(() => 200, (e) => status(e)));
    assert.ok(results.includes(429), `writes limited: ${results}`);
    // Everything from one address, reads included.
    let got429 = false;
    for (let i = 0; i < 12 && !got429; i++) got429 = (await fetch(`${limited.url}/api/v1/me`, { headers: { authorization: `Bearer ${t}` } })).status === 429;
    assert.ok(got429);
  } finally {
    await limited.close();
  }
});

test('a ceremony is visible to its signers, whoever started it and admins, not everyone', async () => {
  const circle = (await api().createCircle(await tok(bo), { name: 'Garden', kind: 'team' })).circle.id;
  const { role } = await api().createRole(await tok(bo), { circleId: circle, name: 'Waterer' });
  await api().addCircleMember(await tok(bo), circle, ada.did);
  const { offer } = await api().offerRole(await tok(bo), role.id, ada.did);
  assert.equal((await api().ceremony(await tok(bo), offer.ceremonyId)).artifactType, 'role-assignment');
  assert.ok(await api().ceremony(await tok(ada), offer.ceremonyId));
  await rejectsWith(api().ceremony(await tok(cy), offer.ceremonyId), 404);
});

test('the audit log records changes and sign-in attempts, never bodies, for admins only', async () => {
  await api().updateProfile(await tok(cy), { displayName: 'Cy Private Name Change' });
  await rejectsWith(api().setRule(await tok(cy), null, 'org.invite', { actor_is_verified_member: true }), 403);
  // A failed sign-in (a made-up signature) is a security event even without a member.
  const failed = await fetch(`${inst.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ did: cy.did, nonce: 'x', signature: 'y' }) });
  assert.ok(failed.status >= 400);
  // Chat messages are not logged.
  const { id: conv } = await api().startConversation(await tok(cy), { kind: 'direct', did: bo.did });

  await rejectsWith(api().auditLog(await tok(cy)), 403);
  const { entries } = await api().auditLog(await tok(ada));
  const line = (e: (typeof entries)[number]) => `${e.who?.displayName ?? '—'} ${e.method} ${e.route} ${e.status}`;
  const lines = entries.map(line);
  assert.ok(lines.includes('Cy Private Name Change PATCH /api/v1/me 200'), lines.join('\n'));
  assert.ok(lines.includes('Cy Private Name Change PUT /api/v1/governance/rules/:action 403'));
  assert.ok(lines.some((l) => l.startsWith('— POST /api/v1/auth/login 4')));
  assert.equal(entries.find((e) => e.route === '/api/v1/auth/login' && e.status >= 400)!.params.claimedDid, cy.did, 'a failed attempt records who it claimed to be');
  assert.ok(lines.some((l) => /^Cy Private Name Change POST \/api\/v1\/auth\/login 200$/.test(l)), 'a successful sign-in is attributed');
  assert.ok(lines.includes('Cy Private Name Change POST /api/v1/chat/conversations 200'));
  assert.equal(entries.find((e) => e.route === '/api/v1/governance/rules/:action')!.params.action, 'org.invite');
  assert.ok(!JSON.stringify(entries).includes('actor_is_verified_member'), 'no request bodies');
  await (await cy.client.chatEngine(inst.url, (await import('@coactos/client-core')).memoryChatStore())).send(conv, { t: 'text', body: 'hello' });
  assert.ok(!(await api().auditLog(await tok(ada))).entries.some((e) => e.route.endsWith('/messages')));
  // Filters and paging.
  assert.ok((await api().auditLog(await tok(ada), { failures: true })).entries.every((e) => e.status >= 400));
  assert.ok((await api().auditLog(await tok(ada), { did: bo.did })).entries.every((e) => e.who?.did === bo.did));
  const oldest = entries.at(-1)!.id;
  assert.ok((await api().auditLog(await tok(ada), { before: oldest })).entries.every((e) => e.id < oldest));
});

test('an AI provider cannot point at link-local addresses (cloud metadata)', async () => {
  const { providers } = await api().addAiProvider(await tok(ada), { kind: 'openai-compatible', model: 'x', baseUrl: 'http://169.254.169.254/v1' });
  const t = await api().testAiProvider(await tok(ada), providers[0].id);
  assert.equal(t.ok, false);
  assert.match(t.error!, /not allowed/);
});
