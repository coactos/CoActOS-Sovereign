/**
 * @coactos/vta-core — the app-neutral VTA layer, embedded in CoActOS for MVP.
 *
 * This entry point exposes ONLY the device-portable subset of the vendored
 * P2P Trust Stack (src/). `npm run check:portability` walks the import graph
 * from here and fails if anything Node-only or network-bound is reachable.
 *
 * Expo-specific pieces (expo-sqlite DataSource) live in `@coactos/vta-core/expo`.
 */

// ── Crypto ─────────────────────────────────────────────────────────────────
export * as primitives from '../../src/crypto/primitives.js';
export { cesrEncode, cesrDecode, cesrEncodeGroup, cesrDecodeGroup } from '../../src/crypto/cesr.js';
export { CESR_CODES } from '../../src/crypto/codes.js';
export { exportSeedPhrase, importSeedPhrase, validateMnemonic } from '../../src/crypto/seed-phrase.js';

// ── DIDs ───────────────────────────────────────────────────────────────────
export { ScidVhMethod } from '../../src/did/scid-vh-method.js';
export type { ScidVhMethodConfig, ScidVhMethodCreateResult } from '../../src/did/scid-vh-method.js';
export { createDidPeer4, buildDidPeer4Document } from '../../src/did/create.js';
export { resolveDidPeer4 } from '../../src/did/resolve.js';
export type { DidDocument } from '../../src/did/types.js';

// ── TSP / VTC / relationships ──────────────────────────────────────────────
export { tspSeal, tspOpen } from '../../src/tsp/message.js';
export { createVtc, issueVrc, verifyVrc, verifyGovernanceDoc } from '../../src/vtc/vtc.js';
export { encodeOobi, decodeOobi } from '../../src/relationship/oobi.js';

// ── Credentials (DTG W3C VCs) ──────────────────────────────────────────────
export {
  buildDtgCredential,
  verifyDtgProof,
  serializeDtgCredential,
  deserializeDtgCredential,
} from '../../src/services/dtg-credential.js';
export type { DtgCredentialVc, DtgBuildParams } from '../../src/services/dtg-credential.js';

// ── Device trust DB ────────────────────────────────────────────────────────
export type { DataSource, QueryResult } from '../../src/db/data-source.js';
export * as identitiesRepo from '../../src/db/repositories/identities-repo.js';
export * as didDocumentsRepo from '../../src/db/repositories/did-documents-repo.js';
export * as credentialsRepo from '../../src/db/repositories/credentials-repo.js';
export * as keysRepo from '../../src/db/repositories/keys-repo.js';
export { didToUuid, generateUuid } from '../../src/db/uuid-helpers.js';
export { runBundledTrustMigrations } from './db/run-bundled-migrations.js';
export { TRUST_SCHEMA_VERSION } from './db/trust-migrations.generated.js';

// ── App contexts ───────────────────────────────────────────────────────────
export { deriveContextSigningKey, deriveContextAgreementKey } from './context/derive.js';

// ── VTA identity (embedded VTA layer) ─────────────────────────────────────
export {
  EmbeddedVtaLayer,
  VtaLayerError,
  seedFromMnemonic,
  candidateSigningKeys,
  type AgentHost,
  type AppContextBundle,
  type SecretStore,
  type VtaSummary,
  type HeldCredential,
  type SignatureRequest,
  type HeldRelationship,
  type CompleteRelationshipInput,
} from './identity/vta-layer.js';
export { rotationKeyPair, rotationSeed, ROTATION_DERIVATION_SCHEME } from './identity/seed-keys.js';
export { createScidVhFromSeed } from './identity/create-from-seed.js';
export { appendRotationEntries, readRotationLog } from './identity/rotation-log-rows.js';
export {
  buildContextDelegation,
  verifyContextDelegation,
  delegationRootKeyVersion,
  DelegationError,
  DEFAULT_PURPOSES,
  type DelegationPurpose,
  type VerifiedDelegation,
} from './identity/delegation.js';
export { encodeEd25519Multikey, encodeX25519Multikey, decodeEd25519Multikey, decodeX25519Multikey } from './identity/multikey.js';
export { encodeRotationLogEntry, decodeRotationLogEntry } from '../../src/did/rotation-codec.js';
export { extractEd25519PublicKey, extractX25519PublicKey } from '../../src/relationship/key-extract.js';
export type { RotationLogEntry } from '../../src/did/rotation-types.js';

// ── signatures and VTA verification (Phase 6b) ─────────────────────────────
export { verifyVtaLog, VtaVerificationError } from './identity/verify-log.js';
export type { VerifiedVta } from './identity/verify-log.js';
export {
  SIGNATURE_CREDENTIAL, SignatureCredentialError, artifactDigest, credentialDigest, canonicalJson,
  buildSignatureCredential, verifySignatureCredential,
} from './credentials/signature-credential.js';
export type { SignatureClaim, SignatureIntent, VerifiedSignature } from './credentials/signature-credential.js';
export { recordSignatureCredential, listSignatureCredentials } from './credentials/signature-store.js';
export {
  buildPeerVrc, handshakeDigest, safetyCode, signHandshake, verifyHandshake, verifyPeerVrc, RelationshipError, RELATIONSHIP_CREDENTIAL,
} from './credentials/relationship-credential.js';
export type { HandshakeMessage, PeerRelationshipClaim, RelationshipMethod, SignedHandshake, VerifiedPeerVrc } from './credentials/relationship-credential.js';
