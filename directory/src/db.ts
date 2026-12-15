/** SQLite backing store for the directory (a standalone service). */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DirectoryDb {
  raw: DatabaseSync;
  close(): void;
}

/**
 * Open (creating if needed) the directory database. Schema changes are additive:
 * add new tables/columns here with CREATE TABLE IF NOT EXISTS / ALTER TABLE, never
 * edit an already-shipped definition.
 */
export function openDb(path: string): DirectoryDb {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL');
  raw.exec(`
    CREATE TABLE IF NOT EXISTS listings (
      org_did    TEXT    PRIMARY KEY,
      issuer_did TEXT    NOT NULL,
      org_name   TEXT    NOT NULL,
      domain     TEXT    NOT NULL,
      public_url TEXT    NOT NULL,
      listed_at  TEXT    NOT NULL,
      descriptor TEXT    NOT NULL,
      signature  TEXT    NOT NULL,
      signer_key TEXT    NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`);
  return { raw, close: () => raw.close() };
}