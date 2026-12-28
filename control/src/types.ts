import type { TenantRow } from './db.js';
import type { PushGateway } from './push-gateway.js';
import type { Releases } from './releases.js';
import type { UpdateHost } from './updates.js';

export class CtlError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export type TenantView = Omit<TenantRow, 'last_usage' | 'last_usage_at' | 'claim_key' | 'token'> & {
  usage: Record<string, unknown> | null;
  usage_at: number | null;
};

export const toView = (r: TenantRow): TenantView => ({
  domain: r.domain, project: r.project, port: r.port, org_name: r.org_name, owner_email: r.owner_email,
  email_verified: r.email_verified, status: r.status, vtn_did: r.vtn_did, claimed_at: r.claimed_at, created_at: r.created_at,
  version: r.version, pinned: r.pinned, auto_update: r.auto_update, goes_first: r.goes_first, time_zone: r.time_zone, upgraded_at: r.upgraded_at,
  usage: r.last_usage ? JSON.parse(r.last_usage) as Record<string, unknown> : null, usage_at: r.last_usage_at,
});

export interface ProvisionResult {
  domain: string;
  /** One-time setup code read back from the new instance (pre-claim). */
  setupCode?: string;
}
/** Turns a registered tenant into a running instance; returns its setup code. */
export type Provisioner = (t: TenantRow) => Promise<ProvisionResult>;

/** A freshly-opened, short-lived enrollment session, relayed from the instance. */
export interface OpenSetupSession {
  token: string;
  enrollUrl: string;
  expiresAt: string;
  qrSvg?: string;
}
/** Opens a fresh enrollment session for a tenant (relays the instance's /setup/start). */
export type SetupOpener = (project: string, orgName: string, port: number) => Promise<OpenSetupSession>;

export type EdgeSyncer = (tenants: Array<Pick<TenantRow, 'domain' | 'port'>>) => Promise<void>;

/** Recreate a tenant's server with a freshly written `.env` (rewrite .env → pull → up). An update goes through updates.ts. */
export type Upgrader = (t: TenantRow, version: string) => Promise<void>;

/** Creates/removes a tenant's public DNS record (e.g. a proxied Cloudflare A record). */
export interface DnsProvider {
  create(domain: string): Promise<void>;
  remove(domain: string): Promise<void>;
}

/** Tear a tenant down (containers, volumes, files). */
export type Destroyer = (t: Pick<TenantRow, 'domain' | 'project'>) => Promise<void>;

export interface ControlOpts {
  baseDomain?: string;
  provisioner?: Provisioner;
  edgeSync?: EdgeSyncer;
  /** Opens a fresh enrollment session (used by /claim and re-send). */
  setupOpener?: SetupOpener;
  upgrader?: Upgrader;
  /** Updates servers, with a copy to go back to. Absent = no updates. */
  updateHost?: UpdateHost;
  /** Looks for the newest release. Absent = `currentVersion` is the newest. */
  releases?: () => Promise<Releases>;
  /** Whose night it is for organizations that have not said (IANA name). */
  timeZone?: string;
  /** Tears a tenant down (containers, volumes, files) on delete. */
  destroyer?: Destroyer;
  /** Creates/removes a tenant's public DNS record. */
  dns?: DnsProvider;
  /** The version new tenants get and others are offered, unless a newer release is found. */
  currentVersion?: string;
  /** What servers from before 1.0.12 report with: one token for all. Falls back to adminToken. */
  pushToken?: string;
  /** Sends email (verification, claim links, operator notices). Absent = no-op. */
  mailer?: (to: string, subject: string, html: string) => Promise<void>;
  /** Where the operator hears about confirmed requests and claimed instances. Absent = no notices. */
  notifyEmail?: string;
  /** Public base URL for building verification links (e.g. https://sovereign.coactos.com). */
  publicUrl?: string;
  adminToken?: string;
  /** Sends to phones. Absent = phones can register, and nothing is sent. */
  push?: PushGateway;
  /** The page that says what CoActOS is, for people who end up here by mistake. */
  landingUrl?: string;
}