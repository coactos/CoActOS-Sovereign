/** SQLite backing store for the control plane (a standalone service). */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type TenantStatus = 'provisioning' | 'pending_claim' | 'active' | 'suspended';

export interface TenantRow {
  domain: string;
  project: string;
  port: number;
  org_name: string;
  owner_email: string;
  email_verified: number;
  status: TenantStatus;
  vtn_did: string | null;
  claimed_at: number | null;
  created_at: number;
  last_usage: string | null;
  last_usage_at: number | null;
}

export interface ControlDb {
  raw: DatabaseSync;
  close(): void;
}

/**
 * Open (creating if needed) the control-plane DB. Schema changes are additive:
 * add new tables/columns here with CREATE TABLE IF NOT EXISTS / ALTER TABLE.
 */
export function openDb(path: string): ControlDb {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL');
  raw.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      domain         TEXT PRIMARY KEY,
      project        TEXT NOT NULL UNIQUE,
      port           INTEGER NOT NULL UNIQUE,
      org_name       TEXT NOT NULL,
      owner_email    TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      status         TEXT NOT NULL DEFAULT 'provisioning',
      vtn_did        TEXT,
      claimed_at     INTEGER,
      created_at     INTEGER NOT NULL DEFAULT (unixepoch()),
      last_usage     TEXT,
      last_usage_at  INTEGER
    )`);
  return { raw, close: () => raw.close() };
}

export const TENANT_COLUMNS = 'domain, project, port, org_name, owner_email, email_verified, status, vtn_did, claimed_at, created_at, last_usage, last_usage_at';