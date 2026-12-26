/**
 * Seed-derived rotation keys: one 24-word phrase restores any rotation state.
 *
 * Scheme `p2pts-seed-rotation/v1` (a CoActOS device layer):
 *
 *   index 0            → the root seed itself (exactly what exportSeedPhrase encodes,
 *                        so an unrotated VTA restores in any current agent)
 *   index n ≥ 1, cand c → HKDF-SHA256(ikm = root seed,
 *                                     salt = "p2pts/scid-vh/rotation/v1",
 *                                     info = u32be(n) ‖ u32be(c), 32 bytes)
 *
 * Every derived value is an Ed25519 seed (noble v2 secret key). Pre-rotation
 * commits to index n+1 while index n is current.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Ed25519KeyPair } from '@p2p-trust-stack/core/crypto/primitives.js';

export const ROTATION_DERIVATION_SCHEME = 'p2pts-seed-rotation/v1';
const SALT = new TextEncoder().encode('p2pts/scid-vh/rotation/v1');

export function rotationSeed(rootSeed: Uint8Array, index: number, candidate = 0): Uint8Array {
  if (rootSeed.length !== 32) throw new Error('root seed must be 32 bytes');
  if (!Number.isInteger(index) || index < 0 || !Number.isInteger(candidate) || candidate < 0) {
    throw new Error('index and candidate must be non-negative integers');
  }
  if (index === 0) {
    if (candidate !== 0) throw new Error('index 0 has a single key: the root seed');
    return rootSeed.slice();
  }
  const info = new Uint8Array(8);
  const view = new DataView(info.buffer);
  view.setUint32(0, index, false);
  view.setUint32(4, candidate, false);
  return hkdf(sha256, rootSeed, SALT, info, 32);
}

const AGENT_SALT = new TextEncoder().encode('coactos/own-agent/v1');

/**
 * The root seed of an AI agent a person runs with their own AI tool: made from the person's own
 * root seed and a label, which is no secret. So the agent's keys are never stored, and the
 * person's 24 words bring them back. Nothing in the agent's identity shows whose it is.
 */
export function agentSeed(rootSeed: Uint8Array, label: string): Uint8Array {
  if (rootSeed.length !== 32) throw new Error('root seed must be 32 bytes');
  if (!/^[\w-]{16,64}$/.test(label)) throw new Error('an agent label is 16 to 64 letters and digits');
  return hkdf(sha256, rootSeed, AGENT_SALT, new TextEncoder().encode(label), 32);
}

export function rotationKeyPair(rootSeed: Uint8Array, index: number, candidate = 0): Ed25519KeyPair {
  const secretKey = rotationSeed(rootSeed, index, candidate);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}
