/**
 * The CoActOS build version — the single source of truth, bumped once per
 * release and stamped everywhere: the web UI and mobile Profile, the
 * `/healthz` and `/.well-known/coactos` endpoints, and the Docker image tag.
 *
 * Keep this in sync with the root `package.json` `version` field; the
 * `check:version` script (scripts/check-version.mjs) fails if they drift.
 */
export const VERSION = '1.0.10';