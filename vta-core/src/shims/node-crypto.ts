/**
 * Minimal `node:crypto` replacement for device bundles.
 *
 * The portable trust-stack modules only need `createHash('sha256')`
 * (src/crypto/seed-phrase.ts). Metro aliases `node:crypto` to this file;
 * anything else throws loudly rather than silently misbehaving.
 */
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * Node's crypto returns Buffers, and callers rely on that (e.g.
 * `.toString('base64url')`). The device entry installs the `buffer` polyfill
 * as globalThis.Buffer before any trust-stack code runs.
 */
type BufferLike = Uint8Array & { toString(encoding?: string): string };

function asBuffer(bytes: Uint8Array): BufferLike {
  const B = (globalThis as { Buffer?: { from(b: Uint8Array): BufferLike } }).Buffer;
  if (!B) throw new Error('node:crypto shim: globalThis.Buffer is missing (install the buffer polyfill first)');
  return B.from(bytes);
}

class Sha256Hash {
  #chunks: Uint8Array[] = [];

  update(data: Uint8Array | string): this {
    this.#chunks.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
    return this;
  }

  digest(): BufferLike;
  digest(encoding: string): string;
  digest(encoding?: string): BufferLike | string {
    const total = this.#chunks.reduce((n, c) => n + c.length, 0);
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of this.#chunks) {
      buf.set(c, off);
      off += c.length;
    }
    const out = asBuffer(sha256(buf));
    return encoding ? out.toString(encoding) : out;
  }
}

export function createHash(algorithm: string): Sha256Hash {
  if (algorithm.toLowerCase() !== 'sha256') {
    throw new Error(`node:crypto shim: createHash('${algorithm}') is not supported on device`);
  }
  return new Sha256Hash();
}

export function randomBytes(size: number): BufferLike {
  return asBuffer(globalThis.crypto.getRandomValues(new Uint8Array(size)));
}

export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}

export default { createHash, randomBytes, randomUUID };
