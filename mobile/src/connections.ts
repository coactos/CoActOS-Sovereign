/**
 * Connections client for the device shell (P5).
 *
 * Wraps the embedded agent's stack-native `relationships.*` ops and `oobi`
 * (`device-shell/www/nodejs/index.js`) — the P2P Trust Stack `relationships`
 * domain over TSP/OOBI. This replaces the bespoke relayed CoActOS ceremony
 * (D17): a connection is a standard VRC any conforming app understands.
 * Device only.
 */
import { request } from './agent';

/** Your OOBI for a peer to scan — the short, unsigned introduction (an ML-DSA-65 signature
 *  would put it over a QR code's limit). */
export interface OobiResult { oobi: string; did?: string }

/** A relationship as the API presents it. */
export interface Relationship {
  remoteDid: string;
  localDid: string;
  direction: string;
  status: string;
  personhoodStatus?: string;
  remoteName?: string | null;
}

export interface ConnectResult { ok: true; message: string }

export const connections = {
  myOobi: () => request<OobiResult>('oobiShort', {}),
  list: () => request<Relationship[]>('relationshipsList', {}),
  get: (peerDid: string) => request<Relationship | null>('relationshipsGet', { peerDid }),
  connect: (oobi: string) => request<ConnectResult>('relationshipsConnect', { oobi }),
  disconnect: (peerDid: string) => request<unknown>('relationshipsDisconnect', { peerDid }),
};
