/**
 * Delivery reliability layer (Layer 1).
 *
 *   - DurableOutbox: persist-before-send, truthful SendReceipt, retry.
 *   - DurableInbox:  persist-before-respond, idempotency-key dedup, layer receipts.
 *   - Dispatcher:    single inbound demux by correlationId.
 *   - ConnectionWatch: observable connection state (re-fires on change).
 *
 * Adapted from reference-tx/delivery.ts. The production version persists
 * outbox and inbox entries to the tx-coordinator.db SQLite database via
 * the DataSource interface, rather than using in-memory Maps.
 */

import { randomUUID } from 'node:crypto';
import type { DataSource } from '../db/data-source.js';
import type {
  ConnState,
  LayerReceipt,
  OutboxState,
  SendReceipt,
} from './types.js';

// ---------------------------------------------------------------------------
// Pluggable interfaces
// ---------------------------------------------------------------------------

/** Pluggable low-level send that returns true only when the next hop accepts the bytes. */
export type WireSend = (destination: string, payload: unknown) => Promise<boolean>;

/** A handler invoked exactly once per idempotency key. */
export type InboxHandler = (payload: unknown) => void | Promise<void>;

// ---------------------------------------------------------------------------
// ConnectionWatch
// ---------------------------------------------------------------------------

/** Minimal observable watch for connection state (re-fires on change). */
export class ConnectionWatch {
  private state: ConnState = 'down';
  private readonly subs = new Set<(s: ConnState) => void>();

  get value(): ConnState {
    return this.state;
  }

  set(value: ConnState): void {
    if (value === this.state) return; // re-fire only on change
    this.state = value;
    for (const s of this.subs) s(value);
  }

  subscribe(fn: (s: ConnState) => void): () => void {
    this.subs.add(fn);
    fn(this.state); // immediate current value
    return () => this.subs.delete(fn);
  }
}

// ---------------------------------------------------------------------------
// DurableOutbox (SQLite-backed)
// ---------------------------------------------------------------------------

/**
 * Durable outbox: persist-before-send with retry and truthful SendReceipt.
 *
 * Entries are persisted to the `tx_outbox` table in the coordinator SQLite
 * database. On reconnect, `drain()` replays all undelivered entries.
 */
export class DurableOutbox {
  private readonly ds: DataSource;
  private readonly send: WireSend;
  private readonly watch: ConnectionWatch;
  private readonly now: () => number;

  constructor(
    ds: DataSource,
    send: WireSend,
    watch: ConnectionWatch,
    now: () => number = () => Date.now(),
  ) {
    this.ds = ds;
    this.send = send;
    this.watch = watch;
    this.now = now;
  }

  /** Persist an entry, then attempt to deliver. Returns a truthful receipt. */
  async enqueue(destination: string, payload: unknown): Promise<SendReceipt> {
    const entryId = randomUUID();
    const now = this.now();

    // Persist BEFORE send
    await this.ds.run(
      `INSERT INTO tx_outbox (entry_id, destination, payload, state, attempts, deliver_by, created_at)
       VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
      entryId,
      destination,
      JSON.stringify(payload),
      now + 30_000,
      now,
    );

    console.log(`[tx-outbox] enqueued ${entryId.slice(0, 8)} → ${destination.slice(0, 12)}...`);
    return this.deliver(entryId);
  }

  private async deliver(entryId: string): Promise<SendReceipt> {
    const row = await this.ds.get<{
      entry_id: string;
      destination: string;
      payload: string;
      state: string;
      attempts: number;
    }>('SELECT entry_id, destination, payload, state, attempts FROM tx_outbox WHERE entry_id = ?', entryId);

    if (!row) return { status: 'unconfirmed', entryId };

    if (this.watch.value !== 'up') {
      return { status: 'unconfirmed', entryId };
    }

    const newAttempts = row.attempts + 1;
    await this.ds.run(
      'UPDATE tx_outbox SET attempts = ? WHERE entry_id = ?',
      newAttempts, entryId,
    );

    const payload = JSON.parse(row.payload);
    const accepted = await this.send(row.destination, payload);

    if (accepted) {
      await this.ds.run(
        "UPDATE tx_outbox SET state = 'sent' WHERE entry_id = ?",
        entryId,
      );
      console.log(`[tx-outbox] ${entryId.slice(0, 8)} accepted by next hop`);
      return { status: 'accepted', entryId };
    }

    await this.ds.run(
      "UPDATE tx_outbox SET state = 'failed' WHERE entry_id = ?",
      entryId,
    );
    console.log(`[tx-outbox] ${entryId.slice(0, 8)} failed (attempt ${newAttempts})`);
    return { status: 'unconfirmed', entryId };
  }

  /** Mark an entry delivered when a layer receipt arrives. */
  async markDelivered(entryId: string): Promise<void> {
    await this.ds.run(
      "UPDATE tx_outbox SET state = 'delivered' WHERE entry_id = ?",
      entryId,
    );
  }

  /** Retry all entries not yet delivered (e.g. on reconnect). */
  async drain(): Promise<void> {
    const rows = await this.ds.all<{ entry_id: string }>(
      "SELECT entry_id FROM tx_outbox WHERE state != 'delivered'",
    );
    if (rows.length > 0) {
      console.log(`[tx-outbox] draining ${rows.length} undelivered entry(s)`);
    }
    for (const row of rows) {
      await this.deliver(row.entry_id);
    }
  }

  async stateOf(entryId: string): Promise<OutboxState | undefined> {
    const row = await this.ds.get<{ state: string }>(
      'SELECT state FROM tx_outbox WHERE entry_id = ?',
      entryId,
    );
    return row?.state as OutboxState | undefined;
  }
}

// ---------------------------------------------------------------------------
// DurableInbox (SQLite-backed, persist-before-respond, dedup)
// ---------------------------------------------------------------------------

/**
 * Durable inbox: persist-before-respond with idempotency-key dedup.
 *
 * Keys are persisted to the `tx_inbox` table BEFORE the handler is invoked,
 * so a crash between receive and apply is recoverable — on replay the key
 * is already known and the handler is not re-invoked.
 */
export class DurableInbox {
  private readonly ds: DataSource;
  private readonly handler: InboxHandler;

  constructor(ds: DataSource, handler: InboxHandler) {
    this.ds = ds;
    this.handler = handler;
  }

  /**
   * Handle an inbound (idempotencyKey, payload). Dedups by key; a replay is
   * acknowledged without re-invoking the handler. Returns a layer receipt.
   */
  async handle(idempotencyKey: string, payload: unknown): Promise<LayerReceipt> {
    // Check if already seen (durably)
    const existing = await this.ds.get<{ delivered_at: number }>(
      'SELECT delivered_at FROM tx_inbox WHERE idempotency_key = ?',
      idempotencyKey,
    );
    if (existing) {
      return { idempotencyKey, deliveredAt: existing.delivered_at };
    }

    // Persist BEFORE respond: record the key prior to invoking the handler
    const deliveredAt = Date.now();
    await this.ds.run(
      'INSERT INTO tx_inbox (idempotency_key, delivered_at) VALUES (?, ?)',
      idempotencyKey,
      deliveredAt,
    );

    console.log(`[tx-inbox] delivering ${idempotencyKey.slice(0, 8)} (first delivery)`);
    await this.handler(payload);

    return { idempotencyKey, deliveredAt };
  }

  async hasSeen(idempotencyKey: string): Promise<boolean> {
    const row = await this.ds.get<{ delivered_at: number }>(
      'SELECT delivered_at FROM tx_inbox WHERE idempotency_key = ?',
      idempotencyKey,
    );
    return row !== null;
  }
}

// ---------------------------------------------------------------------------
// Dispatcher — single inbound demux by correlationId
// ---------------------------------------------------------------------------

interface PendingRequest {
  resolve: (payload: unknown) => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export class Dispatcher {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly send: (destination: string, msg: unknown) => Promise<void>;

  constructor(send: (destination: string, msg: unknown) => Promise<void>) {
    this.send = send;
  }

  /** Send a request with a correlation id and await the correlated reply. */
  async request(destination: string, msg: unknown, timeoutMs = 30_000): Promise<unknown> {
    const correlationId = randomUUID();
    const envelope = { correlationId, msg };

    const promise = new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(correlationId);
        reject(new Error(`request ${correlationId} timed out`));
      }, timeoutMs);
      this.pending.set(correlationId, { resolve, reject, timeout });
    });

    await this.send(destination, envelope);
    return promise;
  }

  /**
   * Route an inbound envelope. If it carries a correlationId matching a pending
   * request, resolve that waiter; otherwise return null for a normal handler.
   */
  handleInbound(envelope: unknown): unknown {
    const e = envelope as { correlationId?: string; msg?: unknown };
    if (e.correlationId && this.pending.has(e.correlationId)) {
      const entry = this.pending.get(e.correlationId)!;
      clearTimeout(entry.timeout);
      this.pending.delete(e.correlationId);
      entry.resolve(e.msg);
      return { __dispatched: true };
    }
    return null;
  }

  destroy(): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timeout);
      entry.reject(new Error('dispatcher shutting down'));
    }
    this.pending.clear();
  }
}