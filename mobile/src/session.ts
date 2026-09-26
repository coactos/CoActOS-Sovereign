/**
 * Organization sessions — the one interface every organization screen uses.
 *
 * Phone (this file): signs in with the CoActOS context key provisioned from the
 * person's VTA, and can belong to many organizations.
 * Web (session.web.ts): a linked browser, signed in with its own key, for the
 * one organization whose instance served the page.
 */
import type { ChatEngine, InstanceClient, LinkedBrowserClient } from '@coactos/client-core';
import { chatStore, getDevice, type SavedInstance } from './device';

export interface OrgSession {
  instance: string;
  api: InstanceClient;
  token(): Promise<string>;
  kind: 'phone' | 'browser';
  /** End-to-end encrypted chat on this device. */
  chat(): Promise<ChatEngine>;
}

export const IS_WEB = false;

const engines = new Map<string, Promise<ChatEngine>>();

export async function openOrg(instance: string): Promise<OrgSession> {
  const d = await getDevice();
  const chat = () => {
    let e = engines.get(instance);
    if (!e) {
      e = chatStore(instance).then((store) => d.client.chatEngine(instance, store));
      e.catch(() => engines.delete(instance));
      engines.set(instance, e);
    }
    return e;
  };
  return { instance, api: d.client.client(instance), token: () => d.client.accessToken(instance), kind: 'phone', chat };
}

export async function knownOrgs(): Promise<SavedInstance[]> {
  return (await getDevice()).instances.list();
}

/** Route parameter for an instance URL. */
export const orgParam = (instance: string) => encodeURIComponent(instance);
export const orgFromParam = (param: string | string[] | undefined) => decodeURIComponent(String(param ?? ''));

// Web-only (see session.web.ts); present so shared routes typecheck on the phone.
export const WEB_INSTANCE = '';
export function browserClient(): Promise<LinkedBrowserClient> {
  return Promise.reject(new Error('Linked-browser sign-in is only used on the web.'));
}
