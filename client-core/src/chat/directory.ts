/**
 * Who can receive a sender key, verified on this device rather than taken
 * from the instance: for each member, their VTA (rotation log), the VTA's
 * delegation of their CoActOS context keys (the phone's keys), and — for each
 * linked browser — the VTA's delegation of **that browser's own** keys. The
 * instance cannot mint one of those: only the VTA's root key can sign a
 * delegation, so a server that slipped in a device of its own fails these checks
 * and cannot obtain sender keys.
 *
 * Residual trust (for the Phase 12 review): revocation. A revoked browser's
 * delegation still verifies; leaving it out of the directory is up to the instance.
 */
import {
  DelegationError, delegationRootKeyVersion, extractEd25519PublicKey, verifyContextDelegation, verifyVtaLog,
} from '@coactos/vta-core';
import { CONTEXT_ID } from '../protocol.js';
import { chatB64 } from './crypto.js';

export interface DirectoryEntry {
  did: string;
  rotationLog: string[];
  delegation: unknown;
  devices: Array<{
    id: string;
    kind: 'phone' | 'browser';
    agreementKey: string;
    /** Browsers: their sign-in key and the VTA's delegation of their own keys. */
    authKey?: string;
    delegation?: unknown;
  }>;
}

export interface VerifiedDevice { id: string; did: string; kind: 'phone' | 'browser'; agreementKey: Uint8Array }

export class DirectoryError extends Error {}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Verify one member's devices. Devices that fail are dropped (and reported). */
export function verifyMemberDevices(entry: DirectoryEntry): { devices: VerifiedDevice[]; rejected: Array<{ id: string; reason: string }> } {
  let phoneAgreementKey: Uint8Array;
  let log: ReturnType<typeof verifyVtaLog>['log'];
  try {
    const vta = verifyVtaLog(entry.did, entry.rotationLog);
    log = vta.log;
    const version = delegationRootKeyVersion(entry.delegation);
    const logEntry = vta.log.find((e) => e.version === version);
    if (!logEntry) throw new DirectoryError(`no key version ${version} in the log`);
    const d = verifyContextDelegation(entry.delegation, {
      vtaDid: entry.did, rootPublicKey: extractEd25519PublicKey(logEntry.didDocument), contextId: CONTEXT_ID, requirePurposes: ['keyAgreement'],
    });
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
    const why = checkBrowser(dev, key, entry.did, log);
    if (why) rejected.push({ id: dev.id, reason: why });
    else devices.push({ id: dev.id, did: entry.did, kind: 'browser', agreementKey: key });
  }
  return { devices, rejected };
}

/**
 * A browser holds its own keys, which the VTA **delegates** (a second device whose
 * keys it does not derive). So the check is symmetrical with the phone's: verify the
 * delegation against the member's rotation log, then require that it names exactly
 * this browser's sign-in key and chat key.
 */
function checkBrowser(
  dev: DirectoryEntry['devices'][number], chatKey: Uint8Array, did: string, log: ReturnType<typeof verifyVtaLog>['log'],
): string | null {
  if (!dev.delegation || !dev.authKey) return 'browser has no delegation';
  const authKey = chatB64.decode(dev.authKey);
  let verified: ReturnType<typeof verifyContextDelegation>;
  try {
    const version = delegationRootKeyVersion(dev.delegation);
    const logEntry = log.find((e) => e.version === version);
    if (!logEntry) return `no key version ${version} in the log`;
    verified = verifyContextDelegation(dev.delegation, {
      vtaDid: did, rootPublicKey: extractEd25519PublicKey(logEntry.didDocument), contextId: CONTEXT_ID, requirePurposes: ['keyAgreement'],
    });
  } catch (err) {
    return `browser delegation does not verify: ${(err as Error).message}`;
  }
  if (!eq(verified.signingPublicKey, authKey)) return 'delegation is not for this browser’s sign-in key';
  if (!eq(verified.agreementPublicKey, chatKey)) return 'delegation does not cover this chat key';
  return null;
}
