/**
 * Biometric unlock (D-25): the passphrase stays the base, the OS keystore holds a copy,
 * and every failure path leaves the passphrase as the way in.
 *
 * What is tested here is our policy on top of the plugins
 * (`@aparajita/capacitor-biometric-auth` + `-secure-storage`, pinned in
 * `device-shell/package.json`): the order of operations on enrolment, one keystore entry
 * per identity, cancel vs failure, and that nothing secret is written anywhere except the
 * keystore.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  BiometricError, KEYCHAIN_WHEN_PASSCODE_SET_THIS_DEVICE_ONLY, afterPassphraseUnlock, biometricPort,
  biometricSupport, enrolledAgent, enrollBiometric, forgetBiometric, unlockServerFor, unlockWithBiometric,
  type BiometricPort,
} from '../src/biometric.js';

/** An in-memory localStorage: Node has none unless webstorage is enabled. */
const memory = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => { memory.set(k, v); },
    removeItem: (k: string) => { memory.delete(k); },
  },
});

beforeEach(() => memory.clear());

/** A stand-in for the OS keystore + prompt, so the policy can be exercised. */
function fakePort(opts: { biometryType?: number; available?: boolean; authFails?: string; getFails?: string } = {}) {
  const entries = new Map<string, string>();
  const writes: Array<{ key: string; sync?: boolean; access?: number }> = [];
  const calls: string[] = [];
  const port: BiometricPort = {
    checkBiometry: async () => {
      calls.push('checkBiometry');
      return { isAvailable: opts.available !== false, biometryType: opts.biometryType ?? 2 };
    },
    authenticate: async () => {
      calls.push('authenticate');
      if (opts.authFails !== undefined) throw { code: opts.authFails };
    },
    set: async (key, data, _convertDate, sync, access) => {
      calls.push('set');
      if (typeof data !== 'string') throw new Error('this store takes strings here');
      entries.set(key, data);
      writes.push({ key, sync, access });
    },
    get: async (key) => {
      calls.push('get');
      if (opts.getFails !== undefined) throw { code: opts.getFails };
      return entries.get(key) ?? null;
    },
    remove: async (key) => { calls.push('remove'); return entries.delete(key); },
  };
  return {
    port,
    entries,
    writes,
    calls,
    /** Start failing the prompt (or reading) *after* a successful enrolment. */
    failPrompt: (code: string) => { opts.authFails = code; },
    failRead: (code: string) => { opts.getFails = code; },
  };
}

test('on a device the port is wired up; in a browser there is none', async () => {
  // Capacitor reads the platform from the globals its native bridge injects, so this is
  // what a real device looks like to the port. (The bug this guards: the port was null on
  // device because the plugin was looked up under the wrong id, and "unavailable" is
  // indistinguishable from "no sensor" in the UI — so nobody saw the prompt at all.)
  const g = globalThis as { androidBridge?: unknown };
  g.androidBridge = {};
  try {
    const port = biometricPort();
    assert.ok(port, 'a native platform must produce a port');
    assert.deepEqual(Object.keys(port).sort(), ['authenticate', 'checkBiometry', 'get', 'remove', 'set']);
  } finally {
    delete g.androidBridge;
  }
  assert.equal(biometricPort(), null, 'the web app has no OS keystore, so it must not offer this');
});

test('a passphrase unlock always lowers the lock — and only then offers one-touch', async () => {
  const on = { available: true, label: 'fingerprint' };
  assert.deepEqual(
    afterPassphraseUnlock({ name: 'Ada', passphrase: 'correct horse', support: on, enrolled: null }),
    { locked: false, offerEnroll: 'Ada', unlockedWith: 'correct horse' },
    'the offer is the next screen: the lock must already be down, or Unlock looks like it did nothing',
  );
  assert.deepEqual(
    afterPassphraseUnlock({ name: 'Ada', passphrase: 'x', support: on, enrolled: 'Ada' }),
    { locked: false, offerEnroll: null, unlockedWith: null },
    'already enrolled: straight in',
  );
  assert.deepEqual(
    afterPassphraseUnlock({ name: 'Ada', passphrase: 'x', support: { available: false, label: 'biometrics' }, enrolled: null }),
    { locked: false, offerEnroll: null, unlockedWith: null },
    'a device that cannot do it is not offered it',
  );
});

test('support comes from the device, and a device without the plugins simply has none', async () => {
  assert.deepEqual(await biometricSupport(null), { available: false, label: 'biometrics' });
  assert.deepEqual(await biometricSupport(fakePort({ biometryType: 2 }).port), { available: true, label: 'Face ID' });
  assert.deepEqual(await biometricSupport(fakePort({ biometryType: 3 }).port), { available: true, label: 'fingerprint' });
  assert.equal((await biometricSupport(fakePort({ available: false }).port)).available, false);
  const broken: BiometricPort = { ...fakePort().port, checkBiometry: async () => { throw new Error('no sensor'); } };
  assert.equal((await biometricSupport(broken)).available, false, 'an unusable plugin is not an error');
});

test('enrolment asks for the proof first, then stores the passphrase device-only', async () => {
  const { port, entries, writes, calls } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  assert.deepEqual(calls, ['checkBiometry', 'authenticate', 'set'], 'a usable device, a proof, then storage');
  assert.deepEqual(JSON.parse(entries.get(unlockServerFor('Ada')) ?? 'null'), { name: 'Ada', passphrase: 'correct horse' });
  assert.equal(enrolledAgent(), 'Ada');
  assert.deepEqual(
    writes[0],
    { key: unlockServerFor('Ada'), sync: false, access: KEYCHAIN_WHEN_PASSCODE_SET_THIS_DEVICE_ONLY },
    'device-only, never synced to iCloud',
  );

  // localStorage learns only which identity is enrolled — never the secret.
  assert.equal(JSON.stringify([...memory.entries()]).includes('correct horse'), false);
});

test('two identities on one device are kept apart', async () => {
  const { port, entries } = fakePort();
  await enrollBiometric('Ada', 'ada-secret', port);
  await enrollBiometric('Grace', 'grace-secret', port);
  assert.equal(JSON.parse(entries.get(unlockServerFor('Ada')) ?? 'null').passphrase, 'ada-secret');
  assert.equal(JSON.parse(entries.get(unlockServerFor('Grace')) ?? 'null').passphrase, 'grace-secret');
  assert.equal(enrolledAgent(), 'Grace', 'the latest enrolment is the active one');
});

test('a cancelled or failed enrolment stores nothing', async () => {
  const cancelled = fakePort({ authFails: 'userCancel' });
  await assert.rejects(enrollBiometric('Ada', 'nope', cancelled.port), (e) => e instanceof BiometricError && e.cancelled);
  assert.equal(cancelled.entries.size, 0);
  assert.equal(enrolledAgent(), null);

  const locked = fakePort({ authFails: 'biometryLockout' });
  await assert.rejects(enrollBiometric('Ada', 'nope', locked.port), /passcode/);
  assert.equal(locked.entries.size, 0);

  // A device with nothing enrolled cannot be enrolled on: say so instead of prompting.
  const none = fakePort({ available: false });
  await assert.rejects(enrollBiometric('Ada', 'nope', none.port), /No fingerprint or face/);
  assert.deepEqual(none.calls, ['checkBiometry']);
});

test('unlocking proves who it is, then reads; cancelling returns nothing and no error', async () => {
  const f = fakePort();
  await enrollBiometric('Ada', 'correct horse', f.port);
  assert.deepEqual(await unlockWithBiometric(f.port), { name: 'Ada', passphrase: 'correct horse' });

  f.failPrompt('userCancel');
  f.calls.length = 0;
  assert.equal(await unlockWithBiometric(f.port), null, 'they can type it instead');
  assert.deepEqual(f.calls, ['checkBiometry', 'authenticate'], 'a cancelled prompt never even reads the store');
  assert.equal(f.entries.has(unlockServerFor('Ada')), true, 'and nothing was removed');
});

test('a failed scan is reported, and releases no secret', async () => {
  const f = fakePort();
  await enrollBiometric('Ada', 'correct horse', f.port);
  f.failPrompt('authenticationFailed');
  await assert.rejects(unlockWithBiometric(f.port), (e) => e instanceof BiometricError && !e.cancelled && /did not match/.test(e.message));
});

test('an unreadable or missing store entry is an error, not a silent empty unlock', async () => {
  const { port, entries } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  entries.set(unlockServerFor('Ada'), JSON.stringify({ name: 'Ada' }));
  await assert.rejects(unlockWithBiometric(port), /unreadable/);
  entries.delete(unlockServerFor('Ada'));
  await assert.rejects(unlockWithBiometric(port), /no stored passphrase/);
});

test('with nothing enrolled, or no plugins, unlocking is a no-op', async () => {
  assert.equal(await unlockWithBiometric(fakePort().port), null, 'nothing enrolled');
  const { port } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  assert.equal(await unlockWithBiometric(null), null, 'no plugins on this device');
});

test('enrolling without plugins, or without a name, is refused rather than half-done', async () => {
  await assert.rejects(enrollBiometric('Ada', 'correct horse', null), /cannot do biometric unlock/);
  const { port, entries } = fakePort();
  await assert.rejects(enrollBiometric('', 'correct horse', port), /cannot do biometric unlock/);
  assert.equal(entries.size, 0);
});

test('turning it off removes the keystore entry, and the passphrase remains the way in', async () => {
  const { port, entries } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  await forgetBiometric(port);
  assert.equal(enrolledAgent(), null);
  assert.equal(entries.size, 0);
  assert.equal(await unlockWithBiometric(port), null, 'no one-touch unlock any more — type the passphrase');
});

