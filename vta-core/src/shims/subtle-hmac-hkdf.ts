/**
 * Minimal WebCrypto `SubtleCrypto` for devices without one (React Native / Hermes).
 *
 * The trust stack's HPKE suite (@hpke/core + @hpke/dhkem-x25519 +
 * @hpke/chacha20poly1305) does X25519 and ChaCha20-Poly1305 in pure JS, and
 * reaches for `crypto.subtle` only for HKDF-SHA256:
 *   - importKey('raw', …, { name: 'HMAC', hash: 'SHA-256' }) + sign('HMAC', …)
 *   - importKey('raw', …, 'HKDF') + deriveBits({ name: 'HKDF', … })
 * and multiformats' browser build (picked by Metro) hashes with
 *   - digest('SHA-256', …)   (used by did:peer:4 via multiformats/hashes/sha2)
 * This shim implements exactly those on @noble/hashes and throws for anything
 * else, so an unexpected WebCrypto dependency fails loudly instead of silently.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';

type AlgorithmLike = string | { name: string; hash?: string | { name: string }; salt?: BufferSource; info?: BufferSource };

const RAW = Symbol('raw');

interface ShimKey {
  type: 'secret';
  algorithm: { name: string; hash?: { name: string } };
  extractable: boolean;
  usages: string[];
  [RAW]: Uint8Array;
}

function bytes(data: BufferSource): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data as ArrayBuffer);
}

function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.slice().buffer as ArrayBuffer;
}

function algName(alg: AlgorithmLike): string {
  return (typeof alg === 'string' ? alg : alg.name).toUpperCase();
}

function hashFn(hash: string | { name: string } | undefined) {
  const name = (typeof hash === 'string' ? hash : hash?.name ?? '').toUpperCase();
  if (name === 'SHA-256') return sha256;
  if (name === 'SHA-384') return sha384;
  if (name === 'SHA-512') return sha512;
  throw new Error(`subtle shim: unsupported hash "${name}"`);
}

function unsupported(op: string): never {
  throw new Error(`subtle shim: ${op} is not implemented on this device`);
}

export const subtleHmacHkdf = {
  async importKey(format: string, keyData: BufferSource, algorithm: AlgorithmLike, extractable: boolean, usages: string[]) {
    if (format !== 'raw') unsupported(`importKey(${format})`);
    const name = algName(algorithm);
    if (name !== 'HMAC' && name !== 'HKDF') unsupported(`importKey(${name})`);
    const hash = typeof algorithm === 'string' ? undefined : algorithm.hash;
    const key: ShimKey = {
      type: 'secret',
      algorithm: { name, ...(hash ? { hash: typeof hash === 'string' ? { name: hash } : hash } : {}) },
      extractable,
      usages,
      [RAW]: bytes(keyData).slice(),
    };
    return key;
  },

  async sign(algorithm: AlgorithmLike, key: ShimKey, data: BufferSource): Promise<ArrayBuffer> {
    if (algName(algorithm) !== 'HMAC' || key.algorithm.name !== 'HMAC') unsupported(`sign(${algName(algorithm)})`);
    return toArrayBuffer(hmac(hashFn(key.algorithm.hash), key[RAW], bytes(data)));
  },

  async verify(algorithm: AlgorithmLike, key: ShimKey, signature: BufferSource, data: BufferSource): Promise<boolean> {
    const expected = new Uint8Array(await this.sign(algorithm, key, data));
    const given = bytes(signature);
    if (expected.length !== given.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
    return diff === 0;
  },

  async deriveBits(algorithm: AlgorithmLike, baseKey: ShimKey, length: number): Promise<ArrayBuffer> {
    if (typeof algorithm === 'string' || algName(algorithm) !== 'HKDF') unsupported(`deriveBits(${algName(algorithm)})`);
    if (length % 8 !== 0) unsupported('deriveBits with a non-byte length');
    const salt = algorithm.salt ? bytes(algorithm.salt) : new Uint8Array(0);
    const info = algorithm.info ? bytes(algorithm.info) : new Uint8Array(0);
    return toArrayBuffer(hkdf(hashFn(algorithm.hash), baseKey[RAW], salt, info, length / 8));
  },

  async digest(algorithm: AlgorithmLike, data: BufferSource): Promise<ArrayBuffer> {
    return toArrayBuffer(hashFn(typeof algorithm === 'string' ? algorithm : algorithm.name)(bytes(data)));
  },

  encrypt: () => unsupported('encrypt'),
  decrypt: () => unsupported('decrypt'),
  generateKey: () => unsupported('generateKey'),
  deriveKey: () => unsupported('deriveKey'),
  exportKey: () => unsupported('exportKey'),
  wrapKey: () => unsupported('wrapKey'),
  unwrapKey: () => unsupported('unwrapKey'),
};
