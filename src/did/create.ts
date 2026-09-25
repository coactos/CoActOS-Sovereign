/**
 * did:peer:4 VID creation — Step 2.
 *
 * Generates Ed25519 + X25519 key pairs, constructs a DID document, and
 * encodes it as a did:peer:4 long-form DID string.
 */

import { base58btc } from 'multiformats/bases/base58';
import {
  generateEd25519KeyPair,
  ed25519ToX25519,
} from '../crypto/primitives.js';
import { encodePeer4 } from './numalgo4.js';
import type { DidDocument, DidPeer4Result, ServiceEndpoint } from './types.js';

// ---------------------------------------------------------------------------
// Multikey encoding helpers
// ---------------------------------------------------------------------------

/**
 * Encode a raw 32-byte Ed25519 public key as a Multikey publicKeyMultibase string.
 * Prefix: 0xed 0x01 (varint for multicodec code 0xed = ed25519-pub)
 */
function encodeEd25519Multikey(publicKey: Uint8Array): string {
  const prefixed = new Uint8Array(2 + publicKey.length);
  prefixed[0] = 0xed;
  prefixed[1] = 0x01;
  prefixed.set(publicKey, 2);
  return base58btc.encode(prefixed);
}

/**
 * Encode a raw 32-byte X25519 public key as a Multikey publicKeyMultibase string.
 * Prefix: 0xec 0x01 (varint for multicodec code 0xec = x25519-pub)
 */
function encodeX25519Multikey(publicKey: Uint8Array): string {
  const prefixed = new Uint8Array(2 + publicKey.length);
  prefixed[0] = 0xec;
  prefixed[1] = 0x01;
  prefixed.set(publicKey, 2);
  return base58btc.encode(prefixed);
}

// ---------------------------------------------------------------------------
// DID document construction
// ---------------------------------------------------------------------------

/**
 * Build a DID document for did:peer:4 encoding.
 *
 * The document does NOT include an `id` field — the DID is derived from the
 * document, so including it would create a circular dependency.
 *
 * @param signingPublicKey   Raw 32-byte Ed25519 public key
 * @param agreementPublicKey Raw 32-byte X25519 public key
 * @param transport          Optional libp2p transport info for the TSP service entry
 */
export function buildDidPeer4Document(
  signingPublicKey: Uint8Array,
  agreementPublicKey: Uint8Array,
  transport?: ServiceEndpoint,
): DidDocument {
  const doc: DidDocument = {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://w3id.org/security/multikey/v1',
    ],
    verificationMethod: [
      {
        id: '#key-1',
        type: 'Multikey',
        controller: '',
        publicKeyMultibase: encodeEd25519Multikey(signingPublicKey),
      },
      {
        id: '#key-2',
        type: 'Multikey',
        controller: '',
        publicKeyMultibase: encodeX25519Multikey(agreementPublicKey),
      },
    ],
    authentication: ['#key-1'],
    keyAgreement: ['#key-2'],
  };

  if (transport) {
    doc.service = [
      {
        id: '#tsp',
        type: 'TSPTransport',
        serviceEndpoint: transport,
      },
    ];
  }

  return doc;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a new did:peer:4 VID.
 *
 * Generates fresh Ed25519 + X25519 key pairs, constructs the DID document,
 * and encodes it as a did:peer:4 long-form DID string.
 *
 * @param transport  Optional libp2p transport info (peerId + multiaddrs) to
 *                   include in the DID document's TSP service entry.
 * @returns DidPeer4Result containing the DID string, document, and key pairs.
 */
export async function createDidPeer4(transport?: ServiceEndpoint): Promise<DidPeer4Result> {
  // 2.1 — Generate key pairs
  const signingKeyPair = generateEd25519KeyPair();
  const agreementKeyPair = ed25519ToX25519(signingKeyPair.secretKey);

  // 2.2 — Construct the DID document
  const document = buildDidPeer4Document(
    signingKeyPair.publicKey,
    agreementKeyPair.publicKey,
    transport,
  );

  // 2.3 — Encode as did:peer:4
  const { did, shortFormDid } = await encodePeer4(document);

  return {
    did,
    shortFormDid,
    document,
    signingKeyPair,
    agreementKeyPair,
  };
}
