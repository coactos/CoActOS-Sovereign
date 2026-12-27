import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_STEPS, actionWords, fromForm, nameOf, scheduleWords, toForm, useWords, webWords, taskNote } from '../src/agent-words.js';

test('what an agent did reads as a sentence, and a refusal says so', () => {
  assert.equal(actionWords({ tool: 'update_task', outcome: 'done' }), 'Updated a task');
  assert.equal(actionWords({ tool: 'update_task', outcome: 'waiting' }), 'Asked to finish a task');
  assert.equal(actionWords({ tool: 'request_spending', outcome: 'waiting' }), 'Asked to spend');
  assert.equal(actionWords({ tool: 'raise_tension', outcome: 'refused' }), 'Tried to raise a tension and was refused');
  assert.equal(actionWords({ tool: 'cast_vote', outcome: 'refused' }), 'Tried to use “cast_vote” and was refused');
  assert.equal(actionWords({ tool: 'something_new', outcome: 'done' }), 'something_new');
});

test('creating a task and adding to an agenda have words too', () => {
  assert.equal(actionWords({ tool: 'create_task', outcome: 'done' }), 'Created a task');
  assert.equal(actionWords({ tool: 'add_to_agenda', outcome: 'refused' }), 'Tried to add to an agenda and was refused');
});

test('an AI agent is always named as one', () => {
  assert.equal(nameOf({ displayName: 'Scribe', agent: true }), 'Scribe (AI agent)');
  assert.equal(nameOf({ displayName: 'Grace' }), 'Grace');
});

test('AI use says what was used, of what, and why an agent has stopped', () => {
  const u = { month: '2026-12', spentCents: 120, limitCents: 1000, runs: 1, state: 'ok' as const };
  assert.match(useWords(u).line, /^\$1\.20 of \$10\.00 in .+, over 1 run$/);
  assert.equal(useWords(u).note, null);
  assert.match(useWords({ ...u, state: 'resting' }).note!, /no allowance left/);
});

test('the form for an agent gives back the settings it was opened with, and says what is wrong', () => {
  const limits = { slots: 1, mostRunCents: 100, mostMonthCents: 1000 };
  const s = { instructions: 'Be brief.', web: 'example.com,example.org', runCents: 25, monthCents: 200, schedule: 'weekdays 09:00 Europe/Oslo' };
  assert.deepEqual(fromForm(toForm(s, limits), limits), s);
  const other = { ...s, web: 'any', schedule: 'mon,thu 14:30 Europe/Oslo' };
  assert.deepEqual(fromForm(toForm(other, limits), limits), other);
  const fresh = toForm(null, limits, 'Europe/Oslo');
  assert.deepEqual(fromForm(fresh, limits), { instructions: '', web: 'none', runCents: 50, monthCents: 500, schedule: null });
  assert.equal(fromForm({ ...fresh, run: '0,75' }, limits).runCents, 75);
  assert.throws(() => fromForm({ ...fresh, run: 'lots' }, limits), /amounts in dollars/);
  assert.throws(() => fromForm({ ...fresh, run: '2' }, limits), /at most \$1\.00/);
  assert.throws(() => fromForm({ ...fresh, when: 'daily', time: '9' }, limits), /09:00/);
  assert.throws(() => fromForm({ ...fresh, web: 'sites' }, limits), /websites/);
});

test('when an agent works, and where on the web, in words', () => {
  assert.equal(scheduleWords(null), 'When it has a task');
  assert.equal(scheduleWords('mon,thu 14:30 Europe/Oslo'), 'When it has a task, and on Mon, Thu at 14:30');
  assert.equal(webWords('example.com,example.org'), 'Only example.com, example.org');
});

test('each AI tool is told the organization’s address, and where to type the code', () => {
  const at = 'https://org.example/mcp';
  for (const s of Object.values(TOOL_STEPS)) {
    assert.ok(s.paste(at).includes(at));
    assert.match(s.signIn, /Type this code there:$/);
  }
  assert.equal(TOOL_STEPS.code.paste(at), 'claude mcp add --transport http coactos https://org.example/mcp');
});

test('before giving an agent a task, the app says what to expect', () => {
  const a = { name: 'Gina', state: 'active' as const, outside: false, roles: [{ id: 'r', name: 'Writer', circleId: null, circleName: null }] };
  assert.equal(taskNote(a), null);
  assert.match(taskNote({ ...a, outside: true })!, /runs outside the organization/);
  assert.match(taskNote({ ...a, roles: [] })!, /no role yet/);
  assert.match(taskNote({ ...a, state: 'paused' })!, /cannot work now \(paused\)/);
});
