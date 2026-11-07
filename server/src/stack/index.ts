/**
 * App-layer seam over the published P2P Trust Stack (`@p2p-trust-stack/*`).
 *
 * CoActOS is a Trust App on the stack: this module is the ONE place the server
 * imports the stack, so the vendored `src/` can be retired module-by-module
 * without scattering package paths through the codebase (plan §2/§3, S1).
 *
 * The stack's subpath exports resolve to full file paths (e.g.
 * `@p2p-trust-stack/core/platform/p2pts-home.js`) — not directory shorthands.
 * This seam re-exports the app-facing surface and adds CoActOS's own home
 * convention.
 */
import { join } from 'node:path';
import { resolveP2ptsHome, sanitizeAgentName } from '@p2p-trust-stack/core/platform/p2pts-home.js';

// ── Stack platform helpers (re-exported) ────────────────────────────────────
export {
  resolveP2ptsHome,
  ensureP2ptsHome,
  getP2ptsPaths,
  getVtaPaths,
  ensureVtaDir,
  listVtaAgentDirs,
  getContextPaths,
  ensureContextDir,
  sanitizeAgentName,
  loadP2ptsConfig,
  saveP2ptsConfig,
  VTA_DB_FILENAME,
  VTA_KEYSTORE_FILENAME,
  VTA_TX_DB_FILENAME,
} from '@p2p-trust-stack/core/platform/p2pts-home.js';
export type { P2ptsPaths, VtaPaths, P2ptsConfig } from '@p2p-trust-stack/core/platform/p2pts-home.js';

// ── CoActOS trust-app convention (app-layer) ────────────────────────────────

/** CoActOS's app-context id (the `contextId` on a person's VTA). */
export const COACTOS_CONTEXT_ID = 'coactos';

/**
 * Filename of the CoActOS database inside a per-org trust-app directory.
 *
 * CoActOS layout: `<P2PTS>/trust-apps/coactos/<org>/coactos.db`. This is the
 * CoActOS convention; the stack's own per-app area is `<P2PTS>/contexts/<id>/`
 * (see `getContextPaths`). One directory per organization (multi-org devices).
 */
export const COACTOS_DB_FILENAME = 'coactos.db';

/** Filesystem-safe per-org key (the stack's agent-name rule: `[A-Za-z0-9._-]`). */
export function orgKey(org: string): string {
  return sanitizeAgentName(org);
}

/** CoActOS per-org trust-app directory: `<P2PTS>/trust-apps/coactos/<org>`. */
export function trustAppDir(org: string, p2ptsHome?: string): string {
  return join(p2ptsHome ?? resolveP2ptsHome(), 'trust-apps', COACTOS_CONTEXT_ID, orgKey(org));
}

/** CoActOS per-org app database: `<P2PTS>/trust-apps/coactos/<org>/coactos.db`. */
export function trustAppDbPath(org: string, p2ptsHome?: string): string {
  return join(trustAppDir(org, p2ptsHome), COACTOS_DB_FILENAME);
}

// ── Stack DB layer (re-exported) ────────────────────────────────────────────
// The instance trust DB runs on the stack's own `DataSource` + repositories +
// migrations (schema 24). These are the seams the trust layer ports onto.
export { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
export type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
export { runDataSourceMigrations } from '@p2p-trust-stack/core/db/migrate-via-datasource.js';
export { runMigrations } from '@p2p-trust-stack/core/db/migrate.js';
export { getMigrationsDir } from '@p2p-trust-stack/core/db/migrations-dir.js';

