/**
 * TSP message sealing and opening — Step 3 (updated in Step 4 for RFI/RFA inline DID document).
 *
 * Implements TSP_SEAL and TSP_OPEN for non-confidential (signed-but-unencrypted)
 * messages using a fully CESR-framed group encoding. Confidential messages
 * (HPKE-Auth encryption) are Step 7.
 *
 * ## Wire format
 *
 * A sealed TSP message is a single CESR group frame with 4 items:
 *
 *   -TAE<vidSender><vidReceiver><payloadGroup><signature>
 *
 * Where every item is a proper CESR primitive:
 *   - vidSender    = cesrEncode(ED25519_PUBLIC_KEY, senderPublicKey)   [fixed, 44 chars]
 *   - vidReceiver  = cesrEncode(ED25519_PUBLIC_KEY, receiverPublicKey) [fixed, 44 chars]
 *   - payloadGroup = cesrEncode(VARIABLE_BYTES, payloadBytes)          [variable]
 *                    where payloadBytes = UTF-8(cesrEncodeGroup([typeTag, ...fields]))
 *   - signature    = cesrEncode(ED25519_SIGNATURE, sig)                [fixed, 88 chars]
 *                    where sig = Ed25519.sign(signedBytes, signingSecretKey)
 *                    and signedBytes = UTF-8(vidSender + vidReceiver + payloadGroupCesr)
 *
 * The outer frame uses the cesr library's GenericGroup counter: '-T' + 2-char
 * base64url count. '-TAE' = GenericGroup with count 4.
 *
 * The payloadGroup item carries the inner payload as a VARIABLE_BYTES field.
 * The inner payload is itself a CESR group frame (UTF-8 encoded, then wrapped):
 *
 * ## Inner payload group (inside VARIABLE_BYTES)
 *
 * TSP_GEN:
 *   -TAC<typeTag><body>
 *   - typeTag = cesrEncode(SHA2_256_DIGEST, sha256(UTF-8("TSP_GEN")))  [fixed, 44 chars]
 *   - body    = cesrEncode(VARIABLE_BYTES, bodyBytes)                  [variable]
 *
 * TSP_RFI (Step 4 — 3 items):
 *   -TAD<typeTag><nonce><didDocumentBytes>
 *   - typeTag        = cesrEncode(SHA2_256_DIGEST, sha256(UTF-8("TSP_RFI")))  [fixed, 44 chars]
 *   - nonce          = cesrEncode(NONCE, nonce24bytes) → variable-length (4B/5B/6B)
 *   - didDocumentBytes = cesrEncode(VARIABLE_BYTES, UTF-8(JSON.stringify(didDocument)))
 *
 * TSP_RFA (Step 4 — 4 items):
 *   -TAE<typeTag><digest><replyDigest><didDocumentBytes>
 *   - typeTag          = cesrEncode(SHA2_256_DIGEST, sha256(UTF-8("TSP_RFA")))  [fixed, 44 chars]
 *   - digest           = cesrEncode(SHA2_256_DIGEST, digestBytes)               [fixed, 44 chars]
 *   - replyDigest      = cesrEncode(SHA2_256_DIGEST, replyDigestBytes)          [fixed, 44 chars]
 *   - didDocumentBytes = cesrEncode(VARIABLE_BYTES, UTF-8(JSON.stringify(didDocument)))
 *
 * ## Signed bytes
 *
 * The signed bytes are the UTF-8 encoding of:
 *   vidSender + vidReceiver + payloadGroupCesr
 *
 * where payloadGroupCesr is the CESR-encoded VARIABLE_BYTES item (the full
 * "4B<lenPrefix><base64url(innerPayloadBytes)>" string). This binds the sender
 * VID, receiver VID, and payload together under the signature.
 */

import {
  cesrEncode,
  cesrEncodeGroup,
  cesrDecodeGroup,
  CESR_CODES,
} from '../crypto/cesr.js';
import {
  signEd25519,
  verifyEd25519,
  sha256,
} from '../crypto/primitives.js';
import type {
  TspSealParams,
  TspOpenParams,
  TspEnvelope,
  TspPayload,
  TspGenPayload,
  TspRfiPayload,
  TspRfaPayload,
  TspGenConfidentialPayload,
  TspCredIssuedPayload,
  TspCredSignedPayload,
  TspCredRevokedPayload,
  Vid,
} from './types.js';
import type { DidDocument } from '../did/types.js';

// ---------------------------------------------------------------------------
// Type tag derivation
// ---------------------------------------------------------------------------

/**
 * Derive a stable 32-byte type tag from a TSP message type name.
 *
 * The tag is SHA2-256(UTF-8(typeName)), CESR-encoded as a SHA2_256_DIGEST.
 * This gives each message type a unique, fixed-length CESR primitive that
 * can be embedded in the inner payload group.
 */
function typeTag(typeName: string): { code: typeof CESR_CODES.SHA2_256_DIGEST; bytes: Uint8Array } {
  return {
    code: CESR_CODES.SHA2_256_DIGEST,
    bytes: sha256(new TextEncoder().encode(typeName)),
  };
}

// Pre-compute type tag bytes (deterministic, computed once at module load)
const TYPE_TAG_GEN_BYTES = sha256(new TextEncoder().encode('TSP_GEN'));
const TYPE_TAG_RFI_BYTES = sha256(new TextEncoder().encode('TSP_RFI'));
const TYPE_TAG_RFA_BYTES = sha256(new TextEncoder().encode('TSP_RFA'));
const TYPE_TAG_GEN_CONFIDENTIAL_BYTES = sha256(new TextEncoder().encode('TSP_GEN_CONFIDENTIAL'));
const TYPE_TAG_CRED_ISSUED_BYTES = sha256(new TextEncoder().encode('TSP_CRED_ISSUED'));
const TYPE_TAG_CRED_SIGNED_BYTES = sha256(new TextEncoder().encode('TSP_CRED_SIGNED'));
const TYPE_TAG_CRED_REVOKED_BYTES = sha256(new TextEncoder().encode('TSP_CRED_REVOKED'));

// Pre-compute CESR-encoded type tags for comparison during decode
const TYPE_TAG_GEN_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_GEN_BYTES);
const TYPE_TAG_RFI_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_RFI_BYTES);
const TYPE_TAG_RFA_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_RFA_BYTES);
const TYPE_TAG_GEN_CONFIDENTIAL_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_GEN_CONFIDENTIAL_BYTES);
const TYPE_TAG_CRED_ISSUED_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_CRED_ISSUED_BYTES);
const TYPE_TAG_CRED_SIGNED_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_CRED_SIGNED_BYTES);
const TYPE_TAG_CRED_REVOKED_CESR = cesrEncode(CESR_CODES.SHA2_256_DIGEST, TYPE_TAG_CRED_REVOKED_BYTES);

// ---------------------------------------------------------------------------
// Inner payload encoding / decoding
// ---------------------------------------------------------------------------

/**
 * Encode a TSP payload to a CESR group frame string (the inner payload).
 *
 * Returns a CESR group frame string: "-TAC<typeTag><field>"
 * This string is then UTF-8 encoded and wrapped in a VARIABLE_BYTES item.
 */
function encodeInnerPayload(payload: TspPayload): string {
  switch (payload.type) {
    case 'TSP_GEN':
      return cesrEncodeGroup([
        typeTag('TSP_GEN'),
        { code: CESR_CODES.VARIABLE_BYTES, bytes: payload.body },
      ]);

    case 'TSP_RFI': {
      const didDocBytes = new TextEncoder().encode(JSON.stringify(payload.didDocument));
      return cesrEncodeGroup([
        typeTag('TSP_RFI'),
        { code: CESR_CODES.NONCE, bytes: payload.nonce },
        { code: CESR_CODES.SHA2_256_DIGEST, bytes: payload.digest },
        { code: CESR_CODES.VARIABLE_BYTES, bytes: didDocBytes },
      ]);
    }

    case 'TSP_RFA': {
      const didDocBytes = new TextEncoder().encode(JSON.stringify(payload.didDocument));
      return cesrEncodeGroup([
        typeTag('TSP_RFA'),
        { code: CESR_CODES.SHA2_256_DIGEST, bytes: payload.digest },
        { code: CESR_CODES.SHA2_256_DIGEST, bytes: payload.replyDigest },
        { code: CESR_CODES.VARIABLE_BYTES, bytes: didDocBytes },
      ]);
    }

    case 'TSP_GEN_CONFIDENTIAL':
      return cesrEncodeGroup([
        typeTag('TSP_GEN_CONFIDENTIAL'),
        { code: CESR_CODES.VARIABLE_BYTES, bytes: payload.enc },
        { code: CESR_CODES.VARIABLE_BYTES, bytes: payload.ciphertext },
      ]);

    case 'TSP_CRED_ISSUED':
      return cesrEncodeGroup([
        typeTag('TSP_CRED_ISSUED'),
        { code: CESR_CODES.SHA2_256_DIGEST, bytes: payload.credentialDigest },
        { code: CESR_CODES.VARIABLE_BYTES, bytes: payload.payload },
      ]);

    case 'TSP_CRED_SIGNED':
      return cesrEncodeGroup([
        typeTag('TSP_CRED_SIGNED'),
        { code: CESR_CODES.SHA2_256_DIGEST, bytes: payload.credentialDigest },
        { code: CESR_CODES.VARIABLE_BYTES, bytes: payload.payload },
      ]);

    case 'TSP_CRED_REVOKED':
      return cesrEncodeGroup([
        typeTag('TSP_CRED_REVOKED'),
        { code: CESR_CODES.SHA2_256_DIGEST, bytes: payload.credentialDigest },
        { code: CESR_CODES.VARIABLE_BYTES, bytes: payload.payload },
      ]);
  }
}

/**
 * Decode an inner payload CESR group frame string back to a TspPayload.
 *
 * @throws SyntaxError if the payload string is malformed or the type tag is unknown
 */
function decodeInnerPayload(innerGroupStr: string): TspPayload {
  const items = cesrDecodeGroup(innerGroupStr);

  if (items.length === 0) {
    throw new SyntaxError('decodeInnerPayload: empty payload group');
  }

  // First item is always the type tag (SHA2_256_DIGEST)
  const typeTagItem = items[0];
  if (typeTagItem.code !== CESR_CODES.SHA2_256_DIGEST) {
    throw new SyntaxError(
      `decodeInnerPayload: expected SHA2_256_DIGEST type tag, got code "${typeTagItem.code}"`,
    );
  }

  // Re-encode the type tag to compare against known tags
  const encodedTag = cesrEncode(CESR_CODES.SHA2_256_DIGEST, typeTagItem.bytes);

  if (encodedTag === TYPE_TAG_GEN_CESR) {
    if (items.length < 2) {
      throw new SyntaxError('decodeInnerPayload: TSP_GEN missing body field');
    }
    if (items[1].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_GEN expected VARIABLE_BYTES body, got "${items[1].code}"`,
      );
    }
    return { type: 'TSP_GEN', body: items[1].bytes } satisfies TspGenPayload;
  }

  if (encodedTag === TYPE_TAG_RFI_CESR) {
    // TSP_RFI wire format: [typeTag, nonce, digest, didDocument] — 4 items total
    if (items.length < 4) {
      throw new SyntaxError('decodeInnerPayload: TSP_RFI missing nonce, digest, or didDocument field');
    }
    // After the cesr library migration, NONCE (24 bytes) is encoded as variable-length
    // (VARIABLE_BYTES) because the cesr lib's '0A' code is Salt_128 (16 bytes, not 24).
    // Accept either NONCE (legacy) or VARIABLE_BYTES (cesr-lib-migrated).
    if (items[1].code !== CESR_CODES.NONCE && items[1].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_RFI expected NONCE or VARIABLE_BYTES for nonce, got "${items[1].code}"`,
      );
    }
    if (items[2].code !== CESR_CODES.SHA2_256_DIGEST) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_RFI expected SHA2_256_DIGEST for digest, got "${items[2].code}"`,
      );
    }
    if (items[3].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_RFI expected VARIABLE_BYTES for didDocument, got "${items[3].code}"`,
      );
    }
    let didDocument: DidDocument;
    try {
      didDocument = JSON.parse(new TextDecoder().decode(items[3].bytes)) as DidDocument;
    } catch (e) {
      throw new SyntaxError(`decodeInnerPayload: TSP_RFI failed to parse didDocument: ${(e as Error).message}`);
    }
    return {
      type: 'TSP_RFI',
      nonce: items[1].bytes,
      digest: items[2].bytes,
      didDocument,
    } satisfies TspRfiPayload;
  }

  if (encodedTag === TYPE_TAG_RFA_CESR) {
    if (items.length < 4) {
      throw new SyntaxError('decodeInnerPayload: TSP_RFA missing digest, replyDigest, or didDocument field');
    }
    if (items[1].code !== CESR_CODES.SHA2_256_DIGEST) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_RFA expected SHA2_256_DIGEST for digest, got "${items[1].code}"`,
      );
    }
    if (items[2].code !== CESR_CODES.SHA2_256_DIGEST) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_RFA expected SHA2_256_DIGEST for replyDigest, got "${items[2].code}"`,
      );
    }
    if (items[3].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_RFA expected VARIABLE_BYTES for didDocument, got "${items[3].code}"`,
      );
    }
    let didDocument: DidDocument;
    try {
      didDocument = JSON.parse(new TextDecoder().decode(items[3].bytes)) as DidDocument;
    } catch (e) {
      throw new SyntaxError(`decodeInnerPayload: TSP_RFA failed to parse didDocument: ${(e as Error).message}`);
    }
    return {
      type: 'TSP_RFA',
      digest: items[1].bytes,
      replyDigest: items[2].bytes,
      didDocument,
    } satisfies TspRfaPayload;
  }

  if (encodedTag === TYPE_TAG_GEN_CONFIDENTIAL_CESR) {
    if (items.length < 3) {
      throw new SyntaxError('decodeInnerPayload: TSP_GEN_CONFIDENTIAL missing enc or ciphertext field');
    }
    if (items[1].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_GEN_CONFIDENTIAL expected VARIABLE_BYTES for enc, got "${items[1].code}"`,
      );
    }
    if (items[2].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_GEN_CONFIDENTIAL expected VARIABLE_BYTES for ciphertext, got "${items[2].code}"`,
      );
    }
    return {
      type: 'TSP_GEN_CONFIDENTIAL',
      enc: items[1].bytes,
      ciphertext: items[2].bytes,
    } satisfies TspGenConfidentialPayload;
  }

  // Credential notification types — 3 items each: [typeTag, credentialDigest, payload]
  if (encodedTag === TYPE_TAG_CRED_ISSUED_CESR) {
    if (items.length < 3) {
      throw new SyntaxError('decodeInnerPayload: TSP_CRED_ISSUED missing credentialDigest or payload');
    }
    if (items[1].code !== CESR_CODES.SHA2_256_DIGEST) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_CRED_ISSUED expected SHA2_256_DIGEST for credentialDigest, got "${items[1].code}"`,
      );
    }
    if (items[2].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_CRED_ISSUED expected VARIABLE_BYTES for payload, got "${items[2].code}"`,
      );
    }
    return {
      type: 'TSP_CRED_ISSUED',
      credentialDigest: items[1].bytes,
      payload: items[2].bytes,
    } satisfies TspCredIssuedPayload;
  }

  if (encodedTag === TYPE_TAG_CRED_SIGNED_CESR) {
    if (items.length < 3) {
      throw new SyntaxError('decodeInnerPayload: TSP_CRED_SIGNED missing credentialDigest or payload');
    }
    if (items[1].code !== CESR_CODES.SHA2_256_DIGEST) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_CRED_SIGNED expected SHA2_256_DIGEST for credentialDigest, got "${items[1].code}"`,
      );
    }
    if (items[2].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_CRED_SIGNED expected VARIABLE_BYTES for payload, got "${items[2].code}"`,
      );
    }
    return {
      type: 'TSP_CRED_SIGNED',
      credentialDigest: items[1].bytes,
      payload: items[2].bytes,
    } satisfies TspCredSignedPayload;
  }

  if (encodedTag === TYPE_TAG_CRED_REVOKED_CESR) {
    if (items.length < 3) {
      throw new SyntaxError('decodeInnerPayload: TSP_CRED_REVOKED missing credentialDigest or payload');
    }
    if (items[1].code !== CESR_CODES.SHA2_256_DIGEST) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_CRED_REVOKED expected SHA2_256_DIGEST for credentialDigest, got "${items[1].code}"`,
      );
    }
    if (items[2].code !== CESR_CODES.VARIABLE_BYTES) {
      throw new SyntaxError(
        `decodeInnerPayload: TSP_CRED_REVOKED expected VARIABLE_BYTES for payload, got "${items[2].code}"`,
      );
    }
    return {
      type: 'TSP_CRED_REVOKED',
      credentialDigest: items[1].bytes,
      payload: items[2].bytes,
    } satisfies TspCredRevokedPayload;
  }

  throw new SyntaxError(
    `decodeInnerPayload: unknown type tag "${encodedTag.slice(0, 12)}..."`,
  );
}

// ---------------------------------------------------------------------------
// Signed bytes construction
// ---------------------------------------------------------------------------

/**
 * Construct the canonical bytes that are signed in a TSP message.
 *
 * The signed bytes are the UTF-8 encoding of:
 *   vidSender + vidReceiver + payloadGroupCesr
 *
 * where payloadGroupCesr is the full CESR-encoded VARIABLE_BYTES item.
 * This binds the sender VID, receiver VID, and payload together under the
 * signature, preventing any of them from being swapped independently.
 */
function buildSignedBytes(
  vidSender: Vid,
  vidReceiver: Vid,
  payloadGroupCesr: string,
): Uint8Array {
  return new TextEncoder().encode(vidSender + vidReceiver + payloadGroupCesr);
}

// ---------------------------------------------------------------------------
// Public API: tspSeal
// ---------------------------------------------------------------------------

/**
 * Seal a non-confidential TSP message.
 *
 * Constructs a fully CESR-framed, Ed25519-signed TSP envelope. The message is
 * signed but NOT encrypted — the payload is visible to any observer.
 * Confidential messages (HPKE-Auth) are Step 7.
 *
 * Wire format: -TAE<vidSender><vidReceiver><payloadGroup><signature>
 * where payloadGroup = cesrEncode(VARIABLE_BYTES, UTF-8(innerPayloadGroup))
 *
 * @returns UTF-8 bytes of the CESR group frame string
 */
export function tspSeal(params: TspSealParams): Uint8Array {
  const { vidSender, vidReceiver, payload, signingSecretKey } = params;

  // 1. Encode the inner payload as a CESR group frame string
  const innerPayloadStr = encodeInnerPayload(payload);

  // 2. Wrap the inner payload string as a VARIABLE_BYTES CESR item
  //    (UTF-8 encode the inner group string, then wrap as VARIABLE_BYTES)
  const innerPayloadBytes = new TextEncoder().encode(innerPayloadStr);
  const payloadGroupCesr = cesrEncode(CESR_CODES.VARIABLE_BYTES, innerPayloadBytes);

  // 3. Build the bytes to sign: vidSender + vidReceiver + payloadGroupCesr
  const signedBytes = buildSignedBytes(vidSender, vidReceiver, payloadGroupCesr);

  // 4. Sign with Ed25519
  const signature = signEd25519(signedBytes, signingSecretKey);

  // 5. Build the outer CESR group frame.
  //    The outer group is assembled as a string because cesrEncodeGroup takes
  //    (code, bytes) pairs but vidSender/vidReceiver/payloadGroupCesr are already
  //    CESR-encoded strings. We use the raw frame assembly to avoid double-encoding.
  //    Frame: -TAE<vidSender><vidReceiver><payloadGroupCesr><signatureCesr>
  //    where '-TAE' = Counter.v1.GenericGroup(4).text() = GenericGroup with count 4.
  const signatureCesr = cesrEncode(CESR_CODES.ED25519_SIGNATURE, signature);
  const frame = `-TAE${vidSender}${vidReceiver}${payloadGroupCesr}${signatureCesr}`;

  return new TextEncoder().encode(frame);
}

// ---------------------------------------------------------------------------
// Public API: tspOpen
// ---------------------------------------------------------------------------

/**
 * Open (decode and verify) a non-confidential TSP message.
 *
 * Decodes the CESR group frame, verifies the Ed25519 signature, and returns
 * the decoded envelope. Throws if the message is malformed or the signature
 * is invalid.
 *
 * @throws SyntaxError if the message is malformed
 * @throws Error if the signature verification fails
 * @throws Error if the sender VID does not match the provided senderPublicKey
 */
export function tspOpen(params: TspOpenParams): TspEnvelope {
  const { message, senderPublicKey } = params;

  // 1. Decode the raw bytes to a string
  const frameStr = new TextDecoder().decode(message);

  // 2. Validate the outer frame prefix: "-TAE" (GenericGroup counter with count 4)
  const OUTER_PREFIX = '-TAE';
  if (!frameStr.startsWith(OUTER_PREFIX)) {
    throw new SyntaxError(
      `tspOpen: expected outer frame prefix "${OUTER_PREFIX}", got "${frameStr.slice(0, 8)}"`,
    );
  }

  // 3. Use cesrDecodeGroup to parse all 4 items from the outer frame.
  //    This replaces the previous manual offset arithmetic and string slicing.
  const items = cesrDecodeGroup(frameStr);
  if (items.length !== 4) {
    throw new SyntaxError(
      `tspOpen: expected 4 items in outer frame, got ${items.length}`,
    );
  }

  const [vidSenderItem, vidReceiverItem, payloadItem, signatureItem] = items;

  // 4. Validate item types
  if (vidSenderItem.code !== CESR_CODES.ED25519_PUBLIC_KEY) {
    throw new SyntaxError(
      `tspOpen: expected ED25519_PUBLIC_KEY for vidSender, got "${vidSenderItem.code}"`,
    );
  }
  if (vidReceiverItem.code !== CESR_CODES.ED25519_PUBLIC_KEY) {
    throw new SyntaxError(
      `tspOpen: expected ED25519_PUBLIC_KEY for vidReceiver, got "${vidReceiverItem.code}"`,
    );
  }
  if (payloadItem.code !== CESR_CODES.VARIABLE_BYTES) {
    throw new SyntaxError(
      `tspOpen: expected VARIABLE_BYTES for payload, got "${payloadItem.code}"`,
    );
  }
  if (signatureItem.code !== CESR_CODES.ED25519_SIGNATURE) {
    throw new SyntaxError(
      `tspOpen: expected ED25519_SIGNATURE for signature, got "${signatureItem.code}"`,
    );
  }

  // 5. Re-encode VIDs as CESR strings (needed for signed-bytes construction and VID comparison)
  const vidSender = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, vidSenderItem.bytes);
  const vidReceiver = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, vidReceiverItem.bytes);

  // 6. Re-encode the payload item as a CESR string (needed for signed-bytes construction)
  const payloadGroupCesr = cesrEncode(CESR_CODES.VARIABLE_BYTES, payloadItem.bytes);

  // 7. Verify the signature over (vidSender + vidReceiver + payloadGroupCesr)
  const signedBytes = buildSignedBytes(vidSender, vidReceiver, payloadGroupCesr);
  const sigValid = verifyEd25519(signatureItem.bytes, signedBytes, senderPublicKey);
  if (!sigValid) {
    throw new Error('tspOpen: Ed25519 signature verification failed');
  }

  // 8. Verify that the sender VID matches the provided senderPublicKey
  const expectedVid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, senderPublicKey);
  if (vidSender !== expectedVid) {
    throw new Error(
      'tspOpen: sender VID does not match provided senderPublicKey',
    );
  }

  // 9. Decode the inner payload group string
  const innerPayloadStr = new TextDecoder().decode(payloadItem.bytes);
  const payload = decodeInnerPayload(innerPayloadStr);

  return { vidSender, vidReceiver, payload };
}

// ---------------------------------------------------------------------------
// Public API: tspDigest
// ---------------------------------------------------------------------------

/**
 * Compute a TSP_DIGEST of a payload string.
 *
 * Used in relationship-forming messages (TSP_RFI/RFA) to produce a
 * self-addressing digest. Both SHA2-256 and Blake2b-256 are supported
 * per the TSP spec.
 *
 * @param data  The bytes to digest (typically the encoded payload string bytes)
 * @param algorithm  'sha2-256' (default) or 'blake2b-256'
 * @returns 32-byte digest
 */
export { sha256 as tspDigestSha256 } from '../crypto/primitives.js';
export { blake2b256 as tspDigestBlake2b } from '../crypto/primitives.js';
