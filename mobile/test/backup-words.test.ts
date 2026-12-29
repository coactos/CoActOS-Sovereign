import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupCard } from '../src/backup-words.js';

const now = Date.parse('2027-01-10T12:00:00Z');
const base = { last: null, failedAt: null, watchedSince: '2027-01-01T00:00:00Z', hosted: false };
const last = { at: '2027-01-07T03:15:00Z', place: 'Amazon S3' };

test('admins are only bothered about backups when there is something to do', () => {
  assert.equal(backupCard({ ...base, state: 'ok', last }, 'Acme', now), null);
  assert.match(backupCard({ ...base, state: 'late', last }, 'Acme', now)!.body, /3 days old/);
  assert.match(backupCard({ ...base, state: 'late', last, hosted: true }, 'Acme', now)!.body, /whoever hosts it/);
  assert.match(backupCard({ ...base, state: 'late', failedAt: last.at }, 'Acme', now)!.title, /don’t work yet/);
  assert.equal(backupCard({ ...base, state: 'none' }, 'Acme', now)!.once, true);
  assert.equal(backupCard({ ...base, state: 'none', hosted: true }, 'Acme', now), null, 'its host looks after them');
  assert.equal(backupCard({ ...base, state: 'none', watchedSince: '2027-01-09T00:00:00Z' }, 'Acme', now), null, 'not on the first day');
});
