import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOST_INSTRUCTIONS, checkHosting } from '../src/agent-hosting.ts';
import { AGENT_PROFILES } from '../src/agent-profiles.ts';

test('every ready-made profile can be hired as it is', () => {
  const limits = { slots: 1, mostRunCents: 50, mostMonthCents: 500 };
  assert.equal(new Set(AGENT_PROFILES.map((p) => p.key)).size, AGENT_PROFILES.length);
  for (const p of AGENT_PROFILES) {
    checkHosting({ instructions: p.instructions, web: p.web, runCents: 50, monthCents: 500, schedule: p.when === 'work' ? null : 'weekdays 09:00 Europe/Oslo' }, limits);
    assert.ok(p.instructions.length < MOST_INSTRUCTIONS / 2, p.key);
    assert.ok(p.title.length <= 80 && p.about.length <= 500 && p.role.name.length <= 120 && p.role.purpose && p.role.responsibilities.length && p.role.accountabilities.length, p.key);
  }
});
