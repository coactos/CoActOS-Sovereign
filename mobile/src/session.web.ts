/**
 * Organization sessions on the web: a linked browser for the organization whose
 * instance served this page (same origin). See session.ts for the phone.
 */
import { LinkedBrowserClient, type ChatEngine, type InstanceClient } from '@coactos/client-core';
import { browserChatStore, browserSigner, chatKeys, linkStore } from './browser-key';
import type { SavedInstance } from './device';
import { inDeviceShell } from './device-bridge';
import { shellClient, instances } from './shell-client';
import { shellChatStore } from './shell-host';

export interface OrgSession {
  instance: string;
  api: InstanceClient;
  token(): Promise<string>;
  kind: 'phone' | 'browser';
  chat(): Promise<ChatEngine>;
}

/**
 * A plain browser is a *linked* client: it has no identity of its own, so the
 * organization screens defer to the phone. The device shell is NOT a browser — it
 * holds its own VTA in the embedded agent — so inside it `IS_WEB` is false and the
 * app runs the phone flows (sign here, not "on your phone").
 */
export const IS_WEB = !inDeviceShell();

/** The instance is the page's own origin (override for local development). */
export const WEB_INSTANCE = (process.env.EXPO_PUBLIC_INSTANCE_URL || globalThis.location?.origin || '').replace(/\/+$/, '');

let client: Promise<LinkedBrowserClient> | null = null;
export function browserClient(): Promise<LinkedBrowserClient> {
  client ??= browserSigner().then((signer) => new LinkedBrowserClient(WEB_INSTANCE, signer, linkStore));
  return client;
}

export async function openOrg(instance: string): Promise<OrgSession> {
  if (inDeviceShell()) {
    // The shell's VTA lives in the embedded agent, so it drives a real CoactosClient
    // — sign-in, ceremonies, credentials and chat work exactly as on a phone.
    const c = shellClient().engine();
    return {
      instance,
      api: c.client(instance),
      token: () => c.accessToken(instance),
      kind: 'phone',
      chat: () => c.chatEngine(instance, shellChatStore(instance)),
    };
  }
  const c = await browserClient();
  const chat = async () => {
    const keys = await chatKeys();
    if (!keys) throw new Error('This browser was linked before chat existed. Sign out this browser and link it again with your phone to use chat.');
    return c.chatEngine(keys, browserChatStore);
  };
  return { instance: WEB_INSTANCE, api: c.api, token: () => c.accessToken(), kind: 'browser', chat };
}

export async function knownOrgs(): Promise<SavedInstance[]> {
  if (inDeviceShell()) return instances.list();
  const c = await browserClient();
  if (!(await c.linked())) return [];
  try {
    // A stored link can be stale (e.g. the instance was re-deployed): prove it is still
    // accepted by getting a fresh token, and clear it otherwise so the sign-in QR shows again.
    await c.accessToken();
    const info = await c.api.info();
    return [{ url: WEB_INSTANCE, orgName: info.orgName ?? 'Organization', role: 'member', addedAt: 0 }];
  } catch {
    await c.unlink().catch(() => {});
    return [];
  }
}

export const orgParam = (instance: string) => encodeURIComponent(instance);
export const orgFromParam = (param: string | string[] | undefined) => decodeURIComponent(String(param ?? ''));
