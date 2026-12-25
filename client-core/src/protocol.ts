/**
 * Wire-level constants shared by the CoActOS app and instances. Kept free of
 * runtime dependencies so the server can import it too.
 */

/** The app context CoActOS provisions on a person's VTA. */
export const CONTEXT_ID = 'coactos';

export type SignedPurpose = 'setup' | 'join' | 'apply' | 'login' | 'link' | 'formalize' | 'listing' | 'petition' | 'endorse' | 'restore' | 'agent-connect' | 'agent-login';

/**
 * The exact text a device signs with its CoActOS context key. Binding the
 * purpose, instance domain, server nonce and DID prevents replay across
 * purposes, instances and identities. For `restore` the phone does not know its
 * DID yet, so the public key (base64) that signs takes its place.
 */
export function signedStatement(purpose: SignedPurpose, domain: string, nonce: string, did: string): string {
  return `coactos-${purpose}/v1\n${domain}\n${nonce}\n${did}`;
}

/**
 * Whether a challenge naming `domain` may be signed for the organization at `address`: a
 * signature is good at the domain it names, so that has to be the one we are talking to.
 * Development servers call themselves `localhost`, or run on this computer.
 */
export function challengeIsFrom(address: string, domain: string): boolean {
  try {
    const at = new URL(address).hostname;
    const named = new URL(`https://${domain}`).hostname;
    return named === at || named === 'localhost' || ['localhost', '127.0.0.1', '[::1]'].includes(at);
  } catch { return false; }
}

export type CoactosLink =
  | { kind: 'setup'; instance: string; token: string }
  | { kind: 'join'; instance: string; token: string }
  /** Apply to join: creates a request an organization admin reviews. `token` is the apply ticket. */
  | { kind: 'apply'; instance: string; token: string }
  /** A browser asking to be linked; `token` is the link session id. */
  | { kind: 'link'; instance: string; token: string }
  /** Someone's in-person connection code ("we know each other"); `token` is the code's secret. */
  | { kind: 'connect'; instance: string; token: string }
  /** For the program that runs an AI agent, not for a phone: the agent asks to join with the link's maker as its sponsor. */
  | { kind: 'agent'; instance: string; token: string };

/** Parse a coactos://setup, coactos://join or coactos://link link (what the QR codes carry). */
export function parseCoactosLink(raw: string): CoactosLink {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('That is not a CoActOS link.');
  }
  if (u.protocol !== 'coactos:') throw new Error('That is not a CoActOS link.');
  const kind = (u.hostname || u.pathname.replace(/^\/+/, '')).toLowerCase();
  const instance = u.searchParams.get('instance')?.replace(/\/+$/, '');
  const token = u.searchParams.get('token');
  if ((kind !== 'setup' && kind !== 'join' && kind !== 'apply' && kind !== 'link' && kind !== 'connect' && kind !== 'agent') || !instance || !token) {
    throw new Error('This CoActOS link is incomplete.');
  }
  const scheme = new URL(instance).protocol;
  if (scheme !== 'https:' && scheme !== 'http:') throw new Error('The link names an invalid instance address.');
  return { kind, instance, token };
}

export function buildCoactosLink(link: CoactosLink): string {
  return `coactos://${link.kind}?instance=${encodeURIComponent(link.instance)}&token=${encodeURIComponent(link.token)}`;
}

/**
 * Short, human-comparable fingerprint of a browser key (shown on both the
 * laptop and the phone so the person can check they are linking the right one).
 * Groups of 4 hex characters from SHA-256 of the raw public key.
 */
export function keyFingerprint(sha256: (b: Uint8Array) => Uint8Array, publicKey: Uint8Array): string {
  const hex = Array.from(sha256(publicKey).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.match(/.{4}/g)!.join(' ');
}

// ── linking a browser (its sign-in key and, optionally, its chat key) ───────

function joinKeys(authKey: Uint8Array, chatKey?: Uint8Array | null): Uint8Array {
  if (!chatKey) return authKey;
  const out = new Uint8Array(authKey.length + chatKey.length);
  out.set(authKey, 0);
  out.set(chatKey, authKey.length);
  return out;
}

/** The short code shown on both the browser and the phone. Each side computes it from the keys itself. */
export function linkFingerprint(sha256: (b: Uint8Array) => Uint8Array, authKey: Uint8Array, chatKey?: Uint8Array | null): string {
  return keyFingerprint(sha256, joinKeys(authKey, chatKey));
}

// ── the directory and join petitions (P10) ─────────────────────────────────
//
// Each of these binds the server's nonce to the thing the act is about, exactly as
// `formalize` binds a group: an admin listing a Space, someone petitioning to join
// one, and a member endorsing a petition.

/** What a Space's admin signs to publish or withdraw its public listing. */
export function listingNonce(nonce: string, circleId: string): string {
  return `${nonce}:${circleId}`;
}

/** What a petitioner signs: the act is about one Space, so the Space is in the nonce. */
export function petitionNonce(nonce: string, circleId: string): string {
  return `${nonce}:${circleId}`;
}

/** What a member signs to endorse a petition (the act is about one petition). */
export function endorseNonce(nonce: string, petitionId: string): string {
  return `${nonce}:${petitionId}`;
}

/** The version tag of the descriptor a Space signs for its public listing. */
export const LISTING_DESCRIPTOR_VERSION = 'coactos-space-listing/v1';

