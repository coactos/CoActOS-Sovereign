import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTime, readSchedule } from '../src/schedule.ts';

const next = (s: string, now: string) => nextTime(s, new Date(now)).toISOString();

test('the next time, in the zone it was given for', () => {
  assert.equal(next('daily 09:00 America/New_York', '2026-12-25T13:00:00Z'), '2026-12-25T14:00:00.000Z');
  assert.equal(next('daily 09:00 America/New_York', '2026-12-25T14:00:00Z'), '2026-12-26T14:00:00.000Z');
  assert.equal(next('weekdays 09:00 America/New_York', '2026-12-25T15:00:00Z'), '2026-12-28T14:00:00.000Z'); // over a weekend
  assert.equal(next('mon,thu 14:30 Europe/Oslo', '2026-12-25T15:00:00Z'), '2026-12-28T13:30:00.000Z');
  assert.equal(next('daily 09:00 Europe/Oslo', '2027-03-27T09:00:00Z'), '2027-03-28T07:00:00.000Z'); // the clocks changed
});

test('a schedule that makes no sense is refused', () => {
  assert.equal(readSchedule('daily 9:00', 'Europe/Oslo'), 'daily 9:00 Europe/Oslo');
  for (const bad of ['daily', 'someday 09:00', 'daily 25:00', 'mon,xyz 09:00', 'daily 09:00 Mars/Base extra']) assert.throws(() => readSchedule(bad, 'Europe/Oslo'));
  assert.throws(() => readSchedule('daily 09:00', 'Mars/Base'), /time zone/);
});
