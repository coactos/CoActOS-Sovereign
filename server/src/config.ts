/**
 * Instance configuration, read once from the environment.
 *
 * Operators set exactly one value (COACTOS_DOMAIN). Everything else has a
 * working default for the bundled Docker Compose stack; the overrides exist for
 * local development and tests.
 */
import { join, resolve } from 'node:path';

export interface Config {
  /** Public DNS name of the instance, e.g. org.example.com. */
  domain: string;
  /** Base URL devices use to reach the instance (https://<domain> unless overridden). */
  publicUrl: string;
  host: string;
  port: number;
  /** Instance data directory (the `appdata` volume): trust DB lives here. */
  dataDir: string;
  /** App DB engine: `sqlite` (default) or `postgres` (legacy). */
  dbKind: 'sqlite' | 'postgres';
  /** The SQLite app DB file (when `dbKind` is sqlite). */
  databaseFile: string;
  /** Generated secrets (the `secrets` volume). */
  secretsDir: string;
  /** Full Postgres URL; when unset it is built from PG* settings + the generated password. */
  databaseUrl: string | undefined;
  pg: { host: string; port: number; user: string; database: string };
  /** Built web app to serve (absent in development unless exported). */
  webDir: string;
  /** The org's attached trust hub (utility server) — Option A. Unset = standalone. */
  trustHub: TrustHubConfig;
}

/**
 * Option A: CoActOS's app service runs *alongside* the org's utility server (the
 * VTN hub). The app service owns app-only data; **all trust** goes through the
 * hub via the stack (TSP/libp2p). See docs/utility-server-integration.md.
 */
export interface TrustHubConfig {
  /** Base URL of the org's utility server, e.g. `http://hub:8787`. Unset = standalone. */
  url: string | undefined;
  /** The VTN this instance is attached to (a label; the hub knows its own VTN). */
  vtn: string | undefined;
}

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required (set it in .env)`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const domain = (env.COACTOS_DOMAIN?.trim() || required('COACTOS_DOMAIN')).toLowerCase();
  const dataDir = resolve(env.COACTOS_DATA_DIR ?? '/data');
  return {
    domain,
    publicUrl: (env.COACTOS_PUBLIC_URL?.trim() || `https://${domain}`).replace(/\/+$/, ''),
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 3000),
    dataDir,
    dbKind: (env.COACTOS_DB?.trim().toLowerCase() === 'postgres' ? 'postgres' : 'sqlite'),
    databaseFile: env.COACTOS_DB_FILE?.trim() || join(dataDir, 'app.sqlite'),
    secretsDir: resolve(env.COACTOS_SECRETS_DIR ?? '/secrets'),
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    webDir: resolve(env.COACTOS_WEB_DIR ?? '/app/web'),
    pg: {
      host: env.PGHOST ?? 'postgres',
      port: Number(env.PGPORT ?? 5432),
      user: env.PGUSER ?? 'coactos',
      database: env.PGDATABASE ?? 'coactos',
    },
    trustHub: {
      url: env.COACTOS_TRUST_HUB_URL?.trim().replace(/\/+$/, '') || undefined,
      vtn: env.COACTOS_TRUST_HUB_VTN?.trim() || undefined,
    },
  };
}

export function trustDbPath(config: Config): string {
  return join(config.dataDir, 'trust', 'instance-trust.db');
}
