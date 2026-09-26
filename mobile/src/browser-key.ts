/**
 * The web app's own key: a non-extractable WebCrypto Ed25519 key pair kept in
 * IndexedDB. The page can ask the browser to sign with it but can never read
 * the private key. It is linked to a member by their phone; it is not a VTA
 * key and not the CoActOS context key.
 */
import { newAgreementKeyPair, type AgreementKeyPair, type BrowserSigner, type ChatStore, type LinkStore } from '@coactos/client-core';

const DB = 'coactos-browser';
const STORE = 'kv';

function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => open.result.close();
    };
  });
}

const get = <T>(key: string) => idb<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
const put = (key: string, value: unknown) => idb('readwrite', (s) => s.put(value, key));
const del = (key: string) => idb('readwrite', (s) => s.delete(key));

export async function browserSigner(): Promise<BrowserSigner> {
  let pair = await get<CryptoKeyPair>('signingKey');
  if (!pair) {
    pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    await put('signingKey', pair);
  }
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privateKey = pair.privateKey;
  return {
    publicKey,
    sign: async (data) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, data as BufferSource)),
  };
}

/**
 * This browser's chat key (X25519). Made when linking, so the phone's approval
 * covers it. Kept in IndexedDB like the rest of the browser's state.
 */
export async function chatKeys(create = false): Promise<AgreementKeyPair | null> {
  const k = await get<AgreementKeyPair>('chatKeys');
  if (k || !create) return k ?? null;
  const fresh = newAgreementKeyPair();
  await put('chatKeys', fresh);
  return fresh;
}

/** Chat key state (sender keys made or received) in IndexedDB. */
export const browserChatStore: ChatStore = {
  get: async (k) => (await get<string>(`chat:${k}`)) ?? null,
  set: async (k, v) => { await put(`chat:${k}`, v); },
};

export const linkStore: LinkStore = {
  get: async () => (await get<{ deviceId: string; did: string }>('link')) ?? null,
  set: async (v) => { await put('link', v); },
  clear: async () => { await del('link'); },
};

/** A readable label for the approval screen on the phone, e.g. "Chrome on macOS". */
export function browserLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'this computer';
  return `${browser} on ${os}`;
}
