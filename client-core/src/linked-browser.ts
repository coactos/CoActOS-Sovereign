/**
 * The web app's side of a linked browser. The browser holds its own signing
 * key (on the web: a non-extractable WebCrypto Ed25519 key in IndexedDB) and
 * is linked to a member by that member's phone. It never holds VTA or
 * CoActOS context keys.
 */
import { primitives } from '@coactos/vta-core';
import { linkFingerprint, signedStatement } from './protocol.js';
import { InstanceClient } from './instance-client.js';
import { ChatEngine, type ChatStore } from './chat/chat-engine.js';
import type { AgreementKeyPair } from './chat/crypto.js';

/** A key that can sign but whose private half the app cannot read. */
export interface BrowserSigner {
  publicKey: Uint8Array;
  sign(data: Uint8Array): Promise<Uint8Array>;
}

/** Where the browser remembers which member it is linked to. */
export interface LinkStore {
  get(): Promise<{ deviceId: string; did: string } | null>;
  set(v: { deviceId: string; did: string }): Promise<void>;
  clear(): Promise<void>;
}

const b64 = (u: Uint8Array) => {
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
};
const TOKEN_MARGIN_MS = 60_000;

export class LinkedBrowserClient {
  readonly api: InstanceClient;
  readonly #signer: BrowserSigner;
  readonly #store: LinkStore;
  #token: { value: string; expiresAt: number } | null = null;

  constructor(instance: string, signer: BrowserSigner, store: LinkStore, opts: { fetch?: typeof fetch } = {}) {
    this.api = new InstanceClient(instance, opts.fetch);
    this.#signer = signer;
    this.#store = store;
  }

  async linked(): Promise<{ deviceId: string; did: string } | null> {
    return this.#store.get();
  }

  /**
   * Open a link request; show `linkUrl` as a QR code and `fingerprint` as text.
   * `chatAgreementKey` is the browser's X25519 chat key; the phone's VTA delegates
   * exactly this key (and the sign-in key above) as its proof, and chat peers check
   * that delegation before they will hand over a sender key.
   * The fingerprint is computed here from the browser's own keys, never taken from the server.
   */
  async startLink(label: string, chatAgreementKey?: Uint8Array) {
    const s = await this.api.createLinkSession({
      publicKey: b64(this.#signer.publicKey), label, ...(chatAgreementKey ? { chatAgreementKey: b64(chatAgreementKey) } : {}),
    });
    return { ...s, fingerprint: linkFingerprint(primitives.sha256, this.#signer.publicKey, chatAgreementKey) };
  }

  /** Poll until the phone approves (or the request expires). */
  async waitForApproval(sessionId: string, opts: { intervalMs?: number; signal?: AbortSignal } = {}): Promise<{ deviceId: string; did: string }> {
    for (;;) {
      if (opts.signal?.aborted) throw new Error('Linking cancelled.');
      const s = await this.api.linkSession(sessionId);
      if (s.status === 'approved' && s.deviceId && s.did) {
        const link = { deviceId: s.deviceId, did: s.did };
        await this.#store.set(link);
        return link;
      }
      if (s.status === 'expired') throw new Error('The link request expired. Start again.');
      await new Promise((r) => setTimeout(r, opts.intervalMs ?? 2000));
    }
  }

  async accessToken(): Promise<string> {
    if (this.#token && this.#token.expiresAt - TOKEN_MARGIN_MS > Date.now()) return this.#token.value;
    const link = await this.#store.get();
    if (!link) throw new Error('This browser is not linked yet.');
    const ch = await this.api.challenge(link.did);
    const statement = new TextEncoder().encode(signedStatement('login', ch.domain, ch.nonce, link.did));
    try {
      const res = await this.api.login({ did: link.did, nonce: ch.nonce, deviceId: link.deviceId, signature: b64(await this.#signer.sign(statement)) });
      this.#token = { value: res.accessToken, expiresAt: Date.parse(res.expiresAt) };
      return res.accessToken;
    } catch (err) {
      // Revoked or expired link: forget it so the app offers to link again.
      if ((err as { status?: number }).status === 401) await this.#store.clear();
      throw err;
    }
  }

  /** This browser's chat engine; `chatKeys` is the key pair it was linked with. */
  async chatEngine(chatKeys: AgreementKeyPair, store: ChatStore): Promise<ChatEngine> {
    const link = await this.#store.get();
    if (!link) throw new Error('This browser is not linked yet.');
    const info = await this.api.info();
    return new ChatEngine({ api: this.api, token: () => this.accessToken(), store, domain: info.domain, device: { id: link.deviceId, agreement: chatKeys } });
  }

  async unlink(): Promise<void> {
    const link = await this.#store.get();
    if (link) {
      try { await this.api.revokeDevice(await this.accessToken(), link.deviceId); } catch { /* already gone */ }
    }
    this.#token = null;
    await this.#store.clear();
  }
}
