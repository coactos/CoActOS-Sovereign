/**
 * Best-effort pushes from an instance to its hosting control plane (Phase 6).
 * The instance reports when it is claimed (with its org DID) and a periodic
 * usage digest for metering. Failures are logged, never fatal.
 */
import type { Db } from '../db/sqlite.js';

export interface ControlPlaneConfig {
  url: string | undefined;
  token: string | undefined;
}

async function push(cfg: ControlPlaneConfig, path: string, body: unknown): Promise<void> {
  if (!cfg.url) return;
  try {
    const res = await fetch(`${cfg.url.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.warn(`[control] push ${path} failed (${res.status})`);
  } catch (err) {
    console.warn(`[control] push ${path} unreachable: ${(err as Error).message}`);
  }
}

export function pushClaimed(cfg: ControlPlaneConfig, domain: string, vtnDid: string): Promise<void> {
  return push(cfg, `/api/v1/tenants/${encodeURIComponent(domain)}/claimed`, { vtnDid });
}

export function pushUsage(cfg: ControlPlaneConfig, domain: string, digest: Record<string, unknown>): Promise<void> {
  return push(cfg, '/api/v1/tenant-usage', { domain, digest });
}

/** The signals the operator asked for first; extend this digest freely (storage, AI). */
export async function computeUsageDigest(db: Db): Promise<Record<string, unknown>> {
  const members = Number((await db.query("SELECT count(*) AS n FROM app.members WHERE kind = 'human'")).rows[0]?.n ?? 0);
  const admins = Number((await db.query('SELECT count(*) AS n FROM app.members WHERE is_org_admin')).rows[0]?.n ?? 0);
  return { memberCount: members, adminCount: admins };
}