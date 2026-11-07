/**
 * Instance configuration (Option A: the attached trust hub).
 *
 * See docs/utility-server-integration.md. The hub seam must never change the
 * default: an instance with no `COACTOS_TRUST_HUB_URL` runs standalone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

const base = { COACTOS_DOMAIN: 'Org.Example.COM' };

test('COACTOS_DOMAIN is required and normalized', () => {
  assert.throws(() => loadConfig({}), /COACTOS_DOMAIN is required/);
  const config = loadConfig(base);
  assert.equal(config.domain, 'org.example.com');
  assert.equal(config.publicUrl, 'https://org.example.com');
});

test('standalone by default: no trust hub', () => {
  assert.deepEqual(loadConfig(base).trustHub, { url: undefined, vtn: undefined });
});

test('Option A: attaches to a hub when COACTOS_TRUST_HUB_URL is set', () => {
  const config = loadConfig({
    ...base,
    COACTOS_TRUST_HUB_URL: '  http://hub:8787/  ',
    COACTOS_TRUST_HUB_VTN: 'acme.example.com',
  });
  assert.equal(config.trustHub.url, 'http://hub:8787', 'URL trimmed, trailing slash removed');
  assert.equal(config.trustHub.vtn, 'acme.example.com');
});
