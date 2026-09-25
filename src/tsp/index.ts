/**
 * TSP message module — Step 3.
 *
 * Public API:
 *   tspSeal()   — construct and sign a non-confidential TSP message
 *   tspOpen()   — decode and verify a non-confidential TSP message
 *   tspDigestSha256()   — SHA2-256 digest for TSP_DIGEST
 *   tspDigestBlake2b()  — Blake2b-256 digest for TSP_DIGEST
 */

export { tspSeal, tspOpen, tspDigestSha256, tspDigestBlake2b } from './message.js';
export type {
  Vid,
  TspMessageType,
  TspGenPayload,
  TspRfiPayload,
  TspRfaPayload,
  TspPayload,
  TspEnvelope,
  TspSealParams,
  TspOpenParams,
  TspDigestAlgorithm,
} from './types.js';
