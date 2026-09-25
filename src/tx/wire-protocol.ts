/**
 * Wire Protocol — transaction coordination messages over TSP.
 *
 * These message types are additive on the existing ProtocolMessage envelope
 * (protocol, correlationId, payload). They coexist with the legacy
 * name_register_prepare / name_register_commit / etc. messages.
 *
 * The existing _prepare/_commit/_abort suffixes are mapped as a legacy
 * compatibility layer — TspRequestStateMachine continues to work, but new
 * code uses these transaction coordinator wire messages directly.
 */

import type { Operation, Outcome, Vote } from './types.js';

// ---------------------------------------------------------------------------
// Wire message types
// ---------------------------------------------------------------------------

/** Coordinator → Participant: Phase 1 — reserve, durably vote. */
export interface TxPrepareMessage {
  kind: 'tx_prepare';
  txId: string;
  operations: Operation[];
}

/** Participant → Coordinator: Phase 1 result. */
export interface TxPrepareResultMessage {
  kind: 'tx_prepare_result';
  txId: string;
  vote: Vote;
  /** Opaque token the coordinator echoes in commit/abort for verification. */
  prepareToken?: string;
}

/** Coordinator → Participant: Phase 2 — finalize. */
export interface TxCommitMessage {
  kind: 'tx_commit';
  txId: string;
  prepareToken?: string;
}

/** Participant → Coordinator: Phase 2 result. */
export interface TxCommitResultMessage {
  kind: 'tx_commit_result';
  txId: string;
  ok: boolean;
  reason?: string;
}

/** Coordinator → Participant: Roll back / compensate. */
export interface TxAbortMessage {
  kind: 'tx_abort';
  txId: string;
  prepareToken?: string;
}

/** Participant → Coordinator: Abort acknowledged. */
export interface TxAbortResultMessage {
  kind: 'tx_abort_result';
  txId: string;
  ok: boolean;
}

/** Coordinator → Participant (or P → C): "What was the outcome?" */
export interface TxInquiryMessage {
  kind: 'tx_inquiry';
  txId: string;
}

/** Response to inquiry. */
export interface TxInquiryResultMessage {
  kind: 'tx_inquiry_result';
  txId: string;
  outcome: Outcome;
}

/**
 * Coordinator → Participant: read-only query.
 *
 * Provides a data-return channel for operations that do not change state
 * (name_resolve, identity_lookup, vtc_list, membership_sync). This keeps such
 * operations inside the transaction coordinator subsystem rather than falling
 * back to a direct, non-durable request/response path.
 */
export interface TxQueryMessage {
  kind: 'tx_query';
  txId: string;
  /** The operation the participant should evaluate (e.g. 'name_resolve'). */
  op: string;
  params?: Record<string, unknown>;
}

/** Participant → Coordinator: read-only query result. */
export interface TxQueryResultMessage {
  kind: 'tx_query_result';
  txId: string;
  data?: unknown;
  error?: string;
}

/** Bidirectional: progress/status broadcast (monitorable). */
export interface TxStatusMessage {
  kind: 'tx_status';
  txId: string;
  state: string;
  detail?: string;
}

/** Union of all transaction wire messages. */
export type TxWireMessage =
  | TxPrepareMessage
  | TxPrepareResultMessage
  | TxCommitMessage
  | TxCommitResultMessage
  | TxAbortMessage
  | TxAbortResultMessage
  | TxInquiryMessage
  | TxInquiryResultMessage
  | TxQueryMessage
  | TxQueryResultMessage
  | TxStatusMessage;

// ---------------------------------------------------------------------------
// Protocol name constants (used as the `protocol` field in ProtocolMessage)
// ---------------------------------------------------------------------------

export const TX_PROTOCOLS = {
  PREPARE: 'tx_prepare',
  PREPARE_RESULT: 'tx_prepare_result',
  COMMIT: 'tx_commit',
  COMMIT_RESULT: 'tx_commit_result',
  ABORT: 'tx_abort',
  ABORT_RESULT: 'tx_abort_result',
  INQUIRY: 'tx_inquiry',
  INQUIRY_RESULT: 'tx_inquiry_result',
  QUERY: 'tx_query',
  QUERY_RESULT: 'tx_query_result',
  STATUS: 'tx_status',
} as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Check if a protocol string is a transaction coordinator message. */
export function isTxProtocol(protocol: string): boolean {
  return Object.values(TX_PROTOCOLS).includes(protocol as typeof TX_PROTOCOLS[keyof typeof TX_PROTOCOLS]);
}

/** Extract the txId from a wire message payload. */
export function extractTxId(payload: unknown): string | undefined {
  if (typeof payload === 'object' && payload !== null && 'txId' in payload) {
    return (payload as { txId: string }).txId;
  }
  return undefined;
}