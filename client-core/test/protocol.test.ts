import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCoactosLink, challengeIsFrom, parseCoactosLink, signedStatement } from '../src/protocol.ts';

test('setup and join links round-trip', () => {
  for (const kind of ['setup', 'join', 'link'] as const) {
    const link = { kind, instance: 'https://org.example.com', token: 'abc-_123' };
    assert.deepEqual(parseCoactosLink(buildCoactosLink(link)), link);
  }
});

test('malformed or foreign links are rejected with a readable message', () => {
  assert.throws(() => parseCoactosLink('https://org.example.com/setup'), /not a CoActOS link/);
  assert.throws(() => parseCoactosLink('coactos://setup?token=x'), /incomplete/);
  assert.throws(() => parseCoactosLink('coactos://other?instance=https%3A%2F%2Fa&token=x'), /incomplete/);
  assert.throws(() => parseCoactosLink('coactos://join?instance=javascript%3Aalert(1)&token=x'), /invalid instance/);
  assert.throws(() => parseCoactosLink('not a url'), /not a CoActOS link/);
});

test('signed statements bind purpose, domain, nonce and DID', () => {
  const s = signedStatement('login', 'org.example.com', 'n1', 'did:scid:vh:1:x');
  assert.equal(s, 'coactos-login/v1\norg.example.com\nn1\ndid:scid:vh:1:x');
  assert.notEqual(s, signedStatement('join', 'org.example.com', 'n1', 'did:scid:vh:1:x'));
});

test('a challenge is signed only for the organization it came from', () => {
  for (const [address, domain] of [
    ['https://org.example.com', 'org.example.com'], ['https://ORG.example.com:8443/', 'Org.Example.com'], ['https://bücher.example', 'bücher.example'],
    ['http://192.168.1.5:3001', 'localhost'], ['http://localhost:3001', 'org.example.com'], ['http://127.0.0.1:3001', 'org.example.com'],
  ]) assert.ok(challengeIsFrom(address, domain), `${address} ${domain}`);
  for (const [address, domain] of [
    ['https://other.example.com', 'org.example.com'], ['http://other.example.com', 'org.example.com'], ['https://org.example.com', 'example.com'],
    ['https://example.com', 'org.example.com'], ['https://localhost.example.com', 'org.example.com'], ['https://org.example.com', ''], ['nonsense', 'org.example.com'],
  ]) assert.ok(!challengeIsFrom(address, domain), `${address} ${domain}`);
});
