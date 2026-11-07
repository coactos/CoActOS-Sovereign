/**
 * Device agent (S3): the CoActOS device's trust agent, running the PUBLISHED
 * P2P Trust Stack. This is the module the embedded Node runtime executes on the
 * phone (Capacitor + nodejs-mobile); it wraps `createAgentStack` and exposes the
 * app-facing surface. The UI talks to it over an event bridge (not directly).
 *
 * It replaces the Metro-bundled `vta-core` device layer: the same `TrustStack`
 * domains (identity/relationships/credentials/communities/profiles/contexts/
 * delegations) the server uses, so device and server share ONE stack (storage +
 * wire formats), which unblocks `createVtc`/Model A (plan §21/§22).
 */
import { createAgentStack, createNodeHost } from '@p2p-trust-stack/app-api';

/** The live `TrustStack` a device agent returns. */
export type DeviceStack = Awaited<ReturnType<typeof createAgentStack>>;

export interface DeviceAgentOptions {
  /** P2PTS home for this device (§3): `<P2PTS>/vta/<name>/...`. */
  home: string;
  /** Agent (VTA) name. */
  name: string;
  /** Passphrase that unlocks the agent's encrypted keystore. */
  passphrase: string;
}

/**
 * Create (or unlock) the device's VTA agent and start it. Idempotent for an
 * existing agent (the stack unlocks it). The caller owns the returned stack and
 * must `stop()` it.
 */
export async function openDeviceAgent(opts: DeviceAgentOptions): Promise<DeviceStack> {
  const host = createNodeHost({ home: opts.home });
  const stack = await createAgentStack({ host, agent: { name: opts.name, passphrase: opts.passphrase } });
  await stack.start();
  return stack;
}
