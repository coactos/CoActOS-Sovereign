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

- `deploy/.env` already supports `COACTOS_VERSION` (`image:
  coactos/instance:${COACTOS_VERSION:-latest}`). **Pin it** (e.g. `1.0.1`) and
  stop using `latest` for anything you care about.
- Publish a **tagged image per release** to a registry (Docker Hub or GHCR); the
  server then never rebuilds — it just `pull`s the tag.

### 2.2 A single source-of-truth version constant

Today there is no unified "what build am I running" value. Add one:

- A semantic version constant in one place (e.g. a `VERSION` exported from
  `client-core` and read by the server).
- Surface it so operators can confirm a deployment, in **both**:
  - the **web UI** (footer/settings), and
  - a health/status endpoint — `GET /healthz` already exists; add the version to
    its JSON, or add a `GET /api/v1/info`.
- Stamp the same version as the image tag + git tag, so "UI says X" ↔ "image
  says X" ↔ "release X" are one thing.

### 2.3 Mobile build identifiers

`mobile/app.json` currently sets **no** bundle identifiers. When you do the first
real native build:

1. Add and **freeze** `ios.bundleIdentifier` and `android.package`
   (e.g. `com.coactos.app`), plus `android.versionCode` / `ios.buildNumber`.
2. Adopt **EAS** so the keystore and provisioning profiles are stored and reused
   across builds automatically (a changed Android signing key blocks update-installs).
3. Prefer **EAS Update** (OTA) for JS/UI-only changes — it swaps the JS bundle and
   can never touch identity storage.

Recommended release matrix:

| Change type | Channel | Data impact |
|---|---|---|
| JS / UI only | EAS Update | none (bundle swap) |
| New native dependency | EAS Build (same IDs + signing) | none (update install) |

## 3. Upgrade runbooks

### 3.1 Server (Docker)

Already in `deploy/README.md` §"Upgrades"; restated with the versioning in §2:

```bash
cd deploy
./backup.sh                                  # app SQLite + trust DB + secrets
docker compose pull                          # or docker compose up -d --build
docker compose up -d                         # recreate with new image, keep volumes
docker compose logs app | grep applied       # confirm migrations ran
```

- Rollback = set `COACTOS_VERSION` back and `pull && up -d` (migrations must be
  backward-compatible; prefer additive-only).
- The **web UI is baked into the server image** (`expo export`), so any web change
  ships with the server image; a mobile-only change needs no server deploy.

### 3.2 Mobile

- JS-only: `eas update`.
- Native: `eas build` with frozen IDs + signing, distributed as an update (store /
  TestFlight / ad-hoc with the same bundle ID). Never prompt users to uninstall.

## 4. Multiple instances on one host

Goal: one server, several CoActOS instances, each at its own URL with its own
organization and its own isolated data.

### 4.1 What blocks it today

- `deploy/docker-compose.yml` hard-codes `name: coactos` → every `docker compose up`
  in the same directory reuses project `coactos` and the *same* volumes/network.
- Each instance's stack binds **`caddy` to host ports 80/443**, so a second instance
  cannot bind them again.
- The app port is fixed (`127.0.0.1:3000:3000`).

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

Concretely:

1. **Parameterize the project name.** Change `name: coactos` →
   `name: ${COMPOSE_PROJECT_NAME:-coactos}` so each instance is its own project
   with its own `COMPOSE_PROJECT_NAME` → its own volumes/network.
2. **Per-instance `.env` + directory.** One `deploy` copy per instance (or a layout
   like `instances/<tenant>/.env`), each with its own:
   - `COMPOSE_PROJECT_NAME=coactos-<tenant>`
   - `COACTOS_DOMAIN=<tenant>.example.com`
   - `COACTOS_PUBLIC_URL=https://<tenant>.example.com`
   - `COACTOS_VERSION`
   - a unique loopback port (step 3).
3. **Move the app to a unique loopback port.** Replace `127.0.0.1:3000:3000`
   with `127.0.0.1:${APP_PORT}:3000`; each instance gets its own `APP_PORT`
   (3001, 3002, …).
4. **Pull Caddy out of the per-instance stack.** One host-level **edge** Caddy
   (its own compose project) terminates TLS for *all* domains using the existing
   Cloudflare Origin Certificates (`deploy/certs/<domain>.pem/.key`) and routes
   each hostname to its app's loopback port:

   ```
   tenant-a.example.com { reverse_proxy 127.0.0.1:3001 }
   tenant-b.example.com { reverse_proxy 127.0.0.1:3002 }
   ```

   With Cloudflare origin certs, each domain's cert is a mounted file (no
   Let's Encrypt in the edge either), so there is no rate-limit risk at scale.
5. **Keep isolation.** Each instance = separate `appdata` + `secrets` volumes and
   its own `init` one-shot that generates a **unique setup code** for that
   organization. No shared DB, no shared secrets, no cross-instance network path
   (the loopback ports + edge route are the only coupling).

### 4.3 Per-instance operations

```bash
# per instance (its own directory / -p project)
COMPOSE_PROJECT_NAME=coactos-tenant-a docker compose up -d
docker compose -p coactos-tenant-a logs app | grep "Setup code"   # hand to the tenant
./backup.sh                                                        # per-project backup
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
5. **Billing/metering:** the AI assistant already meters use per instance
   (`/api/v1/ai/usage`); extend to instance-level metering and map tenants → plan.
6. **Control plane (the real new code):** a provisioning API/service doing steps
   1–2 — a tenant registry (domain, port, project, owner, plan, status) and a small
   worker that runs the Compose ops. **This does not yet exist** in the repo and is
   the main engineering lift for offering hosting.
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

## 6. Open decisions to make (before you start pinning things)

1. **Versioning scheme** — plain SemVer `1.0.x`? Tag the mobile apps the same way?
2. **Registry** — Docker Hub vs GHCR; keep images private until commercial?
3. **Port allocation** — fixed per-tenant (3001..N) from the control plane, or dynamic?
4. **Edge proxy** — keep Caddy (recommended today) vs Traefik/nginx when the control plane lands?
5. **Repo layout** — a single compose file driven by `COMPOSE_PROJECT_NAME`/`APP_PORT`
   env (recommended) vs template-per-tenant.
6. **Backup policy** — cron schedule, retention, and off-site `age`-encryption per
   tenant (already supported by `deploy/backup.sh`).