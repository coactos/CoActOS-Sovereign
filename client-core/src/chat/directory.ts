/**
 * Who can receive a sender key, verified on this device rather than taken
 * from the instance: for each member, their VTA (rotation log), the VTA's
 * delegation of their CoActOS context keys (the phone's chat key), and for
 * each linked browser the phone's signed link approval that covers the
 * browser's chat key. A server that slipped in a device of its own would fail
 * these checks, so it cannot obtain sender keys.
 *
 * Residual trust (for the Phase 12 review): revocation. A revoked browser's
 * approval still verifies; leaving it out of the directory is up to the instance.
 */
import {
  DelegationError, delegationRootKeyVersion, extractEd25519PublicKey, primitives, verifyContextDelegation, verifyVtaLog,
} from '@coactos/vta-core';
import { CONTEXT_ID, linkNonce } from '../protocol.js';
import { chatB64 } from './crypto.js';

export interface DirectoryEntry {
  did: string;
  rotationLog: string[];
  delegation: unknown;
  devices: Array<{
    id: string;
    kind: 'phone' | 'browser';
    agreementKey: string;
    /** Browsers: their sign-in key and the phone's approval statement + signature. */
    authKey?: string;
    approval?: { statement: string; signature: string };
  }>;
}

export interface VerifiedDevice { id: string; did: string; kind: 'phone' | 'browser'; agreementKey: Uint8Array }

export class DirectoryError extends Error {}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Verify one member's devices. Devices that fail are dropped (and reported). */
export function verifyMemberDevices(entry: DirectoryEntry, domain: string): { devices: VerifiedDevice[]; rejected: Array<{ id: string; reason: string }> } {
  let phoneSigningKey: Uint8Array;
  let phoneAgreementKey: Uint8Array;
  try {
    const vta = verifyVtaLog(entry.did, entry.rotationLog);
    const version = delegationRootKeyVersion(entry.delegation);
    const logEntry = vta.log.find((e) => e.version === version);
    if (!logEntry) throw new DirectoryError(`no key version ${version} in the log`);
    const d = verifyContextDelegation(entry.delegation, {
      vtaDid: entry.did, rootPublicKey: extractEd25519PublicKey(logEntry.didDocument), contextId: CONTEXT_ID, requirePurposes: ['keyAgreement'],
    });
    phoneSigningKey = d.signingPublicKey;
    phoneAgreementKey = d.agreementPublicKey;
  } catch (err) {
    const reason = err instanceof DelegationError || err instanceof DirectoryError ? err.message : (err as Error).message;
    return { devices: [], rejected: entry.devices.map((x) => ({ id: x.id, reason: `identity does not verify: ${reason}` })) };
  }

  const devices: VerifiedDevice[] = [];
  const rejected: Array<{ id: string; reason: string }> = [];
  for (const dev of entry.devices) {
    const key = chatB64.decode(dev.agreementKey);
    if (dev.kind === 'phone') {
      if (eq(key, phoneAgreementKey)) devices.push({ id: dev.id, did: entry.did, kind: 'phone', agreementKey: key });
      else rejected.push({ id: dev.id, reason: 'phone key is not the one the identity delegated' });
      continue;
    }
    const why = checkBrowser(dev, key, entry.did, domain, phoneSigningKey);
    if (why) rejected.push({ id: dev.id, reason: why });
    else devices.push({ id: dev.id, did: entry.did, kind: 'browser', agreementKey: key });
  }
  return { devices, rejected };
}

function checkBrowser(dev: DirectoryEntry['devices'][number], chatKey: Uint8Array, did: string, domain: string, phoneSigningKey: Uint8Array): string | null {
  if (!dev.approval || !dev.authKey) return 'browser has no approval';
  const lines = dev.approval.statement.split('\n');
  if (lines.length !== 4 || lines[0] !== 'coactos-link/v1' || lines[1] !== domain || lines[3] !== did) return 'approval is not a link approval for this member here';
  const sessionId = lines[2].split(':')[0];
  if (lines[2] !== linkNonce(primitives.sha256, sessionId, chatB64.decode(dev.authKey), chatKey)) return 'approval does not cover this chat key';
  const sig = chatB64.decode(dev.approval.signature);
  if (sig.length !== 64 || !primitives.verifyEd25519(sig, new TextEncoder().encode(dev.approval.statement), phoneSigningKey)) {
    return 'approval is not signed by the member’s phone';
  }
  return null;
}
