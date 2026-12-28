import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerUpdate, ServerUpdateStep } from '@coactos/client-core';
import { isAway, placeOf, updateSteps, whileAway } from '../src/update-words.js';

const at = (step: ServerUpdateStep, state: 'running' | 'done' = 'running'): ServerUpdate => ({
  hosted: true, version: '1.0.12', newest: '1.0.13', security: false, releases: [],
  job: { from: '1.0.12', to: '1.0.13', state, step, startedAt: 0, endedAt: null, error: null },
});
const states = (u: ServerUpdate) => updateSteps(u.job!).map((s) => s.state);

test('the steps of an update follow each other', () => {
  assert.deepEqual(states(at('waiting')), ['later', 'later', 'later']);
  assert.deepEqual(states(at('fetch')), ['now', 'later', 'later']);
  assert.deepEqual(states(at('start')), ['done', 'done', 'now']);
  assert.deepEqual(states(at('start', 'done')), ['done', 'done', 'done']);
  assert.match(updateSteps(at('back').job!)[1].label, /1\.0\.12 back/);
});

test('a server that is away is at least being copied', () => {
  assert.equal(whileAway(at('fetch')).job!.step, 'copy');
  assert.equal(whileAway(at('start')).job!.step, 'start');
  assert.ok(isAway({ status: 0 }) && isAway({ status: 502 }) && isAway(new Error('x')));
  assert.ok(!isAway({ status: 403 }));
});

test('a time zone is said as its place', () => {
  assert.deepEqual(['America/Los_Angeles', 'America/Argentina/Buenos_Aires', 'UTC'].map(placeOf), ['Los Angeles', 'Buenos Aires', 'UTC']);
});
