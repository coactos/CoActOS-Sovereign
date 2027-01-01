/** What the person typed as the place of a link, and what can be opened. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { shortAddress, typedAddress, webAddress } from '../src/own-link.js';

test('a website without https:// gets it, anything else stays as it was typed', () => {
  assert.equal(typedAddress(' example.org/plan '), 'https://example.org/plan');
  assert.equal(typedAddress('www.example.org'), 'https://www.example.org');
  assert.equal(typedAddress('http://example.org'), 'http://example.org');
  for (const s of ['the blue folder', '/Users/me/plan.pdf', 'plan.pdf', 'file:///plan.pdf']) assert.equal(typedAddress(s), s);
});

test('only web addresses can be opened', () => {
  assert.equal(webAddress('https://example.org'), 'https://example.org/');
  for (const s of ['javascript:alert(1)', 'file:///x', 'the blue folder', 'coactos://join?x=1']) assert.equal(webAddress(s), null);
});

test('a list shows the site, or the place', () => {
  assert.equal(shortAddress('https://www.example.org/a/b?c'), 'example.org');
  assert.equal(shortAddress('the blue folder'), 'the blue folder');
});
