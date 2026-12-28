/**
 * End-to-end encrypted chat on one device (phone or linked browser).
 *
 * - Sending: make sure this device has a sender key for the conversation's
 *   current epoch (else create one and deliver it, sealed, to every verified
 *   device of every member, this one included), then encrypt the message once.
 * - Reading: fetch the sender keys delivered to this device, open each after
 *   verifying the sending member's devices, then decrypt the history.
 * - The epoch changes whenever members or their devices change; a new sender
 *   key is then made on the next send, so people who left cannot read on and
 *   newcomers only read from when they joined.
 */
import type { InstanceClient } from '../instance-client.js';
import {
  CHAT_ENCODING, ChatCryptoError, decryptMessage, encryptMessage, newSenderKey, openSenderKey, sealSenderKey,
  type AgreementKeyPair, type ChatContent, type OwnSenderKey, type SenderKeyState,
} from './crypto.js';
import { HATEFUL, isHateful } from '../safety.js';
import { verifyMemberDevices, type VerifiedDevice } from './directory.js';

/** Device-local storage for key state (SQLite on phones, IndexedDB in browsers). */
export interface ChatStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface ChatDevice {
  id: string;
  agreement: AgreementKeyPair;
}

export interface ChatMessage {
  seq: number;
  conversationId: string;
  senderDid: string;
  senderName: string;
  sentAt: string;
  /** null when this device cannot read it (e.g. sent before you joined). */
  content: ChatContent | null;
  error?: string;
  /** An admin removed it, or whoever wrote it deleted their identity. */
  removed?: boolean;
}

interface ReceivedKey { state: SenderKeyState; conversationId: string; epoch: number; senderDid: string; senderDeviceId: string }

export class ChatEngine {
  readonly #api: InstanceClient;
  readonly #token: () => Promise<string>;
  readonly #device: ChatDevice;
  readonly #store: ChatStore;
  readonly #domain: string;
  readonly #verified = new Map<string, { devices: VerifiedDevice[]; stamp: string }>();

  constructor(p: { api: InstanceClient; token: () => Promise<string>; device: ChatDevice; store: ChatStore; domain: string }) {
    this.#api = p.api;
    this.#token = p.token;
    this.#device = p.device;
    this.#store = p.store;
    this.#domain = p.domain;
  }

  get deviceId() {
    return this.#device.id;
  }

  // ── sending ─────────────────────────────────────────────────────────────

  async send(conversationId: string, content: ChatContent): Promise<{ seq: number }> {
    // The server can't read messages, so this is the only place to check them.
    if (content.t === 'text' && isHateful(content.body)) throw new Error(HATEFUL);
    for (let attempt = 0; ; attempt++) {
      const key = await this.#currentSenderKey(conversationId);
      const n = key.next;
      key.next = n + 1;
      await this.#store.set(ownKeyName(conversationId, key.epoch), JSON.stringify(key)); // never reuse an index
      const payload = await encryptMessage(key, n, content);
      try {
        return await this.#api.sendChatMessage(await this.#token(), conversationId, { epoch: key.epoch, senderKeyId: key.id, encoding: CHAT_ENCODING, payload });
      } catch (err) {
        // The epoch moved on (someone joined or left): make a new key and try again.
        if ((err as { status?: number }).status === 409 && attempt < 2) continue;
        throw err;
      }
    }
  }

  /** This device's sender key for the current epoch, created and delivered if needed. */
  async #currentSenderKey(conversationId: string): Promise<OwnSenderKey> {
    for (let attempt = 0; ; attempt++) {
      const c = await this.#api.chatConversation(await this.#token(), conversationId);
      const stored = await this.#store.get(ownKeyName(conversationId, c.epoch));
      if (stored && c.mySenderKeyId) {
        const key = JSON.parse(stored) as OwnSenderKey;
        if (key.id === c.mySenderKeyId) return key;
      }
      const key = newSenderKey(conversationId, c.epoch);
      const devices = await this.#verifiedDevices([...new Set(c.recipients.map((r) => r.did))]);
      const envelopes = [];
      for (const r of c.recipients) {
        const dev = devices.find((d) => d.id === r.deviceId && d.did === r.did);
        if (!dev) continue; // failed verification: never gets the key
        envelopes.push({
          recipientDeviceId: r.deviceId,
          envelope: await sealSenderKey(
            { conversationId, epoch: c.epoch, senderKeyId: key.id, senderDeviceId: this.#device.id, recipientDeviceId: r.deviceId },
            key, this.#device.agreement, dev.agreementKey,
          ),
        });
      }
      await this.#store.set(ownKeyName(conversationId, c.epoch), JSON.stringify(key));
      try {
        await this.#api.publishSenderKey(await this.#token(), conversationId, { epoch: c.epoch, senderKeyId: key.id, envelopes });
        return key;
      } catch (err) {
        if ((err as { status?: number }).status === 409 && attempt < 3) continue; // devices or epoch changed meanwhile
        throw err;
      }
    }
  }

  // ── reading ─────────────────────────────────────────────────────────────

  /** Messages after `afterSeq`, verified and decrypted on this device. */
  async messages(conversationId: string, afterSeq = 0): Promise<ChatMessage[]> {
    const { messages } = await this.#api.chatMessages(await this.#token(), conversationId, afterSeq);
    if (messages.some((m) => !this.#seen.has(m.senderKeyId))) await this.syncKeys();
    const out: ChatMessage[] = [];
    for (const m of messages) {
      const base = { seq: m.seq, conversationId, senderDid: m.senderDid, senderName: m.senderName, sentAt: m.createdAt };
      if (m.removed) { out.push({ ...base, content: null, removed: true, error: 'This message was removed.' }); continue; }
      const raw = await this.#store.get(`in:${m.senderKeyId}`);
      if (!raw) { out.push({ ...base, content: null, error: 'No key on this device for this message.' }); continue; }
      const k = JSON.parse(raw) as ReceivedKey;
      if (k.conversationId !== conversationId || k.epoch !== m.epoch || k.senderDid !== m.senderDid) {
        out.push({ ...base, content: null, error: 'Message does not match its key.' });
        continue;
      }
      try {
        out.push({ ...base, content: await decryptMessage(k.state, { conversationId, epoch: m.epoch, senderKeyId: m.senderKeyId }, m.payload) });
      } catch (err) {
        out.push({ ...base, content: null, error: err instanceof ChatCryptoError ? err.message : 'Could not read this message.' });
      }
    }
    return out;
  }

  readonly #seen = new Set<string>();

  /**
   * Fetch and open sender keys delivered to this device since last time. The server gives
   * them in parts; a phone that was just restored starts from the first one.
   */
  async syncKeys(): Promise<number> {
    let opened = 0;
    for (;;) {
      const part = await this.#syncKeysOnce();
      opened += part.opened;
      if (!part.more) return opened;
    }
  }

  async #syncKeysOnce(): Promise<{ opened: number; more: boolean }> {
    const cursor = Number(await this.#store.get('keys:cursor') ?? 0);
    const { envelopes, cursor: next } = await this.#api.chatKeyEnvelopes(await this.#token(), cursor);
    let opened = 0;
    for (const e of envelopes) {
      if (await this.#store.get(`in:${e.senderKeyId}`)) { this.#seen.add(e.senderKeyId); continue; }
      const sender = (await this.#verifiedDevices([e.senderDid])).find((d) => d.id === e.senderDeviceId);
      if (!sender) continue; // sending device does not verify: ignore its key
      try {
        const state = await openSenderKey(
          { conversationId: e.conversationId, epoch: e.epoch, senderKeyId: e.senderKeyId, senderDeviceId: e.senderDeviceId, recipientDeviceId: this.#device.id },
          e.envelope, this.#device.agreement, sender.agreementKey,
        );
        const rec: ReceivedKey = { state, conversationId: e.conversationId, epoch: e.epoch, senderDid: e.senderDid, senderDeviceId: e.senderDeviceId };
        await this.#store.set(`in:${e.senderKeyId}`, JSON.stringify(rec));
        this.#seen.add(e.senderKeyId);
        opened++;
      } catch {
        // Not sealed for us by that device: ignore.
      }
    }
    await this.#store.set('keys:cursor', String(next));
    return { opened, more: envelopes.length > 0 && next > cursor };
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #verifiedDevices(dids: string[]): Promise<VerifiedDevice[]> {
    const { members } = await this.#api.chatDirectory(await this.#token(), dids);
    const out: VerifiedDevice[] = [];
    for (const entry of members) {
      const stamp = JSON.stringify([entry.rotationLog.length, entry.delegation, entry.devices]);
      let v = this.#verified.get(entry.did);
      if (!v || v.stamp !== stamp) {
        v = { devices: verifyMemberDevices(entry).devices, stamp };
        this.#verified.set(entry.did, v);
      }
      out.push(...v.devices);
    }
    return out;
  }
}

const ownKeyName = (conversationId: string, epoch: number) => `own:${conversationId}:${epoch}`;

/** An in-memory ChatStore (tests, or a browser tab without storage). */
export function memoryChatStore(): ChatStore {
  const m = new Map<string, string>();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
}
