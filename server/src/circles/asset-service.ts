/**
 * A Space's links, called assets in the code (D-34): the same asset model PersonalSpace holds on the device
 * (D-20/D-21) — kind + binding (`reference` | `pinned`) + a version chain — scoped to a
 * Space (circle_id). A document is simply an asset: created in-app (pinned to a digest)
 * or linked from another app (a live reference). Gated by the `assets` module.
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { requireCircleAccess } from './circle-access.js';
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

  async list(m: AuthedMember, circleId: string) {
    await requireCircleAccess(this.#db, m, circleId);
    const [rows, mayShare, mayEdit] = await Promise.all([
      this.#db.query(
        `SELECT a.*, p.display_name AS added_by, p.did AS added_by_did
           FROM app.space_assets a LEFT JOIN app.members p ON p.identity_uuid = a.created_by
          WHERE a.circle_id = $1 AND a.status <> 'deleted' ORDER BY a.created_at DESC, a.id`, [circleId],
      ),
      this.#gov.can(m, 'content.share', circleId), this.#gov.can(m, 'group.edit', circleId),
    ]);
    return { canAdd: mayShare, assets: rows.rows.map((a) => shape(a, m, mayShare, mayEdit)) };
  }

  /**
   * Add a link: a live reference, or pinned when a digest is given. With `shareId` it is a copy of one in the
   * person's Personal Space, and sending it again changes nothing.
   */
  async create(m: AuthedMember, circleId: string, body: { name?: unknown; kind?: unknown; contentRef?: unknown; contentDigest?: unknown; mime?: unknown; shareId?: unknown }) {
    await this.#gov.require(m, 'content.share', circleId);
    const shareId = shareIdOf(body.shareId);
    if (shareId) {
      const there = (await this.#db.query('SELECT id, circle_id, status FROM app.space_assets WHERE created_by = $1 AND share_id = $2', [m.identityUuid, shareId])).rows[0];
      if (there) return this.#added(m, circleId, there);
      await requireModule(this.#db, circleId, 'assets', 'Links are');
    }
    const name = text(body.name, 'name', 1, 200);
    const kind = body.kind === undefined ? 'external' : String(body.kind);
    if (!(KINDS as readonly string[]).includes(kind)) throw new IdentityError('kind must be file, external or native', 400);
    const contentRef = text(body.contentRef, 'contentRef', 1, 4000);
    const contentDigest = optional(body.contentDigest, 'contentDigest', 200);
    const mime = optional(body.mime, 'mime', 120);
    const binding = contentDigest ? 'pinned' : 'reference';
    const id = randomUUID();
    await this.#db.query(
      `INSERT INTO app.space_assets (id, circle_id, kind, name, content_ref, content_digest, mime, binding, created_by, share_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, circleId, kind, name, contentRef, contentDigest, mime, binding, m.identityUuid, shareId],
    );
    await this.#db.query(
      `INSERT INTO app.space_asset_versions (id, asset_id, version, content_ref, content_digest, binding, note, created_by)
       VALUES ($1, $2, 1, $3, $4, $5, '', $6)`,
      [randomUUID(), id, contentRef, contentDigest, binding, m.identityUuid],
    );
    return this.#added(m, circleId, { id, circle_id: circleId, status: 'active' });
  }

  /** What was added, and the list it is now in. */
  async #added(m: AuthedMember, circleId: string, a: Record<string, unknown>) {
    if (a.circle_id !== circleId) throw new IdentityError('This was already shared somewhere else.', 409);
    if (a.status === 'deleted') throw new IdentityError('It was removed there.', 410);
    return { id: a.id as string, ...await this.list(m, circleId) };
  }

  /** Change a link's name, place or digest. A new place or digest is a new version that supersedes the current one (D-21). */
  async update(m: AuthedMember, circleId: string, assetId: string, body: { name?: unknown; contentRef?: unknown; contentDigest?: unknown; note?: unknown; shareId?: unknown }) {
    const a = await this.#find(m, circleId, assetId);
    if (a.share_id) {
      if (a.created_by !== m.identityUuid) throw new IdentityError('This was shared from someone’s own links, so only they can change it.', 403);
      if (a.share_id !== body.shareId) throw new IdentityError('This is a copy of a link of yours. Change that one, in your Personal Space on your phone.', 403);
    }
    if (a.created_by !== m.identityUuid || !(await this.#gov.can(m, 'content.share', circleId))) await this.#gov.require(m, 'group.edit', circleId);

    const name = body.name === undefined ? a.name : text(body.name, 'name', 1, 200);
    const ref = optional(body.contentRef, 'contentRef', 4000);
    const digest = optional(body.contentDigest, 'contentDigest', 200);
    const contentRef = ref ?? a.content_ref;
    const contentDigest = body.contentDigest === null ? null : digest ?? a.content_digest;
    const binding = body.contentDigest === undefined && !ref ? a.binding : digest ? 'pinned' : 'reference';
    const note = optional(body.note, 'note', 1000) ?? '';
    const moved = contentRef !== a.content_ref || contentDigest !== a.content_digest || binding !== a.binding;
    if (!moved && name === a.name) return this.list(m, circleId);
    const next = moved ? a.version + 1 : a.version;
    await this.#db.query(
      `UPDATE app.space_assets SET name = $1, content_ref = $2, content_digest = $3, binding = $4, version = $5, updated_by = $6, updated_at = now() WHERE id = $7`,
      [name, contentRef, contentDigest, binding, next, m.identityUuid, assetId],
    );
    if (moved) {
      await this.#db.query(
        `INSERT INTO app.space_asset_versions (id, asset_id, version, content_ref, content_digest, binding, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [randomUUID(), assetId, next, contentRef, contentDigest, binding, note, m.identityUuid],
      );
    }
    return this.list(m, circleId);
  }

  /** What apps before 1.0.24 call to change one. */
  async addVersion(m: AuthedMember, circleId: string, assetId: string, body: { contentRef?: unknown; contentDigest?: unknown; note?: unknown }) {
    if (!body.contentRef && !body.contentDigest) throw new IdentityError('Give a new location, a digest, or both.', 400);
    return this.update(m, circleId, assetId, { contentRef: body.contentRef, contentDigest: body.contentDigest || undefined, note: body.note });
  }

  /** Whoever added it may take it away, and the group's admins may take away any. What someone shared from their own links stays theirs to take back after they leave the group. */
  async remove(m: AuthedMember, circleId: string, assetId: string): Promise<{ removed: true }> {
    const own = await this.#db.query('SELECT 1 FROM app.space_assets WHERE id = $1 AND circle_id = $2 AND created_by = $3 AND share_id IS NOT NULL', [assetId, circleId, m.identityUuid]);
    if (!own.rows[0] && (await this.#find(m, circleId, assetId)).created_by !== m.identityUuid) await this.#gov.require(m, 'group.edit', circleId);
    await this.#db.query("UPDATE app.space_assets SET status = 'deleted', updated_by = $1, updated_at = now() WHERE id = $2", [m.identityUuid, assetId]);
    return { removed: true };
  }

  async #find(m: AuthedMember, circleId: string, assetId: string) {
    await requireCircleAccess(this.#db, m, circleId);
    const a = (await this.#db.query("SELECT * FROM app.space_assets WHERE id = $1 AND circle_id = $2 AND status <> 'deleted'", [assetId, circleId])).rows[0];
    if (!a) throw new IdentityError('This link is no longer here.', 404);
    return a as { id: string; name: string; content_ref: string; content_digest: string | null; binding: string; version: number; created_by: string; share_id: string | null };
  }
}

function shape(a: Record<string, any>, m: AuthedMember, mayShare: boolean, mayEdit: boolean) {
  const mine = a.created_by === m.identityUuid;
  return {
    id: a.id, circleId: a.circle_id, kind: a.kind, name: a.name, contentRef: a.content_ref,
    contentDigest: a.content_digest, mime: a.mime, binding: a.binding, status: a.status, version: a.version,
    attested: Boolean(a.attestation_uuid), createdAt: a.created_at, updatedAt: a.updated_at,
    addedBy: { did: a.added_by_did ?? null, displayName: a.added_by ?? null },
    shared: Boolean(a.share_id), mine, ...(mine && a.share_id ? { shareId: a.share_id } : {}),
    canChange: !a.share_id && (mayEdit || (mine && mayShare)), canRemove: mine || mayEdit,
  };
}

const optional = (v: unknown, field: string, max: number): string | null => (v === undefined || v === null || v === '' ? null : text(v, field, 1, max));

/** The phone's id for one act of sharing. */
export function shareIdOf(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !/^[0-9a-zA-Z-]{16,64}$/.test(v)) throw new IdentityError('shareId is not valid.', 400);
  return v;
}

/** Nothing is shared into a part of a group that is switched off: nobody would find it. */
export async function requireModule(db: Db, circleId: string, module: 'assets' | 'documents', what: string): Promise<void> {
  const r = await db.query('SELECT enabled FROM app.space_modules WHERE circle_id = $1 AND module = $2', [circleId, module]);
  if (r.rows[0]?.enabled === false) throw new IdentityError(`${what} switched off there. One of its admins can switch them on under Modules.`, 409);
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
