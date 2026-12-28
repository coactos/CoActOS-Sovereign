/**
 * Device-shell agent client (S3): request/response over the Capacitor bridge.
 * `request(op, payload)` correlates the agent's reply by id. Used when the app
 * runs inside `device-shell` — outside it, the app uses the instance REST client.
 */
import { appLock } from './app-lock';
import { deviceAgent, onAgentMessage, type AgentMessage } from './device-bridge';
import { answer, type Ask } from './passphrase-key';

let seq = 0;
let subscribed = false;
const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

type Reply = { id?: string; ok?: boolean; result?: unknown; error?: string };

/** The passphrase being unlocked with, for as long as that takes. */
let unlocking: string | null = null;
async function whileUnlocking<T>(passphrase: string, fn: () => Promise<T>): Promise<T> {
  unlocking = passphrase;
  try { return await fn(); } finally { unlocking = null; }
}

/** The agent on an iPhone or iPad asks for a key made from it, which is much faster here. */
function makeKey(ask: Ask): void {
  void answer(ask, unlocking).catch(() => ({ id: ask.id, key: null }))
    .then((a) => deviceAgent()?.send({ eventName: 'derived', args: [a] }));
}

function handleMessage(msg: AgentMessage): void {
  if (msg.eventName === 'derive') return makeKey(msg.args[0] as Ask);
  const data = (msg.args?.[0] ?? {}) as Reply;
  if (!data || typeof data.id !== 'string') return;
  const p = pending.get(data.id);
  if (!p) return;
  pending.delete(data.id);
  if (data.ok) p.resolve(data.result);
  else p.reject(new Error(data.error ?? `agent op "${msg.eventName}" failed`));
}

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  onAgentMessage(handleMessage);
}

/** Send one request to the embedded agent and await the correlated reply. */
export function request<T = unknown>(op: string, payload: Record<string, unknown> = {}): Promise<T> {
  ensureSubscribed();
  const plugin = deviceAgent();
  if (!plugin) return Promise.reject(new Error('Not inside the device shell.'));
  const id = `${Date.now().toString(36)}-${++seq}`;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: (v) => { appLock.succeeded(op); resolve(v as T); }, reject });
    const deadline = Date.now() + 10_000;
    const send = () => {
      void plugin.send({ eventName: op, args: [{ id, ...payload }] }).catch((e) => {
        // The embedded Node runtime boots asynchronously; retry until it is ready.
        if (/not ready/i.test(String((e as Error).message)) && Date.now() < deadline) {
          setTimeout(send, 200);
        } else {
          pending.delete(id);
          reject(e);
        }
      });
    };
    send();
  });
}

/** Unlock this phone's identity. Fails when there is none: see `createIdentity`, or restore one (backup.ts). */
export function openAgent(name: string, passphrase: string): Promise<{ did: string | null; name: string | null }> {
  return whileUnlocking(passphrase, () => request<{ did: string | null; name: string | null }>('open', { name, passphrase }));
}

/** Make a new identity on a phone that has none. */
export function createIdentity(name: string, passphrase: string): Promise<{ did: string | null; name: string | null }> {
  return whileUnlocking(passphrase, () => request<{ did: string | null; name: string | null }>('open', { name, passphrase, create: true }));
}

/** The active identity, when the agent is opened. */
export function identityCurrent(): Promise<{ active: boolean; did?: string; name?: string }> {
  return request('identityCurrent', {});
}

/** The active identity's DID, or null before one is created. */
export async function identityDid(): Promise<string | null> {
  const r = await request<{ did?: string }>('identityCurrent', {});
  return r?.did ?? null;
}

/** Sign a message with the VTA's Ed25519 key (base64 signature). */
export function identitySign(message: string): Promise<{ signature: string }> {
  return request<{ signature: string }>('identitySign', { message });
}

/** The active VTA's rotation log (did:scid:vh) in wire form, for org setup/join. */
export function identityRotationLog(): Promise<{ did: string; rotationLog: string[] }> {
  return request<{ did: string; rotationLog: string[] }>('identityRotationLog', {});
}