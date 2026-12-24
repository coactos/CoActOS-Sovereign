import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney, parseAmount, payDetailKey, payLink, payLinks, periodAfter } from '../src/payments.ts';

test('a payment link leads where it says', () => {
  assert.equal(payLink('Venmo', '@nadia-choir')?.url, 'https://venmo.com/u/nadia-choir');
  assert.equal(payLink('Cash App', '$nadia')?.url, 'https://cash.app/$nadia');
  assert.equal(payLink('paypal', 'https://www.paypal.com/paypalme/nadia')?.host, 'paypal.com');
  assert.equal(payLink('Bank of the North', 'https://pay.north.example/n')?.host, 'pay.north.example');
  for (const bad of ['https://venmo.com.evil.example/u/x', 'https://evil.example/venmo.com', 'http://venmo.com/u/x', 'https://venmo.com@evil.example/']) assert.equal(payLink('Venmo', bad), null, bad);
  for (const bad of ['javascript:alert(1)', 'https://user:pw@pay.example/', 'https://pay.example/\u202eabc', 'https://localhost/x', 'not a link']) assert.equal(payLink('Other', bad), null, bad);
});

test('only usable payment details become links', () => {
  const links = payLinks([{ key: payDetailKey('Venmo'), value: '@nadia' }, { key: 'Phone', value: '555' }, { key: payDetailKey('PayPal'), value: 'https://evil.example' }]);
  assert.deepEqual(links.map((l) => l.service), ['Venmo']);
});

test('amounts are read as people write them, and refused when unclear', () => {
  for (const [typed, minor] of [['15', 1500], ['15.5', 1550], ['$1,234.56', 123456], ['1.234,56', 123456], ['15,50', 1550], ['1,234', 123400]] as const) assert.equal(parseAmount(typed), minor, typed);
  for (const bad of ['', '0', '-5', 'abc', '1.2.3', '12,34,5', '1e5', '99999999999']) assert.equal(parseAmount(bad), null, bad);
  assert.match(formatMoney(1550, 'USD'), /15\.50/);
});

test('a period ends on the same day, or the last one there is', () => {
  const after = (d: string, p: 'monthly' | 'annually') => periodAfter(new Date(d), p)!.toISOString().slice(0, 10);
  assert.equal(after('2027-01-31T10:00:00Z', 'monthly'), '2027-02-28');
  assert.equal(after('2026-12-24T10:00:00Z', 'monthly'), '2027-01-24');
  assert.equal(after('2028-02-29T10:00:00Z', 'annually'), '2029-02-28');
  assert.equal(periodAfter(new Date(), 'one_time'), null);
});
