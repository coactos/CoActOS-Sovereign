/**
 * Servers that update themselves at night. When one is due is decided here; the update itself is the
 * same as after a press of the button (updates.ts).
 *
 * A release waits a day, except on the servers that go first. If it does not start on one server, it
 * is not tried on any other until it worked there or a newer one is out. Security releases don't wait,
 * and an organization can't turn them off.
 */
import type { TenantRow } from './db.js';
import { compare, type Release } from './releases.js';

/** From two to five at night, on the clock of the organization. */
const FROM_HOUR = 2;
const TO_HOUR = 5;
const DAY_MS = 24 * 3_600_000;
/** After the new version could not be fetched, which changes nothing: not again in the same night. */
const AGAIN_S = 12 * 3600;

export function isTimeZone(z: unknown): z is string {
  if (typeof z !== 'string' || !z || z.length > 64) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; }
}

export function isNight(zone: string, now: number): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(now));
  return hour >= FROM_HOUR && hour < TO_HOUR;
}

export interface LastUpdate { domain: string; to_version: string; state: string; step: string; ended_at: number | null }

/** The server that is to be updated now, if any. One at a time: how it goes decides about the next. */
export function nextAtNight(q: { tenants: TenantRow[]; jobs: LastUpdate[]; newest: string; /** When this service first saw it. */ since: number; releases: Release[]; zone: string; now: number }): TenantRow | null {
  if (q.jobs.some((j) => j.state === 'running')) return null;
  const known = (j: LastUpdate) => q.tenants.some((t) => t.domain === j.domain);
  if (q.jobs.some((j) => known(j) && j.to_version === q.newest && j.state === 'failed' && j.step === 'back')) return null;
  return q.tenants.find((t) => {
    if ((t.status !== 'active' && t.status !== 'pending_claim') || t.pinned || compare(q.newest, t.version) <= 0) return false;
    const security = q.releases.some((r) => r.security && compare(r.version, t.version) > 0 && compare(r.version, q.newest) <= 0);
    if (!security && (!t.auto_update || (!t.goes_first && q.now - q.since < DAY_MS))) return false;
    if (!isNight(t.time_zone ?? q.zone, q.now)) return false;
    const last = q.jobs.find((j) => j.domain === t.domain);
    return !(last?.state === 'failed' && last.to_version === q.newest && q.now / 1000 - (last.ended_at ?? 0) < AGAIN_S);
  }) ?? null;
}
