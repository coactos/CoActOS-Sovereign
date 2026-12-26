/** What the service remembers: its agents, their sealed secrets, what they have already seen, and every run with its cost. */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface AgentRow {
  id: string;
  name: string;
  about: string;
  /** The organization's server. Null until the agent has asked to join. */
  instance: string | null;
  model: string;
  instructions: string;
  /** An agent made at the runner by hand, used instead of `model` and `instructions`. */
  existing: string | null;
  run_cents: number;
  month_cents: number;
  schedule: string | null;
  /** '' none, 'any', or sites with commas between them. */
  web: string;
  /** Stopped here by whoever runs the service, or after too many failures. */
  held: number;
  /** Asked to work now. */
  wake: number;
  next_at: number | null;
  /** When to look for work again. */
  look_at: number;
  fails: number;
  note: string;
  sealed_key: Uint8Array;
  access: string | null;
  /** What its sponsor was last told, to not repeat it. */
  told: string | null;
  created_at: number;
  /** Its number at the organization's server, when it is on that server's list. */
  order_id: string | null;
  /** The settings it works with, as numbered there. */
  version: number;
  /** 1: its settings were changed here since, which that server is still to hear. */
  edited: number;
}

/** An organization whose members can get agents from this service in the app. */
export interface HostRow {
  instance: string;
  slots: number;
  most_run_cents: number;
  most_month_cents: number;
  sealed_token: Uint8Array;
  next_at: number;
  note: string;
  /** 1: its limits come from the control plane. */
  managed: number;
}

/** `starting`: it may or may not have begun at the runner. The last four are how a run ended. */
export type RunState = 'starting' | 'working' | 'done' | 'limit' | 'failed' | 'stopped';
export interface RunRow {
  id: string;
  agent_id: string;
  agent_name: string;
  state: RunState;
  why: string;
  started_at: number;
  ended_at: number | null;
  ref: string | null;
  limit_cents: number;
  cost_cents: number | null;
  /** What it was woken for, marked as seen once it has worked. */
  seen: string;
  signed_in_at: number;
  /** Why it was told to stop, if it was. */
  stopping: string | null;
  error: string | null;
  cleared: number;
  /** The organization it worked for. */
  instance: string | null;
}

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  // The wait comes first: a command may open this while the service or another command is closing it.
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      about        TEXT NOT NULL DEFAULT '',
      instance     TEXT,
      model        TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      existing     TEXT,
      run_cents    INTEGER NOT NULL CHECK (run_cents > 0),
      month_cents  INTEGER NOT NULL CHECK (month_cents >= 0),
      schedule     TEXT,
      web          TEXT NOT NULL DEFAULT '',
      held         INTEGER NOT NULL DEFAULT 0,
      wake         INTEGER NOT NULL DEFAULT 0,
      next_at      INTEGER,
      look_at      INTEGER NOT NULL DEFAULT 0,
      fails        INTEGER NOT NULL DEFAULT 0,
      note         TEXT NOT NULL DEFAULT '',
      sealed_key   BLOB NOT NULL,
      access       TEXT,
      told         TEXT,
      created_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS secrets (
      agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
      name     TEXT NOT NULL,
      sealed   BLOB NOT NULL,
      PRIMARY KEY (agent_id, name)
    );
    CREATE TABLE IF NOT EXISTS seen (
      agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
      key      TEXT NOT NULL,
      PRIMARY KEY (agent_id, key)
    );
    -- Runs stay when an agent is removed: they are the record of what was spent.
    CREATE TABLE IF NOT EXISTS runs (
      id           TEXT PRIMARY KEY,
      agent_id     TEXT NOT NULL,
      agent_name   TEXT NOT NULL,
      state        TEXT NOT NULL,
      why          TEXT NOT NULL,
      started_at   INTEGER NOT NULL,
      ended_at     INTEGER,
      ref          TEXT,
      limit_cents  INTEGER NOT NULL,
      cost_cents   INTEGER,
      seen         TEXT NOT NULL,
      signed_in_at INTEGER NOT NULL,
      stopping     TEXT,
      error        TEXT,
      cleared      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS runs_agent ON runs (agent_id, started_at);
    -- One run at a time for each agent, whatever else goes wrong.
    CREATE UNIQUE INDEX IF NOT EXISTS runs_open ON runs (agent_id) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS hosts (
      instance         TEXT PRIMARY KEY,
      slots            INTEGER NOT NULL,
      most_run_cents   INTEGER NOT NULL,
      most_month_cents INTEGER NOT NULL,
      sealed_token     BLOB NOT NULL,
      next_at          INTEGER NOT NULL DEFAULT 0,
      note             TEXT NOT NULL DEFAULT ''
    );`);
  addColumns(db);
  return db;
}

/** What came after the first version of these tables. */
function addColumns(db: DatabaseSync): void {
  const has = (table: string, column: string) => (db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) !== undefined;
  if (has('runs', 'instance') && has('agents', 'edited') && has('hosts', 'managed')) return;
  db.exec('BEGIN IMMEDIATE'); // a command and the service may open it at the same time
  try {
    if (!has('agents', 'edited')) {
      db.exec(`ALTER TABLE agents ADD COLUMN order_id TEXT; ALTER TABLE agents ADD COLUMN version INTEGER NOT NULL DEFAULT 0; ALTER TABLE agents ADD COLUMN edited INTEGER NOT NULL DEFAULT 0;
        CREATE UNIQUE INDEX agents_order ON agents (order_id, instance) WHERE order_id IS NOT NULL;
        DROP INDEX IF EXISTS agents_name`); // two organizations may each have an agent of the same name
    }
    if (!has('runs', 'instance')) db.exec('ALTER TABLE runs ADD COLUMN instance TEXT; UPDATE runs SET instance = (SELECT instance FROM agents WHERE id = runs.agent_id)');
    if (!has('hosts', 'managed')) db.exec('ALTER TABLE hosts ADD COLUMN managed INTEGER NOT NULL DEFAULT 0');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
