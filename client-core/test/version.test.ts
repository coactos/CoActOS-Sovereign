/** Who is told to update, when an app and a server are on different versions. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, NEWEST_APP, OLDEST_APP, OLDEST_SERVER, standing, VERSION } from '../src/version.ts';

test('versions compare by number, not by letter', () => {
  assert.ok(compareVersions('1.0.9', '1.0.10') < 0);
  assert.ok(compareVersions('1.1.0', '1.0.99') > 0);
  assert.equal(compareVersions('1.0.10', '1.0.10'), 0);
  assert.ok(compareVersions('nonsense', '1.0.0') < 0);
});

test('different versions work together, and only below the stated oldest is anyone asked to update', () => {
  const server = { version: '1.0.10', oldestApp: '1.0.9' };
  assert.equal(standing(server, '1.0.10', '1.0.9'), 'same');
  assert.equal(standing(server, '1.0.9', '1.0.9'), 'app-older');
  assert.equal(standing(server, '1.0.11', '1.0.9'), 'server-older');
  assert.equal(standing(server, '1.0.8', '1.0.8'), 'app-too-old');
  assert.equal(standing(server, '1.2.0', '1.1.0'), 'server-too-old');
  assert.equal(standing({ version: '1.0.10' }, '1.0.11', '1.0.9'), 'server-older', 'a server that does not say yet which apps it takes');
  assert.equal(standing({}, '1.0.11'), 'same');
  const onlyServerChanged = { version: '1.0.12', oldestApp: '1.0.9', newestApp: '1.0.10' };
  assert.equal(standing(onlyServerChanged, '1.0.10', '1.0.9'), 'same', 'there is no newer app to get');
  assert.equal(standing(onlyServerChanged, '1.0.9', '1.0.9'), 'app-older');
});

test('this version accepts itself', () => {
  assert.ok(compareVersions(VERSION, OLDEST_APP) >= 0 && compareVersions(VERSION, OLDEST_SERVER) >= 0 && compareVersions(VERSION, NEWEST_APP) >= 0);
});
