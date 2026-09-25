/**
 * Identity Service — shared-core API for identity lookups via the transaction
 * coordinator.
 *
 * Agent-side and server-side code use these functions instead of direct TSP
 * protocol messages (tspClient.request(IDENTITY_LOOKUP), etc.).
 */

import { RemoteParticipant } from '../participant.js';
import type { ParticipantTransport } from '../participant.js';
import type { TransactionManager } from '../manager.js';

export interface IdentityLookupResultPayload {
  found: boolean;
  did?: string;
  didDocument?: object;
  publicKeys?: {
    ed25519: string;
    x25519: string;
  };
  recoveryState?: unknown;
}

/**
 * Look up public identity data for a DID through the utility server's
 * IdentityLookupParticipant.
 *
 * Uses the coordinator's query path (tx_query/tx_query_result).
 *
 * @param manager    Agent's TransactionManager
 * @param transport  TSP participant transport for reaching the utility server
 * @param serverPid  The utility server's participant pid (e.g. 'server:us-1')
 * @param did        The DID to look up
 * @param includeFullState  When true, request the full recovery state package
 */
export async function lookupIdentityViaCoordinator(
  manager: TransactionManager,
  transport: ParticipantTransport,
  serverPid: string,
  did: string,
  includeFullState = false,
): Promise<IdentityLookupResultPayload> {
  const serverParticipant = new RemoteParticipant(serverPid, transport);
  manager.registerParticipant(serverParticipant);

  try {
    const data = await serverParticipant.query('identity_lookup', {
      did,
      ...(includeFullState ? { includeFullState: true } : {}),
    });
    return data as IdentityLookupResultPayload;
  } finally {
    manager.unregisterParticipant(serverPid);
  }
}