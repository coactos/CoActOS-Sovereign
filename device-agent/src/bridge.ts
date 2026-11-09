/**
 * UI <-> device-agent bridge (S3): the typed request/response contract the
 * WebView UI uses to drive the embedded Node agent. The UI sends a request over
 * the shell's event bridge; the agent dispatches it to a `TrustStack` domain
 * call and returns a response. Keep it small and explicit — one handler, no UI.
 */
import type { DeviceStack } from './index.js';

/** Requests the UI may send. Extend as the app needs more domains. */
export interface AgentRequest {
  id: string;
  op: string;
  /** Always a plain JSON object (the WebView posts `{ event, ...payload }`). */
  payload?: unknown;
}

export type AgentResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string };

type Handler = (stack: DeviceStack, payload: any) => Promise<unknown>;

/**
 * The single source of truth for the request → TrustStack domain-call mapping.
 * The embedded runtime (`device-shell/www/nodejs/index.js`) mirrors these with
 * camelCase wire names; keep the two in lockstep.
 */
const HANDLERS: Record<string, Handler> = {
  'identity.current': (s) => s.identity.current(),
  'identity.oobi': (s) => s.relationships.oobi(),

  // In-person connection + peer VRC (§5 of the trust-flow mapping).
  'relationships.connect': (s, p) => s.relationships.connect(String(p?.oobi ?? '')),
  'relationships.list': (s) => s.relationships.list(),
  'relationships.get': (s, p) => s.relationships.get(String(p?.peerDid ?? '')),
  'relationships.verify': (s, p) => s.relationships.verify(String(p?.peerDid ?? '')),
  'relationships.vrc': (s, p) => s.relationships.vrc(String(p?.peerDid ?? '')),
  'relationships.dtgVrc': (s, p) => s.relationships.dtgVrc(String(p?.peerDid ?? '')),
  'relationships.graph': (s) => s.relationships.graph(),

  // Membership credentials + community invitations (§7 of the trust-flow mapping).
  'credentials.list': (s) => s.credentials.list(),
  'credentials.signatures': (s, p) => s.credentials.signatures(String(p?.uuid ?? '')),
  'credentials.revoke': (s, p) => s.credentials.revoke(String(p?.uuid ?? '')),
  'credentials.invitations': (s) => s.credentials.invitations(),
  'credentials.acceptInvitation': (s, p) => s.credentials.acceptInvitation(String(p?.uuid ?? '')),

  'communities.list': (s) => s.communities.list(),
};

/** Dispatch one UI request against the device agent. Never throws. */
export async function handleAgentRequest(stack: DeviceStack, req: AgentRequest): Promise<AgentResponse> {
  try {
    const handler = HANDLERS[req.op];
    if (!handler) return { id: req.id, ok: false, error: `unknown op: ${req.op}` };
    return { id: req.id, ok: true, result: await handler(stack, req.payload) };
  } catch (e) {
    return { id: req.id, ok: false, error: (e as Error).message };
  }
}
