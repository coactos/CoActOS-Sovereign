/**
 * @coactos/app-core — the CoActOS app data layer for devices (P3a).
 *
 * A device's Spaces and its asset registry, in a SQLite app DB that is separate
 * from the stack trust DB and references it by UUID/DID only. The embedded agent
 * bundles this (esbuild) and drives it over the Capacitor bridge; the UI never
 * touches SQLite. See docs/plan.md §6–§7.
 */
export { AppStore, runAppMigrations } from './store.js';
export type {
  Asset, AssetBinding, AssetKind, AssetPermission, AssetStatus, AssetVersion, NewAsset, PermissionSubject, Space, SpaceKind,
  JoinRequest, JoinRequestStatus,
  SpaceMirror, SpaceMirrorInput, SpaceMirrorResult,
  DocumentToImport, DocumentType, NewDocument, OwnAgent, OwnDocument, OwnDocumentEvent, ProfileSyncState,
  HeldByOrg, RestoreChoice, RestoreState, ItemShare, ShareContent, ShareKind, ShareStatus,
  NewSkill, Skill, SkillLevel, SkillOffer, SkillSuggestion, SkillSyncState,
} from './store.js';
export { APP_MIGRATIONS, APP_SCHEMA_VERSION } from './migrations.js';
export { KeyVault, type DeriveKey } from './key-vault.js';
export {
  backupStatus, checkRestoreWords, createBackup, proveRestoreWords, recoverInterruptedRestore, restoreFromBackup, restoreFromWords,
  setLockedDataAside, unlockWithWords,
  type BackupProfile, type ProfilesPort, type RestoreDeps, type RestoreProof, type Restored, type SavedOrg, type StackPort,
} from './device-backup.js';
