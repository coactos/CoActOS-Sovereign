/**
 * The encrypted backup file a phone makes for its owner. Only the 24 words open it.
 *
 *   magic "CoActOS backup\n" ‖ version (1 byte) ‖ salt (32) ‖ key check (16) ‖ nonce (12)
 *   ‖ AES-256-GCM ciphertext ‖ SHA-256 of everything before it (32)
 *
 * - HKDF-SHA256(root seed, salt, info) gives the file's own encryption key and, from a
 *   second label, the key check. The salt is new for every file, so neither is used
 *   twice and two files from one person cannot be linked.
 * - The bytes before the ciphertext are authenticated with it. They name the format and
 *   nothing about the person.
 * - The checksum only tells an accident (a cut-off download) from other words. What
 *   stops a deliberate change is the encryption's own authentication. Every version of
 *   the format keeps the magic, the version byte and the checksum where they are.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const BACKUP_VERSION = 1;

export type BackupProblem = 'not-a-backup' | 'damaged' | 'newer' | 'other-words';

const MESSAGES: Record<BackupProblem, string> = {
  'not-a-backup': 'This is not a CoActOS backup file.',
  damaged: 'This backup file is damaged or incomplete, so nothing was restored. Try another copy of it.',
  newer: 'This backup was made by a newer version of the app. Update the app, then try again.',
  'other-words': 'These words do not open this backup. It belongs to a different identity.',
};

export class BackupFileError extends Error {
  readonly problem: BackupProblem;
  constructor(problem: BackupProblem) { super(MESSAGES[problem]); this.problem = problem; }
}

const te = new TextEncoder();
const MAGIC = te.encode('CoActOS backup\n');
const SALT = 32, CHECK = 16, NONCE = 12, TAG = 16, SUM = 32;
const HEADER = MAGIC.length + 1 + SALT + CHECK + NONCE;

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.reduce((d, v, i) => d | (v ^ b[i]), 0) === 0;
const derive = (seed: Uint8Array, salt: Uint8Array, use: 'encrypt' | 'check', length: number) => hkdf(sha256, seed, salt, te.encode(`coactos/backup/v1/${use}`), length);
const aesKey = (raw: Uint8Array, use: 'encrypt' | 'decrypt') => globalThis.crypto.subtle.importKey('raw', raw.slice(), 'AES-GCM', false, [use]);

function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export async function sealBackup(rootSeed: Uint8Array, content: Uint8Array): Promise<Uint8Array> {
  if (rootSeed.length !== 32) throw new Error('root seed must be 32 bytes');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT));
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(NONCE));
  const header = join(MAGIC, Uint8Array.of(BACKUP_VERSION), salt, derive(rootSeed, salt, 'check', CHECK), nonce);
  const key = await aesKey(derive(rootSeed, salt, 'encrypt', 32), 'encrypt');
  const body = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: header }, key, content.slice()));
  const file = join(header, body);
  return join(file, sha256(file));
}

/** Everything that can be said about a file without the words. Throws when it cannot be a whole backup of a known version. */
export function checkBackupFile(file: Uint8Array): void {
  if (!same(file.slice(0, MAGIC.length), MAGIC)) throw new BackupFileError('not-a-backup');
  const end = file.length - SUM;
  if (end <= MAGIC.length || !same(sha256(file.slice(0, end)), file.slice(end))) throw new BackupFileError('damaged');
  if (file[MAGIC.length] > BACKUP_VERSION) throw new BackupFileError('newer');
  if (file[MAGIC.length] !== BACKUP_VERSION || end < HEADER + TAG) throw new BackupFileError('damaged');
}

export async function openBackup(rootSeed: Uint8Array, file: Uint8Array): Promise<Uint8Array> {
  checkBackupFile(file);
  const at = MAGIC.length + 1;
  const salt = file.slice(at, at + SALT);
  if (!same(derive(rootSeed, salt, 'check', CHECK), file.slice(at + SALT, at + SALT + CHECK))) throw new BackupFileError('other-words');
  const header = file.slice(0, HEADER);
  const key = await aesKey(derive(rootSeed, salt, 'encrypt', 32), 'decrypt');
  try {
    return new Uint8Array(await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: file.slice(HEADER - NONCE, HEADER), additionalData: header }, key, file.slice(HEADER, file.length - SUM),
    ));
  } catch { throw new BackupFileError('damaged'); }
}
