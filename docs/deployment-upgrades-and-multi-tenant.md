# Deployment: upgrades, multi-instance, and hosting

> **Scope.** This documents the **current, standalone** deployment model — the
> three-service Docker Compose stack in `deploy/` (init / app / caddy) with
> **SQLite** data, and the **Expo** mobile app whose identity layer is `vta-core`.
> It records the steps to (1) version things so upgrades never touch data,
> (2) run several instances on one host, and (3) grow toward hosting-as-a-service.
>
> The repo's future direction is the **utility-server hub** (CoActOS as a Layer‑5
> trust app, `docs/utility-server-integration.md`, `docs/updates-plan-2026-11-06.md`
> §23–§29). That will change the *trust* topology, not the upgrade/data and
> multi-instance fundamentals below — those carry over. Where it matters, this
> document calls out the delta.

## 1. The two invariants that make upgrades safe

Everything else follows from two facts already true of the code.

### 1.1 Docker: image = code, volumes = data

| What | Lives in | Replaced by an upgrade? |
|---|---|---|
| Server code, web UI, migrations, client/vta libraries | the image | ✅ yes |
| Org data — app SQLite DB + trust DB + chat ciphertext | `appdata` volume | ❌ no |
| Secrets — session secret, community-key secret, setup code | `secrets` volume | ❌ no |

`docker compose up -d` **recreates containers** (new image) but **re-attaches the
same named volumes**. "Rebuild" vs "pull" is only *where the image comes from* —
neither touches data. The **only** data-destroying command is `docker compose down -v`.

### 1.2 Mobile: identity lives in the app sandbox

The VTA + private keys live only on the device, in `expo-secure-store` (iOS
Keychain / Android Keystore), `expo-sqlite`, and Capacitor secure storage. App
data persists across a version update **iff**:

1. the **`applicationId`** (Android) / **`bundleIdentifier`** (iOS) is unchanged;
2. it is installed as an **update** (never uninstall → reinstall);
3. the **Android signing keystore** and **iOS team/provisioning** are unchanged.

The backstop is the **24-word recovery phrase**: the VTA is derived
deterministically from it (`seedFromMnemonic`), so the same phrase always
regenerates the same DID, and a member can restore on any device and re-link to
the org. Key loss is only permanent if *both* the device *and* the phrase are lost.

### 1.3 Migrations are the one allowed data change

Migrations run automatically at startup (`server/src/index.ts` → `migrate()`),
tracked by **filename** in `schema_migrations`. The rule for a persistent database
is: **only ever add new migration files; never edit an applied one** (edits to
already-applied files are silently skipped). Migrations are additive and
data-preserving — this is the "exception" the rest of the rules exist to keep
exception-*only*.

## 2. Versioning parameters to add

Nothing here is behaviour-changing; these are the pins and labels that make the
invariants in §1 operational.

### 2.1 Docker image version

- `deploy/.env` pins `COACTOS_VERSION`; the compose image is
  `ghcr.io/coactos/coactos-instance:${COACTOS_VERSION}`. **Pin it** (e.g. `1.0.1`)
  and stop using `latest` for anything you care about.
- CI (`.github/workflows/ci.yml`) builds **one image per release** and pushes it to
  **GHCR (private)**, tagged `:<version>`, `:<sha>` and `:latest`. Servers run
  `docker login ghcr.io` once (read-only token) and then `docker compose pull` the
  tag — they never rebuild.

### 2.2 A single source-of-truth version constant

**Implemented.** `client-core/src/version.ts` exports `VERSION` (repo-wide SemVer;
`npm run check:version` guards it against the root `package.json`). It is surfaced in:

- `GET /healthz` and `GET /.well-known/coactos` (`version` + `gitSha`),
- the web UI Profile screen (`CoActOS <version>`),
- the server startup log (`[instance] CoActOS <version> … · app schema: N migration(s)`).

The same value is the image tag and the git tag, so "UI says X" ↔ "image says X"
↔ "tag X" are one thing.

### 2.3 Mobile/device build identifiers

The device app is a **Capacitor shell** (`device-shell/`, app id
`org.coactos.sovereign`), not an Expo/EAS binary; `mobile/` is the UI source
exported into the shell's WebView and served to browsers by the instance. The
native identifiers are already frozen:

- `capacitor.config.json` `appId`, Android `applicationId`, and iOS
  `PRODUCT_BUNDLE_IDENTIFIER` are all `org.coactos.sovereign` — **never change them**.
- Android `versionName`/`versionCode` and iOS `MARKETING_VERSION`/
  `CURRENT_PROJECT_VERSION` are driven from `VERSION` by `npm run sync:device-version`.

Release matrix (full runbook in `docs/mobile-release.md`):

| Change type | Channel | Data impact |
|---|---|---|
| UI-only | web export (server image for browsers, or a shell release) | none (identity lives in native storage) |
| Native / agent code | Capacitor shell release (same ID + signing) | none (update install) |

## 3. Upgrade runbooks

### 3.1 Server (Docker)

Already in `deploy/README.md` §"Upgrades"; restated with the versioning in §2:

```bash
cd deploy
./backup.sh                                  # app SQLite + trust DB + secrets
docker login ghcr.io                         # once per host, with a read-only token
docker compose pull                          # fetch the pinned tag
docker compose up -d                         # recreate with new image, keep volumes
docker compose logs app | grep "CoActOS"     # confirm version + migrations ran
```

- Rollback = set `COACTOS_VERSION` back and `pull && up -d` (migrations must be
  backward-compatible; prefer additive-only).
- The **web UI is baked into the server image** (`expo export`), so any web change
  ships with the server image; a mobile-only change needs no server deploy.

### 3.2 Mobile/device

- UI-only change: rebuild the web export and ship it either with a server image
  (browsers) or in a shell release. Identity is in native storage, so an
  **update install** (same bundle id + signing) never touches it.
- Native / embedded-agent change: `npm run build:web`, then a `device-shell`
  `android:build` / `ios:build`, distributed as an update (Play / TestFlight with
  the same bundle id). Never prompt users to uninstall. See `docs/mobile-release.md`.

## 4. Multiple instances on one host

Goal: one server, several CoActOS instances, each at its own URL with its own
organization and its own isolated data. **Status: implemented** — the blockers
below are resolved by `deploy/docker-compose.yml` and the shared edge in `deploy/edge/`.

### 4.1 What changes per instance

- `name: ${COMPOSE_PROJECT_NAME:-coactos}` — each instance is its own Compose
  project (its own volumes/network) via `COMPOSE_PROJECT_NAME`.
- The app loopback is `127.0.0.1:${APP_PORT:-3000}:3000` — each instance gets its
  own `APP_PORT`.
- A shared **edge Caddy** (`deploy/edge/`, its own compose project) terminates TLS
  for all domains and routes `Host:` → `host.docker.internal:<APP_PORT>`; each
  instance's own `caddy` service remains for the single-instance case.

### 4.2 Target shape — one shared edge, N app containers

```
                        ┌────────────── host ───────────────────────────────┐
  *.example.com ──────► │  edge caddy (80/443, all domains + Cloudflare certs)│
                        │      │   routes by Host:                          │
                        │      ├─► 127.0.0.1:3001  instance A (appdata-a, secrets-a)
                        │      ├─► 127.0.0.1:3002  instance B (appdata-b, secrets-b)
                        │      └─► …                                          │
                        └────────────────────────────────────────────────────┘
```

In place (see `deploy/edge/README.md`):

1. **Project name + loopback port** are parameterized in `deploy/docker-compose.yml`
   (`COMPOSE_PROJECT_NAME`, `APP_PORT`).
2. **Per-instance `.env`** — one `deploy` copy (or `instances/<tenant>/.env`), each
   with its own `COMPOSE_PROJECT_NAME`, `COACTOS_DOMAIN`, `COACTOS_PUBLIC_URL`,
   `COACTOS_VERSION` and `APP_PORT`.
3. **Shared edge** — `deploy/edge/` fronts all domains with Cloudflare Origin
   Certificates (`deploy/certs/<domain>.pem/.key`) and routes each hostname to its
   app loopback. Because instances bind `127.0.0.1` on the host, the edge reaches
   them as `host.docker.internal:<port>`:

   ```
   tenant-a.coactos.com {
       tls /etc/caddy/certs/tenant-a.coactos.com.pem /etc/caddy/certs/tenant-a.coactos.com.key
       reverse_proxy host.docker.internal:3001
   }
   ```

   No Let's Encrypt anywhere, so there is no rate-limit risk at scale.
4. **Isolation holds** — each instance = separate `appdata` + `secrets` volumes and
   its own one-shot `init` (unique setup code); the loopback port + edge route are
   the only coupling.

### 4.3 Per-instance operations

```bash
# per instance — start only init + app (the shared edge fronts them):
COMPOSE_PROJECT_NAME=coactos-tenant-a APP_PORT=3001 docker compose -p coactos-tenant-a up -d init app
docker compose -p coactos-tenant-a logs app | grep "Setup code"   # hand to the tenant
COMPOSE_PROJECT_NAME=coactos-tenant-a ./backup.sh                 # per-project backup (project-scoped)
```

## 5. Hosting-as-a-service (multi-tenant)

Multi-instance (§4) is the substrate. Hosting adds a provisioning/orchestration
layer + business concerns. Steps, in order:

1. **Provision a tenant** (scripted, idempotent): allocate a loopback port and
   `COMPOSE_PROJECT_NAME`; write the tenant `.env` (domain, public URL, version);
   `docker compose -p <tenant> up -d` (init generates its own secrets + setup
   code); add the domain + Cloudflare DNS record + origin cert to the edge Caddy
   and reload; surface the one-time `setup` link to the customer (their founding
   admin claims it on the phone — that binds the org to the instance).
2. **Lifecycle per tenant:** stop/suspend, archive, delete (`down -v` only when
   deleting a tenant on purpose), and per-project `backup.sh` on a schedule.
3. **Limits & health:** per-`app` container resource limits
   (`deploy.resources.limits`: CPU/memory); aggregate `/healthz` per instance into
   a status page/alerting.
4. **Security separation:** one public surface (the edge), per-tenant loopback +
   volumes, per-instance secrets; keep each `app` non-privileged and
   CPU/memory-capped so a compromised tenant's blast radius is its own volume.
5. **Billing/metering:** each instance already pushes a **usage digest**
   (`POST /api/v1/tenant-usage`: `memberCount`, `adminCount`, …) to the control
   plane, which stores it per tenant. Extend the digest (AI usage, storage) and map
   tenants → plan when pricing is decided.
6. **Control plane (implemented):** the standalone `control/` service — a tenant
   registry, provisioning (`provisionTenant` → `docker compose up`), lifecycle
   (suspend/resume/delete), rolling upgrades (auto + per-tenant pin), edge-Caddy
   regeneration, a self-service signup/verify/approve flow, a usage-digest ingest
   for metering, and an admin dashboard. See §8.
7. **Licensing:** CoActOS is `AGPL-3.0-only OR LicenseRef-CoActOS-Commercial`
   (`LICENSE`, `COMMERCIAL-LICENSE.md`). Selling a hosted service requires the
   **commercial** track. When the future **utility-server hub** ships, note it is
   `AGPL-3.0-only` — its own source-offer/commercial considerations
   (`docs/utility-server-integration.md`).

### 5.1 What changes when the utility-server hub lands (future)

`docs/utility-server-integration.md` and `plan.md` §8 target: one org = one VTN on
a **utility-server** hub, CoActOS as a Layer‑5 app service alongside it. Under that
model, each tenant = a hub (+ YugabyteDB/Postgres) + a CoActOS app service + its
app DB, instead of today's standalone `appdata`. The multi-instance and
provisioning structure above is unchanged in shape — it just gains a hub service
per tenant. This document describes the current standalone path and the
multi-tenant operating model that both paths share; it does not replace that plan.

## 6. Decisions made (2026)

1. **Versioning scheme** — single repo-wide **SemVer**, starting at `1.0.0`
   (`client-core/src/version.ts`); the device app, image and git tag all follow it.
2. **Registry** — **GHCR**, **private** with a read-only token on servers; image
   `ghcr.io/coactos/coactos-instance`.
3. **Port allocation** — per-tenant `APP_PORT` (3001…N), allocated by the control
   plane (`alloc.ts`) and written to the tenant `.env`.
4. **Edge proxy** — **Caddy** (`deploy/edge/`), Cloudflare origin certs, no Let's
   Encrypt.
5. **Repo layout** — a single compose file driven by `COMPOSE_PROJECT_NAME` /
   `APP_PORT`.
6. **Backup policy** — per-project `./backup.sh`; `./offsite-backup.sh` tar+gzip →
   `age`-encrypt → Cloudflare R2 (private key off-host) with retention, and
   `./offsite-restore.sh` to restore.

Still open (tracked separately): **pricing/monetization** (metering is in place —
see §5 step 5) and a real email provider for signup verification (the `mailer` is
injectable in `control/`). The **instance directory** (`directory/`) and the
**hosting control plane** (`control/`) are implemented — see §7 and §8.

## 7. Public instance directory (implemented)

A **standalone service** (`directory/`) — a registry with a SQLite DB of opted-in
org listings. An org admin toggles listing from the instance; the instance signs
the listing with the org's credential-issuer (`did:peer:4`) key and pushes it to
`COACTOS_DIRECTORY_URL` (`POST /api/v1/listings`, `listed: true` → listed,
`listed: false` → de-listed). The registry verifies every signature against the
signer's DID — an **index, never an authority** — and serves `GET /api/v1/directory`
plus a public HTML page. There is **no crawling**: instances push on toggle. It is
deployed from git on CoActOS's own host (`directory/docker-compose.yml`), not via
the image registry.

## 8. Hosting control plane (implemented)

The `control/` service (standalone Fastify + SQLite, like `directory/`) owns the
tenant registry and the hosted-service operations from §5: `provisionTenant`
(allocates port/project, writes `instances/<tenant>/.env`, `docker compose -p
<tenant> up -d init app`, regenerates the edge Caddyfile), a self-service
**signup → email-verify → operator-approve** flow (`/api/v1/signups…`), lifecycle
(suspend/resume/delete), **upgrades with per-tenant pin**, a **usage-digest**
ingest for billing (`POST /api/v1/tenant-usage`), and an HTML **admin dashboard**
at `/admin` (landing `/` and wizard `/launch` are public). Instances report in via
`COACTOS_CONTROL_URL` + `COACTOS_CONTROL_TOKEN`. See `control/README.md`.