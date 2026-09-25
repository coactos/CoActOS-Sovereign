/**
 * VTC List Participant — shared-core, read-only participant that lists
 * VTCs/VTNs via the transaction coordinator's query path.
 *
 * Handles 'vtc_list' queries: returns all known communities.
 *
 * This replaces the legacy vtc-list-server.ts handler, which was reached
 * through a direct TSP protocol handler rather than the coordinator.
 */

import type { DataSource } from '../../db/data-source.js';
import type { Operation, Participant, Vote, Outcome } from '../types.js';
import { listVtcs } from '../../services/vtc.js';
import * as didDocumentsRepo from '../../db/repositories/did-documents-repo.js';

export interface VtcListPayload {
  // reserved for future filters
}

/**
 * A server-side participant that answers vtc_list queries.
 *
 * This is read-only, so prepare/commit/abort are no-ops beyond recording the
 * participant state for the coordinator's durability contract.
 */
export class VtcListParticipant implements Participant {
  readonly pid: string;
  private readonly appDb: DataSource;   // YugabyteDB (application data)
  private readonly txDb: DataSource;    // SQLite (tx-coordinator.db)

  constructor(pid: string, appDb: DataSource, txDb: DataSource) {
    this.pid = pid;
    this.appDb = appDb;
    this.txDb = txDb;
  }

  handlesOperation(op: Operation): boolean {
    return op.op === 'vtc_list';
  }

  async prepare(txId: string, _operations: Operation[]): Promise<Vote> {
    await this.txDb.run(
      `INSERT OR REPLACE INTO tx_participant_state (tx_id, pid, outcome)
       VALUES (?, ?, 'prepared')`,
      txId,
      this.pid,
    );
    return 'yes';
  }

  async commit(txId: string): Promise<void> {
    await this.txDb.run(
      `UPDATE tx_participant_state SET outcome = 'committed'
       WHERE tx_id = ? AND pid = ?`,
      txId,
      this.pid,
    );
  }

  async abort(txId: string): Promise<void> {
    await this.txDb.run(
      `UPDATE tx_participant_state SET outcome = 'aborted'
       WHERE tx_id = ? AND pid = ?`,
      txId,
      this.pid,
    );
  }

  async compensate(txId: string): Promise<void> {
    await this.abort(txId);
  }

  async inquiry(txId: string): Promise<Outcome> {
    const row = await this.txDb.get<{ outcome: string }>(
      'SELECT outcome FROM tx_participant_state WHERE tx_id = ? AND pid = ?',
      txId,
      this.pid,
    );
    return (row?.outcome as Outcome) ?? 'unknown';
  }

  async query(op: string, _params?: Record<string, unknown>): Promise<unknown> {
    if (op !== 'vtc_list') {
      throw new Error(`VtcListParticipant does not handle query '${op}'`);
    }
    const vtcs = await listVtcs(this.appDb);
    const out = [];
    for (const v of vtcs) {
      const primary = await didDocumentsRepo.findPrimaryForIdentity(this.appDb, v.identity.id);
      out.push({
        identityId: v.identity.id,
        identityUuid: v.identity.uuid,
        did: primary?.did ?? v.identity.uuid,
      name: v.identity.name,
      role: v.identity.role,
      adminThresholdM: v.governance?.adminThresholdM ?? null,
        adminThresholdN: v.governance?.adminThresholdN ?? null,
        activeMemberCount: v.activeMemberCount,
      });
    }
    return out;
  }
}