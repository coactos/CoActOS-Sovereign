/**
 * Name Service — shared-core API for name operations via the transaction
 * coordinator.
 *
 * Agent-side and server-side code use these functions instead of direct
 * TSP protocol messages (tspClient.request(NAME_RESOLVE), etc.).
 *
 * All operations route through the transaction coordinator subsystem to
 * ensure consistent delivery, connectivity pre-flight, and audit logging.
 */

import { RemoteParticipant } from '../participant.js';
import type { ParticipantTransport } from '../participant.js';
import type { TransactionManager } from '../manager.js';
import type { SpeculativeRotationResult } from '../../did/speculative-rotation.js';
import { AgentNameRegistrationParticipant } from '../participants/name-registration-participant.js';
import type { FinalizeRotationParams, RotationLogStore } from '../participants/name-registration-participant.js';

// ---------------------------------------------------------------------------
// resolveNameViaCoordinator
// ---------------------------------------------------------------------------

export interface ResolveNameResult {
  found: boolean;
  did?: string;
  didDocument?: object;
  rCard?: object;
  profileId?: number;
  profileUuid?: string;
}

/**
 * Resolve a name through the utility server's NameLookupParticipant.
 *
 * Uses the coordinator's query path (tx_query/tx_query_result) to get the
 * resolution result without entering a full prepare/commit lifecycle.
 *
 * @param manager   Agent's TransactionManager
 * @param transport TSP participant transport for reaching the utility server
 * @param serverPid The utility server's participant pid (e.g. 'server:us-1')
 * @param namespace The name namespace (e.g. 'vta')
 * @param name      The name to resolve
 */
export async function resolveNameViaCoordinator(
  manager: TransactionManager,
  transport: ParticipantTransport,
  serverPid: string,
  namespace: string,
  name: string,
): Promise<ResolveNameResult> {
  const serverParticipant = new RemoteParticipant(serverPid, transport);
  manager.registerParticipant(serverParticipant);

  try {
    const data = await serverParticipant.query('name_resolve', {
      namespace,
      name,
    });
    return data as ResolveNameResult;
  } finally {
    manager.unregisterParticipant(serverPid);
  }
}

// ---------------------------------------------------------------------------
// revokeNameViaCoordinator
// ---------------------------------------------------------------------------

export interface RevokeNameResult {
  success: boolean;
  reason?: string;
}

/**
 * Revoke a name through the utility server's NameRegistryParticipant.
 *
 * Uses the full two-phase commit lifecycle: prepare checks ownership and
 * marks revoked_at; commit finalises; abort rolls back.
 *
 * @param manager   Agent's TransactionManager
 * @param transport TSP participant transport for reaching the utility server
 * @param serverPid The utility server's participant pid (e.g. 'server:us-1')
 * @param namespace The name namespace
 * @param name      The name to revoke
 * @param did       The DID that owns the name
 * @param proof     Proof that the DID owns the name (currently alsoKnownAs)
 */
export async function revokeNameViaCoordinator(
  manager: TransactionManager,
  transport: ParticipantTransport,
  serverPid: string,
  namespace: string,
  name: string,
  did: string,
  proof: { type: 'alsoKnownAs'; didDocument?: object },
): Promise<RevokeNameResult> {
  const serverParticipant = new RemoteParticipant(serverPid, transport);

  const result = await manager.run(async (tx) => {
    tx.enlist(serverParticipant, [
      {
        op: 'name_revoke',
        params: {
          namespace,
          name,
          did,
          proof,
        },
      },
    ]);
  });

  if (result.outcome === 'committed') {
    return { success: true };
  }
  return {
    success: false,
    reason: 'Name revocation was rejected by the utility server.',
  };
}

// ---------------------------------------------------------------------------
// registerNameViaCoordinator
// ---------------------------------------------------------------------------

export interface RegisterNameResult {
  success: boolean;
  reason?: string;
}

export interface RegisterNameInput {
  /** The name to register. */
  name: string;
  /** The namespace for the name. */
  namespace: string;
  /** The agent's DID. */
  did: string;
  /** Speculative rotation params (computed by the caller). */
  speculative: SpeculativeRotationResult;
  /** The agent's app database (for name_registry cache). */
  appDb: import('../../db/data-source.js').DataSource;
  /** The transaction coordinator database. */
  txDb: import('../../db/data-source.js').DataSource;
  /** Rotation log store for finalizing the rotation entry. */
  rotationStore: RotationLogStore;
  /** Callback to update the agent's in-memory identity after finalization. */
  onFinalize: (params: FinalizeRotationParams) => Promise<void>;
}

/**
 * Register a name through the transaction coordinator.
 *
 * This is the shared-core API for agent name registration. It:
 *   1. Creates a RemoteParticipant for the utility server's NameRegistryParticipant
 *   2. Creates an AgentNameRegistrationParticipant for local rotation finalization
 *   3. Runs the transaction through the coordinator
 *   4. Returns the outcome
 *
 * The speculative rotation entry is computed by the caller BEFORE calling
 * this function, so the caller controls the rotation parameters (keys, log, etc.).
 *
 * @param manager   Agent's TransactionManager
 * @param transport TSP participant transport for reaching the utility server
 * @param serverPid The utility server's participant pid (e.g. 'server:us-1')
 * @param input     Registration parameters including the speculative rotation
 */
export async function registerNameViaCoordinator(
  manager: TransactionManager,
  transport: ParticipantTransport,
  serverPid: string,
  input: RegisterNameInput,
): Promise<RegisterNameResult> {
  const serverParticipant = new RemoteParticipant(serverPid, transport);

  const localParticipant = new AgentNameRegistrationParticipant(
    input.appDb,
    input.txDb,
    input.rotationStore,
    input.onFinalize,
  );

  const result = await manager.run(async (tx) => {
    // Enlist the server participant: check availability + commit name
    tx.enlist(serverParticipant, [{
      op: 'name_register',
      params: {
        namespace: input.namespace,
        name: input.name,
        did: input.did,
        // Include the DID document for backup storage on the server
        didDocument: input.speculative.didDocument,
      },
    }]);

    // Enlist the local participant: finalize rotation on commit
    tx.enlist(localParticipant, [{
      op: 'finalize_rotation',
      params: {
        rotationEntry: input.speculative.rotationEntry,
        didDocument: input.speculative.didDocument,
        name: input.name,
        namespace: input.namespace,
        did: input.did,
        rotationDigest: input.speculative.rotationEntry.digest,
      } as unknown as Record<string, unknown>,
    }]);

    // Record app-variable undo for UI state rollback
    tx.setVar('pendingName', input.speculative.nameUri, {
      type: 'setVar',
      name: 'pendingName',
      previousValue: null,
    });
  });

  if (result.outcome === 'committed') {
    return { success: true };
  }
  return {
    success: false,
    reason: 'Name registration could not be completed. The name may have been taken by another user.',
  };
}
