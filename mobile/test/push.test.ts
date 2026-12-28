/** Native push (M2): the Capacitor port, platform choice, registration and tap-through. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetPush, registerPush } from '../src/org-push.js';
import { devicePushRegistration, onPushActionPerformed, pushAvailable, pushDestination, pushPort, requestPushRegistration, type PushPort } from '../src/push.js';

test('the push port is wired only on the native shell', () => {
  assert.equal(pushPort(), null, 'the browser / web app has no native push');
  assert.equal(pushAvailable(), false);
  const g = globalThis as { androidBridge?: unknown };
  g.androidBridge = {};
  try {
    const port = pushPort();
    assert.ok(port, 'a native platform must produce a port');
    assert.deepEqual(Object.keys(port).sort(), ['addListener', 'createChannel', 'register', 'requestPermissions']);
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

test('each organization gets a handle of its own, never the phone’s address, and it stops working after leaving', async () => {
  const kept = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown; fetch: typeof fetch };
  const before = { localStorage: g.localStorage, fetch: g.fetch };
  const asked: Array<{ method: string; body: Record<string, unknown> }> = [];
  let up = false;
  Object.defineProperty(g, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) } });
  g.fetch = (async (_url: string, init: RequestInit) => {
    if (!up) throw new Error('offline');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    asked.push({ method: init.method!, body });
    return new Response(JSON.stringify({ handle: body.handle ?? `handle-${asked.length}` }));
  }) as typeof fetch;
  try {
    const told: string[] = [];
    const org = (instance: string) => ({ instance, token: async () => 't', api: { registerPushToken: async (_t: string, h: string) => { told.push(`${instance} ${h}`); return { push: instance !== 'old' || told.length > 3 }; } } }) as unknown as Parameters<typeof registerPush>[0];
    const phone = async () => ({ token: 'real-address', platform: 'fcm' as const });
    await registerPush(org('a'), phone);
    assert.deepEqual(told, [], 'offline');
    up = true;
    await registerPush(org('a'), phone); await registerPush(org('a'), phone); await registerPush(org('b'), phone);
    assert.deepEqual(told, ['a handle-1', 'b handle-2']);
    // A server from before this says no; it is asked again, and then it has been updated.
    await registerPush(org('old'), phone, 10); await registerPush(org('old'), phone, 10);
    assert.equal(told.length, 3);
    await new Promise((ok) => setTimeout(ok, 30));
    await registerPush(org('old'), phone, 10); await new Promise((ok) => setTimeout(ok, 30)); await registerPush(org('old'), phone, 10);
    assert.deepEqual(told.slice(2), ['old handle-3', 'old handle-3']);
    await forgetPush('old');
    await forgetPush('a');
    assert.deepEqual(asked.at(-1), { method: 'DELETE', body: { handle: 'handle-1' } });
    assert.equal(kept.size, 1);
  } finally {
    Object.defineProperty(g, 'localStorage', { configurable: true, value: before.localStorage });
    g.fetch = before.fetch;
  }
});
