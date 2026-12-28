/**
 * What chat keeps on this phone, its keys above all, locked with a key that the embedded agent
 * holds. The agent gives it out only once the app is unlocked with the passphrase.
 *
 * What was stored before version 1.0.14 is locked the first time chat needs the key.
 */
import { gcm } from '@noble/ciphers/aes.js';
import type { ChatStore } from '@coactos/client-core';

const PREFIX = 'coactos-shell:chat:';
const LOCKED = 'locked1:';
const NONCE = 12;

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const base64 = (u: Uint8Array) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
const utf8 = new TextEncoder();

/** Bound to where it is kept, so that one value cannot be put in another's place. */
function lock(key: Uint8Array, name: string, value: string): string {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
  const data = gcm(key, nonce, utf8.encode(name)).encrypt(utf8.encode(value));
  const out = new Uint8Array(NONCE + data.length);
  out.set(nonce);
  out.set(data, NONCE);
  return LOCKED + base64(out);
}

/** Null when it was locked with another key: the same as never having had it. */
function unlock(key: Uint8Array, name: string, stored: string): string | null {
  if (!stored.startsWith(LOCKED)) return stored;
  try {
    const all = bytes(stored.slice(LOCKED.length));
    return new TextDecoder().decode(gcm(key, all.slice(0, NONCE), utf8.encode(name)).decrypt(all.slice(NONCE)));
  } catch { return null; }
}

export class ChatVault {
  #key: Promise<Uint8Array> | null = null;
  readonly #askKey: () => Promise<string>;
  readonly #storage: () => Storage;

  constructor(askKey: () => Promise<string>, storage: () => Storage = () => localStorage) { this.#askKey = askKey; this.#storage = storage; }

  /** Asked for once, and again after it failed. */
  #ready(): Promise<Uint8Array> {
    this.#key ??= (async () => {
      const key = bytes(await this.#askKey());
      this.#lockWhatIsNot(key);
      return key;
    })().catch((e) => { this.#key = null; throw e; });
    return this.#key;
  }

  #lockWhatIsNot(key: Uint8Array): void {
    const s = this.#storage();
    for (const name of Array.from({ length: s.length }, (_, i) => s.key(i)!).filter((n) => n.startsWith(PREFIX))) {
      const value = s.getItem(name);
      // Full: it stays readable as it was, and is tried again at the next start.
      if (value !== null && !value.startsWith(LOCKED)) try { s.setItem(name, lock(key, name, value)); } catch { /* full */ }
    }
  }

  store(instance: string): ChatStore {
    const at = (k: string) => `${PREFIX}${instance}:${k}`;
    return {
      get: async (k) => {
        const key = await this.#ready();
        const stored = this.#storage().getItem(at(k));
        return stored === null ? null : unlock(key, at(k), stored);
      },
      set: async (k, v) => {
        const key = await this.#ready();
        try { this.#storage().setItem(at(k), lock(key, at(k), v)); } catch { /* full */ }
      },
    };
  }
}
