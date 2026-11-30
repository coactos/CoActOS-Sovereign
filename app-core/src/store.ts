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
  createdAt: number;
  updatedAt: number;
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
}

interface SpaceRow { uuid: string; kind: SpaceKind; name: string; instance: string | null; vtc_did: string | null; created_at: number; updated_at: number }
interface AssetRow {
  uuid: string; space_uuid: string; kind: AssetKind; name: string; content_ref: string; content_digest: string | null;
  mime: string | null; size: number | null; attestation_uuid: string | null; status: AssetStatus; created_at: number; updated_at: number;
}
interface PermissionRow { uuid: string; asset_uuid: string; subject_kind: PermissionSubject; subject_ref: string; granted_at: number; revoked_at: number | null }

const toSpace = (r: SpaceRow): Space => ({
  uuid: r.uuid, kind: r.kind, name: r.name, instance: r.instance, vtcDid: r.vtc_did, createdAt: r.created_at, updatedAt: r.updated_at,
});
const toAsset = (r: AssetRow): Asset => ({
  uuid: r.uuid, spaceUuid: r.space_uuid, kind: r.kind, name: r.name, contentRef: r.content_ref, contentDigest: r.content_digest,
  mime: r.mime, size: r.size, attestationUuid: r.attestation_uuid, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at,
});
const toPermission = (r: PermissionRow): AssetPermission => ({
  uuid: r.uuid, assetUuid: r.asset_uuid, subjectKind: r.subject_kind, subjectRef: r.subject_ref, grantedAt: r.granted_at, revokedAt: r.revoked_at,
});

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
    await this.#db.run(
      `INSERT INTO asset (uuid, space_uuid, kind, name, content_ref, content_digest, mime, size, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      uuid, spaceUuid, input.kind, input.name, input.contentRef, input.contentDigest ?? null,
      input.mime ?? null, input.size ?? null, t, t,
    );
    return (await this.getAsset(uuid))!;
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

  /** Record the stack Signature Credential that attests this asset (and its digest). */
  async setAssetAttestation(uuid: string, attestationUuid: string, contentDigest?: string | null): Promise<void> {
    await this.#db.run(
      'UPDATE asset SET attestation_uuid = ?, content_digest = COALESCE(?, content_digest), updated_at = ? WHERE uuid = ?',
      attestationUuid, contentDigest ?? null, now(), uuid,
    );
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
}