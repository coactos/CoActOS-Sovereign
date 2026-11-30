/**
 * DataSource over expo-sqlite, so the trust stack's repositories
 * (src/db/repositories/*) run unchanged against the on-device trust DB.
 *
 * Semantics follow src/db/sqlite-data-source.ts: `?` placeholders, foreign
 * keys on, WAL journal, and transactions that roll back when the callback throws.
 */
import type { SQLiteDatabase, SQLiteBindValue } from 'expo-sqlite';
import type { DataSource, QueryResult } from '@p2p-trust-stack/core/db/data-source.js';

type Bindable = SQLiteBindValue;

function toBind(params: unknown[]): Bindable[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    // The trust stack binds blobs as Buffer (a Uint8Array subclass from the
    // `buffer` polyfill on devices). expo-sqlite's native binding blocks the
    // JS thread on those, so hand it a plain, exact-size Uint8Array copy.
    if (ArrayBuffer.isView(p)) return Uint8Array.prototype.slice.call(new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
    return p as Bindable;
  });
}

export class ExpoSqliteDataSource implements DataSource {
  readonly #db: SQLiteDatabase;
  readonly #inTransaction: boolean;

  private constructor(db: SQLiteDatabase, inTransaction = false) {
    this.#db = db;
    this.#inTransaction = inTransaction;
  }

  /** Open (or create) a database and apply the pragmas the trust stack relies on. */
  static async open(
    openDatabaseAsync: (name: string) => Promise<SQLiteDatabase>,
    name: string,
  ): Promise<ExpoSqliteDataSource> {
    const db = await openDatabaseAsync(name);
    await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    return new ExpoSqliteDataSource(db);
  }

  async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
    return this.#db.getAllAsync<T>(sql, toBind(params));
  }

  async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | null> {
    return (await this.#db.getFirstAsync<T>(sql, toBind(params))) ?? null;
  }

  async run(sql: string, ...params: unknown[]): Promise<QueryResult> {
    const r = await this.#db.runAsync(sql, toBind(params));
    return { changes: r.changes, lastInsertRowid: r.lastInsertRowId };
  }

  async exec(sql: string): Promise<void> {
    await this.#db.execAsync(sql);
  }

  async transaction<T>(fn: (ds: DataSource) => Promise<T>): Promise<T> {
    // Already inside a transaction: join it rather than nesting.
    if (this.#inTransaction) return fn(this);
    let result!: T;
    // Exclusive transactions keep other async queries on this connection out
    // of the transaction; the callback receives a DataSource bound to it.
    await this.#db.withExclusiveTransactionAsync(async (txn) => {
      result = await fn(new ExpoSqliteDataSource(txn, true));
    });
    return result;
  }

  async close(): Promise<void> {
    await this.#db.closeAsync();
  }
}
