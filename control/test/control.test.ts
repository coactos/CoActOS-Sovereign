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

test('tenant lifecycle over HTTP', async () => {
  const db = openDb(':memory:');
  const provisioned: string[] = [];
  const app = buildApp(db, {
    adminToken: 'secret-token',
    provisioner: async (t) => { provisioned.push(t.domain); return { domain: t.domain, setupUrl: `coactos://setup?instance=${t.domain}` }; },
  });
  const auth = { authorization: 'Bearer secret-token' };

  const created = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Acme Co-op', email: 'owner@acme.dev' } })).json() as { domain: string; status: string; setupUrl: string | null; port: number; vtn_did: string | null };
  assert.equal(created.status, 'pending_claim');
  assert.equal(created.domain, 'acme-co-op.coactos.com');
  assert.equal(created.setupUrl, 'coactos://setup?instance=acme-co-op.coactos.com');
  assert.deepEqual(provisioned, ['acme-co-op.coactos.com']);

  // A second tenant gets the next free port.
  const second = (await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Beta', email: 'b@beta.dev' } })).json() as { port: number };
  assert.notEqual(second.port, created.port);

  // Duplicate subdomain → 409; no token → 401; invalid email → 400.
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'Acme Co-op', email: 'other@acme.dev' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', payload: { orgName: 'X', email: 'x@x.dev' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tenants', headers: auth, payload: { orgName: 'No email' } })).statusCode, 400);

  // Usage digest ingest.
  const u = await app.inject({ method: 'POST', url: '/api/v1/tenant-usage', headers: auth, payload: { domain: created.domain, digest: { memberCount: 7, adminCount: 2 } } });
  assert.equal(u.statusCode, 200);
  const one = (await app.inject({ method: 'GET', url: `/api/v1/tenants/${created.domain}`, headers: auth })).json() as { usage: Record<string, unknown> };
  assert.deepEqual(one.usage, { memberCount: 7, adminCount: 2 });

  // Device-first claim records the org's verifiable DID.
  const claimed = (await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/claimed`, headers: auth, payload: { vtnDid: 'did:peer:4:acme' } })).json() as { status: string; vtn_did: string | null };
  assert.equal(claimed.status, 'active');
  assert.equal(claimed.vtn_did, 'did:peer:4:acme');

  // Suspend → resume (claimed → back to active).
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/suspend`, headers: auth })).json().status, 'suspended');
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/tenants/${created.domain}/resume`, headers: auth })).json().status, 'active');

  // Delete.
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/tenants/${created.domain}`, headers: auth })).json().deleted, true);

  await app.close();
  db.close();
});