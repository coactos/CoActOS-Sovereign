/**
 * Linked browsers: sign in on the web by scanning with your phone.
 *
 *   browser → POST /link/sessions {publicKey}   → QR: coactos://link?instance=…&token=<session>
 *   phone   → GET  /link/sessions/:id           → shows label + key fingerprint
 *   phone   → POST /link/sessions/:id/approve   → signature by the member's CoActOS context key
 *   browser → GET  /link/sessions/:id (polling) → approved: device id + DID
 *   browser → challenge / login with deviceId   → signs with its own key
 *
 * The browser never receives any of the VTA's keys or the context key. Links
 * last 30 days and can be revoked from any signed-in session of the member.
 */
import { randomBytes } from 'node:crypto';
import { CONTEXT_ID, keyFingerprint, buildCoactosLink, linkFingerprint } from '@coactos/client-core/protocol';
import { delegationRootKeyVersion, extractEd25519PublicKey, primitives, verifyContextDelegation } from '@coactos/vta-core';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { IdentityError, storedLog } from './member-identity.js';
import type { AuthedMember } from './member-service.js';

const SESSION_TTL_S = 5 * 60;
const LINK_DAYS = 30;

export const fingerprintOf = (publicKey: Uint8Array) => keyFingerprint(primitives.sha256, publicKey);

/** Hooks for the chat service: a browser was linked or unlinked. */
export interface DeviceEvents {
  linked(identityUuid: string, deviceId: string): Promise<void>;
  revoked(identityUuid: string, deviceId: string): Promise<void>;
}

export class DeviceService {
  readonly #db: Db;
  readonly #publicUrl: string;
  readonly #trust: TrustDb;
  events: DeviceEvents = { linked: async () => {}, revoked: async () => {} };

  constructor(deps: { db: Db; publicUrl: string; trust: TrustDb }) {
    this.#db = deps.db;
    this.#publicUrl = deps.publicUrl;
    this.#trust = deps.trust;
  }

  async createSession(publicKeyB64: unknown, label: unknown, chatKeyB64?: unknown) {
    const key = typeof publicKeyB64 === 'string' ? Buffer.from(publicKeyB64, 'base64') : Buffer.alloc(0);
    if (key.length !== 32) throw new IdentityError('publicKey must be a base64 Ed25519 public key');
    const chatKey = typeof chatKeyB64 === 'string' && chatKeyB64 ? Buffer.from(chatKeyB64, 'base64') : null;
    if (chatKey && chatKey.length !== 32) throw new IdentityError('chatAgreementKey must be a base64 X25519 public key');
    const name = typeof label === 'string' ? label.trim().slice(0, 80) : '';
    if (!name) throw new IdentityError('label is required (e.g. "Chrome on MacBook")');
    const id = randomBytes(18).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_S * 1000);
    await this.#db.query('DELETE FROM app.link_sessions WHERE expires_at < now() AND approved_at IS NULL');
    await this.#db.query('INSERT INTO app.link_sessions (id, public_key, label, expires_at, chat_agreement_key) VALUES ($1, $2, $3, $4, $5)',
      [id, key, name, expiresAt, chatKey]);
    return {
      sessionId: id,
      linkUrl: buildCoactosLink({ kind: 'link', instance: this.#publicUrl, token: id }),
      fingerprint: linkFingerprint(primitives.sha256, key, chatKey),
      expiresAt,
    };
  }

  /** Public status of a link session (the session id itself is the capability). */
  async sessionStatus(id: string) {
    const r = await this.#db.query(
      `SELECT s.public_key, s.chat_agreement_key, s.label, s.expires_at, s.approved_at, s.device_id, m.did, i.org_name
         FROM app.link_sessions s
         LEFT JOIN app.linked_devices d ON d.id = s.device_id
         LEFT JOIN app.members m ON m.identity_uuid = d.identity_uuid
         CROSS JOIN app.instance i
        WHERE s.id = $1`, [id],
    );
    if (!r.rowCount) throw new IdentityError('Unknown link request.', 404);
    const s = r.rows[0];
    const status = s.approved_at ? 'approved' : s.expires_at.getTime() < Date.now() ? 'expired' : 'pending';
    return {
      status,
      label: s.label as string,
      /** The browser's keys, so the phone computes the code and the signed nonce itself. */
      publicKey: Buffer.from(s.public_key).toString('base64'),
      chatAgreementKey: s.chat_agreement_key ? Buffer.from(s.chat_agreement_key).toString('base64') : null,
      fingerprint: linkFingerprint(primitives.sha256, new Uint8Array(s.public_key), s.chat_agreement_key ? new Uint8Array(s.chat_agreement_key) : null),
      orgName: s.org_name as string,
      expiresAt: s.expires_at as Date,
      ...(status === 'approved' ? { deviceId: s.device_id as string, did: s.did as string } : {}),
    };
  }

  /**
   * The phone approves a pending link by **delegating the browser's own keys** to the
   * VTA: a stack `DelegationCredential`, signed by the VTA's root key (P7). We verify
   * it against the member's rotation log and require it to name exactly the keys this
   * browser asked to be linked with — so the browser no longer gets in on a server-side
   * "approved" flag.
   */
  async approve(member: AuthedMember, sessionId: string, body: Record<string, unknown>) {
    if (member.deviceId) throw new IdentityError('Approve linked browsers from your phone.', 403);
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      const s = (await client.query(
        'SELECT public_key, chat_agreement_key, label, expires_at, approved_at FROM app.link_sessions WHERE id = $1 FOR UPDATE', [sessionId],
      )).rows[0];
      if (!s) throw new IdentityError('Unknown link request.', 404);
      if (s.approved_at) throw new IdentityError('This browser is already linked.', 409);
      if (s.expires_at.getTime() < Date.now()) throw new IdentityError('This link request expired. Reload the page on your computer.', 410);

      const requestedKey = new Uint8Array(s.public_key);
      const requestedChat = s.chat_agreement_key ? new Uint8Array(s.chat_agreement_key) : null;
      const delegated = await this.#verifyDeviceDelegation(member, body.delegation, requestedKey, requestedChat);

      const pub = Buffer.from(delegated.signingPublicKey);
      const chat = Buffer.from(delegated.agreementPublicKey);
      const expiresAt = new Date(Date.now() + LINK_DAYS * 86_400_000);
      // The same browser (same signing key) reuses its device, so one computer is one row.
      const existing = (await client.query(
        'SELECT id FROM app.linked_devices WHERE public_key = $1 AND revoked_at IS NULL', [pub],
      )).rows[0];
      let deviceId: string;
      if (existing) {
        deviceId = existing.id as string;
        await client.query(
          'UPDATE app.linked_devices SET label = $2, delegation = $3, chat_agreement_key = $4, expires_at = $5 WHERE id = $1',
          [deviceId, s.label, JSON.stringify(body.delegation), chat, expiresAt],
        );
      } else {
        deviceId = randomBytes(12).toString('base64url');
        await client.query(
          `INSERT INTO app.linked_devices (id, identity_uuid, public_key, label, delegation, expires_at, chat_agreement_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [deviceId, member.identityUuid, pub, s.label, JSON.stringify(body.delegation), expiresAt, chat],
        );
      }
      await client.query('UPDATE app.link_sessions SET approved_at = now(), device_id = $2 WHERE id = $1', [sessionId, deviceId]);
      await client.query('COMMIT');
      await this.events.linked(member.identityUuid, deviceId);
      return { deviceId, label: s.label as string, expiresAt };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Verify the phone's delegation for a browser link: a `DelegationCredential` issued
   * by the member's VTA (root key) that names exactly the keys this browser asked to
   * be linked with. Returns the delegated keys — which are what the instance stores,
   * so the browser's credentials come from the credential, not from its own request.
   */
  async #verifyDeviceDelegation(
    member: AuthedMember, vc: unknown, expectedKey: Uint8Array, expectedChat: Uint8Array | null,
  ): Promise<{ signingPublicKey: Uint8Array; agreementPublicKey: Uint8Array }> {
    if (!vc || typeof vc !== 'object') throw new IdentityError('A delegation is required to approve a browser.', 400);
    let version: number;
    try { version = delegationRootKeyVersion(vc); } catch (err) { throw new IdentityError((err as Error).message, 400); }
    const log = await storedLog(this.#trust.ds, member.did);
    const logEntry = log.find((e) => e.version === version);
    if (!logEntry) throw new IdentityError(`Your rotation log has no key version ${version}.`, 400);
    let delegated: { signingPublicKey: Uint8Array; agreementPublicKey: Uint8Array };
    try {
      delegated = verifyContextDelegation(vc, {
        vtaDid: member.did,
        rootPublicKey: extractEd25519PublicKey(logEntry.didDocument),
        contextId: CONTEXT_ID,
        requirePurposes: ['keyAgreement'],
      });
    } catch (err) {
      throw new IdentityError(`The delegation does not verify: ${(err as Error).message}`, 400);
    }
    const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
    if (!same(delegated.signingPublicKey, expectedKey)) {
      throw new IdentityError('That delegation is for a different sign-in key than this browser asked for.', 400);
    }
    if (expectedChat && !same(delegated.agreementPublicKey, expectedChat)) {
      throw new IdentityError('That delegation is for a different chat key than this browser asked for.', 400);
    }
    return delegated;
  }

  async list(member: AuthedMember) {
    const r = await this.#db.query(
      `SELECT id, label, public_key, chat_agreement_key, created_at, expires_at, last_used_at, revoked_at
         FROM app.linked_devices WHERE identity_uuid = $1 ORDER BY created_at DESC`, [member.identityUuid],
    );
    return {
      devices: r.rows.map((d) => ({
        id: d.id as string,
        label: d.label as string,
        // The same code that was compared when linking (it covers the chat key too).
        fingerprint: linkFingerprint(primitives.sha256, new Uint8Array(d.public_key), d.chat_agreement_key ? new Uint8Array(d.chat_agreement_key) : null),
        createdAt: d.created_at as Date,
        expiresAt: d.expires_at as Date,
        lastUsedAt: d.last_used_at as Date | null,
        active: !d.revoked_at && d.expires_at.getTime() > Date.now(),
        current: d.id === member.deviceId,
      })),
    };
  }

  async revoke(member: AuthedMember, deviceId: string) {
    const r = await this.#db.query(
      'UPDATE app.linked_devices SET revoked_at = now() WHERE id = $1 AND identity_uuid = $2 AND revoked_at IS NULL',
      [deviceId, member.identityUuid],
    );
    if (!r.rowCount) throw new IdentityError('No such linked browser.', 404);
    await this.events.revoked(member.identityUuid, deviceId);
    return { revoked: true };
  }

  /** For sign-in: the device's key if it is a live link of this member. */
  async activeDeviceKey(deviceId: unknown, identityUuid: string): Promise<Uint8Array> {
    if (typeof deviceId !== 'string') throw new IdentityError('deviceId is required');
    const d = (await this.#db.query(
      `SELECT public_key FROM app.linked_devices
        WHERE id = $1 AND identity_uuid = $2 AND revoked_at IS NULL AND expires_at > now()`, [deviceId, identityUuid],
    )).rows[0];
    if (!d) throw new IdentityError('This browser is no longer linked. Link it again with your phone.', 401);
    await this.#db.query('UPDATE app.linked_devices SET last_used_at = now() WHERE id = $1', [deviceId]);
    return new Uint8Array(d.public_key);
  }

  async isActive(deviceId: string): Promise<boolean> {
    const r = await this.#db.query(
      'SELECT 1 FROM app.linked_devices WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()', [deviceId],
    );
    return r.rowCount === 1;
  }
}
