/**
 * Globals the portable trust stack expects, installed before any of it loads.
 *
 * Import this FIRST in the app entry (before `@coactos/vta-core`). Randomness
 * is injected by the host (e.g. expo-crypto) so vta-core has no Expo dependency.
 * Each polyfill is installed only when the platform lacks it.
 */
import { Buffer } from 'buffer';
import { subtleHmacHkdf } from './shims/subtle-hmac-hkdf.js';

export interface DeviceRandomness {
  getRandomValues<T extends ArrayBufferView | null>(array: T): T;
  randomUUID(): string;
}

export interface InstalledPolyfills {
  buffer: boolean;
  getRandomValues: boolean;
  randomUUID: boolean;
  subtle: boolean;
}

export function installDevicePolyfills(randomness: DeviceRandomness): InstalledPolyfills {
  const g = globalThis as unknown as Record<string, unknown> & { crypto?: Record<string, unknown> };
  const installed: InstalledPolyfills = { buffer: false, getRandomValues: false, randomUUID: false, subtle: false };

  if (typeof g.Buffer === 'undefined') {
    g.Buffer = Buffer;
    installed.buffer = true;
  }
  if (typeof g.crypto === 'undefined') {
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  }
  const c = g.crypto as Record<string, unknown>;
  if (typeof c.getRandomValues !== 'function') {
    c.getRandomValues = randomness.getRandomValues;
    installed.getRandomValues = true;
  }
  if (typeof c.randomUUID !== 'function') {
    c.randomUUID = randomness.randomUUID;
    installed.randomUUID = true;
  }
  if (typeof c.subtle === 'undefined') {
    c.subtle = subtleHmacHkdf;
    installed.subtle = true;
  }
  return installed;
}
