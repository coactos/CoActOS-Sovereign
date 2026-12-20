/**
 * Chunked QR exchange for the offline, in-person VRC ceremony (D17).
 *
 * The identity packet (DID + name + rotation log) and the signed handshakes may
 * each exceed a single QR code's comfortable capacity, so any JSON payload is
 * encoded into 1..N short text frames. Each frame carries a reassembly header,
 * so a scanner can collect frames in any order across several codes.
 *
 * This is transport only: it moves bytes between two phones standing together.
 * It carries no trust of its own — verification happens in `vta-core`'s
 * `verifyHandshake` / `completeRelationship` / `keepPeerVrc`.
 */

const MAGIC = 'coactos-rex';
/** base64url characters per frame (a QR comfortably holds ~1.7 KB alphanumeric). */
const CHUNK = 1500;

function b64urlString(s: string): string {
  // UTF-8-safe base64url (the payload is ASCII after JSON; this just keeps it
  // that way regardless of any stray non-ASCII in labels).
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64urlString(s: string): string {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Encode a JSON payload into one or more QR-scannable frames. */
export function encodeExchange(payload: unknown): string[] {
  const encoded = b64urlString(JSON.stringify(payload));
  const id = randomId();
  const count = Math.max(1, Math.ceil(encoded.length / CHUNK));
  const frames: string[] = [];
  for (let i = 0; i < count; i++) {
    const data = encoded.slice(i * CHUNK, (i + 1) * CHUNK);
    frames.push(`${MAGIC}|${id}|${i}|${count}|${data}`);
  }
  return frames;
}

interface PendingPayload {
  count: number;
  parts: Array<string | undefined>;
  received: number;
}

/**
 * Reassembles payloads from scanned frames. Frames may arrive in any order and
 * across multiple codes; `feed` returns the decoded payload once its frame set
 * is complete.
 */
export class ExchangeDecoder {
  readonly #pending = new Map<string, PendingPayload>();

  /** Drop any half-collected payloads (e.g. a ceremony was cancelled). */
  reset(): void {
    this.#pending.clear();
  }

  /** Progress of the in-flight reassembly (received/expected), or null when idle. */
  progress(): { received: number; count: number } | null {
    for (const p of this.#pending.values()) return { received: p.received, count: p.count };
    return null;
  }

  /** Feed one scanned frame; returns the complete payload, or `undefined` if more frames are needed. */
  feed(frameText: string): unknown {
    const parts = frameText.trim().split('|');
    if (parts.length !== 5 || parts[0] !== MAGIC) return undefined;
    const [, id, indexStr, countStr, data] = parts;
    const index = Number(indexStr);
    const count = Number(countStr);
    if (!id || !Number.isInteger(index) || !Number.isInteger(count) || index < 0 || count < 1 || index >= count) return undefined;

    let p = this.#pending.get(id);
    if (!p) {
      p = { count, parts: new Array(count).fill(undefined), received: 0 };
      this.#pending.set(id, p);
    } else if (p.count !== count) {
      return undefined; // a new payload reusing the id with a different frame count — stale/conflict
    }
    if (p.parts[index] !== undefined) return undefined; // duplicate frame; ignore
    p.parts[index] = data;
    p.received += 1;
    if (p.received !== count) return undefined;

    this.#pending.delete(id);
    try {
      return JSON.parse(fromB64urlString(p.parts.join('')));
    } catch {
      return undefined;
    }
  }
}

/** A self-describing helper for what a peer shows vs. scans (just for clarity in the UI). */
export type ExchangeKind = 'identity' | 'handshake-request' | 'handshake-accept' | 'peer-vrc';