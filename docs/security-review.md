# Security review (Phase 12)

Date: 2026-09-26. Scope: the instance server (`server/`), the shared client
(`client-core/`), the device identity layer (`vta-core/`), the phone and web app
(`mobile/`), and the deployment (`deploy/`). The vendored trust stack (`src/`)
was not reviewed here; it is upstream's.

This is an internal review by the implementer, not an independent audit. Before
a production launch with real organizations, get an external review, in
particular of the end-to-end chat protocol (§7 of the plan) and the relayed
relationship ceremony (divergence D17).

## Method

- Read every route in `server/src/app.ts`: authentication, authorization in the
  service each route calls, rate limits, and what it returns.
- Searched all SQL built with string interpolation (none takes request input:
  only fixed column names, placeholders and constants).
- Reviewed token handling (`identity/tokens.ts`): HMAC-SHA256 with a
  constant-time comparison, pinned algorithm, audience and expiry checked;
  revoked contexts and unlinked browsers are refused on every request.
- Checked the served pages for script injection points and framing.
- Checked what leaves the instance (push, AI providers) and what is stored.
- `npm audit` of production dependencies.
- Tests for each fix: `server/test/security.test.ts`.

## Findings and fixes

| # | Severity | Finding | Status |
|---|---|---|---|
| S1 | Medium | `GET /signature-ceremonies/:id` returned any ceremony, with its full artifact (for example the minutes of a meeting the member was not invited to), to any signed-in member who had its id. Ids are random, so not enumerable, but it bypassed the checks the subject pages make | **Fixed:** only the signers, whoever started it, and org admins |
| S2 | Medium | `trustProxy: true` trusted `X-Forwarded-For` from anyone: with the app port reachable directly, a client could spoof its address and get around per-address limits | **Fixed:** only loopback and private networks (the stack's Caddy) may set it; configurable |
| S3 | Medium | An organization admin could point an AI provider at link-local addresses (cloud metadata at 169.254.169.254) and read fragments of the reply through "Test"; redirects were followed | **Fixed:** link-local and unspecified addresses refused after DNS resolution; redirects refused. Loopback and private addresses stay allowed on purpose (local models) |
| S4 | Low | No general limits on authenticated API use | **Fixed:** 600 requests a minute per address, 120 changes a minute per member |
| S5 | Low | Setup endpoints (`/setup/start`, `/setup/status`, `/api/v1/setup/*`) were not rate-limited. The setup code has about 100 bits, so guessing was not practical | **Fixed:** 10 attempts a minute per address |
| S6 | Low | No Content-Security-Policy, HSTS, cross-origin opener policy or permissions policy | **Fixed:** strict CSP on every page (scripts only from the instance, the setup page's one inline script allowed by its hash), HSTS on HTTPS, `same-origin` opener policy, camera for the app only. A test caught that the setup script's hash first included a stray newline, which would have broken setup in browsers |
| S7 | Info | No audit trail of changes or sign-in attempts | **Added:** audit log (route, ids, who, address, outcome; never bodies), readable by org admins, kept a year |
| S8 | Info | Backups had no tooling, and nothing stopped them being committed | **Added:** `deploy/backup.sh` / `restore.sh` (tested end to end on the Docker stack), backups ignored by git and written with owner-only permissions |

Found earlier, during Phase 11 live testing and already fixed: concurrent
connection steps could collide on the phone's database ("database is locked");
they are now serialized.

## Reviewed and accepted (by design)

- **Transparency inside the organization:** decisions, their records, votes
  (not anonymous ballots), agreements and metrics are visible to every member.
  Private tensions, chat, AI drafting conversations, notifications and the
  audit log are not.
- **Organization admins are trusted operators** of their own instance: they set
  AI providers (and may point them at private addresses), read the audit log,
  and can always change governance rules.
- **Secrets are world-readable inside the containers** (`0644`), because the
  Postgres container reads its password as a non-root user; the volume is
  mounted only into this stack's containers.
- **AI provider keys** are encrypted with a key derived from the session secret:
  replacing the session secret makes them unreadable (admins re-enter them).
- **Chat metadata** (who talks to whom, when) is visible to the operator; content
  is not. Push notifications carry no content.
- **Bearer tokens, no cookies**, so cross-site request forgery does not apply;
  no CORS headers are sent, so other sites cannot read API responses.

## Dependencies

`npm audit --omit=dev`: the server's production dependencies have no known
advisories. The app's Expo toolchain has 13 moderate findings from two
packages: `decode-uri-component` (denial of service on malformed percent
encoding, which can only hang the person's own app) and `uuid` (a buffer bounds
check in v3/v5/v6 with a caller-supplied buffer, a mode this code does not use).
Both clear with an Expo update; not applied here (it changes the app's
dependencies).

## Recommended before production

1. An external security review, especially of chat (Sender Keys over HPKE) and
   the relayed relationship ceremony.
2. Update the Expo toolchain to clear the two advisories.
3. Monitoring: alert on repeated 401/403/429 in the audit log and on `/healthz`.
4. Off-site, encrypted, tested backups (see `deploy/README.md`).
