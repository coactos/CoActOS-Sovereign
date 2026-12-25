import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionWords, nameOf } from '../src/agent-words.js';

test('what an agent did reads as a sentence, and a refusal says so', () => {
  assert.equal(actionWords({ tool: 'update_task', outcome: 'done' }), 'Updated a task');
  assert.equal(actionWords({ tool: 'update_task', outcome: 'waiting' }), 'Asked to finish a task');
  assert.equal(actionWords({ tool: 'request_spending', outcome: 'waiting' }), 'Asked to spend');
  assert.equal(actionWords({ tool: 'raise_tension', outcome: 'refused' }), 'Tried to raise a tension and was refused');
  assert.equal(actionWords({ tool: 'cast_vote', outcome: 'refused' }), 'Tried to use “cast_vote” and was refused');
  assert.equal(actionWords({ tool: 'something_new', outcome: 'done' }), 'something_new');
});

test('an AI agent is always named as one', () => {
  assert.equal(nameOf({ displayName: 'Scribe', agent: true }), 'Scribe (AI agent)');
  assert.equal(nameOf({ displayName: 'Grace' }), 'Grace');
});
