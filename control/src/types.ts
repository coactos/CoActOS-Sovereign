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
  usage: r.last_usage ? JSON.parse(r.last_usage) as Record<string, unknown> : null, usage_at: r.last_usage_at,
});

export interface ProvisionResult {
  domain: string;
  setupUrl?: string;
}
/** Turns a registered tenant into a running instance; returns the claim link. */
export type Provisioner = (t: TenantRow) => Promise<ProvisionResult>;

export interface ControlOpts {
  baseDomain?: string;
  provisioner?: Provisioner;
  adminToken?: string;
}