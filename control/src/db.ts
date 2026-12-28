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
  version: string;
  pinned: number;
  upgraded_at: number | null;
  created_at: number;
  last_usage: string | null;
  last_usage_at: number | null;
  /** Part of the claim link, so that knowing the address is not enough. */
  claim_key: string;
  /** What its own server signs in with here. */
  token: string;
  /** It updates itself at night. */
  auto_update: number;
  /** It gets a release a day before the others. */
  goes_first: number;
  /** Whose night. Null: this host's. */
  time_zone: string | null;
}

export interface SignupRow {
  id: string;
  org_name: string;
  slug: string;
  email: string;
  verify_token_hash: string;
  email_verified: number;
  status: 'pending' | 'approved' | 'rejected';
  tenant_domain: string | null;
  requested_at: number;
  decided_at: number | null;
}

export interface ControlDb {
  raw: DatabaseSync;
  close(): void;
}

function addColumnIfMissing(raw: DatabaseSync, table: string, column: string, ddl: string): void {
  const cols = (raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes(column)) raw.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

/** Open the control-plane DB. Schema changes are additive (see addColumnIfMissing). */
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
      version        TEXT NOT NULL DEFAULT '1.0.0',
      pinned         INTEGER NOT NULL DEFAULT 0,
      upgraded_at    INTEGER,
      created_at     INTEGER NOT NULL DEFAULT (unixepoch()),
      last_usage     TEXT,
      last_usage_at  INTEGER
    )`);
  raw.exec(`
    CREATE TABLE IF NOT EXISTS signups (
      id                TEXT PRIMARY KEY,
      org_name          TEXT NOT NULL,
      slug              TEXT NOT NULL UNIQUE,
      email             TEXT NOT NULL,
      verify_token_hash TEXT NOT NULL,
      email_verified    INTEGER NOT NULL DEFAULT 0,
      status            TEXT NOT NULL DEFAULT 'pending',
      tenant_domain     TEXT,
      requested_at      INTEGER NOT NULL DEFAULT (unixepoch()),
      decided_at        INTEGER
    )`);
  raw.exec(`
    CREATE TABLE IF NOT EXISTS passkeys (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      public_key BLOB NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      used_at    INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash       TEXT PRIMARY KEY,
      passkey_id TEXT,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- An organization that may have hosted agents, by the address of its server.
    CREATE TABLE IF NOT EXISTS agent_orgs (
      address          TEXT PRIMARY KEY,
      slots            INTEGER NOT NULL,
      most_run_cents   INTEGER NOT NULL,
      most_month_cents INTEGER NOT NULL,
      token            TEXT NOT NULL,
      placed           INTEGER NOT NULL DEFAULT 0
    );
    -- The latest update of each organization's server.
    CREATE TABLE IF NOT EXISTS updates (
      domain       TEXT PRIMARY KEY,
      id           INTEGER NOT NULL DEFAULT 1,
      from_version TEXT NOT NULL,
      to_version   TEXT NOT NULL,
      state        TEXT NOT NULL DEFAULT 'running',
      step         TEXT NOT NULL DEFAULT 'waiting',
      error        TEXT,
      started_at   INTEGER NOT NULL DEFAULT (unixepoch()),
      ended_at     INTEGER
    );
    -- A phone's push address for one organization, found by the hash of the handle its server has.
    CREATE TABLE IF NOT EXISTS phones (
      hash     TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      token    TEXT NOT NULL,
      route    TEXT,
      used_at  INTEGER NOT NULL DEFAULT (unixepoch())
    )`);
  // Backward-compatible additive columns (no-ops on a fresh DB).
  addColumnIfMissing(raw, 'tenants', 'version', "version TEXT NOT NULL DEFAULT '1.0.0'");
  addColumnIfMissing(raw, 'tenants', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(raw, 'tenants', 'upgraded_at', 'upgraded_at INTEGER');
  addColumnIfMissing(raw, 'tenants', 'claim_key', 'claim_key TEXT');
  raw.exec("UPDATE tenants SET claim_key = lower(hex(randomblob(16))) WHERE claim_key IS NULL");
  addColumnIfMissing(raw, 'tenants', 'token', 'token TEXT');
  raw.exec("UPDATE tenants SET token = lower(hex(randomblob(32))) WHERE token IS NULL");
  addColumnIfMissing(raw, 'tenants', 'auto_update', 'auto_update INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(raw, 'tenants', 'goes_first', 'goes_first INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(raw, 'tenants', 'time_zone', 'time_zone TEXT');
  addColumnIfMissing(raw, 'updates', 'automatic', 'automatic INTEGER NOT NULL DEFAULT 0');
  return { raw, close: () => raw.close() };
}

export const TENANT_COLUMNS = 'domain, project, port, org_name, owner_email, email_verified, status, vtn_did, claimed_at, version, pinned, upgraded_at, created_at, last_usage, last_usage_at, claim_key, token, auto_update, goes_first, time_zone';

export const SIGNUP_COLUMNS = 'id, org_name, slug, email, verify_token_hash, email_verified, status, tenant_domain, requested_at, decided_at';