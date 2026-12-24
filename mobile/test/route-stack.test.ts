import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOpen } from '../src/route-stack.js';

test('a page is found at any depth of the open stack', () => {
  const state = { routes: [{ name: '__root', state: { routes: [{ name: 'spaces' }, { name: 'notifications' }, { name: 'org/[instance]', state: { routes: [{ name: 'vote/[id]' }] } }] } }] };
  assert.equal(isOpen(state, 'notifications'), true);
  assert.equal(isOpen(state, 'vote/[id]'), true);
  assert.equal(isOpen(state, 'connections'), false);
  assert.equal(isOpen({ routes: [{ name: 'org/[instance]' }] }, 'notifications'), false, 'a page whose own stack is not known yet');
  assert.equal(isOpen(undefined, 'spaces'), false);
});
