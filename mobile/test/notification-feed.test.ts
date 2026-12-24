import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Notification } from '@coactos/client-core';
import { feedsToExtend, mergeFeeds, notificationPath, type OrgFeed } from '../src/notification-feed.js';

const n = (id: number, minute: number): Notification => ({
  id, kind: 'vote.opened', title: `n${id}`, body: '', link: null, actor: null, read: false, createdAt: new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString(),
});
const feed = (org: string, items: Notification[], more = false): OrgFeed => ({ org, orgName: org.toUpperCase(), items, more });
const titles = (feeds: OrgFeed[]) => mergeFeeds(feeds).items.map((i) => `${i.org}${i.id}`);

test('notifications from several organizations are one list, newest first', () => {
  assert.deepEqual(titles([feed('a', [n(9, 30), n(2, 10)]), feed('b', [n(5, 20)])]), ['a9', 'b5', 'a2']);
  assert.equal(mergeFeeds([]).more, false);
  assert.deepEqual(titles([]), []);
});

test('nothing is shown below a gap that older ones could still fill', () => {
  const a = feed('a', [n(9, 50), n(8, 40)], true);
  const b = feed('b', [n(5, 45), n(4, 5)]);
  assert.deepEqual(titles([a, b]), ['a9', 'b5', 'a8']);
  assert.equal(mergeFeeds([a, b]).more, true);
  assert.deepEqual(feedsToExtend([a, b]).map((f) => f.org), ['a']);
  // Once they arrive, everything falls into place.
  assert.deepEqual(titles([feed('a', [...a.items, n(7, 2)]), b]), ['a9', 'b5', 'a8', 'b4', 'a7']);
});

test('the organization whose older ones are needed first is asked first', () => {
  const a = feed('a', [n(9, 50)], true);
  const b = feed('b', [n(5, 45), n(4, 5)], true);
  assert.deepEqual(feedsToExtend([a, b]).map((f) => f.org), ['a']);
});

test('a notification only ever opens a page inside its organization', () => {
  assert.equal(notificationPath('decision/abc-1'), 'decision/abc-1');
  assert.equal(notificationPath('task/t1?circleId=org'), 'task/t1?circleId=org');
  assert.equal(notificationPath('connection/xyz'), 'connect-member');
  assert.equal(notificationPath('wallet'), 'wallet');
  for (const bad of [null, '', 'https://example.org', '//example.org', '../other', 'decision/..', 'a/b/c']) assert.equal(notificationPath(bad), null, String(bad));
});
