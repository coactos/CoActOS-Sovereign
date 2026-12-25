import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestReason, requestWords, spendingLeft, toMinor } from '../src/role-words.js';

test('amounts: plain numbers only, never a guess', () => {
  for (const [v, n] of [['250', 25000], ['1,234.56', 123456], ['$1,000', 100000], ['.5', 50], ['0', 0], ['19.99', 1999]] as const) assert.equal(toMinor(v), n, v);
  for (const v of ['', 'abc', '-5', '1.234', '12,5', '1.2.3', '5 per day']) assert.equal(toMinor(v), null, v);
});

test('what is left, and what an approved expense went over', () => {
  const s = { capMinor: 10000, spentMinor: 6000, remainingMinor: 4000, currency: 'USD', from: null, to: null };
  assert.match(spendingLeft(s, 'monthly'), /40\.00 of .*100\.00 left this month$/);
  assert.match(spendingLeft({ ...s, spentMinor: 12000, remainingMinor: -2000 }, 'weekly'), /^\$?.*20\.00 over its limit of .*100\.00 this week$/);
});

test('a request in words', () => {
  const r = { expense: { amountMinor: 5000, currency: 'USD', description: 'Flour', category: '', occurredOn: '2026-12-25' }, task: null, reason: 'over_limit' } as never;
  assert.match(requestWords(r), /^Record an expense of .*50\.00 for Flour$/);
  assert.equal(requestReason(r), 'Above the role’s spending limit');
});
