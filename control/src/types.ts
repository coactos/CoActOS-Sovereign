import type { TenantRow } from './db.js';

export class CtlError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export type TenantView = Omit<TenantRow, 'last_usage' | 'last_usage_at'> & {
  usage: Record<string, unknown> | null;
  usage_at: number | null;
};

export const toView = (r: TenantRow): TenantView => ({
  domain: r.domain, project: r.project, port: r.port, org_name: r.org_name, owner_email: r.owner_email,
  email_verified: r.email_verified, status: r.status, vtn_did: r.vtn_did, claimed_at: r.claimed_at, created_at: r.created_at,
  version: r.version, pinned: r.pinned, upgraded_at: r.upgraded_at,
  usage: r.last_usage ? JSON.parse(r.last_usage) as Record<string, unknown> : null, usage_at: r.last_usage_at,
});

export interface ProvisionResult {
  domain: string;
  /** One-time setup code read back from the new instance (pre-claim). */
  setupCode?: string;
}
/** Turns a registered tenant into a running instance; returns its setup code. */
export type Provisioner = (t: TenantRow) => Promise<ProvisionResult>;

/** Requests the claim link once the instance's edge route is live. */
export type SetupFetcher = (domain: string, setupCode: string, orgName: string) => Promise<string>;

export type EdgeSyncer = (tenants: Array<Pick<TenantRow, 'domain' | 'port'>>) => Promise<void>;

/** Upgrade one tenant to a target version (rewrite .env → pull → up). */
export type Upgrader = (t: TenantRow, version: string) => Promise<void>;

export interface ControlOpts {
  baseDomain?: string;
  provisioner?: Provisioner;
  edgeSync?: EdgeSyncer;
  /** Requests the claim link after the instance's edge route is live. */
  fetchSetup?: SetupFetcher;
  upgrader?: Upgrader;
  /** The latest stable image new tenants get; also the default upgrade target. */
  currentVersion?: string;
  /** Scoped token for instance pushes (claimed/usage). Falls back to adminToken. */
  pushToken?: string;
  /** Sends the email-verification link to a signup (absent = dev no-op). */
  mailer?: (email: string, verifyUrl: string) => Promise<void>;
  /** Public base URL for building verification links (e.g. https://sovereign.coactos.com). */
  publicUrl?: string;
  adminToken?: string;
}