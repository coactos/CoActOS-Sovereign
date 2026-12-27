/**
 * First-launch setup: turn a fresh instance into an organization.
 *
 *   1. Operator opens https://<domain>/setup and enters the one-time setup code
 *      (printed in the app container's log) plus the organization's name.
 *   2. The page shows a QR code. The founding admin scans it with the CoActOS
 *      app, which fetches a challenge and signs it with their VTA.
 *   3. The instance verifies the VTA from its did:scid:vh rotation log and the
 *      signature, registers it (custody='remote': public keys + log only), and
 *      creates the org VTN with that person as founding admin.
 *
 * Only a person holding the setup code can open an enrollment session, so
 * nobody can claim a freshly deployed instance by reaching it first.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { signedStatement } from '@coactos/client-core/protocol';
import { didToUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';
import { createCommunity } from '../trust/create-community.js';
import { admitWithCredential } from '../trust/membership-credentials.js';
import type { MembershipRegistry } from '../trust/membership-registry.js';
import { destroySetupCode, readOptionalSecret, readSecret } from '../secrets.js';
import { IdentityError, registerIdentity, registerVta, verifyContextSignature, verifyPresentation, verifyVta } from '../identity/member-identity.js';
import { cleanName, upsertContext } from '../identity/member-service.js';

export class SetupError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface InstanceInfo {
  orgName: string;
  domain: string;
  vtnIdentityUuid: string;
  vtnDid: string;
  configuredAt: Date;
}

const SESSION_TTL_MINUTES = 15;
const MAX_FAILED_CODE_ATTEMPTS = 10;
const FAILED_ATTEMPT_WINDOW_MS = 15 * 60_000;

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');


export interface SetupDeps {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  domain: string;
  publicUrl: string;
  /** Notified once the founding admin claims the instance (post-commit). */
  onClaimed?: (info: { domain: string; vtnDid: string }) => void | Promise<void>;
  registry: MembershipRegistry;
}

export class SetupService {
  readonly deps: SetupDeps;
  #failedAttempts: number[] = [];

  constructor(deps: SetupDeps) {
    this.deps = deps;
  }

  async instance(): Promise<InstanceInfo | null> {
    const r = await this.deps.db.query(
      'SELECT org_name, domain, vtn_identity_uuid, vtn_did, configured_at FROM app.instance WHERE id = 1',
    );
    if (r.rowCount === 0) return null;
    const row = r.rows[0];
    return {
      orgName: row.org_name,
      domain: row.domain,
      vtnIdentityUuid: row.vtn_identity_uuid,
      vtnDid: row.vtn_did,
      configuredAt: row.configured_at,
    };
  }

  /** Current setup code, or null once the instance is configured. */
  setupCode(): string | null {
    return readOptionalSecret(this.deps.secretsDir, 'setup_code');
  }

  /** Step 1: check the setup code and open a short-lived enrollment session. */
  async start(setupCode: unknown, orgName: unknown): Promise<{ token: string; enrollUrl: string; expiresAt: Date }> {
    if (await this.instance()) throw new SetupError('This instance is already set up.', 409);

    const now = Date.now();
    this.#failedAttempts = this.#failedAttempts.filter((t) => now - t < FAILED_ATTEMPT_WINDOW_MS);
    if (this.#failedAttempts.length >= MAX_FAILED_CODE_ATTEMPTS) {
      throw new SetupError('Too many incorrect setup codes. Wait 15 minutes and try again.', 429);
    }

    const expected = this.setupCode();
    const given = typeof setupCode === 'string' ? setupCode.trim().toUpperCase() : '';
    const ok = expected !== null && given.length === expected.length &&
      timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) {
      this.#failedAttempts.push(now);
      throw new SetupError('That setup code is not correct.', 403);
    }

    const name = typeof orgName === 'string' ? orgName.trim() : '';
    if (name.length < 2 || name.length > 120) {
      throw new SetupError('Organization name must be 2–120 characters.', 400);
    }

    const token = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now + SESSION_TTL_MINUTES * 60_000);
    await this.deps.db.query(
      'INSERT INTO app.setup_sessions (token_hash, nonce, org_name, expires_at) VALUES ($1, $2, $3, $4)',
      [sha256hex(token), nonce, name, expiresAt],
    );
    const enrollUrl =
      `coactos://setup?instance=${encodeURIComponent(this.deps.publicUrl)}&token=${encodeURIComponent(token)}`;
    return { token, enrollUrl, expiresAt };
  }

  async #openSession(token: unknown) {
    if (typeof token !== 'string' || token.length < 20) throw new SetupError('Invalid setup token.', 400);
    const r = await this.deps.db.query(
      'SELECT nonce, org_name, expires_at, completed_at, admin_did FROM app.setup_sessions WHERE token_hash = $1',
      [sha256hex(token)],
    );
    if (r.rowCount === 0) throw new SetupError('Unknown setup token.', 404);
    return r.rows[0] as { nonce: string; org_name: string; expires_at: Date; completed_at: Date | null; admin_did: string | null };
  }

  /** Step 2 (device): what to sign. */
  async challenge(token: unknown) {
    const s = await this.#openSession(token);
    if (s.completed_at) throw new SetupError('This setup session is already complete.', 409);
    if (s.expires_at.getTime() < Date.now()) throw new SetupError('This setup session has expired. Start again.', 410);
    return {
      domain: this.deps.domain,
      orgName: s.org_name,
      nonce: s.nonce,
      statementFormat: 'coactos-setup/v1\\n<domain>\\n<nonce>\\n<did>',
      expiresAt: s.expires_at,
    };
  }

  /**
   * Step 3 (device): verify the founding admin's VTA and CoActOS delegation,
   * check their context-key signature, and create the organization.
   */
  async enroll(body: { token?: unknown; did?: unknown; name?: unknown; rotationLog?: unknown; delegation?: unknown; signature?: unknown; signingKey?: unknown }) {
    const vtaKey = body.signingKey === 'vta';
    let displayName: string;
    let verified: ReturnType<typeof verifyPresentation> | null = null;
    let vta: ReturnType<typeof verifyVta> | null = null;
    try {
      displayName = cleanName(body.name);
      verified = vtaKey ? null : verifyPresentation(body);
      vta = vtaKey ? verifyVta(body.did, body.rotationLog) : verified!.vta;
    } catch (err) {
      if (err instanceof IdentityError) throw new SetupError(err.message, err.status);
      throw err;
    }
    const vtaDoc = vta!;

    const client = await this.deps.db.connect();
    try {
      await client.query('BEGIN');
      const s = (await client.query(
        'SELECT nonce, org_name, expires_at, completed_at FROM app.setup_sessions WHERE token_hash = $1 FOR UPDATE',
        [sha256hex(String(body.token ?? ''))],
      )).rows[0] as { nonce: string; org_name: string; expires_at: Date; completed_at: Date | null } | undefined;
      if (!s) throw new SetupError('Unknown setup token.', 404);
      if (s.completed_at) throw new SetupError('This setup session is already complete.', 409);
      if (s.expires_at.getTime() < Date.now()) throw new SetupError('This setup session has expired. Start again.', 410);
      if ((await client.query('SELECT 1 FROM app.instance WHERE id = 1')).rowCount) {
        throw new SetupError('This instance is already set up.', 409);
      }

      const signingPublicKey = vtaKey ? vtaDoc.signingPublicKey : verified!.delegation.signingPublicKey;
      try {
        verifyContextSignature(signingPublicKey, signedStatement('setup', this.deps.domain, s.nonce, vtaDoc.did), body.signature);
      } catch (err) {
        if (err instanceof IdentityError) throw new SetupError(err.message, 400);
        throw err;
      }

      const identityUuid = didToUuid(vtaDoc.did);
      const keyPassphrase = readSecret(this.deps.secretsDir, 'community_key_secret');

      // The stack's services (createRemoteVta, createCommunity) manage their own
      // transactions, so this flow is intentionally NOT wrapped in an outer one.
      const ds = this.deps.trust.ds;
      const identity = vtaKey
        ? await registerVta(ds, vtaDoc, displayName, `${this.deps.publicUrl}/m/${identityUuid}`)
        : await registerIdentity(ds, verified!, displayName, `${this.deps.publicUrl}/m/${identityUuid}`);
      const community = await createCommunity(ds, {
        name: s.org_name,
        kind: 'vtn',
        adminIdentityUuids: [identity.uuid],
        keyPassphrase,
      });
      await admitWithCredential(ds, { community: community.identity, member: identity, memberDid: vtaDoc.did, role: 'founding_admin', passphrase: keyPassphrase });

      await client.query(
        `INSERT INTO app.instance (org_name, domain, vtn_identity_uuid, vtn_did) VALUES ($1, $2, $3, $4)`,
        [s.org_name, this.deps.domain, community.identity.uuid, community.did],
      );
      await client.query(
        `INSERT INTO app.members (identity_uuid, did, display_name, is_org_admin) VALUES ($1, $2, $3, true)`,
        [identityUuid, vtaDoc.did, displayName],
      );
      if (!vtaKey) await upsertContext(client, identityUuid, verified!);
      await client.query(
        'UPDATE app.setup_sessions SET completed_at = now(), admin_did = $2 WHERE token_hash = $1',
        [sha256hex(String(body.token)), vtaDoc.did],
      );
      await client.query('COMMIT');
      await this.deps.registry.founded(identityUuid, { did: vtaDoc.did, name: displayName }).catch((err) => console.error('[members] could not write down the founding:', (err as Error).message));
      destroySetupCode(this.deps.secretsDir);
      if (this.deps.onClaimed) {
        void Promise.resolve(this.deps.onClaimed({ domain: this.deps.domain, vtnDid: community.did })).catch(() => {});
      }

      return { orgName: s.org_name, vtnDid: community.did, adminDid: vtaDoc.did, instance: this.deps.publicUrl };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** For the setup page to poll while the admin scans the QR. */
  async status(token: unknown) {
    const s = await this.#openSession(token);
    const info = s.completed_at ? await this.instance() : null;
    return {
      completed: Boolean(s.completed_at),
      expired: !s.completed_at && s.expires_at.getTime() < Date.now(),
      orgName: s.org_name,
      vtnDid: info?.vtnDid ?? null,
      adminDid: s.admin_did,
    };
  }
}
