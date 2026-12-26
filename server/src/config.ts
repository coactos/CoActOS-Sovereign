/**
 * Instance configuration, read once from the environment.
 *
 * Operators set exactly one value (COACTOS_DOMAIN). Everything else has a
 * working default for the bundled Docker Compose stack; the overrides exist for
 * local development and tests.
 */
import { join, resolve } from 'node:path';
import type { PushConfig } from './push/apns-fcm.js';

export interface Config {
  /** Public DNS name of the instance, e.g. org.example.com. */
  domain: string;
  /** Base URL devices use to reach the instance (https://<domain> unless overridden). */
  publicUrl: string;
  host: string;
  port: number;
  /** Instance data directory (the `appdata` volume): trust DB lives here. */
  dataDir: string;
  /** The SQLite app DB file (CoActOS app data — docs/plan.md §6). */
  databaseFile: string;
  /** Generated secrets (the `secrets` volume). */
  secretsDir: string;
  /** Built web app to serve (absent in development unless exported). */
  webDir: string;
  /** Public instance directory to push an opt-in org listing to. Unset = not listed. */
  directoryUrl: string | undefined;
  /** Hosting control plane the instance reports to. Unset = standalone. */
  controlUrl: string | undefined;
  controlToken: string | undefined;
  /** What the agent service signs in with here. Unset = no hosted agents. */
  agentsToken: string | undefined;
  /** Native push credentials (APNs key + FCM service account). Unset = no push. */
  push: PushConfig;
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
    databaseFile: env.COACTOS_DB_FILE?.trim() || join(dataDir, 'app.sqlite'),
    secretsDir: resolve(env.COACTOS_SECRETS_DIR ?? '/secrets'),
    webDir: resolve(env.COACTOS_WEB_DIR ?? '/app/web'),
    directoryUrl: env.COACTOS_DIRECTORY_URL?.trim().replace(/\/+$/, '') || undefined,
    controlUrl: env.COACTOS_CONTROL_URL?.trim().replace(/\/+$/, '') || undefined,
    controlToken: env.COACTOS_CONTROL_TOKEN?.trim() || undefined,
    agentsToken: env.COACTOS_AGENTS_TOKEN?.trim() || undefined,
    push: {
      apns: env.COACTOS_APNS_KEY_PATH?.trim()
        ? { keyPath: env.COACTOS_APNS_KEY_PATH.trim(), keyId: env.COACTOS_APNS_KEY_ID?.trim() ?? '', teamId: env.COACTOS_APNS_TEAM_ID?.trim() ?? '', bundleId: env.COACTOS_APNS_BUNDLE_ID?.trim() ?? '', environment: env.COACTOS_APNS_ENVIRONMENT?.trim() === 'sandbox' ? 'sandbox' : 'production' }
        : undefined,
      fcm: env.COACTOS_FCM_SERVICE_ACCOUNT_PATH?.trim()
        ? { serviceAccountPath: env.COACTOS_FCM_SERVICE_ACCOUNT_PATH.trim(), projectId: env.COACTOS_FCM_PROJECT_ID?.trim() || undefined }
        : undefined,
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
