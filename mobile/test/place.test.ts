import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homeOf, PERSONAL_PLACE, placeFor } from '../src/place.js';

const acme = { url: 'https://acme.example' };
const beta = { url: 'https://beta.example' };

test('the Personal Space can be selected with or without organizations', () => {
  assert.deepEqual(placeFor(PERSONAL_PLACE, []), { kind: 'personal' });
  assert.deepEqual(placeFor(PERSONAL_PLACE, [acme]), { kind: 'personal' });
  assert.equal(homeOf(PERSONAL_PLACE), '/personal');
});

test('an organization is selected by address, falling back to the first one joined', () => {
  assert.deepEqual(placeFor(beta.url, [acme, beta]), { kind: 'org', org: beta });
  assert.deepEqual(placeFor('https://left.example', [acme, beta]), { kind: 'org', org: acme });
  assert.deepEqual(placeFor(null, [acme]), { kind: 'org', org: acme });
  assert.deepEqual(placeFor(null, []), { kind: 'none' });
  assert.equal(homeOf(null), '/spaces');
  assert.equal(homeOf(beta.url), '/spaces');
});
