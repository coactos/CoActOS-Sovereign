/**
 * The file that holds this phone's identity key, locked with the person's passphrase.
 *
 * Phones set up before version 1.0.14 have it unlocked. It is locked the first time the person
 * opens the app with the passphrase after that: the locked file is written beside it, read back
 * and compared, and only then put in its place, so there is never a moment without a good one.
 *
 * Runs in the embedded agent only (Node). `derive` makes the 32-byte key (Argon2id on a phone).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ROOT_SEED_KEY, type SecretStore } from '@coactos/vta-core';

type Secrets = Record<string, string>;
interface Locked { locked: 1; salt: string; nonce: string; data: string }
export type DeriveKey = (passphrase: string, salt: Uint8Array) => Promise<Uint8Array>;

const TAG = 16;
const AAD = Buffer.from('coactos-secrets/1');
const isLocked = (x: unknown): x is Locked => (x as Locked | null)?.locked === 1;

/** Null when there is none. A file that is there but can't be read is an error: it must never be taken for "no key" and written over. */
function readFile(path: string): Locked | Secrets | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  try { return JSON.parse(text) as Locked | Secrets; } catch { throw new Error('The file with this phone’s key is damaged.'); }
}

/** Whether the file holds an identity's key, locked or not. */
export function holdsKey(path: string): boolean {
  try { const f = readFile(path); return isLocked(f) || Boolean(f?.[ROOT_SEED_KEY]); } catch { return true; }
}

function lock(secrets: Secrets, key: Uint8Array, salt: Uint8Array): Locked {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG });
  c.setAAD(AAD);
  const data = Buffer.concat([c.update(JSON.stringify(secrets), 'utf8'), c.final(), c.getAuthTag()]);
  return { locked: 1, salt: Buffer.from(salt).toString('base64'), nonce: nonce.toString('base64'), data: data.toString('base64') };
}

function unlock(file: Locked, key: Uint8Array): Secrets {
  const data = Buffer.from(file.data, 'base64');
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(file.nonce, 'base64'), { authTagLength: TAG });
    d.setAAD(AAD);
    d.setAuthTag(data.subarray(-TAG));
    return JSON.parse(Buffer.concat([d.update(data.subarray(0, -TAG)), d.final()]).toString('utf8')) as Secrets;
  } catch { throw new Error('This passphrase does not open the key on this phone.'); }
}

export class KeyVault {
  #held: { key: Uint8Array; salt: Uint8Array } | null = null;
  readonly #path: string;
  readonly #derive: DeriveKey;

  constructor(path: string, derive: DeriveKey) { this.#path = path; this.#derive = derive; }

  /** Open it with the passphrase, and lock it if it was not locked yet. Call once the passphrase is known to be right. */
  async open(passphrase: string): Promise<void> {
    const file = readFile(this.#path);
    if (isLocked(file)) {
      const salt = Buffer.from(file.salt, 'base64');
      const key = await this.#derive(passphrase, salt);
      unlock(file, key);
      this.#held = { key, salt };
      return;
    }
    const salt = randomBytes(16);
    this.#held = { key: await this.#derive(passphrase, salt), salt };
    if (file && Object.keys(file).length) this.#write(file);
  }

  get isOpen(): boolean { return this.#held !== null; }

  /** Forget the key: the vault is locked again. */
  close(): void { this.#held = null; }

  /** The file for a restore to put in place, whatever is there now. The vault is open for it from here on. */
  async seal(passphrase: string, secrets: Secrets): Promise<Uint8Array> {
    const salt = randomBytes(16);
    this.#held = { key: await this.#derive(passphrase, salt), salt };
    return new TextEncoder().encode(JSON.stringify(lock(secrets, this.#held.key, salt)));
  }

  /** What the identity reads and writes its key with. */
  store(): SecretStore {
    const change = (fn: (s: Secrets) => void) => { const s = this.#read(); fn(s); this.#write(s); };
    return {
      // A damaged file counts as no key: then the 24 words put it back.
      has: async (k) => { try { const f = readFile(this.#path); return isLocked(f) || Boolean(f?.[k]); } catch { return false; } },
      get: async (k) => (readFile(this.#path) ? this.#read()[k] ?? null : null),
      set: async (k, v) => change((s) => { s[k] = v; }),
      delete: async (k) => change((s) => { delete s[k]; }),
    };
  }

  #need() {
    if (!this.#held) throw new Error('Unlock the app first.');
    return this.#held;
  }

  /** Needs the passphrase even while the file is not locked yet, so that nothing works on one phone and not on the next. */
  #read(): Secrets {
    const { key } = this.#need();
    const f = readFile(this.#path);
    return isLocked(f) ? unlock(f, key) : f ?? {};
  }

  #write(secrets: Secrets): void {
    const { key, salt } = this.#need();
    const tmp = `${this.#path}.new`;
    mkdirSync(dirname(this.#path), { recursive: true });
    try {
      writeFileSync(tmp, JSON.stringify(lock(secrets, key, salt)), { mode: 0o600 });
      const fd = openSync(tmp, 'r+');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      if (JSON.stringify(unlock(readFile(tmp) as Locked, key)) !== JSON.stringify(secrets)) throw new Error('This phone’s key could not be saved.');
      renameSync(tmp, this.#path);
    } finally { rmSync(tmp, { force: true }); }
  }
}
