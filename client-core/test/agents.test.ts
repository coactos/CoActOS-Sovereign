import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countMembers, parseCoactosLink, buildCoactosLink, peopleOnly } from '../src/index.js';

test('members are counted as people, with agents beside them', () => {
  const [ada, bot] = [{ did: 'a', agent: null }, { did: 'b', agent: { state: 'active' } }];
  assert.equal(countMembers([ada, { did: 'c' }]), '2');
  assert.equal(countMembers([ada, bot]), '1, plus 1 AI agent');
  assert.equal(countMembers([ada, bot, bot]), '1, plus 2 AI agents');
  assert.deepEqual(peopleOnly([ada, bot]), [ada]);
});

test('an agent link survives being written and read', () => {
  const link = { kind: 'agent', instance: 'https://org.example.com', token: 'abc' } as const;
  assert.deepEqual(parseCoactosLink(buildCoactosLink(link)), link);
});
