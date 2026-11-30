/**
 * Space records (P11) — a Space's **governance** and **membership**, as a device holds them.
 *
 * The replication machinery is the stack's (CRE RecordSets `exchange:governance` and
 * `exchange:vtc-membership`, both `target: 'peer'`, `resync: 'on-connect'`), and the
 * *serving* side — the hub's materializers — is the utility server's (plan §14, item 2).
 * This module is our half: **what a device does with what it pulls.**
 *
 * Three rules, because the carrier is not trusted:
 *
 *  1. **Authorship.** A payload is a `coactos-space-records/v1` envelope signed by the
 *     Space itself (its VTC's community key) over a canonical digest. A hub, a peer or a
 *     network in the middle can carry it — and can also lie — so nothing is applied
 *     unless the Space's own proof is on it. The signer's key travels with the envelope
 *     for self-containment, and a caller that already knows the Space's key (from its own
 *     trust DB, or from the VMC that admitted it) passes it as `expectedSignerKey` and
 *     the two must match.
 *  2. **Subset.** A device keeps the declared subset and nothing else: thresholds and
 *     bindings, and who is in the Space (DID, role, status). Anything else in the
 *     envelope is reported as dropped rather than stored — a device is not a replica of
 *     the hub's schema.
 *  3. **Monotonicity (offline/conflict).** Every snapshot carries `seq`, which only ever
 *     goes up, so an older or replayed snapshot can never revert a rule change on a
 *     device that is briefly offline. Equal is a no-op, never a write.
 *
 * A device's *writes* still belong to the Space: the mirror here is read-only state, kept
 * so a Space's rules and roster can be *read* with no hub reachable (`app-core`'s
 * `space_mirror`). Deciding anything still happens at the Space.
 */
import { sha256, signEd25519, verifyEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';

export const SPACE_RECORDS_VERSION = 'coactos-space-records/v1';

export class SpaceRecordsError extends Error {}

/** A Space's threshold rules, as the stack's governance carries them. */
export interface SpaceThresholds {
  /** `m` of `n` administrators decide. */
  adminThresholdM: number | null;
  adminThresholdN: number | null;
  parentCommunityDid: string | null;
}

/** One applied policy binding: the rule type, whether it is on, and its params. */
export interface SpaceBinding {
  ruleType: string;
  enabled: boolean;
  params: Record<string, unknown> | null;
}

export interface SpaceMemberRow {
  did: string;
  role: string;
  status: string;
}

export interface SpaceRecordsProof {
  signerDid: string;
  /** base64 Ed25519 — the Space's community key (a device can check it against its own). */
  signerKey: string;
  /** base64 Ed25519 over `spaceRecordsDigest(...)`. */
  signature: string;
}

/**
 * A Space's replicated records: the unit the hub materializes and a device applies.
 * `seq` is the Space's own counter — it only increases, and it is what makes an offline
 * device safe from an out-of-order or replayed answer.
 */
export interface SpaceRecords {
  v: typeof SPACE_RECORDS_VERSION;
  did: string;
  seq: number;
  updatedAt: number;
  thresholds: SpaceThresholds;
  bindings: SpaceBinding[];
  members: SpaceMemberRow[];
  proof: SpaceRecordsProof;
}

/** The declared subset: exactly what a device keeps, and nothing more. */
export interface SpaceSubset {
  thresholds: SpaceThresholds;
  bindings: SpaceBinding[];
  members: SpaceMemberRow[];
}

const b64 = (u: Uint8Array): string => {
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
};

const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Canonical JSON: keys sorted, `undefined` dropped, so both sides digest the same bytes
 * regardless of how the object was built or transported.
 */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null) as string;
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/** What the Space signs: the payload without its proof. */
const bodyOf = (r: SpaceRecords): Omit<SpaceRecords, 'proof'> => ({
  v: r.v, did: r.did, seq: r.seq, updatedAt: r.updatedAt,
  thresholds: r.thresholds, bindings: r.bindings, members: r.members,
});

/** The digest a Space signs, and a device checks. */
export function spaceRecordsDigest(records: Omit<SpaceRecords, 'proof'> | SpaceRecords): Uint8Array {
  const body = 'proof' in records ? bodyOf(records as SpaceRecords) : (records as Omit<SpaceRecords, 'proof'>);
  return sha256(new TextEncoder().encode(canonical(body)));
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The payload a Space (or the hub materializing for it) signs. */
export interface SpaceRecordsInput {
  did: string;
  seq: number;
  updatedAt: number;
  thresholds: SpaceThresholds;
  bindings: SpaceBinding[];
  members: SpaceMemberRow[];
}

/**
 * Build — and sign — a Space's records. The **Space** does this: in this deployment the
 * hub materializes the record set for that VTC and signs with the community key it holds
 * (plan §14 item 2), so a device only ever verifies. `signerPublicKey` is carried in the
 * envelope, so a device that has never seen this instance can still check the signature.
 */
export function buildSpaceRecords(
  input: SpaceRecordsInput,
  signer: { signerDid: string; secretKey: Uint8Array; signerPublicKey: Uint8Array },
): SpaceRecords {
  const body: Omit<SpaceRecords, 'proof'> = { v: SPACE_RECORDS_VERSION, ...input };
  const signature = signEd25519(spaceRecordsDigest(body), signer.secretKey);
  return { ...body, proof: { signerDid: signer.signerDid, signerKey: b64(signer.signerPublicKey), signature: b64(signature) } };
}

/**
 * Verify an envelope before anything is applied. Shape first, then the Space's own proof —
 * and when this device already knows the Space's key, the carried one must be that key.
 */
export function verifySpaceRecords(records: unknown, opts: { expectedSignerKey?: Uint8Array } = {}): SpaceRecords {
  const r = records as Partial<SpaceRecords> | null;
  if (!r || typeof r !== 'object') throw new SpaceRecordsError('not a Space records envelope');
  if (r.v !== SPACE_RECORDS_VERSION) throw new SpaceRecordsError(`unknown envelope version: ${String(r.v)}`);
  if (typeof r.did !== 'string' || !r.did) throw new SpaceRecordsError('the envelope names no Space');
  if (!Number.isInteger(r.seq) || (r.seq as number) < 1) throw new SpaceRecordsError('seq must be a positive integer');
  if (!Number.isInteger(r.updatedAt)) throw new SpaceRecordsError('updatedAt must be unix seconds');
  if (!r.thresholds || typeof r.thresholds !== 'object' || !Array.isArray(r.bindings) || !Array.isArray(r.members)) {
    throw new SpaceRecordsError('the envelope is missing the subset (thresholds, bindings, members)');
  }
  const proof = r.proof as Partial<SpaceRecordsProof> | undefined;
  if (!proof || typeof proof.signerDid !== 'string' || typeof proof.signerKey !== 'string' || typeof proof.signature !== 'string') {
    throw new SpaceRecordsError('the envelope carries no proof');
  }
  let key: Uint8Array;
  let signature: Uint8Array;
  try {
    key = unb64(proof.signerKey);
    signature = unb64(proof.signature);
  } catch {
    throw new SpaceRecordsError('the proof is not valid base64');
  }
  if (opts.expectedSignerKey && !sameBytes(key, opts.expectedSignerKey)) {
    throw new SpaceRecordsError('this Space is signed by a different key than the one this device knows');
  }
  if (signature.length !== 64 || !verifyEd25519(signature, spaceRecordsDigest(records as SpaceRecords), key)) {
    throw new SpaceRecordsError('the Space’s signature does not cover these records');
  }
  return records as SpaceRecords;
}

/**
 * Is `candidate` strictly newer than what the device holds? Equal is a no-op: a device never
 * writes the same snapshot twice, and never moves backwards (the offline/replay rule).
 */
export function isNewerSpaceRecords(candidate: { seq: number }, current: { seq: number } | null | undefined): boolean {
  return !current || candidate.seq > current.seq;
}

/**
 * The declared subset, and anything the envelope carried that a device does not keep.
 * Dropping is **reported**, never silent: a device that quietly ignored a field it did not
 * understand would look like it had accepted it.
 */
export function projectSpaceSubset(records: SpaceRecords): { subset: SpaceSubset; dropped: string[] } {
  const known = new Set(['v', 'did', 'seq', 'updatedAt', 'thresholds', 'bindings', 'members', 'proof']);
  return {
    subset: {
      thresholds: {
        adminThresholdM: numOrNull(records.thresholds.adminThresholdM),
        adminThresholdN: numOrNull(records.thresholds.adminThresholdN),
        parentCommunityDid: typeof records.thresholds.parentCommunityDid === 'string' ? records.thresholds.parentCommunityDid : null,
      },
      bindings: records.bindings.map((b) => ({
        ruleType: String(b.ruleType),
        enabled: b.enabled === true,
        params: b.params && typeof b.params === 'object' ? b.params : null,
      })),
      members: records.members.map((m) => ({ did: String(m.did), role: String(m.role), status: String(m.status) })),
    },
    dropped: Object.keys(records).filter((k) => !known.has(k)),
  };
}
