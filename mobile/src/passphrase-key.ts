/**
 * The app's side of `device-shell/www/nodejs/passphrase-key.js`: on an iPhone or iPad the
 * embedded agent has the WebView make the key from the passphrase, which is much faster here.
 * Only while the person is unlocking, and only the key goes back, inside the app.
 */
import { argon2id, argon2idAsync } from '@noble/hashes/argon2.js';

export interface Ask { id: string; salt: string; m: number; t: number; p: number; dkLen: number }

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const base64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

/** A key that is wrong would lock a new identity for good, so the arithmetic is tried on a known answer first. */
let sound: boolean | null = null;
const KNOWN = 'XrVwSV5eiR4wMZLwuLJB1J9zamGV+Kbn4/HfbDJJj+A=';
function isSound(): boolean {
  sound ??= base64(argon2id('coactos', new Uint8Array(16).fill(7), { m: 256, t: 2, p: 1, dkLen: 32 })) === KNOWN;
  return sound;
}

export async function answer(ask: Ask, passphrase: string | null): Promise<{ id: string; key: string | null }> {
  if (passphrase === null || !isSound()) return { id: ask.id, key: null };
  const key = await argon2idAsync(passphrase, bytes(ask.salt), { m: ask.m, t: ask.t, p: ask.p, dkLen: ask.dkLen });
  return { id: ask.id, key: base64(key) };
}
