/**
 * Name Lookup Participant — shared-core, read-only participant that resolves
 * names via the transaction coordinator's query path.
 *
 * Handles 'name_resolve' queries: given a namespace and name, returns the
 * registered DID plus its DID document and R-Card (best-effort).
 *
 * This replaces the legacy name-registry-server.ts resolve branch, which was
 * reached through a direct TSP protocol handler rather than the coordinator.
 */

import type { DataSource } from '../../db/data-source.js';
import type { Operation, Participant, Vote, Outcome } from '../types.js';

export interface NameResolvePayload {
  namespace: string;
  name: string;
}

export interface NameResolveData {
  found: boolean;
  did?: string;
  didDocument?: object;
  rCard?: object;
  profileId?: number;
  profileUuid?: string;
}

/**
 * A server-side participant that answers name_resolve queries.
 *
 * This is read-only, so prepare/commit/abort are no-ops beyond recording the
 * participant state for the coordinator's durability contract.
 */
export class NameLookupParticipant implements Participant {
  readonly pid: string;
  private readonly appDb: DataSource;   // YugabyteDB (application data)
  private readonly txDb: DataSource;    // SQLite (tx-coordinator.db)

  constructor(pid: string, appDb: DataSource, txDb: DataSource) {
    this.pid = pid;
    this.appDb = appDb;
    this.txDb = txDb;
  }

  handlesOperation(op: Operation): boolean {
    return op.op === 'name_resolve';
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

  async query(op: string, params?: Record<string, unknown>): Promise<unknown> {
    if (op !== 'name_resolve') {
      throw new Error(`NameLookupParticipant does not handle query '${op}'`);
    }
    return this.resolveName(params as unknown as NameResolvePayload);
  }

  // -----------------------------------------------------------------------
  // Resolution logic (mirrors name-registry-server.ts resolve branch)
  // -----------------------------------------------------------------------

  private async resolveName(p: NameResolvePayload): Promise<NameResolveData> {
    console.log(`[name-lookup] ← resolve: vta:${p.namespace}:${p.name}`);
    const row = await this.appDb.get<{
      did: string;
      profile_id: number | null;
      profile_uuid: string | null;
    }>(
      'SELECT did, profile_id, profile_uuid FROM name_registry WHERE namespace = ? AND name = ? AND revoked_at IS NULL',
      p.namespace,
      p.name,
    );

    if (!row) {
      console.log('[name-lookup] resolve result: not found');
      return { found: false };
    }

    // Look up the DID document to return service endpoints.
    let didDocument: object | undefined;
    try {
      const docRow = await this.appDb.get<{ document_json: string }>(
        'SELECT document_json FROM did_documents WHERE did = ? AND is_primary = 1',
        row.did,
      );
      if (docRow) {
        try { didDocument = JSON.parse(docRow.document_json); } catch { /* ignore */ }
      }
    } catch { /* table may not exist (tests, early setup) */ }

    // Look up R-Card via UUID-based join (preferred) or profile_id fallback.
    let rCard: object | undefined;
    let resolvedProfileId: number | undefined;
    if (row.profile_uuid) {
      try {
        const profileRow = await this.appDb.get<{ id: number }>(
          'SELECT id FROM profiles WHERE uuid = ?',
          row.profile_uuid,
        );
        if (profileRow) {
          const { getProfileCard } = await import('../../services/profiles.js');
          rCard = await getProfileCard(this.appDb, profileRow.id);
          resolvedProfileId = profileRow.id;
        }
      } catch { /* ignore — R-Card is best-effort */ }
    } else if (row.profile_id) {
      try {
        const { getProfileCard } = await import('../../services/profiles.js');
        rCard = await getProfileCard(this.appDb, row.profile_id);
        resolvedProfileId = row.profile_id;
      } catch { /* ignore */ }
    }

    console.log(`[name-lookup] resolve result: found DID=${row.did} hasDoc=${!!didDocument} hasCard=${!!rCard}`);
    return {
      found: true,
      did: row.did,
      profileId: resolvedProfileId ?? row.profile_id ?? undefined,
      profileUuid: row.profile_uuid ?? undefined,
      didDocument,
      rCard,
    };
  }
}