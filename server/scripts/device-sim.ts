/**
 * A stand-in for the CoActOS app during setup enrollment (until Phase 3 builds
 * the real flow on the phone). It creates a genuine did:scid:vh VTA with the
 * same trust-stack code the device uses, signs the setup challenge, and sends
 * the rotation log in the wire format the instance expects.
 */
import { ScidVhMethod } from '../../src/did/scid-vh-method.js';
import { encodeRotationLogEntry } from '../../src/did/rotation-codec.js';
import { signEd25519 } from '../../src/crypto/primitives.js';
import type { ScidVhMethodCreateResult } from '../../src/did/scid-vh-method.js';

export type SimulatedVta = ScidVhMethodCreateResult;

export async function createSimulatedVta(): Promise<SimulatedVta> {
  return new ScidVhMethod().create();
}

export function encodeLog(vta: SimulatedVta): string[] {
  return vta.log.map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));
}

export function signStatement(vta: SimulatedVta, statement: string): string {
  return Buffer.from(signEd25519(new TextEncoder().encode(statement), vta.signingKeyPair.secretKey)).toString('base64');
}

/** Parse coactos://setup?instance=…&token=… (what the QR code carries). */
export function parseEnrollUrl(enrollUrl: string): { instance: string; token: string } {
  const u = new URL(enrollUrl);
  if (u.protocol !== 'coactos:' || u.hostname !== 'setup') throw new Error(`not a setup link: ${enrollUrl}`);
  const instance = u.searchParams.get('instance');
  const token = u.searchParams.get('token');
  if (!instance || !token) throw new Error('setup link is missing instance or token');
  return { instance, token };
}
