/**
 * Short-lived access tokens (JWT, HS256, keyed by the instance's generated
 * session_secret). There are no refresh tokens: when one expires, the device
 * simply signs a new challenge with its context key.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const ACCESS_TOKEN_TTL_S = 15 * 60;

export interface AccessClaims {
  sub: string; // member identity_uuid
  did: string;
  aud: string; // instance domain
  iat: number;
  exp: number;
  /** `agent`: an AI agent's, good only at the agent door (/api/v1/agent). */
  typ: 'access' | 'agent';
  /** Linked-browser device id, when the token was issued to a linked browser. */
  dev?: string;
}

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function issueAccessToken(secret: string, claims: Omit<AccessClaims, 'iat' | 'exp' | 'typ'>, now = Math.floor(Date.now() / 1000), typ: AccessClaims['typ'] = 'access') {
  const payload: AccessClaims = { ...claims, iat: now, exp: now + ACCESS_TOKEN_TTL_S, typ };
  const body = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}`;
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return { token: `${body}.${sig}`, expiresAt: new Date(payload.exp * 1000) };
}

/** Returns the claims, or null for any invalid, expired or foreign token. */
export function verifyAccessToken(secret: string, token: string, audience: string, now = Math.floor(Date.now() / 1000), typ: AccessClaims['typ'] = 'access'): AccessClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as AccessClaims;
    if (header.alg !== 'HS256' || c.typ !== typ || c.aud !== audience) return null;
    if (typeof c.exp !== 'number' || c.exp <= now) return null;
    if (typeof c.sub !== 'string' || typeof c.did !== 'string') return null;
    return c;
  } catch {
    return null;
  }
}
