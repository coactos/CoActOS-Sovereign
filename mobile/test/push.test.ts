/** Native push (M2): the Capacitor port, platform choice, registration and tap-through. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devicePushRegistration, onPushActionPerformed, pushAvailable, pushPort, requestPushRegistration, type PushPort } from '../src/push.js';

test('the push port is wired only on the native shell', () => {
  assert.equal(pushPort(), null, 'the browser / web app has no native push');
  assert.equal(pushAvailable(), false);
  const g = globalThis as { androidBridge?: unknown };
  g.androidBridge = {};
  try {
    const port = pushPort();
    assert.ok(port, 'a native platform must produce a port');
    assert.deepEqual(Object.keys(port).sort(), ['addListener', 'register', 'requestPermissions']);
  } finally {
    delete g.androidBridge;
  }
});

test('registration returns the token the OS delivers', async () => {
  let onReg: ((a: unknown) => void) | null = null;
  const fake: PushPort = {
    requestPermissions: async () => ({}),
    register: async () => {},
    addListener: async (e, cb) => { if (e === 'registration') onReg = cb; },
  };
  const p = requestPushRegistration(fake, 'fcm', 200);
  onReg?.({ value: 'fcm-token' });
  assert.deepEqual(await p, { token: 'fcm-token', platform: 'fcm' });
});

test('a refused registration, or no device, is null rather than an error', async () => {
  const denied: PushPort = {
    requestPermissions: async () => { throw new Error('denied'); },
    register: async () => {},
    addListener: async () => {},
  };
  assert.equal(await requestPushRegistration(denied, 'apns', 200), null);
  assert.equal(await requestPushRegistration(null, 'apns', 10), null);
  assert.equal(await devicePushRegistration(), null, 'off-device, the cached registration is null');
});

test('a tap routes to the instance carried in the data', async () => {
  let onAction: ((a: unknown) => void) | null = null;
  const fake: PushPort = {
    requestPermissions: async () => ({}),
    register: async () => {},
    addListener: async (e, cb) => { if (e === 'pushNotificationActionPerformed') onAction = cb; },
  };
  const seen: string[] = [];
  onPushActionPerformed((d) => seen.push(typeof d.instance === 'string' ? d.instance : ''), fake);
  onAction?.({ actionId: 'tap', notification: { data: { kind: 'notification', instance: 'org.example.com' } } });
  assert.deepEqual(seen, ['org.example.com']);
});
