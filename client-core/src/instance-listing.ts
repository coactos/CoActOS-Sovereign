/**
 * A CoActOS instance/org can opt in to a public directory. The listing is signed
 * by the org's credential-issuer (C-DID) key — the same key that issues its
 * membership credentials — so the directory is an **index, never an authority**:
 * any reader can verify the signature against the signer's (`did:peer:4`) DID
 * itself, with no network and no trusted registry.
 */
import { primitives, resolveDidPeer4, extractEd25519PublicKey } from '@coactos/vta-core';

export const INSTANCE_LISTING_DESCRIPTOR = 'coactos-instance-listing/v1';

export interface InstanceListingDescriptor {
  v: 'coactos-instance-listing/v1';
  /** The organization's community DID — its VTN (a did:peer:4). */
  orgDid: string;
  /** The credential-issuer (C-DID) that signs this listing (a did:peer:4). */
  issuerDid: string;
  orgName: string;
  domain: string;
  publicUrl: string;
  listed: boolean;
  listedAt: string;
  /** Optional directory-panel fields, copied from the org landing page. */
  description?: string;
  joinButton?: 'none' | 'join' | 'apply';
  logoUrl?: string;
  /** How many people are members. Absent when the organization doesn't show it. */
  memberCount?: number;
}

/** The bytes the signature covers: the descriptor, serialized as-is. */
export function serializeInstanceListing(d: InstanceListingDescriptor): string {
  return JSON.stringify(d);
}

/** Sign the descriptor with the org's credential-issuer (C-DID) Ed25519 key. */
export function signInstanceListing(d: InstanceListingDescriptor, secretKey: Uint8Array): string {
  return Buffer.from(primitives.signEd25519(new TextEncoder().encode(serializeInstanceListing(d)), secretKey)).toString('base64');
}

/** The Ed25519 public key bound into the signer DID, base64 (for transparency). */
export function instanceIssuerPublicKey(d: InstanceListingDescriptor): string | null {
  try {
    return Buffer.from(extractEd25519PublicKey(resolveDidPeer4(d.issuerDid))).toString('base64');
  } catch {
    return null;
  }
}

/**
 * Verify a listing: `signature` (base64) must be an Ed25519 signature over the
 * serialized descriptor made by the key embedded in `issuerDid`.
 */
export function verifyInstanceListing(d: InstanceListingDescriptor, signature: string): boolean {
  try {
    if (d.v !== INSTANCE_LISTING_DESCRIPTOR) return false;
    if (typeof d.issuerDid !== 'string' || !d.issuerDid.startsWith('did:peer:4')) return false;
    const key = extractEd25519PublicKey(resolveDidPeer4(d.issuerDid));
    return primitives.verifyEd25519(
      new Uint8Array(Buffer.from(signature, 'base64')),
      new TextEncoder().encode(serializeInstanceListing(d)),
      key,
    );
  } catch {
    return false;
  }
}