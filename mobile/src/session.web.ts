/**
 * Organization sessions on the web: a linked browser for the organization whose
 * instance served this page (same origin). See session.ts for the phone.
 */
import { LinkedBrowserClient, type ChatEngine, type InstanceClient } from '@coactos/client-core';
import { browserChatStore, browserSigner, chatKeys, linkStore } from './browser-key';
import type { SavedInstance } from './device';

export interface OrgSession {
  instance: string;
  api: InstanceClient;
  token(): Promise<string>;
  kind: 'phone' | 'browser';
  chat(): Promise<ChatEngine>;
}

export const IS_WEB = true;

/** The instance is the page's own origin (override for local development). */
export const WEB_INSTANCE = (process.env.EXPO_PUBLIC_INSTANCE_URL || globalThis.location?.origin || '').replace(/\/+$/, '');

let client: Promise<LinkedBrowserClient> | null = null;
export function browserClient(): Promise<LinkedBrowserClient> {
  client ??= browserSigner().then((signer) => new LinkedBrowserClient(WEB_INSTANCE, signer, linkStore));
  return client;
}

export async function openOrg(_instance: string): Promise<OrgSession> {
  const c = await browserClient();
  const chat = async () => {
    const keys = await chatKeys();
    if (!keys) throw new Error('This browser was linked before chat existed. Sign out this browser and link it again with your phone to use chat.');
    return c.chatEngine(keys, browserChatStore);
  };
  return { instance: WEB_INSTANCE, api: c.api, token: () => c.accessToken(), kind: 'browser', chat };
}

export async function knownOrgs(): Promise<SavedInstance[]> {
  const c = await browserClient();
  if (!(await c.linked())) return [];
  const info = await c.api.info();
  return [{ url: WEB_INSTANCE, orgName: info.orgName ?? 'Organization', role: 'member', addedAt: 0 }];
}

export const orgParam = (instance: string) => encodeURIComponent(instance);
export const orgFromParam = (param: string | string[] | undefined) => decodeURIComponent(String(param ?? ''));
