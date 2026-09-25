/**
 * OOBI (Out-of-Band Introduction) encoding/decoding — Step 4, Task 4.1.
 *
 * An OOBI is the artifact shared out-of-band (QR code, link, copy-paste) that
 * lets one endpoint learn another's VID and transport address before any TSP
 * message is sent.
 *
 * ## Wire format
 *
 * A CESR group frame with 3 items:
 *
 *   -TAC<vid><peerIdBytes><multiaddrsJsonBytes>
 *
 * Where:
 *   - `-TAC` = GenericGroup counter with 3 items
 *   - `vid`              = cesrEncode(ED25519_PUBLIC_KEY, senderEd25519PublicKey) [44 chars]
 *   - `peerIdBytes`      = cesrEncode(VARIABLE_BYTES, UTF-8(peerId))             [variable]
 *   - `multiaddrsJsonBytes` = cesrEncode(VARIABLE_BYTES, UTF-8(JSON.stringify(multiaddrs))) [variable]
 *
 * The OOBI is a CESR-encoded string (ASCII-safe, base64url), suitable for
 * embedding in a URL, QR code, or copy-paste.
 *
 * Reference: docs/implementation-plan-step4.md, Task 4.1
 */

import {
  cesrEncode,
  cesrDecode,
  cesrDecodeGroup,
  cesrEncodeGroup,
  CESR_CODES,
} from '../crypto/cesr.js';
import type { OobiPayload } from './types.js';

// ---------------------------------------------------------------------------
// Encode
// ---------------------------------------------------------------------------

/**
 * Encode an OOBI as a CESR group frame string.
 *
 * The result is an ASCII-safe, base64url-encoded string suitable for use as
 * a URL parameter, QR code payload, or copy-paste artifact.
 *
 * @param oobi  The OOBI payload to encode
 * @returns     CESR group frame string starting with "-TAC"
 */
export function encodeOobi(oobi: OobiPayload): string {
  // Decode the VID string back to raw bytes for encoding.
  // The VID is already a CESR-encoded ED25519_PUBLIC_KEY string (44 chars starting with 'D').
  // We need the raw 32-byte public key to re-encode it in the group frame.
  const vidItem = cesrDecode(oobi.vid);
  if (vidItem.code !== CESR_CODES.ED25519_PUBLIC_KEY) {
    throw new TypeError(
      `encodeOobi: vid must be a CESR-encoded ED25519_PUBLIC_KEY, got code "${vidItem.code}"`,
    );
  }

  const peerIdBytes = new TextEncoder().encode(oobi.peerId);
  const multiaddrsJsonBytes = new TextEncoder().encode(JSON.stringify(oobi.multiaddrs));

  return cesrEncodeGroup([
    { code: CESR_CODES.ED25519_PUBLIC_KEY, bytes: vidItem.bytes },
    { code: CESR_CODES.VARIABLE_BYTES, bytes: peerIdBytes },
    { code: CESR_CODES.VARIABLE_BYTES, bytes: multiaddrsJsonBytes },
  ]);
}

// ---------------------------------------------------------------------------
// Decode
// ---------------------------------------------------------------------------

/**
 * Decode a CESR-encoded OOBI string back to an OobiPayload.
 *
 * @param encoded  CESR group frame string (as produced by encodeOobi)
 * @returns        Decoded OobiPayload
 * @throws SyntaxError if the string is malformed or has wrong structure
 */
export function decodeOobi(encoded: string): OobiPayload {
  const items = cesrDecodeGroup(encoded);

  if (items.length !== 3) {
    throw new SyntaxError(
      `decodeOobi: expected 3 items in OOBI group frame, got ${items.length}`,
    );
  }

  const [vidItem, peerIdItem, multiaddrsItem] = items;

  if (vidItem.code !== CESR_CODES.ED25519_PUBLIC_KEY) {
    throw new SyntaxError(
      `decodeOobi: expected ED25519_PUBLIC_KEY for vid, got "${vidItem.code}"`,
    );
  }
  if (peerIdItem.code !== CESR_CODES.VARIABLE_BYTES) {
    throw new SyntaxError(
      `decodeOobi: expected VARIABLE_BYTES for peerId, got "${peerIdItem.code}"`,
    );
  }
  if (multiaddrsItem.code !== CESR_CODES.VARIABLE_BYTES) {
    throw new SyntaxError(
      `decodeOobi: expected VARIABLE_BYTES for multiaddrs, got "${multiaddrsItem.code}"`,
    );
  }

  // Re-encode the raw public key bytes back to a CESR VID string.
  const vid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, vidItem.bytes);

  const peerId = new TextDecoder().decode(peerIdItem.bytes);

  let multiaddrs: string[];
  try {
    multiaddrs = JSON.parse(new TextDecoder().decode(multiaddrsItem.bytes)) as string[];
  } catch (e) {
    throw new SyntaxError(
      `decodeOobi: failed to parse multiaddrs JSON: ${(e as Error).message}`,
    );
  }

  if (!Array.isArray(multiaddrs)) {
    throw new SyntaxError('decodeOobi: multiaddrs must be a JSON array');
  }

  return { vid, peerId, multiaddrs };
}
