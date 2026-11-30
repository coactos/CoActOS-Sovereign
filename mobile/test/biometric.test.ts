/**
 * Biometric unlock (D-25): the passphrase stays the base, the OS keystore holds a copy
 * behind a biometric gate, and every failure path leaves the passphrase as the way in.
 *
 * What is tested here is our policy on top of the plugin (`capacitor-native-biometric`,
 * pinned in `device-shell/package.json`): the order of operations on enrolment, the
 * namespacing per identity, cancellation vs failure, and that nothing secret is written
 * anywhere except the keystore.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  BiometricError, biometricSupport, enrolledAgent, enrollBiometric, forgetBiometric, unlockServerFor,
  unlockWithBiometric, type BiometricPort,
} from '../src/biometric.ts';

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
function fakePort(opts: { biometryType?: number; available?: boolean; verifyFails?: number; getFails?: number } = {}) {
  const entries = new Map<string, { username: string; password: string }>();
  const calls: string[] = [];
  const port: BiometricPort = {
    isAvailable: async () => { calls.push('isAvailable'); return { isAvailable: opts.available !== false, biometryType: opts.biometryType ?? 2 }; },
    verifyIdentity: async () => {
      calls.push('verifyIdentity');
      if (opts.verifyFails !== undefined) throw { code: opts.verifyFails };
    },
    setCredentials: async ({ username, password, server }) => {
      calls.push('setCredentials');
      entries.set(server, { username, password });
    },
    getCredentials: async ({ server }) => {
      calls.push('getCredentials');
      if (opts.getFails !== undefined) throw { code: opts.getFails };
      const e = entries.get(server);
      if (!e) throw { code: 10 };
      return e;
    },
    deleteCredentials: async ({ server }) => { calls.push('deleteCredentials'); entries.delete(server); },
  };
  return { port, entries, calls };
}

test('support comes from the device, and a device without the plugin simply has none', async () => {
  assert.deepEqual(await biometricSupport(null), { available: false, label: 'biometrics' });
  assert.deepEqual(await biometricSupport(fakePort({ biometryType: 2 }).port), { available: true, label: 'Face ID' });
  assert.deepEqual(await biometricSupport(fakePort({ biometryType: 3 }).port), { available: true, label: 'fingerprint' });
  assert.equal((await biometricSupport(fakePort({ available: false }).port)).available, false);
  const broken: BiometricPort = { ...fakePort().port, isAvailable: async () => { throw new Error('no sensor'); } };
  assert.equal((await biometricSupport(broken)).available, false, 'an unusable plugin is not an error');
});

test('enrolment asks for the proof first, then stores the passphrase under this identity', async () => {
  const { port, entries, calls } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  assert.deepEqual(calls, ['verifyIdentity', 'setCredentials'], 'proof before storage');
  assert.deepEqual(entries.get(unlockServerFor('Ada')), { username: 'Ada', password: 'correct horse' });
  assert.equal(enrolledAgent(), 'Ada');

  // localStorage learns only which identity is enrolled — never the secret.
  assert.equal(JSON.stringify([...memory.entries()]).includes('correct horse'), false);
});

test('two identities on one device are kept apart', async () => {
  const { port, entries } = fakePort();
  await enrollBiometric('Ada', 'ada-secret', port);
  await enrollBiometric('Grace', 'grace-secret', port);
  assert.equal(entries.get(unlockServerFor('Ada'))?.password, 'ada-secret');
  assert.equal(entries.get(unlockServerFor('Grace'))?.password, 'grace-secret');
  assert.equal(enrolledAgent(), 'Grace', 'the latest enrolment is the active one');
});

test('a cancelled or failed enrolment stores nothing', async () => {
  const cancelled = fakePort({ verifyFails: 11 });
  await assert.rejects(enrollBiometric('Ada', 'nope', cancelled.port), (e) => e instanceof BiometricError && e.cancelled);
  assert.equal(cancelled.entries.size, 0);
  assert.equal(enrolledAgent(), null);

  const locked = fakePort({ verifyFails: 2 });
  await assert.rejects(enrollBiometric('Ada', 'nope', locked.port), /Too many failed attempts/);
  assert.equal(locked.entries.size, 0);
});

test('unlocking returns the stored passphrase; cancelling returns nothing and no error', async () => {
  const { port } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  assert.deepEqual(await unlockWithBiometric(port), { name: 'Ada', passphrase: 'correct horse' });

  const cancelled = fakePort({ getFails: 11 });
  await enrollBiometric('Ada', 'correct horse', cancelled.port);
  assert.equal(await unlockWithBiometric(cancelled.port), null, 'they can type it instead');
});

test('a failed scan is reported, and releases no secret', async () => {
  const { port } = fakePort({ getFails: 2 });
  await enrollBiometric('Ada', 'correct horse', port);
  await assert.rejects(unlockWithBiometric(port), (e) => e instanceof BiometricError && !e.cancelled && /passcode/.test(e.message));
});

test('with nothing enrolled, or no plugin, unlocking is a no-op', async () => {
  assert.equal(await unlockWithBiometric(fakePort().port), null, 'nothing enrolled');
  const { port } = fakePort();
  await enrollBiometric('Ada', 'correct horse', port);
  assert.equal(await unlockWithBiometric(null), null, 'no plugin on this device');
});

test('enrolling without a plugin, or without a name, is refused rather than half-done', async () => {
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

