/**
 * The CoActOS build version — the single source of truth, bumped once per
 * release and stamped everywhere: the web UI and mobile Profile, the
 * `/healthz` and `/.well-known/coactos` endpoints, and the Docker image tag.
 *
 * Keep this in sync with the root `package.json` `version` field; the
 * `check:version` script (scripts/check-version.mjs) fails if they drift.
 */
export const VERSION = '1.0.22';

/**
 * Apps and servers are updated at different times, so each works with older ones back to these.
 * Raise them only for a security fix or a change that can't be made compatible: whoever is
 * below is asked to update. An old app is supported for at least six months.
 */
export const OLDEST_APP = '1.0.9';
export const OLDEST_SERVER = '1.0.9';

/** The last release that changed the app. Nobody is told about a newer app for a release that only changed the server. */
export const NEWEST_APP = '1.0.22';

/** Below 0 when `a` is older than `b`. Anything that is not a version counts as the oldest. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => /^\d+\.\d+\.\d+/.exec(v)?.[0].split('.').map(Number) ?? [0, 0, 0];
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export type Standing = 'same' | 'app-older' | 'app-too-old' | 'server-older' | 'server-too-old';

/** How this app and an organization's server stand to each other. */
export function standing(server: { version?: string; oldestApp?: string; newestApp?: string }, app = VERSION, oldestServer = OLDEST_SERVER): Standing {
  if (server.oldestApp && compareVersions(app, server.oldestApp) < 0) return 'app-too-old';
  if (!server.version) return 'same';
  if (compareVersions(server.version, oldestServer) < 0) return 'server-too-old';
  const d = compareVersions(app, server.version);
  if (d < 0) return compareVersions(app, server.newestApp ?? server.version) < 0 ? 'app-older' : 'same';
  return d > 0 ? 'server-older' : 'same';
}
