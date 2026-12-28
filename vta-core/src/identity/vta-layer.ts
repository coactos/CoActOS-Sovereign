/**
 * The embedded VTA layer (divergence D5): the person's app-neutral identity,
 * kept in a standard trust-stack database on their own device.
 *
 * - Root key material: only the 32-byte root seed, in platform secure storage
 *   (Keychain / Keystore). Every rotation key derives from it (seed-keys.ts).
 * - Trust DB rows: the VTA as custody='local' with PUBLIC keys only, its DID
 *   document, its did:scid:vh rotation log (upstream row format), and
 *   credentials, including the context delegations it issues.
 *
 * Apps never see the root seed. They get an app context (derived keys + a
 * delegation credential) through the AgentHost interface, which the future
 * lp2ptoip mobile agent app will also implement (as an external host).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { ed25519ToX25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import type { Ed25519KeyPair } from '@p2p-trust-stack/core/crypto/primitives.js';
import { cesrEncode } from '@p2p-trust-stack/core/crypto/cesr.js';
import { CESR_CODES } from '@p2p-trust-stack/core/crypto/codes.js';
import { exportSeedPhrase, importSeedPhrase, validateMnemonic } from '@p2p-trust-stack/core/crypto/seed-phrase.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import type { DidDocument } from '@p2p-trust-stack/core/did/types.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import * as didDocumentsRepo from '@p2p-trust-stack/core/db/repositories/did-documents-repo.js';
import * as keysRepo from '@p2p-trust-stack/core/db/repositories/keys-repo.js';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
import { didToUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';
import { verifyDtgProof, type DtgCredentialVc } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { resolveDidPeer4 } from '@p2p-trust-stack/core/did/resolve.js';
import { sha256 } from '@p2p-trust-stack/core/crypto/primitives.js';
import { runBundledTrustMigrations } from '../db/run-bundled-migrations.js';
import { deriveContextAgreementKey, deriveContextSigningKey } from '../context/derive.js';
import { agentSeed, rotationKeyPair } from './seed-keys.js';
import { createScidVhFromSeed } from './create-from-seed.js';
import { appendRotationEntries, readRotationLog } from './rotation-log-rows.js';
import { buildContextDelegation, delegationRootKeyVersion, type DelegationPurpose } from './delegation.js';
import { resolveWholeLog, verifyVtaLog } from './verify-log.js';
import {
  artifactDigest, buildSignatureCredential, credentialDigest, verifySignatureCredential,
  type SignatureClaim, type SignatureIntent, type VerifiedSignature,
} from '../credentials/signature-credential.js';
import { sealBackup } from '../backup/backup-file.js';
import { listSignatureCredentials, recordSignatureCredential } from '../credentials/signature-store.js';
import {
  buildPeerVrc, signHandshake, verifyHandshake, verifyPeerVrc,
  type HandshakeMessage, type RelationshipMethod, type SignedHandshake,
} from '../credentials/relationship-credential.js';

/** Platform secure storage (expo-secure-store on devices; in-memory in tests). */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  /** Whether it is there, for a store that has to be unlocked before it can be read. */
  has?(key: string): Promise<boolean>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface VtaSummary {
  did: string;
  name: string;
  document: DidDocument;
  /** Rotation-log version of the current signing key (= its derivation index). */
  rootKeyVersion: number;
}

/**
 * Delegating a **device's own** keys (a second device — a browser — whose keys the VTA
 * does not derive). The keys belong to that device; this layer only signs for them.
 */
export interface DeviceDelegationRequest {
  contextId: string;
  /** The device's Ed25519 sign-in key. */
  signingPublicKey: Uint8Array;
  /** The device's X25519 key-agreement (chat) key. */
  agreementPublicKey: Uint8Array;
  /** Unix seconds. */
  validUntil: number;
  purposes?: DelegationPurpose[];
}

/** What an app receives: keys for its own context plus proof they speak for the VTA. */
export interface AppContextBundle {
  contextId: string;
  vtaDid: string;
  signingKeyPair: Ed25519KeyPair;
  /** X25519 key-agreement pair for this context. */
  agreementKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
  delegation: DtgCredentialVc;
}

/** A credential held in the person's own VTA-layer store. */
export interface HeldCredential {
  uuid: string;
  kind: 'membership';
  status: 'issued' | 'revoked';
  issuerDid: string;
  memberOf: string | null;
  role: string | null;
  receivedAt: number;
  vc: DtgCredentialVc;
}

/** As much of an `AgentHost` as an AI agent's identity needs to join an organization, sign in and accept a role. */
export type AgentKeys = Pick<AgentHost, 'rotationLog' | 'provisionContext' | 'saveMembershipCredential' | 'signArtifact'>;

/** Implemented by this embedded layer now, and by the mobile agent app later. */
export interface AgentHost {
  getVta(): Promise<VtaSummary | null>;
  rotationLog(): Promise<RotationLogEntry[]>;
  provisionContext(contextId: string): Promise<AppContextBundle>;
  /**
   * Keep a membership credential issued to this VTA (verified before storing).
   * `status` updates an already-held credential (e.g. revoked by its issuer).
   */
  saveMembershipCredential(vc: DtgCredentialVc, status: 'issued' | 'revoked'): Promise<HeldCredential>;
  listCredentials(): Promise<HeldCredential[]>;
  /** Sign an artifact the person has been shown (a Signature Credential under `contextId`'s key). */
  signArtifact(contextId: string, request: SignatureRequest): Promise<DtgCredentialVc>;
  /**
   * Attest an artifact of the person's **own** — a personal asset. Same credential
   * format as `signArtifact`, but self-issued: no community membership is needed,
   * because `community` is the signer's own VTA DID (`intent: 'self-attest'`, so a
   * verifier sees `community === signerDid`).
   */
  attestArtifact(request: SelfAttestationRequest): Promise<DtgCredentialVc>;
  /**
   * Delegate a **device's own** keys to this VTA for one app context — a second
   * device (a browser) that cannot hold the root seed. Returns a stack
   * `DelegationCredential` signed by the VTA's root key.
   */
  delegateDeviceKeys(input: DeviceDelegationRequest): Promise<DtgCredentialVc>;
  /** Keep a copy of a signature (anyone's), verified against the signer's rotation log. */
  keepSignature(vc: DtgCredentialVc, signerRotationLog: string[]): Promise<VerifiedSignature>;
  listSignatures(artifactId?: string): Promise<Array<{ uuid: string; status: string; vc: DtgCredentialVc }>>;
  /** Sign this person's side of a relationship handshake ("I know this person"), with the VTA's own key. */
  signRelationshipMessage(message: Omit<HandshakeMessage, 'from' | 'rootKeyVersion' | 'at'>): Promise<SignedHandshake>;
  /** Both sides have signed: verify the handshake, mint this person's peer VRC, and record the relationship. */
  completeRelationship(input: CompleteRelationshipInput): Promise<DtgCredentialVc>;
  /** Keep the other person's peer VRC about this person (verified against their rotation log). */
  keepPeerVrc(vc: DtgCredentialVc, issuerRotationLog: string[]): Promise<void>;
  listRelationships(): Promise<HeldRelationship[]>;
  /** Remove a relationship (and its VRCs) from this device. */
  removeRelationship(peerDid: string): Promise<void>;
}

export interface CompleteRelationshipInput {
  instance: string;
  session: string;
  nonce: string;
  method: RelationshipMethod;
  peer: { did: string; name: string; rotationLog: string[] };
  request: SignedHandshake;
  accept: SignedHandshake;
}

export interface HeldRelationship {
  peerDid: string;
  peerName: string;
  method: RelationshipMethod | null;
  establishedAt: number;
  /** Both VRCs held: mine about them, and theirs about me. */
  verified: boolean;
  issued: DtgCredentialVc | null;
  received: DtgCredentialVc | null;
}

/** What an app asks its VTA to sign. The digests are computed here, not trusted from the app. */
export interface SignatureRequest {
  artifactId: string;
  artifact: unknown;
  artifactType: string;
  intent: SignatureClaim['intent'];
  /** Community whose membership credential the signature is made under. */
  community: string;
  /** If given, the artifact must hash to this (what the instance expects). */
  expectedDigest?: string;
  signerCapacity?: { roleId: string };
  taskContext?: string;
  credentialStatus?: SignatureClaim['credentialStatus'];
}

/**
 * A **self-attestation**: the person signs something of their own — a personal
 * asset — under their own VTA, with no community and no membership credential.
 * See `signature-credential.ts` (`intent: 'self-attest'`).
 */
export interface SelfAttestationRequest {
  /** The app context whose key signs (CoActOS uses `coactos`). */
  contextId: string;
  /** Names the artifact; becomes the credential's subject id. */
  artifactId: string;
  /** The exact artifact to digest and sign. */
  artifact: unknown;
  artifactType: string;
  /** Defaults to `'self-attest'`. */
  intent?: SignatureIntent;
  /** The act this attestation belongs to, if any. */
  taskContext?: string;
}

/** Where the secret store keeps the root seed. */
export const ROOT_SEED_KEY = 'vta.rootSeed';
const DELEGATION_DAYS = 365;
const RENEW_WITHIN_DAYS = 30;

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

export class VtaLayerError extends Error {}

export async function seedFromMnemonic(mnemonic: string): Promise<Uint8Array> {
  const words = mnemonic.trim().toLowerCase().split(/\s+/).join(' ');
  if (!validateMnemonic(words)) throw new VtaLayerError('That recovery phrase is not valid. Check each word.');
  const kp = await importSeedPhrase(words, async (seed) => ({ secretKey: seed, publicKey: ed25519.getPublicKey(seed) }));
  return kp.secretKey.slice(0, 32);
}

/** Public keys a restored seed would have at indices 0..count-1 (to find the VTA at an instance). */
export async function candidateSigningKeys(mnemonic: string, count = 8): Promise<Uint8Array[]> {
  const seed = await seedFromMnemonic(mnemonic);
  return Array.from({ length: count }, (_, i) => rotationKeyPair(seed, i).publicKey);
}

/** Fails unless the log resolves to `did` and the seed holds the identity's current key. */
export function requireSeedControls(rootSeed: Uint8Array, did: string, log: RotationLogEntry[]): void {
  const latest = log.at(-1);
  if (!latest) throw new VtaLayerError('This identity has no history to check.');
  const document = resolveWholeLog(did, log);
  if (!ed25519PublicKeysEqual(rotationKeyPair(rootSeed, latest.version).publicKey, extractEd25519PublicKey(document))) {
    throw new VtaLayerError('This recovery phrase does not control that identity.');
  }
}

export class EmbeddedVtaLayer implements AgentHost {
  readonly #db: DataSource;
  readonly #secrets: SecretStore;

  private constructor(db: DataSource, secrets: SecretStore) {
    this.#db = db;
    this.#secrets = secrets;
  }

  static async open(db: DataSource, secrets: SecretStore): Promise<EmbeddedVtaLayer> {
    await runBundledTrustMigrations(db);
    return new EmbeddedVtaLayer(db, secrets);
  }

  async #self() {
    const row = await this.#db.get<{ uuid: string; name: string | null }>(
      "SELECT uuid, name FROM identities WHERE role = 'vta' AND custody = 'local' ORDER BY created_at LIMIT 1",
    );
    if (!row) return null;
    const doc = await didDocumentsRepo.findPrimaryForIdentity(this.#db, row.uuid);
    if (!doc) throw new VtaLayerError('VTA identity has no DID document');
    return { identityUuid: row.uuid, name: row.name ?? '', didDocumentUuid: doc.uuid, did: doc.did };
  }

  async #rootSeed(): Promise<Uint8Array> {
    const s = await this.#secrets.get(ROOT_SEED_KEY);
    if (!s) throw new VtaLayerError('This device holds no VTA key. Create or restore your identity first.');
    return fromB64(s);
  }

  /**
   * There is an identity here but not its key: the phone's own backup brought the rest
   * back, and never holds the key. The 24 words are the only way to it.
   */
  async needsWords(): Promise<boolean> {
    return Boolean(await this.#self()) && !await (this.#secrets.has?.(ROOT_SEED_KEY) ?? this.#secrets.get(ROOT_SEED_KEY));
  }

  async getVta(): Promise<VtaSummary | null> {
    const self = await this.#self();
    if (!self) return null;
    const log = await readRotationLog(this.#db, self.didDocumentUuid);
    const latest = log.at(-1);
    if (!latest) throw new VtaLayerError('VTA has no rotation log');
    return { did: self.did, name: self.name, document: latest.didDocument, rootKeyVersion: latest.version };
  }

  async rotationLog(): Promise<RotationLogEntry[]> {
    const self = await this.#self();
    return self ? readRotationLog(this.#db, self.didDocumentUuid) : [];
  }

  /** Create a brand-new VTA. Returns the recovery phrase: show it once, then it can be re-exported. */
  async createVta(name: string): Promise<VtaSummary & { mnemonic: string }> {
    if (await this.#self()) throw new VtaLayerError('This device already has a VTA.');
    const cleanName = name.trim();
    if (!cleanName) throw new VtaLayerError('A name is required.');
    const rootSeed = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const genesis = createScidVhFromSeed(rootSeed);
    await this.#persist(rootSeed, cleanName, genesis.did, genesis.log);
    return { ...(await this.getVta())!, mnemonic: await this.exportSeedPhrase() };
  }

  /** Restore from the recovery phrase plus the VTA's rotation log (fetched from an instance). */
  async restoreFromSeedPhrase(mnemonic: string, did: string, log: RotationLogEntry[], name: string): Promise<VtaSummary> {
    if (await this.#self()) throw new VtaLayerError('This device already has a VTA.');
    const rootSeed = await seedFromMnemonic(mnemonic);
    requireSeedControls(rootSeed, did, log);
    await this.#persist(rootSeed, name.trim() || 'Me', did, log);
    return (await this.getVta())!;
  }

  async exportSeedPhrase(): Promise<string> {
    return exportSeedPhrase(rotationKeyPair(await this.#rootSeed(), 0)).mnemonic;
  }

  /** Encrypt a backup that only this identity's 24 words open. */
  async sealBackup(content: Uint8Array): Promise<Uint8Array> {
    return sealBackup(await this.#rootSeed(), content);
  }

  /**
   * The identity of an AI agent this person runs with their own AI tool (see `agentSeed`).
   * `db`: an empty database for it to work in; one in memory will do, since what lasts is the
   * label and the identity's public log. Without `known`, a new identity is made. With it,
   * this fails unless this person's seed and the label control that identity.
   */
  async agentIdentity(db: DataSource, label: string, known?: { did: string; log: RotationLogEntry[] }): Promise<EmbeddedVtaLayer> {
    const seed = agentSeed(await this.#rootSeed(), label);
    if (known) {
      try { requireSeedControls(seed, known.did, known.log); } catch { throw new VtaLayerError('This phone does not hold the keys of that agent.'); }
    }
    const { did, log } = known ?? createScidVhFromSeed(seed);
    const kept = new Map<string, string>();
    const layer = await EmbeddedVtaLayer.open(db, { get: async (k) => kept.get(k) ?? null, set: async (k, v) => void kept.set(k, v), delete: async (k) => void kept.delete(k) });
    await layer.#persist(seed, 'AI agent', did, log);
    return layer;
  }

  async #persist(rootSeed: Uint8Array, name: string, did: string, log: RotationLogEntry[]): Promise<void> {
    const latest = log.at(-1)!;
    const signing = rotationKeyPair(rootSeed, latest.version);
    const agreement = ed25519ToX25519(signing.secretKey);
    const identityUuid = didToUuid(did);

    await this.#db.transaction(async (tx) => {
      await identitiesRepo.create(tx, {
        uuid: identityUuid,
        realDid: did,
        role: 'vta',
        subjectKind: 'human',
        custody: 'local',
        name,
        vid: cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, signing.publicKey),
      });
      const didDocumentUuid = await didDocumentsRepo.create(tx, {
        identityUuid, did, method: 'did:scid:vh',
        documentJson: JSON.stringify(latest.didDocument), isPrimary: true,
      });
      for (const [keyType, publicKey] of [['ed25519', signing.publicKey], ['x25519', agreement.publicKey]] as const) {
        await keysRepo.create(tx, {
          identityUuid, didDocumentUuid, keyType,
          publicKey: Buffer.from(publicKey), rotationVersion: latest.version,
        });
      }
      await appendRotationEntries(tx, { didDocumentUuid }, log);
    });
    // Secret last: if the DB write failed there is no orphaned key.
    await this.#secrets.set(ROOT_SEED_KEY, b64(rootSeed));
  }

  /**
   * Delegate a **device's own** keys to this VTA for one app context — the second
   * device that cannot hold the root seed (a browser). The result is a stack
   * `DelegationCredential` signed by the VTA's root key, naming the device's Ed25519
   * signing key and X25519 agreement key. Anyone holding the VTA's rotation log can
   * verify it offline with `verifyContextDelegation`, which is what makes a linked
   * browser a *credential* rather than a row on a server that simply says "approved".
   *
   * The delegated keys are supplied by the caller because they belong to that device;
   * this layer only signs for them.
   */
  async delegateDeviceKeys(input: DeviceDelegationRequest): Promise<DtgCredentialVc> {
    const vta = await this.getVta();
    if (!vta) throw new VtaLayerError('No VTA on this device.');
    if (input.signingPublicKey.length !== 32) throw new VtaLayerError('A device signing key must be 32 bytes (Ed25519).');
    if (input.agreementPublicKey.length !== 32) throw new VtaLayerError('A device agreement key must be 32 bytes (X25519).');
    const root = rotationKeyPair(await this.#rootSeed(), vta.rootKeyVersion);
    return buildContextDelegation({
      vtaDid: vta.did,
      rootSecretKey: root.secretKey,
      rootKeyVersion: vta.rootKeyVersion,
      contextId: input.contextId,
      contextSigningPublicKey: input.signingPublicKey,
      contextAgreementPublicKey: input.agreementPublicKey,
      ...(input.purposes ? { purposes: input.purposes } : {}),
      validUntil: input.validUntil,
    });
  }

  /**
   * Keys and a delegation for one app context. The delegation is reused while
   * it has more than 30 days left under the current root key.
   */
  async provisionContext(contextId: string): Promise<AppContextBundle> {
    const self = await this.#self();
    const vta = await this.getVta();
    if (!self || !vta) throw new VtaLayerError('No VTA on this device.');
    const root = rotationKeyPair(await this.#rootSeed(), vta.rootKeyVersion);
    const rootAgreement = ed25519ToX25519(root.secretKey);
    const signingKeyPair = deriveContextSigningKey(root, contextId);
    const agreementKeyPair = ed25519ToX25519(deriveContextAgreementKey(
      { secretKey: rootAgreement.secretKey, publicKey: rootAgreement.publicKey }, contextId,
    ).secretKey);

    const now = Math.floor(Date.now() / 1000);
    let delegation = await this.#currentDelegation(self.identityUuid, contextId, vta.rootKeyVersion, now);
    if (!delegation) {
      delegation = buildContextDelegation({
        vtaDid: vta.did,
        rootSecretKey: root.secretKey,
        rootKeyVersion: vta.rootKeyVersion,
        contextId,
        contextSigningPublicKey: signingKeyPair.publicKey,
        contextAgreementPublicKey: agreementKeyPair.publicKey,
        validFrom: now,
        validUntil: now + DELEGATION_DAYS * 86_400,
      });
      await credentialsRepo.create(this.#db, {
        vcType: 'delegation',
        issuerIdentityUuid: self.identityUuid,
        subjectIdentityUuid: self.identityUuid,
        w3cVcJson: JSON.stringify(delegation),
        claim: JSON.stringify({ context: contextId }),
        validFrom: now,
        validUntil: now + DELEGATION_DAYS * 86_400,
      });
    }
    return { contextId, vtaDid: vta.did, signingKeyPair, agreementKeyPair, delegation };
  }

  async saveMembershipCredential(vc: DtgCredentialVc, status: 'issued' | 'revoked'): Promise<HeldCredential> {
    const self = await this.#self();
    if (!self) throw new VtaLayerError('No VTA on this device.');
    if (!Array.isArray(vc?.type) || !vc.type.includes('MembershipCredential')) throw new VtaLayerError('Not a membership credential.');
    if ((vc.credentialSubject as { id?: string }).id !== self.did) throw new VtaLayerError('This credential was issued to someone else.');
    if (typeof vc.issuer !== 'string' || !vc.issuer.startsWith('did:peer:4')) throw new VtaLayerError('Unsupported credential issuer.');
    const issuerDoc = resolveDidPeer4(vc.issuer);
    if (!verifyDtgProof(vc, extractEd25519PublicKey(issuerDoc))) throw new VtaLayerError('The credential’s signature does not verify.');

    const json = JSON.stringify(vc);
    const digest = Buffer.from(sha256(new TextEncoder().encode(json))).toString('hex');
    const existing = await this.#db.get<{ uuid: string; status: string }>('SELECT uuid, status FROM credentials WHERE credential_digest = ?', digest);
    if (existing) {
      if (existing.status !== status && status === 'revoked') await credentialsRepo.updateStatus(this.#db, existing.uuid, 'revoked');
    } else {
      await this.#db.transaction(async (tx) => {
        let issuer = await identitiesRepo.findByRealDid(tx, vc.issuer);
        if (!issuer) {
          const issuerUuid = didToUuid(vc.issuer);
          await identitiesRepo.create(tx, { uuid: issuerUuid, realDid: vc.issuer, role: 'vtc', custody: 'remote', subjectKind: 'organization' });
          await didDocumentsRepo.create(tx, { identityUuid: issuerUuid, did: vc.issuer, method: 'did:peer:4', documentJson: JSON.stringify(issuerDoc), isPrimary: true });
          issuer = await identitiesRepo.findByUuid(tx, issuerUuid);
        }
        const subject = (vc.credentialSubject as Record<string, unknown>);
        await credentialsRepo.create(tx, {
          vcType: 'vmc',
          issuerIdentityUuid: issuer!.uuid,
          subjectIdentityUuid: self.identityUuid,
          w3cVcJson: json,
          claim: JSON.stringify({ memberOf: subject.memberOf ?? null, membershipRole: subject.membershipRole ?? null }),
          status,
          validFrom: Math.floor(Date.parse(vc.validFrom) / 1000),
          credentialDigest: digest,
        });
      });
    }
    return (await this.listCredentials()).find((c) => JSON.stringify(c.vc) === json)!;
  }

  async listCredentials(): Promise<HeldCredential[]> {
    const self = await this.#self();
    if (!self) return [];
    const rows = await this.#db.all<{ uuid: string; status: string; w3c_vc_json: string; created_at: number | null }>(
      "SELECT uuid, status, w3c_vc_json, created_at FROM credentials WHERE vc_type = 'vmc' AND subject_identity_uuid = ? ORDER BY created_at", self.identityUuid,
    );
    return rows.map((r) => {
      const vc = JSON.parse(r.w3c_vc_json) as DtgCredentialVc;
      const s = vc.credentialSubject as { memberOf?: string; membershipRole?: string };
      return {
        uuid: r.uuid, kind: 'membership' as const, status: r.status === 'revoked' ? 'revoked' as const : 'issued' as const,
        issuerDid: vc.issuer, memberOf: s.memberOf ?? null, role: s.membershipRole ?? null, receivedAt: r.created_at ?? 0, vc,
      };
    });
  }

  async signArtifact(contextId: string, req: SignatureRequest): Promise<DtgCredentialVc> {
    const signedDigest = artifactDigest(req.artifact);
    if (req.expectedDigest && req.expectedDigest !== signedDigest) {
      throw new VtaLayerError('What you were shown does not match what the organization expects you to sign.');
    }
    const vmc = (await this.listCredentials()).find((c) => c.status === 'issued' && c.memberOf === req.community);
    if (!vmc) throw new VtaLayerError('This phone holds no membership credential for that community yet. Open the organization and try again.');
    const bundle = await this.provisionContext(contextId);
    const vc = buildSignatureCredential({
      vtaDid: bundle.vtaDid,
      delegation: bundle.delegation,
      contextSigningPublicKey: bundle.signingKeyPair.publicKey,
      contextSigningSecretKey: bundle.signingKeyPair.secretKey,
      claim: {
        artifactId: req.artifactId,
        signedDigest,
        artifactType: req.artifactType,
        intent: req.intent,
        community: req.community,
        membershipDigest: credentialDigest(vmc.vc),
        signerCapacity: req.signerCapacity,
        taskContext: req.taskContext,
        credentialStatus: req.credentialStatus,
      },
    });
    const log = await this.rotationLog();
    const verified = verifySignatureCredential(vc, { log, contextId });
    const self = (await this.#self())!;
    await recordSignatureCredential(this.#db, { vc, verified, signer: { uuid: self.identityUuid } });
    return vc;
  }

  /**
   * Attest an artifact of the person's own. The credential format is identical to
   * `signArtifact`'s, so a verifier needs no new tooling: `community` is this VTA's
   * own DID and `membershipDigest` the digest of the delegation the person issued to
   * their own app context — the self-issued "membership" behind a self-attestation.
   */
  async attestArtifact(req: SelfAttestationRequest): Promise<DtgCredentialVc> {
    const signedDigest = artifactDigest(req.artifact);
    const bundle = await this.provisionContext(req.contextId);
    const vc = buildSignatureCredential({
      vtaDid: bundle.vtaDid,
      delegation: bundle.delegation,
      contextSigningPublicKey: bundle.signingKeyPair.publicKey,
      contextSigningSecretKey: bundle.signingKeyPair.secretKey,
      claim: {
        artifactId: req.artifactId,
        signedDigest,
        artifactType: req.artifactType,
        intent: req.intent ?? 'self-attest',
        community: bundle.vtaDid,
        membershipDigest: credentialDigest(bundle.delegation),
        taskContext: req.taskContext,
      },
    });
    const log = await this.rotationLog();
    const verified = verifySignatureCredential(vc, { log, contextId: req.contextId });
    const self = (await this.#self())!;
    await recordSignatureCredential(this.#db, { vc, verified, signer: { uuid: self.identityUuid } });
    return vc;
  }

  async keepSignature(vc: DtgCredentialVc, signerRotationLog: string[]): Promise<VerifiedSignature> {
    const vta = verifyVtaLog(vc.issuer, signerRotationLog);
    const verified = verifySignatureCredential(vc, { log: vta.log });
    await this.#db.transaction(async (tx) => {
      let signer = await identitiesRepo.findByRealDid(tx, vta.did);
      if (!signer) {
        const uuid = didToUuid(vta.did);
        await identitiesRepo.create(tx, { uuid, realDid: vta.did, role: 'vta', custody: 'remote', subjectKind: 'human' });
        await didDocumentsRepo.create(tx, { identityUuid: uuid, did: vta.did, method: 'did:scid:vh', documentJson: JSON.stringify(vta.document), isPrimary: true });
        signer = await identitiesRepo.findByUuid(tx, uuid);
      }
      await recordSignatureCredential(tx, { vc, verified, signer: { uuid: signer!.uuid } });
    });
    return verified;
  }

  listSignatures(artifactId?: string) {
    return listSignatureCredentials(this.#db, artifactId);
  }

  // ── peer relationships (divergence D17) ─────────────────────────────────

  async signRelationshipMessage(message: Omit<HandshakeMessage, 'from' | 'rootKeyVersion' | 'at'>): Promise<SignedHandshake> {
    const vta = await this.getVta();
    if (!vta) throw new VtaLayerError('No VTA on this device.');
    if (message.to === vta.did) throw new VtaLayerError('You cannot connect with yourself.');
    const root = rotationKeyPair(await this.#rootSeed(), vta.rootKeyVersion);
    return signHandshake({ ...message, from: vta.did, rootKeyVersion: vta.rootKeyVersion, at: new Date().toISOString() }, root.secretKey);
  }

  async completeRelationship(input: CompleteRelationshipInput): Promise<DtgCredentialVc> {
    const self = await this.#self();
    const vta = await this.getVta();
    if (!self || !vta) throw new VtaLayerError('No VTA on this device.');
    const peer = verifyVtaLog(input.peer.did, input.peer.rotationLog);
    const own = await this.rotationLog();
    const iAmInitiator = input.request.message.from === vta.did;
    const initiator = iAmInitiator ? vta.did : peer.did;
    const responder = iAmInitiator ? peer.did : vta.did;
    const base = { instance: input.instance, session: input.session, nonce: input.nonce };
    let rfiDigest: string;
    let rfaReplyDigest: string;
    try {
      rfiDigest = verifyHandshake(input.request, iAmInitiator ? own : peer.log, { ...base, type: 'coactos-relationship-request', from: initiator, to: responder });
      rfaReplyDigest = verifyHandshake(input.accept, iAmInitiator ? peer.log : own, { ...base, type: 'coactos-relationship-accept', from: responder, to: initiator, requestDigest: rfiDigest });
    } catch (err) {
      throw new VtaLayerError(`The connection could not be verified: ${(err as Error).message}`);
    }
    if (input.request.message.method !== input.method) throw new VtaLayerError('The connection could not be verified: method mismatch');

    const peerIdentity = await this.#ensurePeer(peer.did, peer.document, input.peer.name);
    const existing = await this.#db.get<{ w3c_vc_json: string }>(
      "SELECT w3c_vc_json FROM credentials WHERE vc_type = 'vrc' AND issuer_identity_uuid = ? AND subject_identity_uuid = ? AND credential_digest = ?",
      self.identityUuid, peerIdentity.uuid, rfaReplyDigest,
    );
    if (existing) return JSON.parse(existing.w3c_vc_json);

    const root = rotationKeyPair(await this.#rootSeed(), vta.rootKeyVersion);
    const vc = buildPeerVrc({
      issuerDid: vta.did, subjectDid: peer.did, rootSecretKey: root.secretKey, rootKeyVersion: vta.rootKeyVersion,
      rfiDigest, rfaReplyDigest, method: input.method,
    });
    const now = Math.floor(Date.now() / 1000);
    const peerDoc = await this.#db.get<{ uuid: string }>('SELECT uuid FROM did_documents WHERE identity_uuid = ? AND is_primary = 1', peerIdentity.uuid);
    const hexOf = (d: string) => Uint8Array.from(d.replace(/^sha256:/, '').match(/../g)!.map((h) => parseInt(h, 16)));
    await this.#db.transaction(async (tx) => {
      await credentialsRepo.create(tx, {
        vcType: 'vrc',
        issuerIdentityUuid: self.identityUuid,
        subjectIdentityUuid: peerIdentity.uuid,
        w3cVcJson: JSON.stringify(vc),
        claim: JSON.stringify({ relationshipType: 'peer-relationship', method: input.method, session: input.session, instance: input.instance }),
        validFrom: now,
        credentialDigest: rfaReplyDigest,
      });
      const rel = await tx.get<{ uuid: string }>('SELECT uuid FROM relationships WHERE local_identity_uuid = ? AND remote_identity_uuid = ?', self.identityUuid, peerIdentity.uuid);
      if (rel) {
        await tx.run(
          "UPDATE relationships SET direction = 'bidirectional', status = 'established', rfi_digest = ?, rfa_reply_digest = ?, personhood_status = 'acknowledged', updated_at = ? WHERE uuid = ?",
          hexOf(rfiDigest), hexOf(rfaReplyDigest), now, rel.uuid,
        );
      } else {
        await tx.run(
          `INSERT INTO relationships (local_identity_uuid, remote_identity_uuid, local_did_document_uuid, remote_did_document_uuid, direction, status, remote_transport, rfi_digest, rfa_reply_digest, personhood_status, uuid, recorded_by_node, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'bidirectional', 'established', ?, ?, ?, 'acknowledged', ?, 'coactos', ?, ?)`,
          self.identityUuid, peerIdentity.uuid, self.didDocumentUuid, peerDoc?.uuid ?? null,
          JSON.stringify({ relayedBy: input.instance }), hexOf(rfiDigest), hexOf(rfaReplyDigest),
          globalThis.crypto.randomUUID(), now, now,
        );
      }
    });
    return vc;
  }

  async keepPeerVrc(vc: DtgCredentialVc, issuerRotationLog: string[]): Promise<void> {
    const self = await this.#self();
    if (!self) throw new VtaLayerError('No VTA on this device.');
    const issuer = verifyVtaLog(vc.issuer, issuerRotationLog);
    let verified;
    try {
      verified = verifyPeerVrc(vc, issuer.log, { subject: self.did });
    } catch (err) {
      throw new VtaLayerError(`Their credential could not be verified: ${(err as Error).message}`);
    }
    const peerIdentity = await this.#ensurePeer(issuer.did, issuer.document, null);
    const rel = await this.#db.get<{ uuid: string; rfa: Uint8Array | null }>(
      'SELECT uuid, rfa_reply_digest AS rfa FROM relationships WHERE local_identity_uuid = ? AND remote_identity_uuid = ?', self.identityUuid, peerIdentity.uuid,
    );
    const relRfa = rel?.rfa ? `sha256:${Array.from(rel.rfa, (b) => b.toString(16).padStart(2, '0')).join('')}` : null;
    if (!rel || relRfa !== verified.claim.rfaReplyDigest) throw new VtaLayerError('That credential is not about a connection this phone made.');
    const existing = await this.#db.get('SELECT 1 FROM credentials WHERE vc_type = \'vrc\' AND issuer_identity_uuid = ? AND subject_identity_uuid = ? AND credential_digest = ?',
      peerIdentity.uuid, self.identityUuid, verified.claim.rfaReplyDigest);
    if (existing) return;
    await this.#db.transaction(async (tx) => {
      await credentialsRepo.create(tx, {
        vcType: 'vrc',
        issuerIdentityUuid: peerIdentity.uuid,
        subjectIdentityUuid: self.identityUuid,
        w3cVcJson: JSON.stringify(vc),
        claim: JSON.stringify({ relationshipType: 'peer-relationship', method: verified.claim.method }),
        validFrom: Math.floor(Date.parse(vc.validFrom) / 1000),
        credentialDigest: verified.claim.rfaReplyDigest,
      });
      await tx.run("UPDATE relationships SET personhood_status = 'verified', updated_at = ? WHERE uuid = ?", Math.floor(Date.now() / 1000), rel.uuid);
    });
  }

  async listRelationships(): Promise<HeldRelationship[]> {
    const self = await this.#self();
    if (!self) return [];
    const rows = await this.#db.all<{ remote_identity_uuid: string; name: string | null; did: string; personhood_status: string | null; created_at: number }>(
      `SELECT r.remote_identity_uuid, i.name, d.did, r.personhood_status, r.created_at FROM relationships r
         JOIN identities i ON i.uuid = r.remote_identity_uuid
         JOIN did_documents d ON d.identity_uuid = r.remote_identity_uuid AND d.is_primary = 1
        WHERE r.local_identity_uuid = ? AND r.status = 'established' ORDER BY r.created_at DESC`, self.identityUuid,
    );
    const out: HeldRelationship[] = [];
    for (const r of rows) {
      const vcs = await this.#db.all<{ issuer_identity_uuid: string; w3c_vc_json: string }>(
        "SELECT issuer_identity_uuid, w3c_vc_json FROM credentials WHERE vc_type = 'vrc' AND ((issuer_identity_uuid = ? AND subject_identity_uuid = ?) OR (issuer_identity_uuid = ? AND subject_identity_uuid = ?)) ORDER BY created_at DESC",
        self.identityUuid, r.remote_identity_uuid, r.remote_identity_uuid, self.identityUuid,
      );
      const issued = vcs.find((v) => v.issuer_identity_uuid === self.identityUuid);
      const received = vcs.find((v) => v.issuer_identity_uuid === r.remote_identity_uuid);
      const issuedVc = issued ? JSON.parse(issued.w3c_vc_json) as DtgCredentialVc : null;
      out.push({
        peerDid: r.did, peerName: r.name ?? '', establishedAt: r.created_at,
        method: ((issuedVc?.credentialSubject as { method?: RelationshipMethod })?.method) ?? null,
        verified: r.personhood_status === 'verified' && Boolean(issued && received),
        issued: issuedVc, received: received ? JSON.parse(received.w3c_vc_json) : null,
      });
    }
    return out;
  }

  async removeRelationship(peerDid: string): Promise<void> {
    const self = await this.#self();
    if (!self) return;
    const peer = await identitiesRepo.findByRealDid(this.#db, peerDid);
    if (!peer) return;
    await this.#db.transaction(async (tx) => {
      await tx.run(
        'DELETE FROM relationships WHERE (local_identity_uuid = ? AND remote_identity_uuid = ?) OR (local_identity_uuid = ? AND remote_identity_uuid = ?)',
        self.identityUuid, peer.uuid, peer.uuid, self.identityUuid,
      );
      await tx.run(
        "DELETE FROM credentials WHERE vc_type = 'vrc' AND ((issuer_identity_uuid = ? AND subject_identity_uuid = ?) OR (issuer_identity_uuid = ? AND subject_identity_uuid = ?))",
        self.identityUuid, peer.uuid, peer.uuid, self.identityUuid,
      );
    });
  }

  async #ensurePeer(did: string, document: DidDocument, name: string | null) {
    let peer = await identitiesRepo.findByRealDid(this.#db, did);
    if (!peer) {
      await this.#db.transaction(async (tx) => {
        const uuid = didToUuid(did);
        await identitiesRepo.create(tx, { uuid, realDid: did, role: 'vta', custody: 'remote', subjectKind: 'human', name: name ?? undefined });
        await didDocumentsRepo.create(tx, { identityUuid: uuid, did, method: 'did:scid:vh', documentJson: JSON.stringify(document), isPrimary: true });
      });
      peer = await identitiesRepo.findByRealDid(this.#db, did);
    } else if (name) {
      await this.#db.run('UPDATE identities SET name = ?, updated_at = ? WHERE uuid = ?', name, Math.floor(Date.now() / 1000), peer.uuid);
    }
    return peer!;
  }

  async #currentDelegation(identityUuid: string, contextId: string, rootKeyVersion: number, now: number): Promise<DtgCredentialVc | null> {
    const rows = await this.#db.all<{ w3c_vc_json: string; valid_until: number | null }>(
      `SELECT w3c_vc_json, valid_until FROM credentials
        WHERE vc_type = 'delegation' AND issuer_identity_uuid = ? AND status = 'issued'
        ORDER BY created_at DESC`, identityUuid,
    );
    for (const r of rows) {
      const vc = JSON.parse(r.w3c_vc_json) as DtgCredentialVc;
      if ((vc.credentialSubject as { context?: string }).context !== contextId) continue;
      if (delegationRootKeyVersion(vc) !== rootKeyVersion) continue;
      if ((r.valid_until ?? 0) - now > RENEW_WITHIN_DAYS * 86_400) return vc;
    }
    return null;
  }
}

function ed25519PublicKeysEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
