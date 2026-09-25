/**
 * Generated instance secrets.
 *
 * The one-shot `init` service writes these to the `secrets` volume before any
 * other service starts, so operators never create or handle them. Postgres and
 * Redis read their passwords from the same volume.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SECRET_NAMES = [
  'postgres_password',
  'redis_password',
  'session_secret',
  'community_key_secret',
  'setup_code',
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

function generate(name: SecretName): string {
  // The setup code is typed by a person: 20 characters from an unambiguous alphabet.
  if (name === 'setup_code') {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(20);
    const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    return code.match(/.{1,5}/g)!.join('-');
  }
  return randomBytes(32).toString('base64url');
}

/** Written when setup completes, so a configured instance never gets a new setup code. */
const SETUP_COMPLETE_MARKER = 'setup_complete';

/** Create any missing secrets. Existing secrets are never overwritten. Returns the names created. */
export function initSecrets(secretsDir: string): SecretName[] {
  mkdirSync(secretsDir, { recursive: true });
  const setupComplete = existsSync(join(secretsDir, SETUP_COMPLETE_MARKER));
  const created: SecretName[] = [];
  for (const name of SECRET_NAMES) {
    if (name === 'setup_code' && setupComplete) continue;
    const file = join(secretsDir, name);
    if (existsSync(file)) continue;
    writeFileSync(file, generate(name), { mode: 0o644 });
    // 0644: the Postgres and Redis containers read their passwords as non-root users.
    // The volume is mounted only into this stack's own containers.
    chmodSync(file, 0o644);
    created.push(name);
  }
  return created;
}

export function readSecret(secretsDir: string, name: SecretName): string {
  const file = join(secretsDir, name);
  if (!existsSync(file)) {
    throw new Error(`secret "${name}" missing in ${secretsDir}; the init service should have created it`);
  }
  return readFileSync(file, 'utf8').trim();
}

export function readOptionalSecret(secretsDir: string, name: SecretName): string | null {
  const file = join(secretsDir, name);
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
}

/** The setup code is single-use: removed (and never regenerated) once the instance is configured. */
export function destroySetupCode(secretsDir: string): void {
  writeFileSync(join(secretsDir, SETUP_COMPLETE_MARKER), new Date().toISOString(), { mode: 0o644 });
  rmSync(join(secretsDir, 'setup_code'), { force: true });
}
