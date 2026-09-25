/**
 * Identity Lookup Participant — shared-core, read-only participant that looks
 * up public identity data via the transaction coordinator's query path.
 *
 * Handles 'identity_lookup' queries:
 *   - Standard lookup: returns a DID's primary document and public keys.
 *   - Full recovery state (includeFullState=true): returns the complete
 *     public recovery package (see src/services/recovery.ts).
 *
 * This replaces the legacy identity-lookup-server.ts handler, which was
 * reached through a direct TSP protocol handler rather than the coordinator.
 */

import type { DataSource } from '../../db/data-source.js';
import type { Operation, Participant, Vote, Outcome } from '../types.js';
import * as identitiesRepo from '../../db/repositories/identities-repo.js';
import * as didDocumentsRepo from '../../db/repositories/did-documents-repo.js';
import * as keysRepo from '../../db/repositories/keys-repo.js';
import { assembleRecoveryState } from '../../services/recovery.js';

export interface IdentityLookupPayload {
  did: string;
  includeFullState?: boolean;
}

function isRecoverRequest(payload: unknown): payload is { did: string; includeFullState: boolean } {
  return typeof payload === 'object' && payload !== null && 'includeFullState' in payload && (payload as any).includeFullState === true && 'did' in payload;
}

/**
 * A server-side participant that answers identity_lookup queries.
 *
 * This is read-only, so prepare/commit/abort are no-ops beyond recording the
 * participant state for the coordinator's durability contract.
 */
export class IdentityLookupParticipant implements Participant {
  readonly pid: string;
  private readonly appDb: DataSource;   // YugabyteDB (application data)
  private readonly txDb: DataSource;    // SQLite (tx-coordinator.db)

  constructor(pid: string, appDb: DataSource, txDb: DataSource) {
    this.pid = pid;
    this.appDb = appDb;
    this.txDb = txDb;
  }

  handlesOperation(op: Operation): boolean {
    return op.op === 'identity_lookup';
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
    if (op !== 'identity_lookup') {
      throw new Error(`IdentityLookupParticipant does not handle query '${op}'`);
    }
    return this.lookupIdentity(params as unknown as IdentityLookupPayload);
  }

  // -----------------------------------------------------------------------
  // Lookup logic (mirrors identity-lookup-server.ts)
  // -----------------------------------------------------------------------

  private async lookupIdentity(p: IdentityLookupPayload): Promise<unknown> {
    // Full recovery state request
    if (isRecoverRequest(p)) {
      const identity = await identitiesRepo.findByRealDid(this.appDb, p.did);
      if (!identity) return { found: false };

      const recoveryState = await assembleRecoveryState(this.appDb, identity.uuid);
      if (!recoveryState) return { found: false };

      console.log(`[identity-lookup] Full recovery state returned for DID: ${p.did}`);
      return { found: true, did: p.did, recoveryState };
    }

    // Standard lookup
    const identity = await identitiesRepo.findByRealDid(this.appDb, p.did);
    if (!identity) return { found: false };

    const primaryDoc = await didDocumentsRepo.findPrimaryForIdentity(this.appDb, identity.id);
    const publicKeys = (await keysRepo.findByIdentity(this.appDb, identity.id))
      .filter(k => k.encryptedSecretKey !== null && k.encryptedSecretKey !== undefined);

    return {
      found: true,
      did: primaryDoc?.did,
      didDocument: primaryDoc?.documentJson ? JSON.parse(primaryDoc.documentJson) : null,
      publicKeys: {
        ed25519: publicKeys.find(k => k.keyType === 'ed25519')?.publicKey ? Buffer.from(publicKeys.find(k => k.keyType === 'ed25519')!.publicKey!).toString('base64') : '',
        x25519: publicKeys.find(k => k.keyType === 'x25519')?.publicKey ? Buffer.from(publicKeys.find(k => k.keyType === 'x25519')!.publicKey!).toString('base64') : '',
      },
    };
  }
}