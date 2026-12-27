import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';
import { domainFor, nextPort, projectFor, slugify, validateSlug } from '../src/alloc.ts';

/** Collects sent email, and finds the verify token in the latest message to someone. */
function outbox() {
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  return {
    sent,
    mailer: async (to: string, subject: string, html: string) => { sent.push({ to, subject, html }); },
    token: (to: string) => /verify\?token=([\w-]+)/.exec(sent.filter((m) => m.to === to).at(-1)!.html)![1],
  };
}

test('allocation helpers', () => {
  assert.equal(slugify('Acme Co-op!'), 'acme-co-op');
  assert.equal(slugify('  Trust ## Stackers  '), 'trust-stackers');
  assert.equal(validateSlug('acme'), null);
  assert.ok(validateSlug('www'));
  assert.ok(validateSlug('A'));
  assert.equal(nextPort(new Set([3001, 3002])), 3003);
  assert.equal(projectFor('acme'), 'coactos-acme');
  assert.equal(domainFor('acme'), 'acme.coactos.com');
});

test('edge sync runs after lifecycle mutations', async () => {
  const db = openDb(':memory:');
  const synced: string[][] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    provisioner: async (t) => ({ domain: t.domain }),
    edgeSync: async (tenants) => { synced.push(tenants.map((t) => t.domain).sort()); },
  });
  const auth = { authorization: 'Bearer secret-token' };

  const a = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Alpha', email: 'a@a.dev' } })).json() as { domain: string };
  assert.deepEqual(synced, [['alpha.coactos.com']]);

  const b = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Beta', email: 'b@b.dev' } })).json() as { domain: string };
  assert.deepEqual(synced.at(-1), ['alpha.coactos.com', 'beta.coactos.com']);

  await app.inject({ method: 'POST', url: `/api/v1/tenants/${a.domain}/suspend`, headers: auth });
  assert.deepEqual(synced.at(-1), ['beta.coactos.com']);

  await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${b.domain}`, headers: auth });
  assert.deepEqual(synced.at(-1), []);

  await app.close();
  db.close();
});

test('provisioning returns a claim URL and /claim opens a fresh session', async () => {
  const db = openDb(':memory:');
  const opened: string[] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    publicUrl: 'https://control.coactos.com',
    provisioner: async (t) => ({ domain: t.domain }),
    setupOpener: async (project, orgName, port) => {
      opened.push(`${project}:${orgName}:${port}`);
      return { token: 'tok', enrollUrl: 'coactos://setup?instance=echo.coactos.com&token=tok', expiresAt: new Date().toISOString(), qrSvg: '<svg></svg>' };
    },
  });
  const auth = { authorization: 'Bearer secret-token' };
  const created = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Echo', email: 'e@e.dev' } })).json() as { domain: string; claimUrl: string; status: string };
  assert.equal(created.status, 'pending_claim');
  assert.match(created.claimUrl, /^https:\/\/control\.coactos\.com\/claim\?domain=echo\.coactos\.com&key=[0-9a-f]{32}$/);
  const key = new URL(created.claimUrl).searchParams.get('key');
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/claim', payload: { domain: 'echo.coactos.com' } })).statusCode, 404);
  assert.deepEqual(opened, []);

  const claim = (await app.inject({ method: 'POST', url: '/api/v1/claim', payload: { domain: 'echo.coactos.com', key } })).json() as { enrollUrl: string; qrSvg: string };
  assert.equal(claim.enrollUrl, 'coactos://setup?instance=echo.coactos.com&token=tok');
  assert.equal(claim.qrSvg, '<svg></svg>');
  assert.deepEqual(opened, ['coactos-echo:Echo:3001']);
  await app.close();
  db.close();
});

test('deleting a tenant tears it down', async () => {
  const db = openDb(':memory:');
  const destroyed: string[] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    provisioner: async (t) => ({ domain: t.domain }),
    destroyer: async (t) => { destroyed.push(t.domain); },
  });
  const auth = { authorization: 'Bearer secret-token' };
  const t = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Echo', email: 'e@e.dev' } })).json() as { domain: string };
  const del = await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${t.domain}`, headers: auth });
  assert.equal(del.statusCode, 200);
  assert.deepEqual(destroyed, [t.domain]);
  await app.close();
  db.close();
});

test('provisioning creates DNS and deleting removes it', async () => {
  const db = openDb(':memory:');
  const dnsCalls: string[] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    provisioner: async (t) => ({ domain: t.domain }),
    dns: {
      async create(domain) { dnsCalls.push(`create:${domain}`); },
      async remove(domain) { dnsCalls.push(`remove:${domain}`); },
    },
  });
  const auth = { authorization: 'Bearer secret-token' };
  const t = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Echo', email: 'e@e.dev' } })).json() as { domain: string };
  assert.deepEqual(dnsCalls, [`create:${t.domain}`]);
  await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${t.domain}`, headers: auth });
  assert.deepEqual(dnsCalls, [`create:${t.domain}`, `remove:${t.domain}`]);
  await app.close();
  db.close();
});

test('deleting a tenant frees its signup slug', async () => {
  const db = openDb(':memory:');
  const mail = outbox();
  const app = buildApp(db, { adminToken: 'admin-token', publicUrl: 'https://control.coactos.com', provisioner: async (t) => ({ domain: t.domain }), mailer: mail.mailer });
  const adminAuth = { authorization: 'Bearer admin-token' };
  const s = (await app.inject({ method: 'POST', url: '/api/v1/signups', payload: { orgName: 'Delta', email: 'd@delta.dev' } })).json() as { id: string };
  const token = mail.token('d@delta.dev');
  await app.inject({ method: 'GET', url: `/api/v1/signups/verify?token=${token}` });
  const approved = (await app.inject({ method: 'POST', url: `/api/v1/signups/${s.id}/approve`, headers: adminAuth })).json() as { domain: string };
  await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${approved.domain}`, headers: adminAuth });
  const again = await app.inject({ method: 'POST', url: '/api/v1/signups', payload: { orgName: 'Delta', email: 'd@delta.dev' } });
  assert.equal(again.statusCode, 200);
  await app.close();
  db.close();
});

test('an admin can sign in and use the dashboard via a cookie', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db, { adminToken: 'secret-token', provisioner: async (t) => ({ domain: t.domain }) });
  const login = await app.inject({ method: 'POST', url: '/admin/login', payload: { token: 'secret-token' } });
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['set-cookie'] as string;
  assert.ok(cookie && cookie.includes('control_session='));
  const admin = await app.inject({ method: 'GET', url: '/admin', headers: { cookie } });
  assert.equal(admin.statusCode, 200);
  assert.match(admin.body as string, /CoActOS hosting/);
  await app.close();
  db.close();
});

test('tenant lifecycle over HTTP', async () => {
  const db = openDb(':memory:');
  const provisioned: string[] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    provisioner: async (t) => { provisioned.push(t.domain); return { domain: t.domain }; },
  });
  const auth = { authorization: 'Bearer secret-token' };

  const created = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Acme Co-op', email: 'owner@acme.dev' } })).json() as { domain: string; status: string; claimUrl: string; port: number; vtn_did: string | null; version: string; pinned: number };
  assert.equal(created.status, 'pending_claim');
  assert.equal(created.domain, 'acme-co-op.coactos.com');
  assert.match(created.claimUrl, /\/claim\?domain=acme-co-op\.coactos\.com&key=/);
  assert.equal(created.version, '1.0.0');
  assert.equal(created.pinned, 0);
  assert.deepEqual(provisioned, ['acme-co-op.coactos.com']);

  const second = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Beta', email: 'b@beta.dev' } })).json() as { port: number };
  assert.notEqual(second.port, created.port);

  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Acme Co-op', email: 'other@acme.dev' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', payload: { orgName: 'X', email: 'x@x.dev' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'No email' } })).statusCode, 400);

  const u = await app.inject({ method: 'POST', url: '/api/v1/tenant-usage', headers: auth, payload: { domain: created.domain, digest: { memberCount: 7, adminCount: 2 } } });
  assert.equal(u.statusCode, 200);
  const one = (await app.inject({ method: 'GET', url: `/api/v1/tenants/${created.domain}`, headers: auth })).json() as { usage: Record<string, unknown> };
  assert.deepEqual(one.usage, { memberCount: 7, adminCount: 2 });

  const claimed = (await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/claimed`, headers: auth, payload: { vtnDid: 'did:peer:4:acme' } })).json() as { status: string; vtn_did: string | null };
  assert.equal(claimed.status, 'active');
  assert.equal(claimed.vtn_did, 'did:peer:4:acme');
  // A real identity is thousands of characters long: short on the page, and whole behind "Show".
  const long = `did:peer:4${'z'.repeat(3000)}:tail1234`;
  await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/claimed`, headers: auth, payload: { vtnDid: long } });
  const panel = (await app.inject({ url: '/admin', headers: auth })).body;
  assert.match(panel, /<summary>Identity: did:peer:4z{14}…tail1234 <b><\/b><\/summary><pre>did:peer:4z{3000}:tail1234<\/pre>/);

  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/suspend`, headers: auth })).json().status, 'suspended');
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/resume`, headers: auth })).json().status, 'active');

  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${created.domain}`, headers: auth })).json().deleted, true);

  await app.close();
  db.close();
});

test('per-tenant pin and rolling upgrades drive the upgrader', async () => {
  const db = openDb(':memory:');
  const calls: Array<{ domain: string; version: string }> = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    currentVersion: '1.1.0',
    provisioner: async (t) => ({ domain: t.domain }),
    upgrader: async (t, version) => { calls.push({ domain: t.domain, version }); },
  });
  const auth = { authorization: 'Bearer secret-token' };

  const a = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Alpha', email: 'a@a.dev' } })).json() as { domain: string; version: string; pinned: number };
  const b = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Beta', email: 'b@b.dev' } })).json() as { domain: string };
  assert.equal(a.version, '1.1.0');
  assert.equal(a.pinned, 0);

  const pinned = (await app.inject({ method: 'POST', url: `/api/v1/tenants/${a.domain}/upgrade`, headers: auth, payload: { version: '1.0.5' } })).json() as { version: string; pinned: number };
  assert.equal(pinned.version, '1.0.5');
  assert.equal(pinned.pinned, 1);
  assert.deepEqual(calls.at(-1), { domain: a.domain, version: '1.0.5' });

  const roll = (await app.inject({ method: 'POST', url: '/api/v1/upgrades', headers: auth, payload: { version: '1.2.0' } })).json() as { target: string; upgraded: Array<{ domain: string; ok: boolean }> };
  assert.equal(roll.target, '1.2.0');
  assert.deepEqual(roll.upgraded.map((u) => u.domain), [b.domain]);
  assert.deepEqual(calls.at(-1), { domain: b.domain, version: '1.2.0' });

  const unpinned = (await app.inject({ method: 'POST', url: `/api/v1/tenants/${a.domain}/upgrade`, headers: auth, payload: {} })).json() as { version: string; pinned: number };
  assert.equal(unpinned.version, '1.1.0');
  assert.equal(unpinned.pinned, 0);

  await app.close();
  db.close();
});

test('a scoped push token gates claimed/usage only', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db, {
    adminToken: 'admin-token',
    pushToken: 'push-token',
    provisioner: async (t) => ({ domain: t.domain }),
  });
  const pushAuth = { authorization: 'Bearer push-token' };
  const adminAuth = { authorization: 'Bearer admin-token' };

  const t = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: adminAuth, payload: { orgName: 'Gamma', email: 'g@g.dev' } })).json() as { domain: string };

  // The push token may claim + ingest usage…
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${t.domain}/claimed`, headers: pushAuth, payload: { vtnDid: 'did:peer:4:g' } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenant-usage', headers: pushAuth, payload: { domain: t.domain, digest: { memberCount: 1 } } })).statusCode, 200);

  // …but not administer.
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/tenants', headers: pushAuth })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: pushAuth, payload: { orgName: 'Nope', email: 'n@n.dev' } })).statusCode, 401);

  await app.close();
  db.close();
});

test('signup request → verify → approve provisions a tenant', async () => {
  const db = openDb(':memory:');
  const mail = outbox();
  const app = buildApp(db, {
    adminToken: 'admin-token',
    mailer: mail.mailer,
    notifyEmail: 'ops@example.com',
    publicUrl: 'https://control.coactos.com',
    provisioner: async (t) => ({ domain: t.domain }),
  });
  const adminAuth = { authorization: 'Bearer admin-token' };

  // Public pages reachable without auth; the admin dashboard is guarded.
  assert.equal((await app.inject({ method: 'GET', url: '/' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/launch' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/admin' })).statusCode, 200);

  // Public signup (no auth) → the verification link goes to the inbox, never to the caller.
  const s = (await app.inject({ method: 'POST', url: '/api/v1/signups', payload: { orgName: 'Delta', email: 'd@delta.dev' } })).json() as { id: string };
  assert.deepEqual(Object.keys(s), ['id']);
  assert.match(mail.sent[0].html, /https:\/\/control\.coactos\.com\/api\/v1\/signups\/verify\?token=/);
  const toOps = () => mail.sent.filter((m) => m.to === 'ops@example.com').map((m) => m.subject);
  assert.deepEqual(toOps(), []); // nothing to review until the address is confirmed

  assert.equal(((await app.inject({ method: 'GET', url: '/api/v1/signups', headers: adminAuth })).json() as { signups: unknown[] }).signups.length, 1);

  // Approving before verifying is refused.
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/signups/${s.id}/approve`, headers: adminAuth })).statusCode, 409);

  // Verify via the link.
  const token = mail.token('d@delta.dev');
  assert.equal((await app.inject({ method: 'GET', url: `/api/v1/signups/verify?token=${token}` })).statusCode, 200);

  assert.deepEqual(toOps(), ['New CoActOS request: Delta']);

  // Approve provisions the tenant and returns the claim link.
  const approved = (await app.inject({ method: 'POST', url: `/api/v1/signups/${s.id}/approve`, headers: adminAuth })).json() as { approved: boolean; domain: string; claimUrl: string };
  assert.equal(approved.approved, true);
  assert.equal(approved.domain, 'delta.coactos.com');
  assert.match(approved.claimUrl, /^https:\/\/control\.coactos\.com\/claim\?domain=delta\.coactos\.com&key=/);

  // Claiming tells the operator once, however often the instance reports it.
  for (let i = 0; i < 2; i++) {
    await app.inject({ method: 'POST', url: `/api/v1/tenants/${approved.domain}/claimed`, headers: adminAuth, payload: { vtnDid: 'did:x' } });
  }
  assert.deepEqual(toOps(), ['New CoActOS request: Delta', 'Instance claimed: Delta']);

  await app.close();
  db.close();
});

test('a confirmation email that cannot be sent leaves the address free to try again', async () => {
  const db = openDb(':memory:');
  let down = true;
  const app = buildApp(db, { adminToken: 'admin-token', mailer: async () => { if (down) throw new Error('mail is down'); } });
  const request = () => app.inject({ method: 'POST', url: '/api/v1/signups', payload: { orgName: 'Delta', email: 'd@delta.dev' } });
  assert.equal((await request()).statusCode, 502);
  down = false;
  assert.equal((await request()).statusCode, 200);
  await app.close();
  db.close();
});

test('operator emails escape what a stranger typed', async () => {
  const db = openDb(':memory:');
  const mail = outbox();
  const app = buildApp(db, { adminToken: 'admin-token', mailer: mail.mailer, notifyEmail: 'ops@example.com' });
  await app.inject({ method: 'POST', url: '/api/v1/signups', payload: { orgName: '<a href="//x">Delta</a>', subdomain: 'delta', email: 'd@delta.dev' } });
  await app.inject({ method: 'GET', url: `/api/v1/signups/verify?token=${mail.token('d@delta.dev')}` });
  const notice = mail.sent.find((m) => m.to === 'ops@example.com')!;
  assert.ok(!notice.html.includes('<a href="//x">'));
  await app.close();
  db.close();
});
