/** Native push (M2): the Capacitor port, platform choice, registration and tap-through. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devicePushRegistration, onPushActionPerformed, pushAvailable, pushDestination, pushPort, requestPushRegistration, type PushPort } from '../src/push.js';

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

test('time spent on the permission question does not count against registering', async () => {
  const listeners = new Map<string, (a: unknown) => void>();
  const slow: PushPort = {
    requestPermissions: () => new Promise((ok) => setTimeout(() => ok({ receive: 'granted' }), 60)),
    register: async () => { listeners.get('registration')?.({ value: 'late' }); },
    addListener: async (e, cb) => { listeners.set(e, cb); },
  };
  assert.deepEqual(await requestPushRegistration(slow, 'apns', 20), { token: 'late', platform: 'apns' });
});

test('a tapped message opens its conversation, on both kinds of phone', () => {
  const orgs = [{ url: 'https://coop.example.com' }];
  const data = { conversationId: 'abc-1', instance: 'coop.example.com' };
  const chat = `/org/${encodeURIComponent('https://coop.example.com')}/chat/abc-1`;
  assert.equal(pushDestination(data, orgs), chat);
  assert.equal(pushDestination({ aps: {}, data }, orgs), chat);
  assert.equal(pushDestination({ kind: 'notification', instance: 'coop.example.com' }, orgs), '/notifications');
  assert.equal(pushDestination({ ...data, instance: 'other.example.com' }, orgs), '/notifications');
  assert.equal(pushDestination({ ...data, conversationId: '../x' }, orgs), '/notifications');
});
