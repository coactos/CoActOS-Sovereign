import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRecurrence, expandOccurrences, validateRecurrence, wallTime, zonedInstant } from '../src/meetings.ts';

const iso = (d: Date) => d.toISOString();

test('zoned wall time round-trips, including across daylight saving', () => {
  for (const [tz, wall] of [['Europe/Oslo', { y: 2026, mo: 3, d: 31, h: 19, mi: 0, s: 0 }], ['America/Los_Angeles', { y: 2026, mo: 11, d: 3, h: 9, mi: 30, s: 0 }]] as const) {
    assert.deepEqual(wallTime(zonedInstant(wall, tz), tz), wall);
  }
});

test('weekly on Tuesday 19:00 Oslo keeps 19:00 local across the DST change', () => {
  const startsAt = zonedInstant({ y: 2026, mo: 3, d: 17, h: 19, mi: 0, s: 0 }, 'Europe/Oslo');
  const occ = expandOccurrences({ startsAt, durationMinutes: 90, timezone: 'Europe/Oslo', recurrence: { freq: 'weekly' } }, startsAt, new Date('2026-04-15T00:00:00Z'));
  assert.deepEqual(occ.map((o) => iso(o.startsAt)), [
    '2026-03-17T18:00:00.000Z', '2026-03-24T18:00:00.000Z', // CET (UTC+1)
    '2026-03-31T17:00:00.000Z', '2026-04-07T17:00:00.000Z', '2026-04-14T17:00:00.000Z', // CEST (UTC+2)
  ]);
  assert.equal(iso(occ[0].endsAt!), '2026-03-17T19:30:00.000Z');
});

test('weekly on several days, every 2 weeks, with a count', () => {
  const startsAt = new Date('2026-10-05T09:00:00Z'); // a Monday
  const occ = expandOccurrences({ startsAt, durationMinutes: 30, timezone: 'UTC', recurrence: { freq: 'weekly', interval: 2, byDay: ['MO', 'TH'], count: 5 } }, startsAt, new Date('2027-01-01T00:00:00Z'));
  assert.deepEqual(occ.map((o) => iso(o.startsAt).slice(0, 10)), ['2026-10-05', '2026-10-08', '2026-10-19', '2026-10-22', '2026-11-02']);
});

test('monthly skips months without the day; until is inclusive; window filters', () => {
  const startsAt = new Date('2027-01-31T12:00:00Z');
  const occ = expandOccurrences({ startsAt, durationMinutes: 60, timezone: 'UTC', recurrence: { freq: 'monthly', until: '2027-07-31' } }, startsAt, new Date('2028-01-01T00:00:00Z'));
  assert.deepEqual(occ.map((o) => iso(o.startsAt).slice(0, 10)), ['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']);
  const later = expandOccurrences({ startsAt, durationMinutes: 60, timezone: 'UTC', recurrence: { freq: 'monthly' } }, new Date('2027-04-01T00:00:00Z'), new Date('2027-06-01T00:00:00Z'));
  assert.deepEqual(later.map((o) => iso(o.startsAt).slice(0, 10)), ['2027-05-31']);
});

test('a one-off meeting has one occurrence; recurrence validation and wording', () => {
  const startsAt = new Date('2026-10-01T10:00:00Z');
  assert.equal(expandOccurrences({ startsAt, durationMinutes: null, timezone: 'UTC', recurrence: null }, new Date(0), new Date('2030-01-01')).length, 1);
  assert.throws(() => validateRecurrence({ freq: 'yearly' }), /freq/);
  assert.throws(() => validateRecurrence({ freq: 'weekly', byDay: ['XX'] }), /byDay/);
  assert.equal(describeRecurrence({ freq: 'weekly', interval: 2, byDay: ['TU'] }), 'Every 2 weeks on Tuesday');
});
