import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appLock, needsUnlock } from '../src/app-lock.js';

test('before unlocking, only the unlock and restore pages can be opened', () => {
  for (const path of ['/', '/shell', '/restore']) assert.equal(needsUnlock(path, false), false, path);
  for (const path of ['/notifications', '/spaces', '/profile', '/phrase', '/personal', '/diagnostics', '/restored', '/org/x/payments', '/space/1']) {
    assert.equal(needsUnlock(path, false), true, path);
    assert.equal(needsUnlock(path, true), false, path);
  }
});

test('only the passphrase or the 24 words unlock the app', () => {
  let told = 0;
  const stop = appLock.subscribe(() => { told += 1; });
  for (const op of ['vta.get', 'identityCurrent', 'restore.needsWords', 'restore.checkWords', 'restore.prove', 'restore.setAside', 'sign']) appLock.succeeded(op);
  assert.equal(appLock.isUnlocked(), false);
  appLock.succeeded('open');
  appLock.succeeded('open');
  assert.equal(appLock.isUnlocked(), true);
  assert.equal(told, 1);
  stop();
});
