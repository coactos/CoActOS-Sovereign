/**
 * @coactos/vta-core — the app-neutral VTA layer, embedded in CoActOS for MVP.
 *
 * This entry point exposes the device-portable subset of the **published** P2P
 * Trust Stack (`@p2p-trust-stack/core`). `npm run check:portability` walks the
 * import graph from here (into the package's shipped `src/`) and fails if anything
 * Node-only or network-bound is reachable.
 *
 * Expo-specific pieces (expo-sqlite DataSource) live in `@coactos/vta-core/expo`.
 */

// ── Crypto ─────────────────────────────────────────────────────────────────
export * as primitives from '@p2p-trust-stack/core/crypto/primitives.js';
export { cesrEncode, cesrDecode, cesrEncodeGroup, cesrDecodeGroup } from '@p2p-trust-stack/core/crypto/cesr.js';
export { CESR_CODES } from '@p2p-trust-stack/core/crypto/codes.js';
export { exportSeedPhrase, importSeedPhrase, validateMnemonic } from '@p2p-trust-stack/core/crypto/seed-phrase.js';

// ── DIDs ───────────────────────────────────────────────────────────────────
export { ScidVhMethod } from '@p2p-trust-stack/core/did/scid-vh-method.js';
export type { ScidVhMethodConfig, ScidVhMethodCreateResult } from '@p2p-trust-stack/core/did/scid-vh-method.js';
export { createDidPeer4, buildDidPeer4Document } from '@p2p-trust-stack/core/did/create.js';
export { resolveDidPeer4 } from '@p2p-trust-stack/core/did/resolve.js';
export type { DidDocument } from '@p2p-trust-stack/core/did/types.js';

// ── TSP / VTC / relationships ──────────────────────────────────────────────
export { tspSeal, tspOpen } from '@p2p-trust-stack/core/tsp/v3/message.js';
export { createVtc, issueVrc, verifyVrc, verifyGovernanceDoc } from '@p2p-trust-stack/core/vtc/vtc.js';
export { encodeOobi, decodeOobi } from '@p2p-trust-stack/core/relationship/oobi.js';

// ── Credentials (DTG W3C VCs) ──────────────────────────────────────────────
export {
  buildDtgCredential,
  verifyDtgProof,
  serializeDtgCredential,
  deserializeDtgCredential,
} from '@p2p-trust-stack/core/services/dtg-credential.js';
export type { DtgCredentialVc, DtgBuildParams } from '@p2p-trust-stack/core/services/dtg-credential.js';

// ── Device trust DB ────────────────────────────────────────────────────────
export type { DataSource, QueryResult } from '@p2p-trust-stack/core/db/data-source.js';
export * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
export * as didDocumentsRepo from '@p2p-trust-stack/core/db/repositories/did-documents-repo.js';
export * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
export * as keysRepo from '@p2p-trust-stack/core/db/repositories/keys-repo.js';
export { didToUuid, generateUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';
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
  requireSeedControls,
  ROOT_SEED_KEY,
  type AgentHost,
  type AgentKeys,
  type AppContextBundle,
  type SecretStore,
  type VtaSummary,
  type HeldCredential,
  type SignatureRequest,
  type SelfAttestationRequest,
  type DeviceDelegationRequest,
  type HeldRelationship,
  type CompleteRelationshipInput,
} from './identity/vta-layer.js';
export {
  BACKUP_VERSION, BackupFileError, checkBackupFile, openBackup, sealBackup, type BackupProblem,
} from './backup/backup-file.js';
export { agentSeed, rotationKeyPair, rotationSeed, ROTATION_DERIVATION_SCHEME } from './identity/seed-keys.js';
export {
  SPACE_RECORDS_VERSION,
  SpaceRecordsError,
  buildSpaceRecords,
  verifySpaceRecords,
  spaceRecordsDigest,
  isNewerSpaceRecords,
  projectSpaceSubset,
  type SpaceRecords,
  type SpaceRecordsInput,
  type SpaceRecordsProof,
  type SpaceBinding,
  type SpaceMemberRow,
  type SpaceSubset,
  type SpaceThresholds,
} from './space/records.js';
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
export { encodeRotationLogEntry, decodeRotationLogEntry } from '@p2p-trust-stack/core/did/rotation-codec.js';
export { extractEd25519PublicKey, extractX25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
export type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';

// ── signatures and VTA verification (Phase 6b) ─────────────────────────────
export { verifyVtaLog, VtaVerificationError } from './identity/verify-log.js';
export type { VerifiedVta } from './identity/verify-log.js';
export {
  SIGNATURE_CREDENTIAL, SignatureCredentialError, artifactDigest, credentialDigest, canonicalJson,
  buildSignatureCredential, verifySignatureCredential,
} from './credentials/signature-credential.js';
export type { SignatureClaim, SignatureIntent, VerifiedSignature } from './credentials/signature-credential.js';
export {
  AGENT_SPONSORSHIP, SPONSOR_INTENT, SPONSORSHIP_DAYS, agentCode, buildSponsorStatement, verifySponsorCredential, type SponsorStatement,
} from './credentials/sponsor-credential.js';
export { recordSignatureCredential, listSignatureCredentials } from './credentials/signature-store.js';
export {
  buildPeerVrc, handshakeDigest, safetyCode, signHandshake, verifyHandshake, verifyPeerVrc, RelationshipError, RELATIONSHIP_CREDENTIAL,
} from './credentials/relationship-credential.js';
export type { HandshakeMessage, PeerRelationshipClaim, RelationshipMethod, SignedHandshake, VerifiedPeerVrc } from './credentials/relationship-credential.js';
