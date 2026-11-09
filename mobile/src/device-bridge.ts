/**
 * Device-shell bridge client (S3, c).
 *
 * The WebView side of the UI <-> embedded-agent channel, used by the CoActOS app
 * when it runs inside `device-shell` (a Capacitor WebView with the embedded Node
 * agent). Outside the shell — a plain browser served by an org instance — the app
 * uses the instance REST client instead; `inDeviceShell()` tells them apart.
 *
 * LOCAL plumbing only. This carries NO trust traffic: all trust goes through the
 * stack (TSP/libp2p) inside the embedded Node agent. See docs/updates-plan §26.
 */
interface CapacitorNodejsPlugin {
  addListener(event: 'message' | 'ready', cb: (msg: unknown) => void): Promise<unknown>;
  send(options: { eventName: string; args: unknown[] }): Promise<void>;
}

export interface AgentMessage {
  eventName: string;
  args: unknown[];
}

/** The Capacitor Node.js plugin, or null when not running inside the shell. */
export function deviceAgent(): CapacitorNodejsPlugin | null {
  const cap = (globalThis as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor;
  const plugin = cap?.Plugins?.Nodejs as CapacitorNodejsPlugin | undefined;
  return plugin ?? null;
}

/** Whether this app is running inside the device shell (embedded Node agent present). */
export const inDeviceShell = (): boolean => deviceAgent() !== null;

/** Subscribe to terminal events the embedded agent posts back. */
export function onAgentMessage(cb: (msg: AgentMessage) => void): void {
  deviceAgent()?.addListener('message', cb as (m: unknown) => void);
}

/** Subscribe to the agent's boot handshake. */
export function onAgentReady(cb: (info: { node?: string } | undefined) => void): void {
  deviceAgent()?.addListener('ready', cb as (m: unknown) => void);
}

/** Send one request to the embedded agent (one event per action). */
export function sendToAgent(event: string, payload: Record<string, unknown> = {}): void {
  deviceAgent()?.send({ eventName: event, args: [payload] });
}
