/** When the phone itself says that a backup is due. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { backupDue } from '../src/backup-reminder.js';

const DAY = 86_400_000;
const now = 1000 * DAY;
const due = (madeAt: number | null, changed: boolean, since = 0, later = 0) => backupDue({ madeAt, changed }, now, since, later);

test('without any backup: after the first days, not on the first', () => {
  assert.equal(due(null, true, now), false);
  assert.equal(due(null, true, now - 2 * DAY), false);
  assert.equal(due(null, true, now - 3 * DAY), true);
});

test('with a backup: only when it is a month old and things changed', () => {
  assert.equal(due(now - 29 * DAY, true), false);
  assert.equal(due(now - 30 * DAY, true), true);
  assert.equal(due(now - 300 * DAY, false), false);
});

test('not while the person asked to be left alone', () => {
  assert.equal(due(now - 60 * DAY, true, 0, now + 1), false);
  assert.equal(due(now - 60 * DAY, true, 0, now), true);
});
