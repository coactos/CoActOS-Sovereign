/**
 * Wire-level constants shared by the CoActOS app and instances. Kept free of
 * runtime dependencies so the server can import it too.
 */

/** The app context CoActOS provisions on a person's VTA. */
export const CONTEXT_ID = 'coactos';

export type SignedPurpose = 'setup' | 'join' | 'login';

/**
 * The exact text a device signs with its CoActOS context key. Binding the
 * purpose, instance domain, server nonce and DID prevents replay across
 * purposes, instances and identities.
 */
export function signedStatement(purpose: SignedPurpose, domain: string, nonce: string, did: string): string {
  return `coactos-${purpose}/v1\n${domain}\n${nonce}\n${did}`;
}

export type CoactosLink =
  | { kind: 'setup'; instance: string; token: string }
  | { kind: 'join'; instance: string; token: string };

/** Parse a coactos://setup or coactos://join link (what setup/invite QR codes carry). */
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
  if ((kind !== 'setup' && kind !== 'join') || !instance || !token) {
    throw new Error('This CoActOS link is incomplete.');
  }
  const scheme = new URL(instance).protocol;
  if (scheme !== 'https:' && scheme !== 'http:') throw new Error('The link names an invalid instance address.');
  return { kind, instance, token };
}

export function buildCoactosLink(link: CoactosLink): string {
  return `coactos://${link.kind}?instance=${encodeURIComponent(link.instance)}&token=${encodeURIComponent(link.token)}`;
}
