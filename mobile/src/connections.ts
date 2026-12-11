/**
 * Connections client (device) — the offline, in-person VRCs (divergence D17).
 *
 * These are the relationships formed by the in-person ceremony in
 * `relationship-ceremony.ts` and stored in the VTA layer's trust DB. They are
 * reached through the embedded agent's `AgentHost`, not the (now-unused)
 * libp2p `relationships` domain.
 */
import { shellAgentHost } from './shell-host';
import type { HeldRelationship } from '@coactos/vta-core';

/** A connection as the UI presents it. */
export interface Relationship {
  remoteDid: string;
  remoteName: string | null;
  method: 'in_person' | 'relayed' | null;
  /** Unix seconds the relationship was established. */
  establishedAt: number;
  /** True when both VRCs are held (mine about them, and theirs about me). */
  verified: boolean;
}

export const connections = {
  list: async (): Promise<Relationship[]> => {
    const rels = await shellAgentHost().listRelationships();
    return rels.map((r: HeldRelationship) => ({
      remoteDid: r.peerDid,
      remoteName: r.peerName || null,
      method: r.method,
      establishedAt: r.establishedAt,
      verified: r.verified,
    }));
  },
  disconnect: async (peerDid: string): Promise<void> => {
    await shellAgentHost().removeRelationship(peerDid);
  },
};
