/**
 * The CoActOS app data layer for a device (P3a).
 *
 * Opens the device's SQLite app DB, runs the CoActOS app migrations, and exposes
 * the person's **PersonalSpace** and its **asset registry** (assets + revocable
 * sharing permissions). It references the P2P Trust Stack by UUID/DID only and
 * never duplicates stack facts. See docs/plan.md §6–§7.
 */
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import { generateUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';
import { APP_MIGRATIONS, APP_SCHEMA_VERSION } from './migrations.js';

const now = () => Math.floor(Date.now() / 1000);

export type SpaceKind = 'personal' | 'group';
export interface Space {
  uuid: string;
  kind: SpaceKind;
  name: string;
  instance: string | null;
  vtcDid: string | null;
  createdAt: number;
  updatedAt: number;
}

export type AssetKind = 'file' | 'external' | 'native';
export type AssetStatus = 'active' | 'archived' | 'deleted';
/**
 * How an asset's **content** is bound (open item 1 / D-21):
 * `reference` — the content lives at `contentRef` and may change under it (the
 * attestation binds the descriptor); `pinned` — the asset is bound to a digest.
 */
export type AssetBinding = 'reference' | 'pinned';

export interface Asset {
  uuid: string;
  spaceUuid: string;
  kind: AssetKind;
  name: string;
  contentRef: string;
  contentDigest: string | null;
  mime: string | null;
  size: number | null;
  /** The stack Signature Credential (VSC) that attests this asset, if any. */
  attestationUuid: string | null;
  status: AssetStatus;
  binding: AssetBinding;
  /** The asset's current version (1 at creation; each change is a new version). */
  version: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * One version of an asset. The asset's own columns always describe its **current**
 * version; this is the chain, so a superseded version is still auditable and any
 * attestation made against it stays meaningful.
 */
export interface AssetVersion {
  uuid: string;
  assetUuid: string;
  version: number;
  contentRef: string;
  contentDigest: string | null;
  binding: AssetBinding;
  attestationUuid: string | null;
  note: string | null;
  createdAt: number;
}

export type PermissionSubject = 'connection' | 'space';
export interface AssetPermission {
  uuid: string;
  assetUuid: string;
  subjectKind: PermissionSubject;
  subjectRef: string;
  grantedAt: number;
  revokedAt: number | null;
}

export interface NewAsset {
  spaceUuid?: string;
  kind: AssetKind;
  name: string;
  contentRef: string;
  contentDigest?: string | null;
  mime?: string | null;
  size?: number | null;
  /** Defaults to `reference` (D-21). */
  binding?: AssetBinding;
}

/**
 * A **petition** to join a Space. This is *not* an invitation: a person the Space
 * does not know asks to join, and the **Space's own governance** decides — whether
 * it takes petitions at all, and how many members must endorse one (D-16).
 *
 * The rule does **not** live here. The device records the petition and its
 * **endorsements** — a mirror of the Space's app data; enough endorsements makes the
 * petition `endorsed`, and the **Space** is what issues the invitation (a VIC).
 */
export interface JoinRequest {
  uuid: string;
  spaceUuid: string;
  requesterDid: string;
  requesterName: string | null;
  message: string | null;
  status: JoinRequestStatus;
  createdAt: number;
  decidedAt: number | null;
  /** Distinct members who have endorsed so far. */
  endorsements: number;
}

/** A petition's lifecycle on this device. The Space's own decision is separate. */
export type JoinRequestStatus = 'pending' | 'endorsed' | 'declined' | 'withdrawn';

interface SpaceRow { uuid: string; kind: SpaceKind; name: string; instance: string | null; vtc_did: string | null; created_at: number; updated_at: number }
interface AssetRow {
  uuid: string; space_uuid: string; kind: AssetKind; name: string; content_ref: string; content_digest: string | null;
  mime: string | null; size: number | null; attestation_uuid: string | null; status: AssetStatus;
  binding: AssetBinding; version: number; created_at: number; updated_at: number;
}
interface AssetVersionRow {
  uuid: string; asset_uuid: string; version: number; content_ref: string; content_digest: string | null;
  binding: AssetBinding; attestation_uuid: string | null; note: string | null; created_at: number;
}
interface PermissionRow { uuid: string; asset_uuid: string; subject_kind: PermissionSubject; subject_ref: string; granted_at: number; revoked_at: number | null }

const toSpace = (r: SpaceRow): Space => ({
  uuid: r.uuid, kind: r.kind, name: r.name, instance: r.instance, vtcDid: r.vtc_did, createdAt: r.created_at, updatedAt: r.updated_at,
});
const toAsset = (r: AssetRow): Asset => ({
  uuid: r.uuid, spaceUuid: r.space_uuid, kind: r.kind, name: r.name, contentRef: r.content_ref, contentDigest: r.content_digest,
  mime: r.mime, size: r.size, attestationUuid: r.attestation_uuid, status: r.status,
  binding: r.binding ?? 'reference', version: r.version ?? 1, createdAt: r.created_at, updatedAt: r.updated_at,
});
const toAssetVersion = (r: AssetVersionRow): AssetVersion => ({
  uuid: r.uuid, assetUuid: r.asset_uuid, version: r.version, contentRef: r.content_ref, contentDigest: r.content_digest,
  binding: r.binding, attestationUuid: r.attestation_uuid, note: r.note, createdAt: r.created_at,
});
const toPermission = (r: PermissionRow): AssetPermission => ({
  uuid: r.uuid, assetUuid: r.asset_uuid, subjectKind: r.subject_kind, subjectRef: r.subject_ref, grantedAt: r.granted_at, revokedAt: r.revoked_at,
});

interface JoinRequestRow {
  uuid: string; space_uuid: string; requester_did: string; requester_name: string | null; message: string | null;
  status: JoinRequestStatus; created_at: number; decided_at: number | null; endorsements: number;
}

const toJoinRequest = (r: JoinRequestRow): JoinRequest => ({
  uuid: r.uuid, spaceUuid: r.space_uuid, requesterDid: r.requester_did, requesterName: r.requester_name,
  message: r.message, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at, endorsements: r.endorsements ?? 0,
});

/** Petitions with their running endorsement count (one row per join request). */
const JOIN_SELECT = `SELECT jr.*, (SELECT COUNT(*) FROM join_request_endorsement a WHERE a.request_uuid = jr.uuid) AS endorsements FROM join_request jr`;

/** Apply the CoActOS app migrations (idempotent). Returns the files newly applied. */
export async function runAppMigrations(ds: DataSource): Promise<string[]> {
  await ds.exec(
    'CREATE TABLE IF NOT EXISTS app_schema_migrations (filename TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))',
  );
  const applied: string[] = [];
  for (const { filename, sql } of APP_MIGRATIONS) {
    if (await ds.get('SELECT 1 FROM app_schema_migrations WHERE filename = ?', filename)) continue;
    await ds.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.run('INSERT INTO app_schema_migrations (filename) VALUES (?)', filename);
    });
    applied.push(filename);
  }
  return applied;
}

export class AppStore {
  readonly #db: DataSource;
  private constructor(db: DataSource) { this.#db = db; }

  /** Open the app DB, migrate it, and ensure the PersonalSpace exists. */
  static async open(db: DataSource): Promise<AppStore> {
    await db.exec('PRAGMA foreign_keys = ON');
    await runAppMigrations(db);
    const store = new AppStore(db);
    await store.ensurePersonalSpace();
    return store;
  }

  get schemaVersion(): number { return APP_SCHEMA_VERSION; }

  // ── Spaces ────────────────────────────────────────────────────────────────

  /** The device's one PersonalSpace (created on first open). Idempotent. */
  async ensurePersonalSpace(name = 'Personal'): Promise<Space> {
    const existing = await this.#db.get<SpaceRow>("SELECT * FROM space WHERE kind = 'personal' LIMIT 1");
    if (existing) return toSpace(existing);
    const uuid = generateUuid();
    const t = now();
    await this.#db.run("INSERT INTO space (uuid, kind, name, created_at, updated_at) VALUES (?, 'personal', ?, ?, ?)", uuid, name, t, t);
    return (await this.space(uuid))!;
  }

  async personalSpace(): Promise<Space | null> {
    const r = await this.#db.get<SpaceRow>("SELECT * FROM space WHERE kind = 'personal' LIMIT 1");
    return r ? toSpace(r) : null;
  }

  async space(uuid: string): Promise<Space | null> {
    const r = await this.#db.get<SpaceRow>('SELECT * FROM space WHERE uuid = ?', uuid);
    return r ? toSpace(r) : null;
  }

  async listSpaces(): Promise<Space[]> {
    return (await this.#db.all<SpaceRow>('SELECT * FROM space ORDER BY created_at ASC')).map(toSpace);
  }

  /** Register a group Space this device participates in (its replica entry). */
  async addGroupSpace(input: { name: string; instance: string; vtcDid: string }): Promise<Space> {
    const uuid = generateUuid();
    const t = now();
    await this.#db.run(
      "INSERT INTO space (uuid, kind, name, instance, vtc_did, created_at, updated_at) VALUES (?, 'group', ?, ?, ?, ?, ?)",
      uuid, input.name, input.instance, input.vtcDid, t, t,
    );
    return (await this.space(uuid))!;
  }

  // ── Assets ────────────────────────────────────────────────────────────────

  async createAsset(input: NewAsset): Promise<Asset> {
    const spaceUuid = input.spaceUuid ?? (await this.ensurePersonalSpace()).uuid;
    const uuid = generateUuid();
    const t = now();
    const binding: AssetBinding = input.binding ?? 'reference';
    await this.#db.run(
      `INSERT INTO asset (uuid, space_uuid, kind, name, content_ref, content_digest, mime, size, status, binding, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
      uuid, spaceUuid, input.kind, input.name, input.contentRef, input.contentDigest ?? null,
      input.mime ?? null, input.size ?? null, binding, t, t,
    );
    // Version 1 is recorded too, so every version of an asset has a row.
    await this.#recordVersion(uuid, {
      version: 1, contentRef: input.contentRef, contentDigest: input.contentDigest ?? null, binding, note: null, at: t,
    });
    return (await this.getAsset(uuid))!;
  }

  /**
   * Record a **new version** of an asset (open item 1 / D-21): the content changed
   * (its reference and/or digest) and, with it, what the asset is bound to. The
   * asset's own columns are moved to the new version; the old one stays in the chain.
   */
  async addAssetVersion(uuid: string, input: { contentRef?: string; contentDigest?: string | null; binding?: AssetBinding; note?: string | null }): Promise<AssetVersion> {
    const asset = await this.getAsset(uuid);
    if (!asset) throw new Error(`no such asset: ${uuid}`);
    const t = now();
    const version = asset.version + 1;
    const contentRef = input.contentRef ?? asset.contentRef;
    const contentDigest = input.contentDigest === undefined ? asset.contentDigest : input.contentDigest;
    const binding: AssetBinding = input.binding ?? asset.binding;
    await this.#db.run(
      `UPDATE asset SET content_ref = ?, content_digest = ?, binding = ?, version = ?, attestation_uuid = NULL, updated_at = ? WHERE uuid = ?`,
      contentRef, contentDigest ?? null, binding, version, t, uuid,
    );
    await this.#recordVersion(uuid, { version, contentRef, contentDigest: contentDigest ?? null, binding, note: input.note ?? null, at: t });
    return (await this.listAssetVersions(uuid)).at(-1)!;
  }

  /** An asset's version chain, oldest first. */
  async listAssetVersions(uuid: string): Promise<AssetVersion[]> {
    return (await this.#db.all<AssetVersionRow>(
      'SELECT * FROM asset_version WHERE asset_uuid = ? ORDER BY version ASC', uuid,
    )).map(toAssetVersion);
  }

  async #recordVersion(assetUuid: string, v: { version: number; contentRef: string; contentDigest: string | null; binding: AssetBinding; note: string | null; at: number }): Promise<void> {
    await this.#db.run(
      `INSERT INTO asset_version (uuid, asset_uuid, version, content_ref, content_digest, binding, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      generateUuid(), assetUuid, v.version, v.contentRef, v.contentDigest, v.binding, v.note, v.at,
    );
  }

  /** Assets in a Space (default: the PersonalSpace), excluding deleted ones. */
  async listAssets(spaceUuid?: string): Promise<Asset[]> {
    const space = spaceUuid ?? (await this.ensurePersonalSpace()).uuid;
    return (await this.#db.all<AssetRow>(
      "SELECT * FROM asset WHERE space_uuid = ? AND status != 'deleted' ORDER BY created_at DESC", space,
    )).map(toAsset);
  }

  async getAsset(uuid: string): Promise<Asset | null> {
    const r = await this.#db.get<AssetRow>('SELECT * FROM asset WHERE uuid = ?', uuid);
    return r ? toAsset(r) : null;
  }

  /**
   * Record the stack Signature Credential that attests this asset (and its digest).
   * Stamped on the asset **and on its current version**, so an attestation stays
   * attached to the exact version it was made against (D-21).
   */
  async setAssetAttestation(uuid: string, attestationUuid: string, contentDigest?: string | null): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.run(
        'UPDATE asset SET attestation_uuid = ?, content_digest = COALESCE(?, content_digest), updated_at = ? WHERE uuid = ?',
        attestationUuid, contentDigest ?? null, now(), uuid,
      );
      await tx.run(
        'UPDATE asset_version SET attestation_uuid = ? WHERE asset_uuid = ? AND version = (SELECT version FROM asset WHERE uuid = ?)',
        attestationUuid, uuid, uuid,
      );
    });
  }

  async setAssetStatus(uuid: string, status: AssetStatus): Promise<void> {
    await this.#db.run('UPDATE asset SET status = ?, updated_at = ? WHERE uuid = ?', status, now(), uuid);
  }

  // ── Sharing (revocable permissions) ───────────────────────────────────────

  /** Share an asset with a connection (peer DID) or a Space. Idempotent per subject. */
  async grant(assetUuid: string, subjectKind: PermissionSubject, subjectRef: string): Promise<AssetPermission> {
    const existing = await this.#db.get<PermissionRow>(
      'SELECT * FROM asset_permission WHERE asset_uuid = ? AND subject_kind = ? AND subject_ref = ?',
      assetUuid, subjectKind, subjectRef,
    );
    if (existing) {
      if (existing.revoked_at != null) {
        await this.#db.run('UPDATE asset_permission SET revoked_at = NULL WHERE uuid = ?', existing.uuid);
      }
      return toPermission({ ...existing, revoked_at: null });
    }
    const uuid = generateUuid();
    const t = now();
    await this.#db.run(
      'INSERT INTO asset_permission (uuid, asset_uuid, subject_kind, subject_ref, granted_at) VALUES (?, ?, ?, ?, ?)',
      uuid, assetUuid, subjectKind, subjectRef, t,
    );
    return { uuid, assetUuid, subjectKind, subjectRef, grantedAt: t, revokedAt: null };
  }

  async revoke(assetUuid: string, subjectKind: PermissionSubject, subjectRef: string): Promise<void> {
    await this.#db.run(
      'UPDATE asset_permission SET revoked_at = ? WHERE asset_uuid = ? AND subject_kind = ? AND subject_ref = ? AND revoked_at IS NULL',
      now(), assetUuid, subjectKind, subjectRef,
    );
  }

  /** Live (unrevoked) permissions for an asset. */
  async listPermissions(assetUuid: string): Promise<AssetPermission[]> {
    return (await this.#db.all<PermissionRow>(
      'SELECT * FROM asset_permission WHERE asset_uuid = ? AND revoked_at IS NULL ORDER BY granted_at ASC', assetUuid,
    )).map(toPermission);
  }

  /** Assets that are shared with anyone (have at least one live permission). */
  async sharedAssets(): Promise<Asset[]> {
    return (await this.#db.all<AssetRow>(
      `SELECT a.* FROM asset a WHERE a.status = 'active'
         AND EXISTS (SELECT 1 FROM asset_permission p WHERE p.asset_uuid = a.uuid AND p.revoked_at IS NULL)
       ORDER BY a.updated_at DESC`,
    )).map(toAsset);
  }

  async summary(): Promise<{ spaces: number; assets: number; shared: number }> {
    const s = await this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM space');
    const a = await this.#db.get<{ n: number }>("SELECT COUNT(*) AS n FROM asset WHERE status != 'deleted'");
    const sh = await this.#db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM asset WHERE status = 'active' AND EXISTS (SELECT 1 FROM asset_permission p WHERE p.asset_uuid = asset.uuid AND p.revoked_at IS NULL)",
    );
    return { spaces: s?.n ?? 0, assets: a?.n ?? 0, shared: sh?.n ?? 0 };
  }

  // ── Join requests (petitions) — the Space's rules decide; this is a mirror ──
  //
  // No policy is stored here: whether a Space takes petitions, and how many members
  // must endorse one, is the **Space's governance** (stack policy bindings — D-16).
  // The device records the petitions and their endorsements; the Space issues the
  // invitation.

  /** Petition to join a Space. Idempotent while the person already has an open petition. */
  async requestToJoin(input: { spaceUuid: string; requesterDid: string; requesterName?: string | null; message?: string | null }): Promise<JoinRequest> {
    const open = await this.#db.get<JoinRequestRow>(
      `${JOIN_SELECT} WHERE jr.space_uuid = ? AND jr.requester_did = ? AND jr.status = 'pending'`,
      input.spaceUuid, input.requesterDid,
    );
    if (open) return toJoinRequest(open);
    const uuid = generateUuid();
    await this.#db.run(
      `INSERT INTO join_request (uuid, space_uuid, requester_did, requester_name, message, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      uuid, input.spaceUuid, input.requesterDid, input.requesterName ?? null, input.message ?? null, now(),
    );
    return (await this.joinRequest(uuid))!;
  }

  async joinRequest(uuid: string): Promise<JoinRequest | null> {
    const r = await this.#db.get<JoinRequestRow>(`${JOIN_SELECT} WHERE jr.uuid = ?`, uuid);
    return r ? toJoinRequest(r) : null;
  }

  /** Petitions for a Space (default: the open ones). */
  async listJoinRequests(spaceUuid: string, status: JoinRequestStatus = 'pending'): Promise<JoinRequest[]> {
    return (await this.#db.all<JoinRequestRow>(
      `${JOIN_SELECT} WHERE jr.space_uuid = ? AND jr.status = ? ORDER BY jr.created_at ASC`, spaceUuid, status,
    )).map(toJoinRequest);
  }

  /**
   * A member **endorses** a petition — counted once per distinct member. `threshold`
   * is what the **Space's governance** requires, supplied by the caller from the
   * Space; the app neither owns nor stores that rule (D-16). When the endorsements
   * reach it, the petition is marked `endorsed` (enough of us agree) — issuing the
   * invitation is the Space's own act. Omit `threshold` to only record the endorsement.
   */
  async endorseJoin(requestUuid: string, memberDid: string, threshold?: number): Promise<JoinRequest> {
    const req = await this.joinRequest(requestUuid);
    if (!req) throw new Error(`no such join request: ${requestUuid}`);
    if (req.status !== 'pending') return req;
    await this.#db.run(
      'INSERT OR IGNORE INTO join_request_endorsement (uuid, request_uuid, member_did, endorsed_at) VALUES (?, ?, ?, ?)',
      generateUuid(), requestUuid, memberDid, now(),
    );
    const count = await this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM join_request_endorsement WHERE request_uuid = ?', requestUuid);
    if (threshold && (count?.n ?? 0) >= threshold) {
      await this.#db.run("UPDATE join_request SET status = 'endorsed', decided_at = ? WHERE uuid = ?", now(), requestUuid);
    }
    return (await this.joinRequest(requestUuid))!;
  }

  /** A member declines a petition (closing it). */
  async declineJoin(requestUuid: string): Promise<void> {
    await this.#db.run("UPDATE join_request SET status = 'declined', decided_at = ? WHERE uuid = ? AND status = 'pending'", now(), requestUuid);
  }

  /** The requester withdraws their own petition. */
  async withdrawJoin(requestUuid: string): Promise<void> {
    await this.#db.run("UPDATE join_request SET status = 'withdrawn', decided_at = ? WHERE uuid = ? AND status = 'pending'", now(), requestUuid);
  }
}