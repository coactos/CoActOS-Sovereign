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
import { keyFingerprint, buildCoactosLink, signedStatement } from '@coactos/client-core/protocol';
import { primitives } from '@coactos/vta-core';
import type { Db } from '../db/pg.js';
import { IdentityError, verifyContextSignature } from './member-identity.js';
import type { AuthedMember } from './member-service.js';

const SESSION_TTL_S = 5 * 60;
const LINK_DAYS = 30;

export const fingerprintOf = (publicKey: Uint8Array) => keyFingerprint(primitives.sha256, publicKey);

/** The exact nonce the phone signs into its `coactos-link/v1` statement. */
export function linkNonce(sessionId: string, publicKey: Uint8Array): string {
  return `${sessionId}:${fingerprintOf(publicKey).replace(/ /g, '')}`;
}

export class DeviceService {
  readonly #db: Db;
  readonly #domain: string;
  readonly #publicUrl: string;

  constructor(deps: { db: Db; domain: string; publicUrl: string }) {
    this.#db = deps.db;
    this.#domain = deps.domain;
    this.#publicUrl = deps.publicUrl;
  }

  async createSession(publicKeyB64: unknown, label: unknown) {
    const key = typeof publicKeyB64 === 'string' ? Buffer.from(publicKeyB64, 'base64') : Buffer.alloc(0);
    if (key.length !== 32) throw new IdentityError('publicKey must be a base64 Ed25519 public key');
    const name = typeof label === 'string' ? label.trim().slice(0, 80) : '';
    if (!name) throw new IdentityError('label is required (e.g. "Chrome on MacBook")');
    const id = randomBytes(18).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_S * 1000);
    await this.#db.query('DELETE FROM app.link_sessions WHERE expires_at < now() AND approved_at IS NULL');
    await this.#db.query('INSERT INTO app.link_sessions (id, public_key, label, expires_at) VALUES ($1, $2, $3, $4)', [id, key, name, expiresAt]);
    return {
      sessionId: id,
      linkUrl: buildCoactosLink({ kind: 'link', instance: this.#publicUrl, token: id }),
      fingerprint: fingerprintOf(key),
      expiresAt,
    };
  }

  /** Public status of a link session (the session id itself is the capability). */
  async sessionStatus(id: string) {
    const r = await this.#db.query(
      `SELECT s.public_key, s.label, s.expires_at, s.approved_at, s.device_id, m.did, i.org_name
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
      fingerprint: fingerprintOf(new Uint8Array(s.public_key)),
      orgName: s.org_name as string,
      expiresAt: s.expires_at as Date,
      ...(status === 'approved' ? { deviceId: s.device_id as string, did: s.did as string } : {}),
    };
  }

  /** The phone approves a pending link with its CoActOS context key. */
  async approve(member: AuthedMember, sessionId: string, signature: unknown) {
    if (member.deviceId) throw new IdentityError('Approve linked browsers from your phone.', 403);
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      const s = (await client.query(
        'SELECT public_key, label, expires_at, approved_at FROM app.link_sessions WHERE id = $1 FOR UPDATE', [sessionId],
      )).rows[0];
      if (!s) throw new IdentityError('Unknown link request.', 404);
      if (s.approved_at) throw new IdentityError('This browser is already linked.', 409);
      if (s.expires_at.getTime() < Date.now()) throw new IdentityError('This link request expired. Reload the page on your computer.', 410);

      const ctx = (await client.query(
        'SELECT signing_public_key FROM app.member_contexts WHERE identity_uuid = $1 AND revoked_at IS NULL', [member.identityUuid],
      )).rows[0];
      if (!ctx) throw new IdentityError('Sign in again on your phone.', 401);
      const publicKey = new Uint8Array(s.public_key);
      const statement = signedStatement('link', this.#domain, linkNonce(sessionId, publicKey), member.did);
      verifyContextSignature(new Uint8Array(ctx.signing_public_key), statement, signature);

      const deviceId = randomBytes(12).toString('base64url');
      const expiresAt = new Date(Date.now() + LINK_DAYS * 86_400_000);
      // An earlier, still-active link of this same browser key is replaced by the new one.
      await client.query('UPDATE app.linked_devices SET revoked_at = now() WHERE public_key = $1 AND revoked_at IS NULL', [Buffer.from(publicKey)]);
      await client.query(
        `INSERT INTO app.linked_devices (id, identity_uuid, public_key, label, approval, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [deviceId, member.identityUuid, Buffer.from(publicKey), s.label, JSON.stringify({ statement, signature }), expiresAt],
      );
      await client.query('UPDATE app.link_sessions SET approved_at = now(), device_id = $2 WHERE id = $1', [sessionId, deviceId]);
      await client.query('COMMIT');
      return { deviceId, label: s.label as string, expiresAt };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async list(member: AuthedMember) {
    const r = await this.#db.query(
      `SELECT id, label, public_key, created_at, expires_at, last_used_at, revoked_at
         FROM app.linked_devices WHERE identity_uuid = $1 ORDER BY created_at DESC`, [member.identityUuid],
    );
    return {
      devices: r.rows.map((d) => ({
        id: d.id as string,
        label: d.label as string,
        fingerprint: fingerprintOf(new Uint8Array(d.public_key)),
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
