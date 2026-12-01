/**
 * A Space's assets (D-34): the same asset model PersonalSpace holds on the device
 * (D-20/D-21) — kind + binding (`reference` | `pinned`) + a version chain — scoped to a
 * Space (circle_id). A document is simply an asset: created in-app (pinned to a digest)
 * or linked from another app (a live reference). Gated by the `assets` module.
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';

const KINDS = ['file', 'external', 'native'] as const;
const BINDINGS = ['reference', 'pinned'] as const;

export class AssetService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  constructor(deps: { db: Db; governance: GovernanceService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
  }

  async #assertCircle(circleId: string): Promise<void> {
    const row = (await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1', [circleId])).rows[0];
    if (!row) throw new IdentityError('No such group.', 404);
  }

  async list(m: AuthedMember, circleId: string) {
    await this.#assertCircle(circleId);
    const assets = (await this.#db.query(
      `SELECT id, circle_id, kind, name, content_ref, content_digest, mime, binding, attestation_uuid, status, version, created_by, created_at, updated_at
         FROM app.space_assets WHERE circle_id = $1 AND status <> 'deleted' ORDER BY lower(name)`, [circleId],
    )).rows;
    return { assets: assets.map((a) => this.#shape(a)) };
  }

  /** Add an asset (admin): a live reference, or pinned when a digest is given. */
  async create(m: AuthedMember, circleId: string, body: { name?: unknown; kind?: unknown; contentRef?: unknown; contentDigest?: unknown; mime?: unknown }) {
    await this.#assertCircle(circleId);
    await this.#gov.require(m, 'group.edit', circleId);
    const name = text(body.name, 'name', 1, 200);
    const kind = body.kind === undefined ? 'external' : String(body.kind);
    if (!(KINDS as readonly string[]).includes(kind)) throw new IdentityError('kind must be file, external or native', 400);
    const contentRef = text(body.contentRef, 'contentRef', 1, 4000);
    const contentDigest = body.contentDigest === undefined || body.contentDigest === null || body.contentDigest === '' ? null : text(body.contentDigest, 'contentDigest', 1, 200);
    const mime = body.mime === undefined || body.mime === null || body.mime === '' ? null : text(body.mime, 'mime', 1, 120);
    const binding = contentDigest ? 'pinned' : 'reference';
    const id = randomUUID();
    await this.#db.query(
      `INSERT INTO app.space_assets (id, circle_id, kind, name, content_ref, content_digest, mime, binding, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, circleId, kind, name, contentRef, contentDigest, mime, binding, m.identityUuid],
    );
    await this.#db.query(
      `INSERT INTO app.space_asset_versions (id, asset_id, version, content_ref, content_digest, binding, note, created_by)
       VALUES ($1, $2, 1, $3, $4, $5, '', $6)`,
      [randomUUID(), id, contentRef, contentDigest, binding, m.identityUuid],
    );
    return this.list(m, circleId);
  }

  /** Record a new version: a change supersedes the current content/ref (D-21). */
  async addVersion(m: AuthedMember, circleId: string, assetId: string, body: { contentRef?: unknown; contentDigest?: unknown; note?: unknown }) {
    await this.#assertCircle(circleId);
    await this.#gov.require(m, 'group.edit', circleId);
    const a = (await this.#db.query(
      `SELECT id, content_ref, content_digest, binding, version FROM app.space_assets WHERE id = $1 AND circle_id = $2 AND status <> 'deleted'`, [assetId, circleId],
    )).rows[0] as { id: string; content_ref: string; content_digest: string | null; binding: string; version: number } | undefined;
    if (!a) throw new IdentityError('No such asset in this Space.', 404);
    const ref = body.contentRef === undefined || body.contentRef === null || body.contentRef === '' ? null : text(body.contentRef, 'contentRef', 1, 4000);
    const digest = body.contentDigest === undefined || body.contentDigest === null || body.contentDigest === '' ? null : text(body.contentDigest, 'contentDigest', 1, 200);
    if (!ref && !digest) throw new IdentityError('Give a new location, a digest, or both.', 400);
    const binding = digest ? 'pinned' : 'reference';
    const contentRef = ref ?? a.content_ref;
    const contentDigest = digest ?? a.content_digest;
    const note = body.note === undefined || body.note === null ? '' : text(body.note, 'note', 0, 1000);
    const next = a.version + 1;
    await this.#db.query(
      `UPDATE app.space_assets SET content_ref = $1, content_digest = $2, binding = $3, version = $4, updated_by = $5, updated_at = now() WHERE id = $6`,
      [contentRef, contentDigest, binding, next, m.identityUuid, assetId],
    );
    await this.#db.query(
      `INSERT INTO app.space_asset_versions (id, asset_id, version, content_ref, content_digest, binding, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [randomUUID(), assetId, next, contentRef, contentDigest, binding, note, m.identityUuid],
    );
    return this.list(m, circleId);
  }

  #shape(a: Record<string, unknown>) {
    return {
      id: a.id, circleId: a.circle_id, kind: a.kind, name: a.name, contentRef: a.content_ref,
      contentDigest: a.content_digest, mime: a.mime, binding: a.binding, status: a.status, version: a.version,
      attested: Boolean(a.attestation_uuid), createdAt: a.created_at, updatedAt: a.updated_at,
    };
  }
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
