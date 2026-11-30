/**
 * App database: SQLite (node:sqlite), behind a pg-compatible surface.
 *
 * CoActOS app data is SQLite (docs/plan.md §6) — device *and* instance. This
 * implements the subset of the `pg` API the services use, so their SQL stays as
 * written:
 *   - `$N` placeholders → `?` (the param array is reordered to match)
 *   - the `app.` schema qualifier is stripped (SQLite has no schemas)
 *   - `::type` casts are dropped; `now()` → `unixepoch()`; `interval '…'` → seconds
 *   - `x = ANY($n)` (a JS array param) → `x IN (SELECT value FROM json_each(?))`
 *   - bound params are normalized (Date → epoch seconds, boolean → 0/1, object/array → JSON)
 *   - typed columns are coerced back to Postgres-shaped values on read
 *
 * The declared column types in the migrations (`timestamptz`, `boolean`, `jsonb`,
 * `bytea`) are kept *as metadata* — SQLite accepts them — so the reader knows how
 * to coerce.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const CAST_RE = /::\s*(int|integer|bigint|smallint|text|varchar|char|boolean|bool|jsonb|json|uuid|float8|float|double\s+precision|numeric(?:\s*\(\s*\d+\s*,\s*\d+\s*\))?|timestamptz|timestamp|bytea|real)/gi;
const INTERVAL_RE = /([\w.$()]+)\s*([+-])\s*interval\s*'(\d+)\s*(second|minute|hour|day|week|month|year)s?'/gi;
const ANY_RE = /\bANY\(\s*\$(\d+)\s*\)/gi;

const UNIT_SECONDS: Record<string, number> = {
  second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000,
};

/** `x = ANY($n)` in the source (its param is an array → JSON for json_each). */
function jsonArrayParams(sql: string): Set<number> {
  const idx = new Set<number>();
  for (const m of sql.matchAll(ANY_RE)) idx.add(Number(m[1]));
  return idx;
}

/** Rewrite Postgres-isms to SQLite (except `$N`, handled with the params). */
function stripDialect(sql: string): string {
  return sql
    .replace(/\bapp\./g, '')
    .replace(/\bFOR\s+(NO\s+KEY\s+UPDATE|KEY\s+SHARE|UPDATE|SHARE)\b/gi, '')
    .replace(/\bLIMIT\s+ALL\b/gi, '')
    // timestamps are stored as epoch seconds, so `to_timestamp(x)` is just `x`.
    .replace(/\bto_timestamp\s*\(/gi, '(')
    .replace(/\bextract\s*\(\s*epoch\s+from\s+([^)]*)\)/gi, '($1)')
    .replace(/\bcardinality\s*\(/gi, 'json_array_length(')
    .replace(/\bGREATEST\s*\(/gi, 'max(')
    .replace(/\bLEAST\s*\(/gi, 'min(')
    .replace(/\bjson_agg\s*\(/gi, 'json_group_array(')
    .replace(/\bstring_agg\s*\(/gi, 'group_concat(')
    .replace(CAST_RE, '')
    .replace(/\bnow\(\)/gi, 'unixepoch()')
    .replace(INTERVAL_RE, (_m, lhs: string, op: string, n: string, unit: string) =>
      `(${lhs} ${op} ${Number(n) * UNIT_SECONDS[unit.toLowerCase()]})`);
}

/** A bound value node:sqlite can take (Date/boolean/object are not bindable). */
function bindable(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return Math.floor(v.getTime() / 1000);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v); // jsonb columns and `= ANY($n)` arrays
}

/** `$1..$n` → `?`, reordering params to match appearance (string literals skipped). */
function rewriteParams(sql: string, params: readonly unknown[], jsonIdx: Set<number>): { sql: string; params: unknown[] } {
  let out = '';
  const values: unknown[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      const end = sql.indexOf("'", i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '$' && /\d/.test(sql[i + 1] ?? '')) {
      let j = i + 1;
      while (j < sql.length && /\d/.test(sql[j])) j += 1;
      const n = Number(sql.slice(i + 1, j));
      const value = jsonIdx.has(n) ? JSON.stringify(params[n - 1] ?? []) : bindable(params[n - 1]);
      values.push(value);
      out += '?';
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { sql: out, params: values };
}

/** Post-process `ANY(?)` (now positional) into the json_each form. */
function expandAny(sql: string): string {
  return sql
    .replace(/=\s*ANY\(\s*\?\s*\)/gi, 'IN (SELECT value FROM json_each(?))')
    .replace(/\bANY\(\s*\?\s*\)/gi, 'IN (SELECT value FROM json_each(?))');
}

export interface RewrittenQuery { sql: string; params: unknown[] }
export function toSqlite(sql: string, params: readonly unknown[] = []): RewrittenQuery {
  const jsonIdx = jsonArrayParams(sql);
  const stripped = stripDialect(sql);
  const rewritten = rewriteParams(stripped, params, jsonIdx);
  return { sql: expandAny(rewritten.sql), params: rewritten.params };
}

// ── the reader: coerce SQLite values back to Postgres-shaped ones ───────────

/** Columns that need coercion win over plain ones when a name appears in several tables. */
function typePriority(ty: string): number {
  if (ty.includes('bool')) return 5;
  if (ty.includes('timestamp') || ty === 'date') return 4;
  if (ty.includes('json')) return 3;
  if (ty.includes('bytea')) return 2;
  return 1;
}

/** column name → declared type, read from the schema (the migrations keep pg type names). */
function columnTypes(raw: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>();
  const objects = raw.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all() as { name: string }[];
  for (const o of objects) {
    const cols = raw.prepare(`PRAGMA table_info(${JSON.stringify(o.name)})`).all() as { name: string; type: string }[];
    for (const c of cols) {
      const ty = (c.type ?? '').toLowerCase();
      if (!ty) continue;
      const current = map.get(c.name);
      if (!current || typePriority(ty) > typePriority(current)) map.set(c.name, ty);
    }
  }
  return map;
}

function coerce(ty: string | undefined, v: unknown): unknown {
  if (v === null || v === undefined || !ty) return v;
  if (ty.includes('bool')) return v === 1 || v === true || v === '1' || v === 't' || v === 'true';
  if (ty.includes('timestamp') || ty === 'date') {
    if (typeof v === 'number') return new Date(v * 1000);
    if (typeof v === 'string') return new Date(v);
    return v;
  }
  if (ty.includes('json')) {
    if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
    return v;
  }
  if (ty.includes('bytea')) return v instanceof Uint8Array ? Buffer.from(v) : v;
  return v;
}

// ── the pg-compatible Db ────────────────────────────────────────────────────

export interface QueryResult<R> { rows: R[]; rowCount: number }
export interface DbClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pg's rows are `any` by default; match it
  query<R = any>(text: string, params?: readonly unknown[]): Promise<QueryResult<R>>;
  release(): void;
}
export interface Db {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- match pg's default row type
  query<R = any>(text: string, params?: readonly unknown[]): Promise<QueryResult<R>>;
  connect(): Promise<DbClient>;
  end(): Promise<void>;
  readonly raw: DatabaseSync;
}

const RETURNS_ROWS = /^\s*(select|pragma|with)\b/i;
const HAS_RETURNING = /\breturning\b/i;
const TX_CONTROL = /^\s*(begin|commit|rollback|end|savepoint|release)\b/i;

class SqliteDb implements Db {
  readonly raw: DatabaseSync;
  #types: Map<string, string> | null = null;

  constructor(raw: DatabaseSync) {
    this.raw = raw;
  }

  #coerceRows<R>(rows: Record<string, unknown>[]): R[] {
    this.#types ??= columnTypes(this.raw);
    const types = this.#types;
    return rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(row)) out[k] = coerce(types.get(k), row[k]);
      return out as R;
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- match pg's default row type
  async query<R = any>(text: string, params: readonly unknown[] = []): Promise<QueryResult<R>> {
    const { sql, params: values } = toSqlite(text, params);
    if (TX_CONTROL.test(sql)) { this.raw.exec(sql); return { rows: [], rowCount: 0 }; }
    const stmt = this.raw.prepare(sql);
    if (RETURNS_ROWS.test(sql) || HAS_RETURNING.test(sql)) {
      const rows = stmt.all(...(values as never[])) as Record<string, unknown>[];
      return { rows: this.#coerceRows<R>(rows), rowCount: rows.length };
    }
    const info = stmt.run(...(values as never[]));
    return { rows: [] as R[], rowCount: Number(info.changes ?? 0) };
  }

  async connect(): Promise<DbClient> {
    return { query: <R>(t: string, p?: readonly unknown[]) => this.query<R>(t, p), release: () => { /* single connection */ } };
  }

  async end(): Promise<void> {
    try { this.raw.close(); } catch { /* already closed */ }
  }
}

/** Open the app DB (SQLite). `:memory:` for tests. */
export function createSqliteDb(path: string): Db {
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON');
  raw.exec('PRAGMA journal_mode = WAL');
  return new SqliteDb(raw);
}

/** SQLite opens synchronously — nothing to wait for (kept for pg parity). */
export async function waitForDatabase(_db: Db): Promise<void> { /* no-op */ }

// ── migrations ──────────────────────────────────────────────────────────────

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

/**
 * Rewrite a Postgres migration for SQLite: drop the pg-only DDL (schemas,
 * constraint alterations), strip the `app.` qualifier, and translate `now()`.
 * The declared column types (`timestamptz`, `boolean`, `jsonb`, `bytea`) are kept
 * *as metadata* — SQLite accepts them, and the reader uses them to coerce.
 */
export function toSqliteDdl(text: string): string {
  return text
    .replace(/CREATE\s+SCHEMA[^;]*;/gi, '')
    .replace(/ALTER\s+TABLE[^;]*DROP\s+CONSTRAINT[^;]*;/gi, '')
    .replace(/ALTER\s+TABLE[^;]*ADD\s+CONSTRAINT[^;]*;/gi, '')
    .replace(/\bapp\./gi, '')
    .replace(/DEFAULT\s+now\(\)/gi, 'DEFAULT (unixepoch())')
    .replace(/\bnow\(\)/gi, 'unixepoch()')
    .replace(/\bsmallint\b/gi, 'integer')
    .replace(/\bbigserial\b/gi, 'integer')
    .replace(/\bserial\b/gi, 'integer');
}

/** Apply the server migrations to a SQLite app DB, under a transaction per file. */
export function migrateSqlite(db: Db, migrationsDir = MIGRATIONS_DIR): string[] {
  const raw = db.raw;
  raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))');
  const done = new Set(
    (raw.prepare('SELECT filename FROM schema_migrations').all() as { filename: string }[]).map((r) => r.filename),
  );
  const applied: string[] = [];
  for (const filename of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(filename)) continue;
    const sql = toSqliteDdl(readFileSync(join(migrationsDir, filename), 'utf8'));
    raw.exec('BEGIN');
    try {
      raw.exec(sql);
      raw.prepare('INSERT INTO schema_migrations (filename) VALUES (?)').run(filename);
      raw.exec('COMMIT');
      applied.push(filename);
    } catch (err) {
      raw.exec('ROLLBACK');
      throw new Error(`App DB migration failed: ${filename}: ${(err as Error).message}`);
    }
  }
  return applied;
}
