/**
 * How agents' keys are kept. Each agent has a key of its own that seals its secrets, and that
 * key is itself sealed with the master key, which is kept somewhere else. A copy of the
 * database is therefore of no use without the master key, and deleting an agent's sealed key
 * makes its secrets unreadable for good, in old backups too once those are gone.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Seals and opens agents' keys. `about` says whose key it is, and must be the same both times. */
export interface MasterKey {
  seal(key: Buffer, about: string): Promise<Buffer>;
  open(sealed: Buffer, about: string): Promise<Buffer>;
}

const IV = 12;
const TAG = 16;

export function seal(key: Buffer, plain: Buffer, about: string): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(about, 'utf8'));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

/** Throws if anything about it was changed, or if it belongs to something else. */
export function open(key: Buffer, sealed: Uint8Array, about: string): Buffer {
  const b = Buffer.from(sealed);
  if (b.length < IV + TAG) throw new Error('This secret is damaged.');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, IV), { authTagLength: TAG }).setAAD(Buffer.from(about, 'utf8')).setAuthTag(b.subarray(IV, IV + TAG));
  try {
    return Buffer.concat([d.update(b.subarray(IV + TAG)), d.final()]);
  } catch {
    throw new Error('This secret cannot be opened with this master key.');
  }
}

export const newKey = (): Buffer => randomBytes(32);

/**
 * A master key in a file, for trying the service on one computer. For real use the master key
 * belongs in a key service on another machine (`google-kms.ts`), so that no single break-in gets both.
 * `mayCreate`: false once there are agents, because a new key could not open their secrets.
 */
export function fileMasterKey(path: string, mayCreate: boolean): MasterKey {
  if (!existsSync(path)) {
    if (!mayCreate) throw new Error(`The master key is missing from ${path}. Without it the agents' keys cannot be opened.`);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, newKey().toString('base64'), { mode: 0o600, flag: 'wx' });
  }
  const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error(`${path} does not hold a master key.`);
  return { seal: async (k, about) => seal(key, k, about), open: async (s, about) => open(key, s, about) };
}
