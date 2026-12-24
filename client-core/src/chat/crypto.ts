/**
 * Chat cryptography, scheme "sk1": Sender Keys (the Signal group design) over
 * the trust stack's primitives. Plan §7.2.
 *
 * - Each device keeps, per conversation epoch, a sender key: a 32-byte chain
 *   key ratcheted with HMAC-SHA256, and an Ed25519 key that signs its messages.
 *     messageKey(n) = HMAC(chainKey(n), 0x01),  chainKey(n+1) = HMAC(chainKey(n), 0x02)
 * - A message is ChaCha20-Poly1305 encrypted once under messageKey(n) and
 *   signed by the sender key's Ed25519 key.
 * - The sender key is delivered to every device of every member, sealed with
 *   HPKE in Auth mode (DHKEM-X25519 / HKDF-SHA256 / ChaCha20-Poly1305) from the
 *   sending device's agreement key, so recipients know which device sent it.
 *
 * Custom protocol code on standard primitives: needs the security review of
 * Phase 12 before release (plan §7.5).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';
import { primitives } from '@coactos/vta-core';

export const CHAT_ENCODING = 'sk1';

export class ChatCryptoError extends Error {}

const te = new TextEncoder();
const td = new TextDecoder();
const b64 = (u: Uint8Array) => {
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const own = (u: Uint8Array) => u.slice(0); // a Uint8Array with its own ArrayBuffer
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

// ── the sender-key chain ───────────────────────────────────────────────────

export interface SenderKeyState {
  /** Chain key at `iteration` (base64). */
  chainKey: string;
  iteration: number;
  /** Ed25519 public key that signs this chain's messages (base64). */
  signingPublicKey: string;
}

export interface OwnSenderKey extends SenderKeyState {
  id: string;
  conversationId: string;
  epoch: number;
  /** Next iteration to use when sending. */
  next: number;
  signingSecretKey: string;
}

export function newSenderKey(conversationId: string, epoch: number): OwnSenderKey {
  const signingSecret = ed25519.utils.randomSecretKey();
  const chainKey = b64(random(32));
  return {
    id: b64(random(12)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c]!)),
    conversationId, epoch, chainKey, iteration: 0, next: 0,
    signingPublicKey: b64(ed25519.getPublicKey(signingSecret)),
    signingSecretKey: b64(signingSecret),
  };
}

/** messageKey(n) from a chain state at iteration i ≤ n. */
export function messageKeyAt(state: SenderKeyState, n: number): Uint8Array {
  if (n < state.iteration) throw new ChatCryptoError('That message predates the key this device received.');
  if (n - state.iteration > 100_000) throw new ChatCryptoError('Message index out of range.');
  let chain = unb64(state.chainKey);
  for (let i = state.iteration; i < n; i++) chain = hmac(sha256, chain, Uint8Array.of(0x02));
  return hmac(sha256, chain, Uint8Array.of(0x01));
}

// ── messages ────────────────────────────────────────────────────────────────

export interface MessageContext { conversationId: string; epoch: number; senderKeyId: string }

/** What is encrypted: a text, or a pointer to a shared record (a vote, a decision). */
export type ChatContent =
  | { t: 'text'; body: string }
  | { t: 'vote'; voteId: string; title: string }
  | { t: 'decision'; decisionId: string; title: string };

interface WireMessage { v: 1; n: number; nonce: string; ct: string; sig: string }

const messageAad = (c: MessageContext, n: number) => te.encode(`coactos-chat-msg/v1|${c.conversationId}|${c.epoch}|${c.senderKeyId}|${n}`);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

async function aead(key: Uint8Array) {
  return new Chacha20Poly1305().createEncryptionContext(own(key).buffer as ArrayBuffer);
}

/** Encrypt and sign one message at iteration `n` of the sender key. */
export async function encryptMessage(key: OwnSenderKey, n: number, content: ChatContent): Promise<string> {
  const ctx = { conversationId: key.conversationId, epoch: key.epoch, senderKeyId: key.id };
  const aad = messageAad(ctx, n);
  const nonce = random(12);
  const ct = new Uint8Array(await (await aead(messageKeyAt(key, n))).seal(own(nonce).buffer as ArrayBuffer, own(te.encode(JSON.stringify(content))).buffer as ArrayBuffer, own(aad).buffer as ArrayBuffer));
  const sig = ed25519.sign(concat(aad, nonce, ct), unb64(key.signingSecretKey));
  const wire: WireMessage = { v: 1, n, nonce: b64(nonce), ct: b64(ct), sig: b64(sig) };
  return JSON.stringify(wire);
}

/** Verify and decrypt a message with the sender key state this device received. */
export async function decryptMessage(state: SenderKeyState, ctx: MessageContext, payload: string): Promise<ChatContent> {
  let wire: WireMessage;
  try {
    wire = JSON.parse(payload);
  } catch {
    throw new ChatCryptoError('Unreadable message.');
  }
  if (wire?.v !== 1 || !Number.isInteger(wire.n)) throw new ChatCryptoError('Unknown message format.');
  const aad = messageAad(ctx, wire.n);
  const nonce = unb64(wire.nonce);
  const ct = unb64(wire.ct);
  if (!ed25519.verify(unb64(wire.sig), concat(aad, nonce, ct), unb64(state.signingPublicKey))) {
    throw new ChatCryptoError('Message signature does not verify.');
  }
  const mk = messageKeyAt(state, wire.n);
  let pt: Uint8Array;
  try {
    pt = new Uint8Array(await (await aead(mk)).open(own(nonce).buffer as ArrayBuffer, own(ct).buffer as ArrayBuffer, own(aad).buffer as ArrayBuffer));
  } catch {
    throw new ChatCryptoError('Message does not decrypt.');
  }
  return JSON.parse(td.decode(pt)) as ChatContent;
}

// ── delivering a sender key to a device ────────────────────────────────────

export interface EnvelopeContext {
  conversationId: string;
  epoch: number;
  senderKeyId: string;
  senderDeviceId: string;
  recipientDeviceId: string;
}

const envelopeAad = (c: EnvelopeContext) =>
  te.encode(`coactos-chat-key/v1|${c.conversationId}|${c.epoch}|${c.senderKeyId}|${c.senderDeviceId}|${c.recipientDeviceId}`);

export interface AgreementKeyPair { secretKey: Uint8Array; publicKey: Uint8Array }

/** Seal the current state of a sender key for one recipient device (HPKE Auth from the sending device's key). */
export async function sealSenderKey(
  ctx: EnvelopeContext, state: SenderKeyState, sender: AgreementKeyPair, recipientAgreementKey: Uint8Array,
): Promise<string> {
  const plaintext = te.encode(JSON.stringify({ chainKey: state.chainKey, iteration: state.iteration, signingPublicKey: state.signingPublicKey }));
  const { enc, ciphertext } = await primitives.hpkeAuthSeal(
    await primitives.importHpkePublicKey(own(recipientAgreementKey)),
    await primitives.importHpkeKeyPair({ secretKey: own(sender.secretKey), publicKey: own(sender.publicKey) }),
    plaintext, envelopeAad(ctx),
  );
  return JSON.stringify({ v: 1, enc: b64(enc), ct: b64(ciphertext) });
}

/** Open a sender key sealed for this device; fails unless it was sealed by `senderAgreementKey`. */
export async function openSenderKey(
  ctx: EnvelopeContext, envelope: string, recipient: AgreementKeyPair, senderAgreementKey: Uint8Array,
): Promise<SenderKeyState> {
  let e: { v: number; enc: string; ct: string };
  try {
    e = JSON.parse(envelope);
  } catch {
    throw new ChatCryptoError('Unreadable key envelope.');
  }
  let pt: Uint8Array;
  try {
    pt = await primitives.hpkeAuthOpen(
      await primitives.importHpkeKeyPair({ secretKey: own(recipient.secretKey), publicKey: own(recipient.publicKey) }),
      await primitives.importHpkePublicKey(own(senderAgreementKey)),
      unb64(e.enc), unb64(e.ct), envelopeAad(ctx),
    );
  } catch {
    throw new ChatCryptoError('Key envelope does not open: not sealed for this device by that sender.');
  }
  const s = JSON.parse(td.decode(pt)) as SenderKeyState;
  if (typeof s.chainKey !== 'string' || !Number.isInteger(s.iteration) || typeof s.signingPublicKey !== 'string') {
    throw new ChatCryptoError('Malformed sender key.');
  }
  return s;
}

/** A fresh X25519 key pair (browsers' chat keys). */
export function newAgreementKeyPair(): AgreementKeyPair {
  const kp = primitives.generateX25519KeyPair();
  return { secretKey: kp.secretKey, publicKey: kp.publicKey };
}

export const chatB64 = { encode: b64, decode: unb64 };
