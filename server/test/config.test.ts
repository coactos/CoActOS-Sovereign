/** Instance configuration. */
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

test('the public directory is known unless it is turned off or another is named', () => {
  assert.equal(loadConfig(base).directoryUrl, 'https://directory.coactos.com');
  assert.equal(loadConfig({ ...base, COACTOS_DIRECTORY_URL: '' }).directoryUrl, 'https://directory.coactos.com');
  assert.equal(loadConfig({ ...base, COACTOS_DIRECTORY_URL: 'off' }).directoryUrl, undefined);
  assert.equal(loadConfig({ ...base, COACTOS_DIRECTORY_URL: ' https://other.example/ ' }).directoryUrl, 'https://other.example');
});
