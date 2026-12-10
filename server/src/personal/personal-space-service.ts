/**
 * A member's Personal Space, mirrored to the server (P3): the current state of each
 * asset, keyed by the member's VTA identity_uuid. The device pushes its assets here so
 * a linked browser can see and use the same personal Space. Only the VTA's private
 * keys stay on the device.
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';

const KINDS = ['file', 'external', 'native'] as const;
const STATUSES = ['active', 'archived', 'deleted'] as const;

export class PersonalSpaceService {
  readonly #db: Db;
  constructor(deps: { db: Db }) { this.#db = deps.db; }

  async list(m: AuthedMember) {
    const rows = (await this.#db.query(
      `SELECT id, kind, name, content_ref, content_digest, mime, binding, status, version, created_at, updated_at
         FROM app.personal_assets WHERE identity_uuid = $1 AND status <> 'deleted' ORDER BY lower(name)`, [m.identityUuid],
    )).rows;
    return { assets: rows.map((a) => this.#shape(a)) };
  }

  /** Replace the member's mirrored assets with the list their device just pushed. */
  async replace(m: AuthedMember, body: { assets?: unknown }) {
    const list = Array.isArray(body.assets)
      ? body.assets as Array<{ id?: unknown; kind?: unknown; name?: unknown; contentRef?: unknown; contentDigest?: unknown; mime?: unknown; binding?: unknown; status?: unknown; version?: unknown }>
      : [];
    await this.#db.query('DELETE FROM app.personal_assets WHERE identity_uuid = $1', [m.identityUuid]);
    for (const a of list) {
      const id = typeof a.id === 'string' && a.id ? a.id : randomUUID();
      const name = typeof a.name === 'string' ? a.name.trim().slice(0, 200) : '';
      if (!name) continue;
      const kind = typeof a.kind === 'string' && (KINDS as readonly string[]).includes(a.kind) ? a.kind : 'external';
      const contentRef = typeof a.contentRef === 'string' ? a.contentRef.slice(0, 4000) : '';
      const digest = typeof a.contentDigest === 'string' && a.contentDigest ? a.contentDigest.slice(0, 200) : null;
      const mime = typeof a.mime === 'string' && a.mime ? a.mime.slice(0, 120) : null;
      const binding = a.binding === 'pinned' ? 'pinned' : 'reference';
      const status = typeof a.status === 'string' && (STATUSES as readonly string[]).includes(a.status) ? a.status : 'active';
      const version = typeof a.version === 'number' && Number.isInteger(a.version) ? a.version : 1;
      await this.#db.query(
        `INSERT INTO app.personal_assets (id, identity_uuid, kind, name, content_ref, content_digest, mime, binding, status, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, m.identityUuid, kind, name, contentRef, digest, mime, binding, status, version],
      );
    }
    return this.list(m);
  }

  /** Add a single asset (e.g. a linked browser creating a reference). */
  async addAsset(m: AuthedMember, body: { name?: unknown; kind?: unknown; contentRef?: unknown; contentDigest?: unknown; mime?: unknown }) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new IdentityError('name is required');
    const kind = typeof body.kind === 'string' && (KINDS as readonly string[]).includes(body.kind) ? (body.kind as 'file' | 'external' | 'native') : 'external';
    const contentRef = typeof body.contentRef === 'string' ? body.contentRef.slice(0, 4000) : '';
    const digest = typeof body.contentDigest === 'string' && body.contentDigest ? body.contentDigest.slice(0, 200) : null;
    const mime = typeof body.mime === 'string' && body.mime ? body.mime.slice(0, 120) : null;
    const binding = digest ? 'pinned' : 'reference';
    const id = randomUUID();
    await this.#db.query(
      `INSERT INTO app.personal_assets (id, identity_uuid, kind, name, content_ref, content_digest, mime, binding, status, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', 1)`,
      [id, m.identityUuid, kind, name, contentRef, digest, mime, binding],
    );
    return this.list(m);
  }

  #shape(a: Record<string, unknown>) {
    return {
      id: a.id, kind: a.kind, name: a.name, contentRef: a.content_ref, contentDigest: a.content_digest, mime: a.mime,
      binding: a.binding, status: a.status, version: a.version, createdAt: a.created_at, updatedAt: a.updated_at,
    };
  }
}
