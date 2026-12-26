/**
 * On the web there is no expo-sqlite, so the phone's `device.ts` cannot run here —
 * but the *device shell* is not a browser. It is a real device whose identity lives
 * in the embedded agent, so `getDevice()` there returns an agent-backed device, the
 * same shape `device.ts` returns on a phone (SQLite-backed). That is what lets the
 * shell run the very same screens an Android device does — signing, wallet,
 * ceremonies — with the keys held on-device in the agent.
 *
 * A *plain browser* holds no identity at all; screens that need one redirect away.
 */
import { AgentClient, type ChatStore, type CoactosClient } from '@coactos/client-core';
import type { EmbeddedVtaLayer } from '@coactos/vta-core';
import { inDeviceShell } from './device-bridge';
import { coactosClient, instances as shellInstances } from './shell-client';
import { instanceFetch, shellAgentHost, shellAgentKeys, shellChatStore } from './shell-host';

export interface SavedInstance {
  url: string;
  orgName: string;
  role: 'founding_admin' | 'member';
  addedAt: number;
}

/** Same shape as the phone's `Device`, backed by the embedded agent. */
export interface Device {
  vta: EmbeddedVtaLayer;
  client: CoactosClient;
  instances: typeof shellInstances;
}

let device: Promise<Device> | null = null;

export function getDevice(): Promise<Device> {
  if (!inDeviceShell()) {
    return Promise.reject(new Error('Your identity is not stored in the browser. Use the CoActOS app on your phone.'));
  }
  device ??= Promise.resolve({
    // The shell's agent layer implements the same AgentHost contract the phone's
    // EmbeddedVtaLayer does; the cast only bridges the two concrete class types.
    vta: shellAgentHost() as unknown as EmbeddedVtaLayer,
    client: coactosClient(),
    instances: shellInstances,
  });
  return device;
}

/** An AI agent this person runs with their own AI tool, as this phone acts for it. `known`: one it has made before. */
export async function ownAgent(label: string, known?: { did: string; log: string[] }): Promise<AgentClient> {
  await getDevice(); // says so in a plain browser
  return new AgentClient(await shellAgentKeys(label, known), { fetch: instanceFetch });
}

export function secureStore(): never {
  throw new Error('Secure storage is not available in the browser.');
}

/** Chat state for one organization, kept in the shell's localStorage. */
export function chatStore(instance: string): Promise<ChatStore> {
  return Promise.resolve(shellChatStore(instance));
}
