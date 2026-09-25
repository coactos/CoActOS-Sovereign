/**
 * Multikey (publicKeyMultibase) encoding, as used in the trust stack's DID
 * documents (src/did/create.ts, where these helpers are module-private).
 */
import { base58btc } from 'multiformats/bases/base58';

const ED25519_PUB = [0xed, 0x01];
const X25519_PUB = [0xec, 0x01];

function encode(prefix: number[], key: Uint8Array): string {
  if (key.length !== 32) throw new Error('public key must be 32 bytes');
  const out = new Uint8Array(34);
  out.set(prefix, 0);
  out.set(key, 2);
  return base58btc.encode(out);
}

function decode(prefix: number[], multibase: unknown, label: string): Uint8Array {
  if (typeof multibase !== 'string') throw new Error(`${label} must be a multibase string`);
  const bytes = base58btc.decode(multibase);
  if (bytes.length !== 34 || bytes[0] !== prefix[0] || bytes[1] !== prefix[1]) {
    throw new Error(`${label} is not a ${prefix === ED25519_PUB ? 'Ed25519' : 'X25519'} Multikey`);
  }
  return bytes.slice(2);
}

export const encodeEd25519Multikey = (key: Uint8Array) => encode(ED25519_PUB, key);
export const encodeX25519Multikey = (key: Uint8Array) => encode(X25519_PUB, key);
export const decodeEd25519Multikey = (mb: unknown, label = 'key') => decode(ED25519_PUB, mb, label);
export const decodeX25519Multikey = (mb: unknown, label = 'key') => decode(X25519_PUB, mb, label);
