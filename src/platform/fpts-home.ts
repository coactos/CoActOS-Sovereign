/**
 * FPTS_HOME — platform-aware resolution of the user-level data directory
 * for the First Person Trust Stack.
 *
 * ## Resolution Priority
 *
 * 1. Environment variable `FPTS_HOME` (overrides all)
 * 2. Platform default:
 *
 *    | Platform | Default Path                                                      |
 *    |----------|-------------------------------------------------------------------|
 *    | macOS    | ~/Library/Application Support/FPTS/                               |
 *    | Linux    | ~/.fpts/ (respects $XDG_DATA_HOME if set: $XDG_DATA_HOME/fpts/)   |
 *    | Windows  | %APPDATA%/FPTS/                                                   |
 *    | iOS      | App Group container `group.com.fpts.shared` (stub)                |
 *    | Android  | Context.getFilesDir() (stub)                                      |
 *
 * ## Directory Structure
 *
 * After `ensureFptsHome()` returns, the following structure exists:
 *
 * ```
 * FPTS_HOME/
 * ├── vta/                    ← ONE per user per device (local cache of VTA identity)
 * │   ├── fpts-keystore.db   ← Root keypairs (Argon2id + AES-256-GCM encrypted)
 * │   └── fpts-database.db   ← Local cache of shared identity data
 * ├── contexts/              ← Per-app per-device derived context data
 * ├── names/                 ← Local alsoKnownAs → DID resolution cache
 * └── config.yaml            ← FPTS configuration
 * ```
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';

// ---------------------------------------------------------------------------
// Platform detection
// ---------------------------------------------------------------------------

/** Platform identifiers derived from `process.platform` and extended context. */
export type FptsPlatform = 'macos' | 'linux' | 'windows' | 'ios' | 'android' | 'unknown';

/**
 * Detect the current platform.
 * Node.js provides `process.platform` for darwin/linux/win32;
 * mobile stubs return the platform name directly.
 */
export function detectPlatform(): FptsPlatform {
  const p = process.platform as string;
  if (p === 'darwin') return 'macos';
  if (p === 'linux') return 'linux';
  if (p === 'win32') return 'windows';
  if (p === 'ios') return 'ios';
  if (p === 'android') return 'android';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// FPTS_HOME resolution
// ---------------------------------------------------------------------------

/**
 * Resolve FPTS_HOME from environment variable or platform default.
 * Does NOT create directories — call `ensureFptsHome()` for that.
 */
export function resolveFptsHome(): string {
  // 1. Environment variable override.
  const env = process.env.FPTS_HOME;
  if (env && env.trim().length > 0) {
    return env.trim();
  }

  const platform = detectPlatform();

  // 2. Platform defaults.
  switch (platform) {
    case 'macos':
      return join(homedir(), 'Library', 'Application Support', 'FPTS');

    case 'linux': {
      const xdg = process.env.XDG_DATA_HOME;
      if (xdg && xdg.trim().length > 0) {
        return join(xdg.trim(), 'fpts');
      }
      return join(homedir(), '.fpts');
    }

    case 'windows': {
      const appData = process.env.APPDATA;
      if (appData && appData.trim().length > 0) {
        return join(appData.trim(), 'FPTS');
      }
      // Fallback: construct from homedir.
      return join(homedir(), 'AppData', 'Roaming', 'FPTS');
    }

    case 'ios':
      // On iOS, databases and keystores live in distinct locations
      // (Keychain for secrets, App Group container for databases).
      // This stub returns a sensible default for development; real
      // iOS integration requires native bridge.
      return join(homedir(), '.fpts');

    case 'android':
      // Android Keystore + EncryptedSharedPreferences handle secrets;
      // this stub returns a sensible default for development.
      return join(homedir(), '.fpts');

    default:
      return join(homedir(), '.fpts');
  }
}

// ---------------------------------------------------------------------------
// Subdirectory paths
// ---------------------------------------------------------------------------

/**
 * Well-known subdirectory paths within FPTS_HOME.
 * Computed from `resolveFptsHome()` unless overridden.
 */
export interface FptsPaths {
  /** The root FPTS_HOME directory (e.g., ~/Library/Application Support/FPTS). */
  fptsHome: string;
  /** VTA identity directory: FPTS_HOME/vta/ */
  vtaDir: string;
  /** Root keystore database: FPTS_HOME/vta/fpts-keystore.db */
  vtaKeystorePath: string;
  /** Shared identity cache database: FPTS_HOME/vta/fpts-database.db */
  vtaDbPath: string;
  /** Per-app context directory: FPTS_HOME/contexts/ */
  contextsDir: string;
  /** Name resolution cache directory: FPTS_HOME/names/ */
  namesDir: string;
  /** Name resolution cache database: FPTS_HOME/names/name-cache.db */
  nameCachePath: string;
  /** FPTS config file: FPTS_HOME/config.yaml */
  configPath: string;
}

/**
 * Compute all well-known paths under FPTS_HOME.
 *
 * @param fptsHome  Optional override for the root directory.
 *                  Passed through to `resolveFptsHome()` if not provided.
 */
export function getFptsPaths(fptsHome?: string): FptsPaths {
  const home = fptsHome ?? resolveFptsHome();
  const vtaDir = join(home, 'vta');
  return {
    fptsHome: home,
    vtaDir,
    vtaKeystorePath: join(vtaDir, 'fpts-keystore.db'),
    vtaDbPath: join(vtaDir, 'fpts-database.db'),
    contextsDir: join(home, 'contexts'),
    namesDir: join(home, 'names'),
    nameCachePath: join(home, 'names', 'name-cache.db'),
    configPath: join(home, 'config.yaml'),
  };
}

// ---------------------------------------------------------------------------
// Directory creation
// ---------------------------------------------------------------------------

/**
 * Ensure the full FPTS_HOME directory structure exists.
 *
 * Creates (if they don't already exist):
 * - FPTS_HOME/
 * - FPTS_HOME/vta/
 * - FPTS_HOME/contexts/
 * - FPTS_HOME/names/
 *
 * Idempotent — safe to call multiple times.
 *
 * @param fptsHome  Optional override for the root directory.
 * @returns The resolved FPTS_HOME path.
 */
export function ensureFptsHome(fptsHome?: string): string {
  const home = fptsHome ?? resolveFptsHome();

  mkdirSync(home, { recursive: true });
  mkdirSync(join(home, 'vta'), { recursive: true });
  mkdirSync(join(home, 'contexts'), { recursive: true });
  mkdirSync(join(home, 'names'), { recursive: true });

  return home;
}

// ---------------------------------------------------------------------------
// Context-specific paths
// ---------------------------------------------------------------------------

/**
 * Compute paths for a specific app context.
 *
 * @param contextId  The context identifier (e.g., "agent-tui", "fiduciary-ai").
 * @param fptsHome   Optional FPTS_HOME override.
 */
export function getContextPaths(
  contextId: string,
  fptsHome?: string,
): {
  contextDir: string;
  keystorePath: string;
  dbPath: string;
} {
  const paths = getFptsPaths(fptsHome);
  const contextDir = join(paths.contextsDir, contextId);
  return {
    contextDir,
    keystorePath: join(contextDir, 'context-keystore.db'),
    dbPath: join(contextDir, 'context-database.db'),
  };
}

/**
 * Ensure a specific context directory tree exists.
 *
 * Creates (if they don't already exist):
 * - FPTS_HOME/contexts/<contextId>/
 *
 * Idempotent — safe to call multiple times.
 *
 * @param contextId  The context identifier.
 * @param fptsHome   Optional FPTS_HOME override.
 * @returns The context directory path.
 */
export function ensureContextDir(
  contextId: string,
  fptsHome?: string,
): string {
  const { contextDir } = getContextPaths(contextId, fptsHome);
  mkdirSync(contextDir, { recursive: true });
  return contextDir;
}

// ---------------------------------------------------------------------------
// Config YAML (minimal)
// ---------------------------------------------------------------------------

/**
 * Shape of the FPTS config.yaml file.
 * In the full implementation this will be a comprehensive config schema;
 * for Phase 1 we define the minimum set of fields.
 */
export interface FptsConfig {
  bootstrap_urls: string[];
  default_vta_name: string;
  utility_server_url: string;
  passphrase_session_timeout_sec: number;
}

const DEFAULT_CONFIG: FptsConfig = {
  bootstrap_urls: [],
  default_vta_name: '',
  utility_server_url: '',
  passphrase_session_timeout_sec: 900,
};

/**
 * Load FPTS config from FPTS_HOME/config.yaml.
 * Returns defaults for any missing fields.
 */
export function loadFptsConfig(fptsHome?: string): FptsConfig {
  const configPath = join(fptsHome ?? resolveFptsHome(), 'config.yaml');

  if (!existsSync(configPath)) {
    return { ...DEFAULT_CONFIG };
  }

  try {
    const raw = readFileSync(configPath, 'utf-8');
    // Minimal YAML parsing — for Phase 1 we support a flat key: value format.
    // A full YAML parser (e.g., `yaml` npm package) should replace this
    // when config complexity grows.
    const parsed = parseSimpleYaml(raw);
    return {
      bootstrap_urls: parseStringArray(parsed.bootstrap_urls) ?? DEFAULT_CONFIG.bootstrap_urls,
      default_vta_name: typeof parsed.default_vta_name === 'string'
        ? parsed.default_vta_name
        : DEFAULT_CONFIG.default_vta_name,
      utility_server_url: typeof parsed.utility_server_url === 'string'
        ? parsed.utility_server_url
        : DEFAULT_CONFIG.utility_server_url,
      passphrase_session_timeout_sec: typeof parsed.passphrase_session_timeout_sec === 'number'
        ? parsed.passphrase_session_timeout_sec
        : DEFAULT_CONFIG.passphrase_session_timeout_sec,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * Save FPTS config to FPTS_HOME/config.yaml.
 */
export function saveFptsConfig(config: FptsConfig, fptsHome?: string): void {
  const configPath = join(fptsHome ?? resolveFptsHome(), 'config.yaml');

  const lines: string[] = [
    '# FPTS Configuration',
    '# See docs/one-scid-many-apps-architecture.md §1.3',
    '',
    `bootstrap_urls:`,
  ];
  for (const url of config.bootstrap_urls) {
    lines.push(`  - ${url}`);
  }
  lines.push(`default_vta_name: "${config.default_vta_name}"`);
  lines.push(`utility_server_url: "${config.utility_server_url}"`);
  lines.push(`passphrase_session_timeout_sec: ${config.passphrase_session_timeout_sec}`);
  lines.push('');

  writeFileSync(configPath, lines.join('\n'), 'utf-8');
}

// ---------------------------------------------------------------------------
// Minimal YAML parser (flat key: value only)
// ---------------------------------------------------------------------------

function parseSimpleYaml(raw: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let currentKey = '';

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    // Array item: "- value"
    const arrayMatch = trimmed.match(/^-\s+(.+)$/);
    if (arrayMatch && currentKey) {
      // Lazily initialize array if this is the first array item for this key.
      if (!Array.isArray(result[currentKey])) {
        result[currentKey] = [];
      }
      const arr = result[currentKey] as string[];
      arr.push(arrayMatch[1].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'));
      continue;
    }

    // Key: value (value is optional for empty keys like `bootstrap_urls:`)
    const kvMatch = trimmed.match(/^(\w[\w_]*)\s*:\s*(.*)$/);
    if (kvMatch) {
      const key = kvMatch[1];
      const rawValue = kvMatch[2].trim();
      currentKey = key;

      // Remove surrounding quotes.
      const val = rawValue.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

      // Empty string value → prepare for array items.
      if (val === '') {
        result[key] = []; // Will be populated by array items on subsequent lines.
        continue;
      }

      // Try numeric parsing.
      const num = Number(val);
      if (!Number.isNaN(num)) {
        result[key] = num;
      } else if (val === 'true' || val === 'false') {
        result[key] = val === 'true';
      } else {
        result[key] = val;
      }
    }
  }

  return result;
}

function parseStringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return undefined;
}

// ---------------------------------------------------------------------------
// Existing data migration
// ---------------------------------------------------------------------------

/**
 * Check for legacy agent-app/data/ directory and offer migration info.
 *
 * If `agent-app/data/` exists and `FPTS_HOME/vta/` does not yet have data,
 * this function logs instructions for manual migration. Automatic migration
 * of encrypted keystore data is risky and should be user-initiated.
 *
 * @param agentAppRoot  Path to the agent-app directory (e.g., join(__dirname, '..')).
 * @param fptsHome      Optional FPTS_HOME override.
 * @returns true if legacy data was detected, false otherwise.
 */
export function detectLegacyData(
  agentAppRoot: string,
  fptsHome?: string,
): boolean {
  const legacyDbPath = join(agentAppRoot, 'data', 'agent-database.db');
  const legacyKeyPath = join(agentAppRoot, 'data', 'agent-keystore.db');
  const paths = getFptsPaths(fptsHome);

  const hasLegacyData = existsSync(legacyDbPath);
  const hasLegacyKeystore = existsSync(legacyKeyPath);
  const hasNewData = existsSync(paths.vtaDbPath) || existsSync(paths.vtaKeystorePath);

  if ((hasLegacyData || hasLegacyKeystore) && !hasNewData) {
    console.log('[FPTS] Legacy agent-app/data/ detected.');
    console.log('[FPTS] To migrate, copy your data files:');
    console.log(`  cp ${legacyDbPath} ${paths.vtaDbPath}`);
    console.log(`  cp ${legacyKeyPath} ${paths.vtaKeystorePath}`);
    console.log(`[FPTS] Or set FPTS_HOME to your existing data directory.`);
    return true;
  }

  return false;
}