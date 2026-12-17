import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';
import { domainFor, nextPort, projectFor, slugify, validateSlug } from '../src/alloc.ts';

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

test('tenant lifecycle over HTTP', async () => {
  const db = openDb(':memory:');
  const provisioned: string[] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    provisioner: async (t) => { provisioned.push(t.domain); return { domain: t.domain, setupUrl: `coactos://setup?instance=${t.domain}` }; },
  });
  const auth = { authorization: 'Bearer secret-token' };

  const created = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Acme Co-op', email: 'owner@acme.dev' } })).json() as { domain: string; status: string; setupUrl: string | null; port: number; vtn_did: string | null; version: string; pinned: number };
  assert.equal(created.status, 'pending_claim');
  assert.equal(created.domain, 'acme-co-op.coactos.com');
  assert.equal(created.setupUrl, 'coactos://setup?instance=acme-co-op.coactos.com');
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
