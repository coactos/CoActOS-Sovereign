/**
 * App-context key derivation (one SCID, many apps).
 *
 * Byte-for-byte compatible with the stack's agent-app/src/context-manager.ts
 * (deriveContextSigningKey / deriveContextAgreementKey), re-implemented on
 * @noble so it runs on devices (a CoActOS device layer, not yet upstream).
 *
 * NOTE: the `fpts-context:<id>:<sign|agree>` HMAC label is a **stack-wide wire
 * constant** — here "FPTS" is the stack's, not CoActOS's — so it must NOT be
 * renamed to "P2PTS": doing so would derive different context keys and break
 * interoperability with every other VTA app.
 *
 *   PRK   = SHA-256(rootSecretKey)
 *   seed  = HMAC-SHA256(PRK, UTF-8("fpts-context:<contextId>:<sign|agree>") ‖ 0x01)
 *   key   = Ed25519 keypair from seed
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Ed25519KeyPair } from '@p2p-trust-stack/core/crypto/primitives.js';

function deriveEd25519(rootSecretKey: Uint8Array, info: string): Ed25519KeyPair {
  const prk = sha256(rootSecretKey);
  const infoBytes = new TextEncoder().encode(info);
  const block = new Uint8Array(infoBytes.length + 1);
  block.set(infoBytes, 0);
  block[infoBytes.length] = 0x01;
  const secretKey = hmac(sha256, prk, block);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

export function deriveContextSigningKey(rootSigningKey: Ed25519KeyPair, contextId: string): Ed25519KeyPair {
  return deriveEd25519(rootSigningKey.secretKey, `fpts-context:${contextId}:sign`);
}

export function deriveContextAgreementKey(rootAgreementKey: Ed25519KeyPair, contextId: string): Ed25519KeyPair {
  return deriveEd25519(rootAgreementKey.secretKey, `fpts-context:${contextId}:agree`);
}
