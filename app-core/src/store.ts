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

/**
 * A Space's replicated records as this device last **applied** them (P11 / D-31): its
 * governance (thresholds + which rules are bound) and its roster. Read-only: the Space
 * decides, the device reads — this is what makes a Space's rules answerable with no hub
 * reachable.
 */
export interface SpaceMirror {
  spaceDid: string;
  /** The Space's own counter at the snapshot; a device only ever moves forward. */
  seq: number;
  updatedAt: number;
  appliedAt: number;
  source: string;
  /** The Space's signing identity (its C-DID) — who attested these records. */
  signerDid: string;
  thresholds: { adminThresholdM: number | null; adminThresholdN: number | null; parentCommunityDid: string | null };
  bindings: Array<{ ruleType: string; enabled: boolean; params: Record<string, unknown> | null }>;
  members: Array<{ did: string; role: string; status: string }>;
}

/**
 * What `applySpaceMirror` takes: records **already verified** by the caller. The Space's
 * proof is checked in `vta-core` (`verifySpaceRecords`), because that is where the crypto
 * lives; the store owns the subset and the "only ever newer" rule.
 */
export interface SpaceMirrorInput {
  did: string;
  seq: number;
  updatedAt: number;
  thresholds: SpaceMirror['thresholds'];
  bindings: SpaceMirror['bindings'];
  members: SpaceMirror['members'];
  /** Only what the store needs to remember about the proof. */
  proof: { signerDid: string };
}

export interface SpaceMirrorResult {
  applied: boolean;
  /** When it was not applied: it was not newer than what this device already holds. */
  reason?: 'older-or-equal';
  /** The sequence this device holds after the call. */
  seq: number;
  appliedAt?: number;
  /** Fields the envelope carried that this device does not keep (reported, not silent). */
  dropped: string[];
}

const SKILL_LEVELS = ['learning', 'beginner', 'mid', 'expert'] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];
export interface Skill {
  uuid: string; name: string; description: string; category: string; mastery: SkillLevel;
  createdAt: number; updatedAt: number;
  /** The organizations (instance URLs) that may not see it. */
  hiddenFrom: string[];
}
export interface NewSkill { name: string; description?: string; category?: string; mastery: SkillLevel }
export interface SkillSyncState {
  /** The current revision; 0 when no skill was ever recorded. */
  revision: number;
  orgs: Array<{ org: string; revision: number; syncedAt: number | null; error: string | null }>;
}
/** A level an organization has on record for the person. */
export interface SkillOffer extends NewSkill { org: string }
export const DOCUMENT_TYPES = ['note', 'meeting_notes', 'specification', 'report', 'guideline', 'reference', 'plan', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export interface NewDocument { title: string; description?: string; content?: string; docType?: DocumentType; tags?: string[] }
/** An AI agent the person runs with their own AI tool. It has one identity, wherever it works. */
export interface OwnAgent { did: string; /** What its keys are made with, besides the person's own. No secret. */ label: string; log: string[]; name: string; about: string; createdAt: number }
type OwnAgentRow = { did: string; label: string; log: string; name: string; about: string; created_at: number };
const toOwnAgent = (r: OwnAgentRow): OwnAgent => ({ did: r.did, label: r.label, log: JSON.parse(r.log) as string[], name: r.name, about: r.about, createdAt: r.created_at });

export type ShareKind = 'link' | 'document';
/** `waiting`: not there yet. `changed`: the original has changed since. `removing`: still to be taken back. `removed`: taken away by someone there. */
export type ShareStatus = 'waiting' | 'shared' | 'changed' | 'removing' | 'removed';
/** A copy of a link or document of the person's in a Space, team or project. */
export interface ItemShare {
  id: string; kind: ShareKind; itemUuid: string; org: string; groupId: string; groupName: string;
  remoteId: string | null; status: ShareStatus; error: string | null; sharedAt: number;
}
/** What is sent, and the mark to hand back once it has arrived. */
export type ShareContent = { mark: string } & (
  | { kind: 'link'; link: { name: string; kind: AssetKind; contentRef: string; contentDigest: string | null; mime: string | null } }
  | { kind: 'document'; document: Required<NewDocument> });
interface ShareRow { id: string; kind: ShareKind; item_uuid: string; org: string; group_id: string; group_name: string; remote_id: string | null; sent: string | null; state: 'live' | 'removing' | 'removed'; error: string | null; shared_at: number }

/** One of the person's own documents. Times are in milliseconds. */
export interface OwnDocument extends Required<NewDocument> { uuid: string; version: number; createdAt: number; updatedAt: number }
export interface OwnDocumentEvent { id: number; kind: 'created' | 'updated' | 'imported'; at: number; note: string }
/** A document as an organization's server has it, with its whole history, oldest first. */
export interface DocumentToImport extends Required<NewDocument> {
  id: string; version: number; createdAt: number; updatedAt: number;
  events: Array<{ kind: 'created' | 'updated'; at: number; note: string }>;
}
interface DocumentRow { uuid: string; title: string; description: string; content: string; doc_type: DocumentType; tags: string; version: number; created_at: number; updated_at: number }

/** Where one organization stands with the profile chosen for it. */
export interface ProfileSyncState {
  org: string; revision: number;
  /** The last revision the organization confirmed. */
  accepted: number;
  syncedAt: number | null; error: string | null;
}
/** Offers for one skill, put together: the highest level counts. */
export interface SkillSuggestion {
  key: string; name: string; description: string; category: string; mastery: SkillLevel;
  /** Every level offered, lowest first; more than one when the records disagree. */
  levels: SkillLevel[];
  /** The person's own level now, when they already have this skill (at a lower level). */
  current: SkillLevel | null;
}

/** How this phone came by what is on it, and which organizations the person has settled since. */
export interface RestoreState {
  /** `phone`: the phone's own automatic backup, which leaves out keys and profiles. */
  source: 'words' | 'backup' | 'phone'; restoredAt: number;
  /** When the backup was made; null when only the words were used. */
  backupAt: number | null;
  /** The revision the restored skills had; 0 when none were restored. */
  skillRevision: number;
  /** The organization list from the backup, until the app has taken it over. */
  orgs: unknown[] | null;
  settled: string[];
}
/** What an organization holds for the person. */
export interface HeldByOrg { skillRevision: number; skills: NewSkill[]; profileRevision: number }
/** `same`: nothing to choose. `theirs`: take over what the organization has. `mine`: this phone's replaces it. */
export type RestoreChoice = 'same' | 'theirs' | 'mine';

const rank = (l: SkillLevel) => SKILL_LEVELS.indexOf(l);
/** The same rule as client-core's `skillKey`. */
const skillKey = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** One spelling per organization, so a hidden skill cannot slip through under another form of its address. */
function orgKey(org: string): string {
  const u = new URL(org);
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

/** A short stand-in for something long, to compare by. */
async function digest(value: unknown): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toDocument(r: DocumentRow): OwnDocument {
  return {
    uuid: r.uuid, title: r.title, description: r.description, content: r.content, docType: r.doc_type, tags: JSON.parse(r.tags) as string[],
    version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** The same limits as a Space's documents. */
function documentFields(input: NewDocument): Required<NewDocument> {
  const field = (v: unknown, label: string, min: number, max: number) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length < min || s.length > max) throw new Error(`${label} must be ${min}–${max} characters.`);
    return s;
  };
  const docType = input.docType ?? 'note';
  if (!DOCUMENT_TYPES.includes(docType)) throw new Error('Choose what kind of document this is.');
  return {
    title: field(input.title, 'The title', 1, 200), description: field(input.description ?? '', 'The description', 0, 4000),
    content: field(input.content ?? '', 'The text', 0, 200_000), docType, tags: (input.tags ?? []).map((t) => field(t, 'A tag', 1, 80)),
  };
}

function skillFields(input: NewSkill): Required<NewSkill> {
  const field = (v: unknown, label: string, min: number, max: number) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length < min || s.length > max) throw new Error(`${label} must be ${min}–${max} characters.`);
    return s;
  };
  if (!SKILL_LEVELS.includes(input.mastery)) throw new Error('Choose a level: learning, beginner, mid or expert.');
  return {
    name: field(input.name, 'The name', 1, 120), description: field(input.description ?? '', 'The description', 0, 4000),
    category: field(input.category ?? '', 'The category', 0, 80), mastery: input.mastery,
  };
}

interface SkillRow { uuid: string; name: string; name_key: string; description: string; category: string; mastery: SkillLevel; created_at: number; updated_at: number }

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
  #queue: Promise<unknown> = Promise.resolve();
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
    await this.#tx(async (tx) => {
      await tx.run('UPDATE asset SET status = ?, updated_at = ? WHERE uuid = ?', status, now(), uuid);
      if (status === 'deleted') await this.#takeBackAll(tx, 'link', uuid);
    });
  }

  /** A signature covers the name, so it no longer holds after this. */
  async renameAsset(uuid: string, name: string): Promise<void> {
    const next = name.trim();
    if (!next || next.length > 200) throw new Error('Give this a name of at most 200 characters.');
    await this.#db.run('UPDATE asset SET name = ?, attestation_uuid = NULL, updated_at = ? WHERE uuid = ? AND name != ?', next, now(), uuid, next);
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

  // ── The person's own documents ────────────────────────────────────────────

  async listDocuments(): Promise<Array<Omit<OwnDocument, 'content'>>> {
    return this.#tx(async (tx) => (await tx.all<DocumentRow>('SELECT * FROM document ORDER BY updated_at DESC, uuid'))
      .map((r) => { const { content: _content, ...rest } = toDocument(r); return rest; }));
  }

  /** A document with its history, newest first. */
  async getDocument(uuid: string): Promise<{ document: OwnDocument; events: OwnDocumentEvent[] }> {
    return this.#tx((tx) => this.#readDocument(tx, uuid));
  }

  async createDocument(input: NewDocument): Promise<OwnDocument> {
    const d = documentFields(input);
    const uuid = generateUuid();
    return this.#tx(async (tx) => {
      await this.#insertDocument(tx, uuid, { ...d, version: 1, createdAt: Date.now(), updatedAt: Date.now() });
      await this.#documentEvent(tx, uuid, 'created', Date.now(), 'Created.');
      return (await this.#readDocument(tx, uuid)).document;
    });
  }

  /** Change a document; fields left out keep their value. */
  async updateDocument(uuid: string, change: Partial<NewDocument>): Promise<OwnDocument> {
    return this.#tx(async (tx) => {
      const { document: old } = await this.#readDocument(tx, uuid);
      const d = documentFields({
        title: change.title ?? old.title, description: change.description ?? old.description, content: change.content ?? old.content,
        docType: change.docType ?? old.docType, tags: change.tags ?? old.tags,
      });
      await tx.run('UPDATE document SET title = ?, description = ?, content = ?, doc_type = ?, tags = ?, version = version + 1, updated_at = ? WHERE uuid = ?',
        d.title, d.description, d.content, d.docType, JSON.stringify(d.tags), Date.now(), uuid);
      await this.#documentEvent(tx, uuid, 'updated', Date.now(), 'Edited the document.');
      return (await this.#readDocument(tx, uuid)).document;
    });
  }

  async removeDocument(uuid: string): Promise<void> {
    await this.#tx(async (tx) => {
      await tx.run('DELETE FROM document WHERE uuid = ?', uuid);
      await this.#takeBackAll(tx, 'document', uuid);
    });
  }

  // ── Copies shared with organizations ──────────────────────────────────────

  async listShares(): Promise<ItemShare[]> {
    return this.#tx(async (tx) => Promise.all((await tx.all<ShareRow>('SELECT * FROM share ORDER BY shared_at, id')).map((r) => this.#share(tx, r))));
  }

  /** Note that a copy is to go there. Sending it is the app's work (`shareContent`, `recordShare`). */
  async addShare(input: { kind: ShareKind; itemUuid: string; org: string; groupId: string; groupName: string }): Promise<ItemShare> {
    const org = orgKey(input.org);
    if (!input.groupId || !input.groupName) throw new Error('Choose where to share this.');
    return this.#tx(async (tx) => {
      await this.#shareContent(tx, input.kind, input.itemUuid);
      const held = await tx.get<ShareRow>('SELECT * FROM share WHERE kind = ? AND item_uuid = ? AND org = ? AND group_id = ?', input.kind, input.itemUuid, org, input.groupId);
      if (held?.state === 'live') return this.#share(tx, held);
      if (held?.state === 'removing') throw new Error('It is still being taken back there. Try again in a moment.');
      if (held) await tx.run('DELETE FROM share WHERE id = ?', held.id);
      const id = generateUuid();
      await tx.run('INSERT INTO share (id, kind, item_uuid, org, group_id, group_name, shared_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, input.kind, input.itemUuid, org, input.groupId, input.groupName, Date.now());
      return this.#share(tx, (await tx.get<ShareRow>('SELECT * FROM share WHERE id = ?', id))!);
    });
  }

  async shareContent(id: string): Promise<ShareContent> {
    return this.#tx(async (tx) => {
      const r = await tx.get<ShareRow>('SELECT * FROM share WHERE id = ?', id);
      if (!r) throw new Error('This is no longer shared.');
      return this.#shareContent(tx, r.kind, r.item_uuid);
    });
  }

  async recordShare(id: string, outcome: { remoteId: string; mark: string } | { error: string } | 'removed' | 'gone'): Promise<void> {
    await this.#tx(async (tx) => {
      if (outcome === 'gone') await tx.run('DELETE FROM share WHERE id = ?', id);
      else if (outcome === 'removed') await tx.run("UPDATE share SET state = 'removed', error = NULL WHERE id = ? AND state = 'live'", id);
      else if ('error' in outcome) await tx.run('UPDATE share SET error = ? WHERE id = ?', outcome.error, id);
      else await tx.run('UPDATE share SET remote_id = ?, sent = ?, error = NULL WHERE id = ?', outcome.remoteId, outcome.mark, id);
    });
  }

  /** The row goes once the organization has let go of its copy. */
  async takeBackShare(id: string): Promise<void> {
    await this.#tx((tx) => tx.run("UPDATE share SET state = 'removing', error = NULL WHERE id = ? AND state = 'live'", id));
  }

  /** The person is no longer in this organization, so nothing there can be changed from here. */
  async forgetShares(org: string): Promise<void> {
    const key = orgKey(org);
    await this.#tx((tx) => tx.run('DELETE FROM share WHERE org = ?', key));
  }

  /** The original is gone, so its copies go too. */
  async #takeBackAll(tx: DataSource, kind: ShareKind, itemUuid: string): Promise<void> {
    await tx.run("DELETE FROM share WHERE kind = ? AND item_uuid = ? AND state = 'removed'", kind, itemUuid);
    await tx.run("UPDATE share SET state = 'removing', error = NULL WHERE kind = ? AND item_uuid = ?", kind, itemUuid);
  }

  async #share(tx: DataSource, r: ShareRow): Promise<ItemShare> {
    const status: ShareStatus = r.state !== 'live' ? r.state : !r.remote_id ? 'waiting'
      : (await this.#shareContent(tx, r.kind, r.item_uuid)).mark === r.sent ? 'shared' : 'changed';
    return { id: r.id, kind: r.kind, itemUuid: r.item_uuid, org: r.org, groupId: r.group_id, groupName: r.group_name, remoteId: r.remote_id, status, error: r.error, sharedAt: r.shared_at };
  }

  async #shareContent(tx: DataSource, kind: ShareKind, uuid: string): Promise<ShareContent> {
    if (kind === 'document') {
      const { title, description, content, docType, tags } = (await this.#readDocument(tx, uuid)).document;
      return { kind, document: { title, description, content, docType, tags }, mark: await digest([title, description, content, docType, tags]) };
    }
    const r = await tx.get<AssetRow>("SELECT * FROM asset WHERE uuid = ? AND status != 'deleted'", uuid);
    if (!r) throw new Error('This link is not on this phone.');
    const a = toAsset(r);
    return { kind: 'link', link: { name: a.name, kind: a.kind, contentRef: a.contentRef, contentDigest: a.contentDigest, mime: a.mime }, mark: await digest([a.name, a.contentRef, a.contentDigest]) };
  }

  /** Which of an organization's copies are here, as its own document ids. */
  async importedDocuments(org: string): Promise<Array<{ sourceId: string; uuid: string }>> {
    const key = orgKey(org);
    return this.#tx(async (tx) => (await tx.all<{ source_id: string; document_uuid: string }>('SELECT * FROM document_import WHERE org = ? ORDER BY source_id', key))
      .map((r) => ({ sourceId: r.source_id, uuid: r.document_uuid })));
  }

  /**
   * Copy a document from an organization's server, history included, all or nothing: what
   * was stored is read back and compared before it counts. One already here is left as it
   * is, with any changes made since.
   */
  async importDocument(org: string, from: DocumentToImport): Promise<{ uuid: string; added: boolean }> {
    const key = orgKey(org);
    if (!from?.id || typeof from.title !== 'string' || typeof from.content !== 'string' || !Array.isArray(from.tags) || !Array.isArray(from.events)
      || ![from.version, from.createdAt, from.updatedAt, ...from.events.map((e) => e.at)].every(Number.isSafeInteger)) {
      throw new Error('This document could not be read completely, so it was not copied.');
    }
    return this.#tx(async (tx) => {
      const held = await tx.get<{ document_uuid: string }>('SELECT document_uuid FROM document_import WHERE org = ? AND source_id = ?', key, from.id);
      if (held) return { uuid: held.document_uuid, added: false };
      const uuid = generateUuid();
      const { id: _id, events, ...fields } = from;
      await this.#insertDocument(tx, uuid, fields);
      for (const e of events) await this.#documentEvent(tx, uuid, e.kind, e.at, e.note);
      const back = await this.#readDocument(tx, uuid);
      const same = (['title', 'description', 'content', 'docType', 'version', 'createdAt', 'updatedAt'] as const).every((k) => back.document[k] === from[k])
        && JSON.stringify(back.document.tags) === JSON.stringify(from.tags)
        && JSON.stringify(back.events.reverse().map((e) => [e.kind, e.at, e.note])) === JSON.stringify(events.map((e) => [e.kind, e.at, e.note]));
      if (!same) throw new Error('The copy did not match the original, so it was not kept.');
      await this.#documentEvent(tx, uuid, 'imported', Date.now(), `Copied from ${new URL(key).host}.`);
      await tx.run('INSERT INTO document_import (org, source_id, document_uuid, imported_at) VALUES (?, ?, ?, ?)', key, from.id, uuid, Date.now());
      return { uuid, added: true };
    });
  }

  async #insertDocument(tx: DataSource, uuid: string, d: Omit<OwnDocument, 'uuid'>): Promise<void> {
    await tx.run('INSERT INTO document (uuid, title, description, content, doc_type, tags, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      uuid, d.title, d.description, d.content, d.docType, JSON.stringify(d.tags), d.version, d.createdAt, d.updatedAt);
  }

  async #documentEvent(tx: DataSource, uuid: string, kind: OwnDocumentEvent['kind'], at: number, note: string): Promise<void> {
    await tx.run('INSERT INTO document_event (document_uuid, kind, at, note) VALUES (?, ?, ?, ?)', uuid, kind, at, note);
  }

  /** History is in the order it was recorded; times copied from a server may not be in order with this phone's clock. */
  async #readDocument(tx: DataSource, uuid: string): Promise<{ document: OwnDocument; events: OwnDocumentEvent[] }> {
    const r = await tx.get<DocumentRow>('SELECT * FROM document WHERE uuid = ?', uuid);
    if (!r) throw new Error('This document is not on this phone.');
    return { document: toDocument(r), events: await tx.all<OwnDocumentEvent>('SELECT id, kind, at, note FROM document_event WHERE document_uuid = ? ORDER BY id DESC', uuid) };
  }

  // ── The profile each organization gets ────────────────────────────────────

  async profileChoices(): Promise<Array<{ org: string; profileUuid: string }>> {
    return this.#tx(async (tx) => (await tx.all<{ org: string; profile_uuid: string }>('SELECT * FROM profile_choice ORDER BY org'))
      .map((r) => ({ org: r.org, profileUuid: r.profile_uuid })));
  }

  /** Null goes back to whichever profile is the default. */
  async chooseProfile(org: string, profileUuid: string | null): Promise<void> {
    const key = orgKey(org);
    await this.#tx((tx) => (profileUuid
      ? tx.run('INSERT INTO profile_choice (org, profile_uuid) VALUES (?, ?) ON CONFLICT (org) DO UPDATE SET profile_uuid = excluded.profile_uuid', key, profileUuid)
      : tx.run('DELETE FROM profile_choice WHERE org = ?', key)));
  }

  /** The revision to send `content` under: the same as last time if nothing changed, otherwise a higher one. */
  async prepareProfile(org: string, content: string): Promise<ProfileSyncState> {
    const key = orgKey(org);
    if (typeof content !== 'string' || !content) throw new Error('There is no profile to send.');
    return this.#tx(async (tx) => {
      const at = await tx.get<{ content: string; revision: number }>('SELECT content, revision FROM profile_sync WHERE org = ?', key);
      if (!at || at.content !== content) {
        await tx.run(
          `INSERT INTO profile_sync (org, content, revision) VALUES (?, ?, ?)
           ON CONFLICT (org) DO UPDATE SET content = excluded.content, revision = excluded.revision`, key, content, Math.max((at?.revision ?? 0) + 1, now()),
        );
      }
      return (await this.#profileSync(tx)).find((o) => o.org === key)!;
    });
  }

  async recordProfileSync(org: string, outcome: { revision: number } | { error: string }): Promise<void> {
    const key = orgKey(org);
    await this.#tx((tx) => ('error' in outcome
      ? tx.run('INSERT INTO profile_sync (org, error) VALUES (?, ?) ON CONFLICT (org) DO UPDATE SET error = excluded.error', key, outcome.error)
      : tx.run('UPDATE profile_sync SET accepted = max(accepted, ?), synced_at = ?, error = NULL WHERE org = ?', outcome.revision, now(), key)));
  }

  async profileSyncState(): Promise<ProfileSyncState[]> {
    return this.#tx((tx) => this.#profileSync(tx));
  }

  async #profileSync(tx: DataSource): Promise<ProfileSyncState[]> {
    const rows = await tx.all<{ org: string; revision: number; accepted: number; synced_at: number | null; error: string | null }>('SELECT * FROM profile_sync ORDER BY org');
    return rows.map((r) => ({ org: r.org, revision: r.revision, accepted: r.accepted, syncedAt: r.synced_at, error: r.error }));
  }

  // ── Skills ────────────────────────────────────────────────────────────────
  //
  // The person's own, kept here. Every change moves the revision on, which is what
  // makes each joined organization due for a fresh copy.

  /**
   * One piece of work at a time: the connection holds one transaction, and
   * several organizations can be served at once.
   */
  #tx<T>(fn: (tx: DataSource) => Promise<T>): Promise<T> {
    const run = this.#queue.then(() => this.#db.transaction(fn));
    this.#queue = run.catch(() => {});
    return run;
  }

  async listSkills(): Promise<Skill[]> {
    return this.#tx((tx) => this.#readSkills(tx));
  }

  async #readSkills(tx: DataSource): Promise<Skill[]> {
    const rows = await tx.all<SkillRow>('SELECT * FROM skill ORDER BY name_key');
    const hidden = await tx.all<{ skill_uuid: string; org: string }>('SELECT * FROM skill_hidden ORDER BY org');
    return rows.map((r) => ({
      uuid: r.uuid, name: r.name, description: r.description, category: r.category, mastery: r.mastery,
      createdAt: r.created_at, updatedAt: r.updated_at,
      hiddenFrom: hidden.filter((h) => h.skill_uuid === r.uuid).map((h) => h.org),
    }));
  }

  async createSkill(input: NewSkill): Promise<Skill> {
    const uuid = await this.#tx((tx) => this.#insertSkill(tx, skillFields(input)));
    return (await this.listSkills()).find((s) => s.uuid === uuid)!;
  }

  /** Change a skill; fields left out keep their value. */
  async updateSkill(uuid: string, change: Partial<NewSkill>): Promise<Skill> {
    await this.#tx(async (tx) => {
      const r = await tx.get<SkillRow>('SELECT * FROM skill WHERE uuid = ?', uuid);
      if (!r) throw new Error('No such skill.');
      const s = skillFields({
        name: change.name ?? r.name, description: change.description ?? r.description, category: change.category ?? r.category, mastery: change.mastery ?? r.mastery,
      });
      await this.#requireFreeName(tx, s.name, uuid);
      await tx.run('UPDATE skill SET name = ?, name_key = ?, description = ?, category = ?, mastery = ?, updated_at = ? WHERE uuid = ?',
        s.name, skillKey(s.name), s.description, s.category, s.mastery, now(), uuid);
      await this.#skillsChanged(tx);
    });
    return (await this.listSkills()).find((s) => s.uuid === uuid)!;
  }

  async removeSkill(uuid: string): Promise<void> {
    await this.#tx(async (tx) => {
      await tx.run('DELETE FROM skill_hidden WHERE skill_uuid = ?', uuid);
      await tx.run('DELETE FROM skill WHERE uuid = ?', uuid);
      await this.#skillsChanged(tx);
    });
  }

  /** Whether one organization may see a skill. */
  async setSkillHidden(uuid: string, org: string, hidden: boolean): Promise<void> {
    const key = orgKey(org);
    await this.#tx(async (tx) => {
      if (!await tx.get('SELECT 1 FROM skill WHERE uuid = ?', uuid)) throw new Error('No such skill.');
      if (hidden) await tx.run('INSERT OR IGNORE INTO skill_hidden (skill_uuid, org) VALUES (?, ?)', uuid, key);
      else await tx.run('DELETE FROM skill_hidden WHERE skill_uuid = ? AND org = ?', uuid, key);
      await this.#skillsChanged(tx);
    });
  }

  /** Exactly what one organization may see now. Hidden skills are left out, and nothing says there are any. */
  async skillSnapshot(org: string): Promise<{ revision: number; skills: Array<Pick<Skill, 'uuid' | 'name' | 'description' | 'category' | 'mastery'>> }> {
    const key = orgKey(org);
    return this.#tx(async (tx) => {
      const revision = await this.#skillRevision(tx);
      const rows = await tx.all<SkillRow>(
        'SELECT * FROM skill s WHERE NOT EXISTS (SELECT 1 FROM skill_hidden h WHERE h.skill_uuid = s.uuid AND h.org = ?) ORDER BY name_key', key,
      );
      return { revision, skills: rows.map((r) => ({ uuid: r.uuid, name: r.name, description: r.description, category: r.category, mastery: r.mastery })) };
    });
  }

  /** Remember that an organization accepted a revision, or why the last attempt failed. */
  async recordSkillSync(org: string, outcome: { revision: number } | { error: string }): Promise<void> {
    const key = orgKey(org);
    await this.#tx((tx) => ('error' in outcome
      ? tx.run('INSERT INTO skill_sync (org, error) VALUES (?, ?) ON CONFLICT (org) DO UPDATE SET error = excluded.error', key, outcome.error)
      : tx.run(
        `INSERT INTO skill_sync (org, revision, synced_at) VALUES (?, ?, ?)
         ON CONFLICT (org) DO UPDATE SET revision = max(revision, excluded.revision), synced_at = excluded.synced_at, error = NULL`, key, outcome.revision, now(),
      )));
  }

  async skillSyncState(): Promise<SkillSyncState> {
    return this.#tx(async (tx) => {
      const rows = await tx.all<{ org: string; revision: number; synced_at: number | null; error: string | null }>('SELECT * FROM skill_sync ORDER BY org');
      return {
        revision: await this.#skillRevision(tx),
        orgs: rows.map((r) => ({ org: r.org, revision: r.revision, syncedAt: r.synced_at, error: r.error })),
      };
    });
  }

  /** Of the levels organizations have on record, those worth asking about: not decided yet, and higher than the person's own. */
  async suggestSkills(offers: SkillOffer[]): Promise<SkillSuggestion[]> {
    return this.#tx((tx) => this.#suggest(tx, offers));
  }

  /** The person's answer: take over the skills with these keys (at the highest level offered), and do not ask about any of the offers again. */
  async decideSkillOffers(offers: SkillOffer[], take: string[]): Promise<{ added: number; raised: number }> {
    return this.#tx(async (tx) => {
      let added = 0;
      let raised = 0;
      for (const s of await this.#suggest(tx, offers)) {
        if (!take.includes(s.key)) continue;
        if (s.current === null) { await this.#insertSkill(tx, s); added += 1; }
        else { await tx.run('UPDATE skill SET mastery = ?, updated_at = ? WHERE name_key = ?', s.mastery, now(), s.key); raised += 1; }
      }
      for (const o of offers) await tx.run('INSERT OR IGNORE INTO skill_offer_decided (org, name_key) VALUES (?, ?)', orgKey(o.org), skillKey(o.name));
      if (raised) await this.#skillsChanged(tx);
      return { added, raised };
    });
  }

  async #suggest(db: DataSource, offers: SkillOffer[]): Promise<SkillSuggestion[]> {
    const own = new Map((await db.all<SkillRow>('SELECT * FROM skill')).map((r) => [r.name_key, r.mastery]));
    const decided = new Set((await db.all<{ org: string; name_key: string }>('SELECT * FROM skill_offer_decided')).map((d) => `${d.org} ${d.name_key}`));
    const out = new Map<string, SkillSuggestion>();
    for (const offer of offers) {
      const o = skillFields(offer);
      const key = skillKey(o.name);
      if (decided.has(`${orgKey(offer.org)} ${key}`)) continue;
      const s = out.get(key);
      if (!s) { out.set(key, { key, ...o, levels: [o.mastery], current: own.get(key) ?? null }); continue; }
      s.description ||= o.description;
      s.category ||= o.category;
      if (!s.levels.includes(o.mastery)) s.levels = [...s.levels, o.mastery].sort((a, b) => rank(a) - rank(b));
      s.mastery = s.levels.at(-1)!;
    }
    return [...out.values()].filter((s) => s.current === null || rank(s.mastery) > rank(s.current)).sort((a, b) => (a.key < b.key ? -1 : 1));
  }

  async #insertSkill(tx: DataSource, s: Required<NewSkill>): Promise<string> {
    await this.#requireFreeName(tx, s.name, null);
    const uuid = generateUuid();
    const t = now();
    await tx.run('INSERT INTO skill (uuid, name, name_key, description, category, mastery, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      uuid, s.name, skillKey(s.name), s.description, s.category, s.mastery, t, t);
    await this.#skillsChanged(tx);
    return uuid;
  }

  async #requireFreeName(tx: DataSource, name: string, except: string | null): Promise<void> {
    const taken = await tx.get<SkillRow>('SELECT * FROM skill WHERE name_key = ?', skillKey(name));
    if (taken && taken.uuid !== except) throw new Error(`You already have a skill called “${taken.name}”.`);
  }

  async #skillsChanged(tx: DataSource): Promise<void> {
    await tx.run('UPDATE skill_state SET revision = max(revision + 1, ?) WHERE id = 1', Date.now());
  }

  async #skillRevision(db: DataSource): Promise<number> {
    const r = await db.get<{ revision: number }>('SELECT revision FROM skill_state WHERE id = 1');
    if (!r) throw new Error('The skills on this device could not be read.');
    return r.revision;
  }

  // ── The person's own AI agents ────────────────────────────────────────────

  async listOwnAgents(): Promise<OwnAgent[]> {
    return (await this.#tx((tx) => tx.all<OwnAgentRow>('SELECT * FROM own_agent ORDER BY lower(name), created_at'))).map(toOwnAgent);
  }

  /** Keep one, or change what it is called and does. Its identity never changes. */
  async saveOwnAgent(input: Omit<OwnAgent, 'createdAt'>): Promise<OwnAgent> {
    const name = String(input.name ?? '').trim().slice(0, 80);
    if (!name) throw new Error('Give the agent a name.');
    if (!/^did:/.test(input.did) || !/^[\w-]{16,64}$/.test(input.label) || !Array.isArray(input.log) || !input.log.length || !input.log.every((l) => typeof l === 'string')) throw new Error('This agent’s identity is not complete.');
    return this.#tx(async (tx) => {
      await tx.run(`INSERT INTO own_agent (did, label, log, name, about, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (did) DO UPDATE SET name = excluded.name, about = excluded.about`, input.did, input.label, JSON.stringify(input.log), name, String(input.about ?? '').trim().slice(0, 500), Date.now());
      return toOwnAgent((await tx.get<OwnAgentRow>('SELECT * FROM own_agent WHERE did = ?', input.did))!);
    });
  }

  async removeOwnAgent(did: string): Promise<void> {
    await this.#tx((tx) => tx.run('DELETE FROM own_agent WHERE did = ?', did));
  }

  // ── Backup and restore ────────────────────────────────────────────────────

  async backupState(): Promise<{ madeAt: number; mark: string } | null> {
    const r = await this.#tx((tx) => tx.get<{ made_at: number; mark: string }>('SELECT * FROM backup_state WHERE id = 1'));
    return r ? { madeAt: r.made_at, mark: r.mark } : null;
  }

  async recordBackup(madeAt: number, mark: string): Promise<void> {
    if (!Number.isSafeInteger(madeAt) || !mark) throw new Error('This backup could not be recorded.');
    await this.#tx((tx) => tx.run('INSERT INTO backup_state (id, made_at, mark) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET made_at = excluded.made_at, mark = excluded.mark', madeAt, mark));
  }

  /** Changes whenever something of the person's own does; not when an organization is merely sent a copy. */
  async contentMark(): Promise<unknown[]> {
    return this.#tx(async (tx) => {
      const agents = await tx.all('SELECT did, name, about FROM own_agent ORDER BY did');
      const shares = await tx.all("SELECT id FROM share WHERE state = 'live' ORDER BY id");
      return [
        await tx.all('SELECT uuid, version, updated_at FROM document ORDER BY uuid'),
        await tx.all('SELECT uuid, name, description, category, mastery FROM skill ORDER BY uuid'),
        await tx.all('SELECT skill_uuid, org FROM skill_hidden ORDER BY skill_uuid, org'),
        await tx.all('SELECT uuid, version, status, attestation_uuid FROM asset ORDER BY uuid'),
        await tx.all('SELECT uuid, revoked_at FROM asset_permission ORDER BY uuid'),
        await tx.all('SELECT org, profile_uuid FROM profile_choice ORDER BY org'),
        // Left out when there are none, so that a backup from before them is not called old.
        ...(agents.length ? [agents] : []),
        ...(shares.length ? [{ shares }] : []),
      ];
    });
  }

  /** Every organization this phone has sent something to. */
  async sentTo(): Promise<string[]> {
    return (await this.#db.all<{ org: string }>('SELECT org FROM skill_sync UNION SELECT org FROM profile_sync ORDER BY org')).map((r) => r.org);
  }

  async restoreState(): Promise<RestoreState | null> {
    return this.#tx(async (tx) => {
      const r = await tx.get<{ source: RestoreState['source']; restored_at: number; backup_at: number | null; skill_revision: number; orgs: string | null }>('SELECT * FROM restore_state WHERE id = 1');
      if (!r) return null;
      const settled = await tx.all<{ org: string }>('SELECT org FROM restore_org ORDER BY org');
      return { source: r.source, restoredAt: r.restored_at, backupAt: r.backup_at, skillRevision: r.skill_revision, orgs: r.orgs ? JSON.parse(r.orgs) as unknown[] : null, settled: settled.map((o) => o.org) };
    });
  }

  /** This phone's data was just restored: hold everything back until each organization is settled. */
  async markRestored(from: { source: 'words' } | { source: 'phone'; orgs: unknown[] } | { source: 'backup'; backupAt: number; orgs: unknown[]; profiles: Record<string, string> }): Promise<void> {
    await this.#tx(async (tx) => {
      const backup = from.source === 'words' ? null : from.source === 'phone' ? { ...from, backupAt: null, profiles: {} as Record<string, string> } : from;
      await tx.run('DELETE FROM restore_org');
      await tx.run('DELETE FROM restore_state');
      await tx.run('INSERT INTO restore_state (id, source, restored_at, backup_at, skill_revision, orgs) VALUES (1, ?, ?, ?, ?, ?)',
        from.source, Date.now(), backup?.backupAt ?? null, await this.#skillRevision(tx), backup ? JSON.stringify(backup.orgs) : null);
      if (!backup) return;
      // The profiles were made again, so they have new ids.
      for (const c of await tx.all<{ org: string; profile_uuid: string }>('SELECT * FROM profile_choice')) {
        const now = backup.profiles[c.profile_uuid];
        if (now) await tx.run('UPDATE profile_choice SET profile_uuid = ? WHERE org = ?', now, c.org);
        else await tx.run('DELETE FROM profile_choice WHERE org = ?', c.org);
      }
      await tx.run('UPDATE skill_sync SET error = NULL');
      await tx.run('UPDATE profile_sync SET error = NULL');
    });
  }

  async restoredOrgsTaken(): Promise<void> {
    await this.#tx((tx) => tx.run('UPDATE restore_state SET orgs = NULL'));
  }

  /**
   * The person has settled what happens with what an organization holds for them. After
   * this it is sent changes again. Taking over its skills shows nobody more than before:
   * a skill it does not have stays hidden from it, and one that only it has stays hidden
   * from the organizations settled earlier.
   */
  async settleRestoredOrg(org: string, held: HeldByOrg, choice: RestoreChoice): Promise<void> {
    const key = orgKey(org);
    if (!['same', 'theirs', 'mine'].includes(choice) || !Array.isArray(held?.skills) || ![held.skillRevision, held.profileRevision].every(Number.isSafeInteger)) {
      throw new Error('What this organization has could not be read.');
    }
    const theirs = held.skills.map(skillFields);
    await this.#tx(async (tx) => {
      const state = await tx.get<{ source: string }>('SELECT source FROM restore_state WHERE id = 1');
      if (!state) throw new Error('This phone was not restored.');
      if (choice === 'theirs' && held.skillRevision > 0) {
        const others = (await tx.all<{ org: string }>('SELECT org FROM restore_org WHERE had_skills = 1 AND org != ?', key)).map((o) => o.org);
        const own = new Map((await tx.all<SkillRow>('SELECT * FROM skill')).map((r) => [r.name_key, r]));
        for (const s of theirs) {
          const mine = own.get(skillKey(s.name));
          if (!mine) {
            const uuid = await this.#insertSkill(tx, s);
            for (const o of others) await tx.run('INSERT OR IGNORE INTO skill_hidden (skill_uuid, org) VALUES (?, ?)', uuid, o);
            continue;
          }
          // Newer than the backup: theirs counts. Between organizations: the highest level does.
          const next = state.source === 'backup' ? s : {
            name: mine.name, description: mine.description || s.description, category: mine.category || s.category,
            mastery: rank(s.mastery) > rank(mine.mastery) ? s.mastery : mine.mastery,
          };
          await tx.run('UPDATE skill SET name = ?, description = ?, category = ?, mastery = ?, updated_at = ? WHERE uuid = ?', next.name, next.description, next.category, next.mastery, now(), mine.uuid);
          await tx.run('DELETE FROM skill_hidden WHERE skill_uuid = ? AND org = ?', mine.uuid, key);
        }
        const has = new Set(theirs.map((s) => skillKey(s.name)));
        for (const [k, r] of own) if (!has.has(k)) await tx.run('INSERT OR IGNORE INTO skill_hidden (skill_uuid, org) VALUES (?, ?)', r.uuid, key);
      }
      // Anything sent from now on must count as newer than what is there.
      if (choice === 'same') await tx.run('UPDATE skill_state SET revision = max(revision, ?) WHERE id = 1', held.skillRevision);
      else await tx.run('UPDATE skill_state SET revision = max(revision + 1, ?, ?) WHERE id = 1', held.skillRevision + 1, Date.now());
      if (held.profileRevision > 0) {
        await tx.run(
          `INSERT INTO profile_sync (org, content, revision) VALUES (?, '', ?)
           ON CONFLICT (org) DO UPDATE SET content = '', revision = max(revision, excluded.revision)`, key, held.profileRevision,
        );
      }
      await tx.run('INSERT OR REPLACE INTO restore_org (org, settled_at, had_skills) VALUES (?, ?, ?)', key, Date.now(), held.skillRevision > 0 ? 1 : 0);
    });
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

  // ── a Space's replicated records (P11 / D-31) ───────────────────────────

  /**
   * Apply a Space's replicated governance and membership to this device's mirror.
   *
   * The caller passes records it has **already verified** (`vta-core`'s
   * `verifySpaceRecords`, which checks the Space's own signature — the carrier is not
   * trusted). Two rules live here:
   *
   *  - **Only ever newer.** An older or equal `seq` is refused, so a replayed or
   *    out-of-order answer cannot walk a Space's rules back while this device is offline.
   *  - **The declared subset only.** Anything the envelope carried beyond thresholds,
   *    bindings and the roster is reported in `dropped` and not stored: a device is not a
   *    replica of the hub's schema.
   */
  async applySpaceMirror(records: SpaceMirrorInput, opts: { source?: string } = {}): Promise<SpaceMirrorResult> {
    const known = new Set(['v', 'did', 'seq', 'updatedAt', 'thresholds', 'bindings', 'members', 'proof']);
    const dropped = Object.keys(records as unknown as Record<string, unknown>).filter((k) => !known.has(k));

    const current = await this.#db.get<{ seq: number }>('SELECT seq FROM space_mirror WHERE space_did = ?', records.did);
    if (current && records.seq <= current.seq) return { applied: false, reason: 'older-or-equal', seq: current.seq, dropped };

    const t = now();
    await this.#db.run(
      `INSERT INTO space_mirror (space_did, seq, updated_at, applied_at, source, signer_did, thresholds, bindings, parent_did)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(space_did) DO UPDATE SET
         seq = excluded.seq, updated_at = excluded.updated_at, applied_at = excluded.applied_at,
         source = excluded.source, signer_did = excluded.signer_did, thresholds = excluded.thresholds,
         bindings = excluded.bindings, parent_did = excluded.parent_did`,
      records.did, records.seq, records.updatedAt, t, opts.source ?? 'exchange', records.proof.signerDid,
      JSON.stringify(records.thresholds), JSON.stringify(records.bindings), records.thresholds.parentCommunityDid ?? null,
    );
    // The snapshot IS the roster: replace it, so someone who left is gone.
    await this.#db.run('DELETE FROM space_mirror_member WHERE space_did = ?', records.did);
    for (const m of records.members) {
      await this.#db.run(
        'INSERT INTO space_mirror_member (space_did, member_did, role, status) VALUES (?, ?, ?, ?)',
        records.did, m.did, m.role, m.status,
      );
    }
    return { applied: true, seq: records.seq, appliedAt: t, dropped };
  }

  /** A Space's rules and roster as of the last snapshot applied here. Null when none has been. */
  async spaceMirror(did: string): Promise<SpaceMirror | null> {
    const row = await this.#db.get<{
      space_did: string; seq: number; updated_at: number; applied_at: number; source: string;
      signer_did: string; thresholds: string; bindings: string;
    }>('SELECT * FROM space_mirror WHERE space_did = ?', did);
    if (!row) return null;
    const members = await this.#db.all<{ member_did: string; role: string; status: string }>(
      'SELECT member_did, role, status FROM space_mirror_member WHERE space_did = ? ORDER BY member_did', did,
    );
    return {
      spaceDid: row.space_did,
      seq: row.seq,
      updatedAt: row.updated_at,
      appliedAt: row.applied_at,
      source: row.source,
      signerDid: row.signer_did,
      thresholds: JSON.parse(row.thresholds) as SpaceMirror['thresholds'],
      bindings: JSON.parse(row.bindings) as SpaceMirror['bindings'],
      members: members.map((m) => ({ did: m.member_did, role: m.role, status: m.status })),
    };
  }
}