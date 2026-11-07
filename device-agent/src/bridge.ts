/**
 * UI <-> device-agent bridge (S3): the typed request/response contract the
 * WebView UI uses to drive the embedded Node agent. The UI sends a request over
 * the shell's event bridge; the agent dispatches it to a `TrustStack` domain
 * call and returns a response. Keep it small and explicit — one handler, no UI.
 */
import type { DeviceStack } from './index.js';

/** Requests the UI may send. Extend as the app needs more domains. */
export type AgentRequest =
  | { id: string; op: 'identity.current' }
  | { id: string; op: 'identity.oobi' }
  | { id: string; op: 'credentials.list' }
  | { id: string; op: 'relationships.list' }
  | { id: string; op: 'relationships.graph' }
  | { id: string; op: 'communities.list' };

export type AgentResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string };

/** Dispatch one UI request against the device agent. Never throws. */
export async function handleAgentRequest(stack: DeviceStack, req: AgentRequest): Promise<AgentResponse> {
  try {
    switch (req.op) {
      case 'identity.current': return { id: req.id, ok: true, result: await stack.identity.current() };
      case 'identity.oobi': return { id: req.id, ok: true, result: await stack.relationships.oobi() };
      case 'credentials.list': return { id: req.id, ok: true, result: await stack.credentials.list() };
      case 'relationships.list': return { id: req.id, ok: true, result: await stack.relationships.list() };
      case 'relationships.graph': return { id: req.id, ok: true, result: await stack.relationships.graph() };
      case 'communities.list': return { id: req.id, ok: true, result: await stack.communities.list() };
      default: return { id: req.id, ok: false, error: `unknown op: ${(req as { op: string }).op}` };
    }
  } catch (e) {
    return { id: req.id, ok: false, error: (e as Error).message };
  }
}
