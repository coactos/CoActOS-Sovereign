/**
 * Sponsor credential: a person answers for an AI agent in one organization until a date.
 *
 * It is a Signature Credential (signature-credential.ts) by the sponsor's VTA over the
 * statement below. It names no role: the agent keeps its identity and history when its
 * roles change, and the role stays the limit on what it may do.
 *
 * Everything that defines the credential is in this file, so that it can move into the
 * trust stack. Whether it was withdrawn is the holder's check (its status list entry).
 */
import { sha256 } from '@p2p-trust-stack/core/crypto/primitives.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { artifactDigest, SignatureCredentialError, verifySignatureCredential, type SignatureIntent, type VerifiedSignature } from './signature-credential.js';

/** The artifact type of the statement, and the intent it is signed with. */
export const AGENT_SPONSORSHIP = 'agent-sponsorship';
export const SPONSOR_INTENT: SignatureIntent = 'assent';
export const SPONSORSHIP_DAYS = 90;

export interface SponsorStatement {
  type: typeof AGENT_SPONSORSHIP;
  /** Names this one act; a renewal has its own. */
  id: string;
  organization: { name: string; did: string };
  agent: { did: string; name: string; about: string };
  sponsor: { did: string; name: string };
  /** ISO 8601. The sponsor stops answering for the agent then, unless they sign again. */
  validUntil: string;
}

export function buildSponsorStatement(p: Omit<SponsorStatement, 'type' | 'validUntil'> & { validUntil: Date }): SponsorStatement {
  if (p.agent.did === p.sponsor.did) throw new SignatureCredentialError('an agent cannot sponsor itself');
  return { type: AGENT_SPONSORSHIP, ...p, validUntil: p.validUntil.toISOString() };
}

/** Check a sponsor credential against the statement it should be over. Throws SignatureCredentialError. */
export function verifySponsorCredential(
  vc: unknown,
  opts: { statement: SponsorStatement; sponsorLog: readonly RotationLogEntry[]; now?: number },
): VerifiedSignature {
  const s = opts.statement;
  const v = verifySignatureCredential(vc, {
    log: opts.sponsorLog,
    expect: { artifactType: AGENT_SPONSORSHIP, intent: SPONSOR_INTENT, signedDigest: artifactDigest(s) },
  });
  if (v.signerDid !== s.sponsor.did) throw new SignatureCredentialError('the sponsor named in the statement did not sign it');
  if (v.community !== s.organization.did) throw new SignatureCredentialError('signed under another organization');
  const until = Date.parse(s.validUntil) / 1000;
  if (!(until > (opts.now ?? Date.now() / 1000))) throw new SignatureCredentialError('the sponsorship has ended');
  return v;
}

/** A short code for an agent's identity, to compare on the computer that runs it and the sponsor's phone. */
export function agentCode(did: string): string {
  const hex = Array.from(sha256(new TextEncoder().encode(did)).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.match(/.{4}/g)!.join(' ');
}
