/**
 * Signing ceremonies: one artifact, the people who must sign it (in order when
 * `ordered`), and their Verified Signature Credentials (plan §5.3).
 *
 * The instance never signs for anyone. It hands each signer, on their turn,
 * exactly what to sign plus a revocation slot on their community's status
 * list; the phone signs; the instance verifies the credential against the
 * signer's rotation log, checks the membership credential it was made under
 * was theirs and still valid, then stores it in the trust DB.
 *
 * Apps register a handler per artifact type to react to signatures (e.g. a
 * role offer becomes visible once the person offering it has signed).
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import {
  SIGNATURE_CREDENTIAL, SignatureCredentialError, artifactDigest, credentialDigest, verifySignatureCredential,
  type DtgCredentialVc, type SignatureIntent,
} from '@coactos/vta-core';
import { CONTEXT_ID } from '@coactos/client-core/protocol';
import type { Db, DbClient } from '../db/pg.js';
import type { TrustDb } from '../trust/trust-db.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import * as membershipsRepo from '@p2p-trust-stack/core/db/repositories/memberships-repo.js';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
import * as statusListsRepo from '@p2p-trust-stack/core/db/repositories/status-lists-repo.js';
import * as credentialSignaturesRepo from '@p2p-trust-stack/core/db/repositories/credential-signatures-repo.js';
import { isRevoked } from '../trust/membership-credentials.js';
import { IdentityError, storedLog } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';

export interface CeremonySigner {
  identityUuid: string;
  intent: SignatureIntent;
  /** DID of the community (VTC or org VTN) whose membership credential the signer signs under. */
  communityDid: string;
}

export interface SigningRequest {
  ceremonyId: string;
  artifactId: string;
  artifactType: string;
  artifact: unknown;
  signedDigest: string;
  intent: SignatureIntent;
  community: string;
  credentialStatus: { statusPurpose: 'revocation'; statusList: string; statusListIndex: number };
  taskContext: string;
}

export interface CeremonyView {
  id: string;
  artifactType: string;
  artifactId: string;
  artifact: unknown;
  artifactDigest: string;
  status: 'open' | 'complete' | 'cancelled';
  ordered: boolean;
  createdAt: Date;
  signers: Array<{
    position: number; did: string; displayName: string; intent: SignatureIntent; community: string;
    signedAt: Date | null; revokedAt: Date | null; revokeReason: string | null; vc: DtgCredentialVc | null;
  }>;
  /** Whose signature is needed next (ordered ceremonies), if any. */
  waitingFor: { did: string; displayName: string; intent: SignatureIntent } | null;
}

/** The community a person signs under: the group's VTC if it is formal and they are in it, else the org VTN. */
export async function signingCommunity(db: Db, identityUuid: string, circleId: string | null): Promise<string> {
  if (circleId) {
    const r = await db.query(
      `SELECT c.vtc_did FROM app.circles c JOIN app.circle_members cm ON cm.circle_id = c.id
        WHERE c.id = $1 AND cm.identity_uuid = $2 AND c.formality = 'formal'`, [circleId, identityUuid],
    );
    if (r.rows[0]?.vtc_did) return r.rows[0].vtc_did;
  }
  return (await db.query('SELECT vtn_did FROM app.instance WHERE id = 1')).rows[0].vtn_did;
}

type SignedHandler = (c: { id: string; subjectId: string; complete: boolean }, signer: { identityUuid: string; intent: SignatureIntent }) => Promise<void>;

type Q = { query: Db['query'] } | DbClient;

export class SignatureService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #handlers = new Map<string, SignedHandler>();

  constructor(deps: { db: Db; trust: TrustDb }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
  }

  onSigned(artifactType: string, handler: SignedHandler) {
    this.#handlers.set(artifactType, handler);
  }

  /** Start a ceremony (inside the caller's transaction). */
  async create(q: Q, input: {
    artifactType: string; artifactId: string; artifact: unknown; subjectId: string; createdBy: string;
    signers: CeremonySigner[]; ordered?: boolean;
  }): Promise<string> {
    const id = randomBytes(9).toString('base64url');
    await q.query(
      `INSERT INTO app.signature_ceremonies (id, artifact_type, artifact_id, artifact, artifact_digest, subject_id, ordered, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, input.artifactType, input.artifactId, JSON.stringify(input.artifact), artifactDigest(input.artifact), input.subjectId, input.ordered ?? true, input.createdBy],
    );
    for (const [i, s] of input.signers.entries()) {
      await q.query('INSERT INTO app.ceremony_signers (ceremony_id, position, identity_uuid, intent, community_did) VALUES ($1, $2, $3, $4, $5)',
        [id, i, s.identityUuid, s.intent, s.communityDid]);
    }
    return id;
  }

  /** Ceremonies waiting for this member's signature now. */
  async pendingFor(m: AuthedMember) {
    const r = await this.#db.query(
      `SELECT c.id, c.artifact_type, c.artifact, c.created_at, s.intent
         FROM app.ceremony_signers s JOIN app.signature_ceremonies c ON c.id = s.ceremony_id
        WHERE s.identity_uuid = $1 AND s.signed_at IS NULL AND c.status = 'open'
          AND (NOT c.ordered OR NOT EXISTS (
                SELECT 1 FROM app.ceremony_signers e WHERE e.ceremony_id = c.id AND e.position < s.position AND e.signed_at IS NULL))
        ORDER BY c.created_at`, [m.identityUuid],
    );
    return {
      requests: r.rows.map((x) => ({ ceremonyId: x.id, artifactType: x.artifact_type, intent: x.intent as SignatureIntent, artifact: x.artifact, createdAt: x.created_at })),
    };
  }

  /** A ceremony, for someone involved in it: a signer, whoever started it, or an org admin. */
  async viewFor(m: AuthedMember, id: string): Promise<CeremonyView> {
    const c = await this.#ceremony(id);
    const involved = m.isOrgAdmin || c.created_by === m.identityUuid || Boolean((await this.#db.query(
      'SELECT 1 FROM app.ceremony_signers WHERE ceremony_id = $1 AND identity_uuid = $2', [id, m.identityUuid],
    )).rowCount);
    if (!involved) throw new IdentityError('No such signing request.', 404);
    return this.view(id);
  }

  async view(id: string): Promise<CeremonyView> {
    const c = await this.#ceremony(id);
    const rows = (await this.#db.query(
      `SELECT s.*, m.did, m.display_name FROM app.ceremony_signers s JOIN app.members m USING (identity_uuid)
        WHERE s.ceremony_id = $1 ORDER BY s.position`, [id],
    )).rows;
    const signers = rows.map((s) => ({
      position: s.position, did: s.did, displayName: s.display_name, intent: s.intent, community: s.community_did,
      signedAt: s.signed_at, revokedAt: s.revoked_at, revokeReason: s.revoke_reason, vc: s.vc,
    }));
    const next = c.status === 'open' ? signers.find((s) => !s.signedAt) : undefined;
    return {
      id: c.id, artifactType: c.artifact_type, artifactId: c.artifact_id, artifact: c.artifact, artifactDigest: c.artifact_digest,
      status: c.status, ordered: c.ordered, createdAt: c.created_at, signers,
      waitingFor: next ? { did: next.did, displayName: next.displayName, intent: next.intent } : null,
    };
  }

  /** What this member is to sign now, with a revocation slot reserved for it. */
  async request(m: AuthedMember, id: string): Promise<SigningRequest> {
    const c = await this.#ceremony(id);
    const s = await this.#myTurn(m, c);
    if (s.status_list_uuid === null) {
      const slot = await this.#trust.ds.transaction(async (tx) => {
        const community = await identitiesRepo.findByRealDid(tx, s.community_did);
        if (!community) throw new Error(`community ${s.community_did} not in trust DB`);
        const list = await statusListsRepo.findForCommunity(tx, community.uuid, 'revocation');
        if (!list) throw new Error(`community ${s.community_did} has no revocation status list`);
        return { uuid: list.uuid, index: await statusListsRepo.allocateNextIndex(tx, list.uuid) };
      });
      await this.#db.query('UPDATE app.ceremony_signers SET status_list_uuid = $3, status_list_index = $4 WHERE ceremony_id = $1 AND position = $2',
        [id, s.position, slot.uuid, slot.index]);
      s.status_list_uuid = slot.uuid;
      s.status_list_index = slot.index;
    }
    return {
      ceremonyId: id,
      artifactId: c.artifact_id,
      artifactType: c.artifact_type,
      artifact: c.artifact,
      signedDigest: c.artifact_digest,
      intent: s.intent,
      community: s.community_did,
      credentialStatus: { statusPurpose: 'revocation', statusList: s.status_list_uuid!, statusListIndex: s.status_list_index! },
      taskContext: id,
    };
  }

  /** Accept a signature made on the member's phone for their current turn. */
  async sign(m: AuthedMember, id: string, vc: unknown): Promise<CeremonyView> {
    const c = await this.#ceremony(id);
    const s = await this.#myTurn(m, c);
    if (s.status_list_uuid === null) throw new IdentityError('Ask for the signing request first.', 409);

    let verified;
    try {
      verified = verifySignatureCredential(vc, {
        log: await storedLog(this.#trust.ds, m.did),
        contextId: CONTEXT_ID,
        expect: { artifactId: c.artifact_id, signedDigest: c.artifact_digest, artifactType: c.artifact_type, intent: s.intent },
      });
    } catch (err) {
      if (err instanceof SignatureCredentialError) throw new IdentityError(`Signature refused: ${err.message}`);
      throw err;
    }
    if (verified.signerDid !== m.did) throw new IdentityError('Signature refused: it was made by someone else.', 403);
    if (verified.community !== s.community_did) throw new IdentityError('Signature refused: made under the wrong community.');
    const st = verified.credentialStatus;
    if (!st || st.statusList !== s.status_list_uuid || st.statusListIndex !== s.status_list_index) {
      throw new IdentityError('Signature refused: it does not carry the status entry it was given.');
    }

    const credentialUuid = await this.#trust.ds.transaction(async (tx) => {
      // The membership it was made under must be the signer's own, unrevoked VMC from that community.
      const signer = await identitiesRepo.findByRealDid(tx, m.did);
      const community = await identitiesRepo.findByRealDid(tx, s.community_did);
      const membership = signer && community ? await membershipsRepo.findByPair(tx, signer.uuid, community.uuid) : null;
      const vmc = membership?.membershipCredentialUuid ? await credentialsRepo.findByUuid(tx, membership.membershipCredentialUuid) : null;
      if (!signer || !vmc?.w3cVcJson || membership?.status !== 'active' || await isRevoked(tx, vmc.uuid)) {
        throw new IdentityError('Signature refused: you are not a current member of that community.', 403);
      }
      if (credentialDigest(JSON.parse(vmc.w3cVcJson)) !== verified.membershipDigest) {
        throw new IdentityError('Signature refused: it names a membership credential that is not your current one.');
      }
      const list = await statusListsRepo.findForCommunity(tx, community!.uuid, 'revocation');
      // Store the VSC (SignatureCredential) via the stack's repos (schema 24, UUID-first).
      const digest = credentialDigest(vc as DtgCredentialVc);
      const existing = await credentialsRepo.findByDigest(tx, digest);
      if (existing) return existing.uuid;
      const credUuid = await credentialsRepo.create(tx, {
        vcType: 'custom_endorsement',
        issuerIdentityUuid: signer.uuid,
        subjectIdentityUuid: signer.uuid,
        w3cVcJson: JSON.stringify(vc),
        claim: JSON.stringify({
          kind: SIGNATURE_CREDENTIAL, artifactId: verified.artifactId, artifactType: verified.artifactType, intent: verified.intent,
          signedDigest: verified.signedDigest, community: verified.community, taskContext: verified.taskContext ?? null,
        }),
        validFrom: verified.signedAt,
        credentialDigest: digest,
      });
      if (list && verified.credentialStatus) {
        await credentialsRepo.setStatusListSlot(tx, credUuid, list.uuid, verified.credentialStatus.statusListIndex);
      }
      await credentialSignaturesRepo.create(tx, {
        credentialUuid: credUuid,
        signerIdentityUuid: signer.uuid,
        signature: new TextEncoder().encode((vc as DtgCredentialVc).proof.proofValue),
      });
      return credUuid;
    });

    const client = await this.#db.connect();
    let complete = false;
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE app.ceremony_signers SET credential_uuid = $3, vc = $4, signed_at = to_timestamp($5) WHERE ceremony_id = $1 AND position = $2',
        [id, s.position, credentialUuid, JSON.stringify(vc), verified.signedAt],
      );
      const left = (await client.query('SELECT count(*)::int AS n FROM app.ceremony_signers WHERE ceremony_id = $1 AND signed_at IS NULL', [id])).rows[0].n;
      complete = left === 0;
      if (complete) await client.query("UPDATE app.signature_ceremonies SET status = 'complete', closed_at = now() WHERE id = $1", [id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await this.#handlers.get(c.artifact_type)?.({ id, subjectId: c.subject_id, complete }, { identityUuid: m.identityUuid, intent: s.intent });
    return this.view(id);
  }

  /**
   * Close a ceremony and revoke the signatures made in it (flip their status
   * slots), e.g. an offer declined or withdrawn, or an assignment ended.
   */
  async revoke(id: string, reason: string): Promise<void> {
    const signed = (await this.#db.query(
      'SELECT position, credential_uuid FROM app.ceremony_signers WHERE ceremony_id = $1 AND signed_at IS NOT NULL AND revoked_at IS NULL', [id],
    )).rows as Array<{ position: number; credential_uuid: string }>;
    await this.#trust.ds.transaction(async (tx) => {
      for (const s of signed) {
        const cred = await credentialsRepo.findByUuid(tx, s.credential_uuid);
        if (!cred || cred.status === 'revoked') continue;
        await credentialsRepo.updateStatus(tx, cred.uuid, 'revoked');
        if (cred.statusListUuid !== null && cred.statusListIndex !== null) {
          await statusListsRepo.flip(tx, { statusListUuid: cred.statusListUuid, slotIndex: cred.statusListIndex, value: 1, reason });
        }
      }
    });
    await this.#db.query('UPDATE app.ceremony_signers SET revoked_at = now(), revoke_reason = $2 WHERE ceremony_id = $1 AND signed_at IS NOT NULL AND revoked_at IS NULL', [id, reason]);
    await this.#db.query("UPDATE app.signature_ceremonies SET status = 'cancelled', closed_at = now() WHERE id = $1 AND status = 'open'", [id]);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #ceremony(id: string) {
    const r = await this.#db.query('SELECT * FROM app.signature_ceremonies WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such signing request.', 404);
    return r.rows[0];
  }

  /** The member's unsigned slot, if it is their turn. */
  async #myTurn(m: AuthedMember, c: Record<string, any>) {
    if (c.status !== 'open') throw new IdentityError('This is no longer waiting for signatures.', 409);
    const rows = (await this.#db.query('SELECT * FROM app.ceremony_signers WHERE ceremony_id = $1 ORDER BY position', [c.id])).rows;
    const mine = rows.find((s) => s.identity_uuid === m.identityUuid && !s.signed_at);
    if (!mine) throw new IdentityError('Nothing here is waiting for your signature.', 403);
    if (c.ordered && rows.some((s) => s.position < mine.position && !s.signed_at)) {
      throw new IdentityError('It is not your turn to sign yet.', 409);
    }
    return mine as { position: number; intent: SignatureIntent; community_did: string; status_list_uuid: string | null; status_list_index: number | null };
  }
}
