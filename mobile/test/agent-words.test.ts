import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionWords, nameOf, useWords } from '../src/agent-words.js';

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

test('AI use says what was used, of what, and why an agent has stopped', () => {
  const u = { month: '2026-12', spentCents: 120, limitCents: 1000, runs: 1, state: 'ok' as const };
  assert.match(useWords(u).line, /^\$1\.20 of \$10\.00 in .+, over 1 run$/);
  assert.equal(useWords(u).note, null);
  assert.match(useWords({ ...u, state: 'resting' }).note!, /until next month/);
});
