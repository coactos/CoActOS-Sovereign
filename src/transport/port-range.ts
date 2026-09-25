/**
 * Fixed port range for libp2p listen — retained for multi-agent deployments.
 *
 * ## Current connection strategy (Phase 9 cleanup)
 *
 * The bootstrap server is the sole coordination mechanism. Connection flow:
 *   1. Direct dial using bootstrap-discovered addresses
 *   2. Circuit relay through bootstrap server (NAT traversal)
 *   3. Last-known addresses as absolute fallback
 *
 * mDNS is intentionally not used (unreliable across networks).
 * LAN port sweep was removed (replaced by circuit relay + bootstrap discovery).
 *
 * The port range (24000-24004) is retained only for the listen side:
 * when multiple agents run on the same machine, each tries the next
 * available port if its preferred one is in use.
 *
 * ## Removed in Phase 9
 *
 * The following were removed as dead code after the bootstrap-centric refactor:
 * - `PORT_SWEEP_DIAL_TIMEOUT_MS` — no longer needed (port sweep removed)
 * - `extractHostFromMultiaddrs` — was only used by RelationshipManager port sweep retry
 * - `dialPeerOnPortRange` — removed from Libp2pTransport (was dead after Phase 8)
 * - `lookupPeer` — removed from Libp2pTransport (zero callers, mDNS was removed)
 */

/** First port in the fixed listen range. */
export const AGENT_PORT_RANGE_START = 24000;

/** Number of consecutive ports to try, starting at AGENT_PORT_RANGE_START. */
export const AGENT_PORT_RANGE_SIZE = 5;

/** The full list of candidate ports, e.g. [24000, 24001, 24002, 24003, 24004]. */
export const AGENT_PORT_RANGE: number[] = Array.from(
  { length: AGENT_PORT_RANGE_SIZE },
  (_, i) => AGENT_PORT_RANGE_START + i,
);

/** Human-readable description of the range, e.g. "24000-24004". */
export const AGENT_PORT_RANGE_LABEL =
  `${AGENT_PORT_RANGE_START}-${AGENT_PORT_RANGE_START + AGENT_PORT_RANGE_SIZE - 1}`;
