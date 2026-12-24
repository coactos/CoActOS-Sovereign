# The CoActOS-Sovereign hosting control plane

A **standalone** service (the same Fastify + SQLite pattern as `directory/`) that owns
the tenant registry and the APIs the customer wizard, the admin dashboard, metering and
upgrades all build on. It holds **no identity**: a tenant's founding admin is
established on the customer's device (VTA) when they claim the instance — the control
plane only records the resulting `vtn_did`.

## What's here

- `src/db.ts` — SQLite (`tenants` + `signups` tables).
- `src/alloc.ts` — pure subdomain/port/project allocation.
- `src/provision.ts` — tenant `.env` + edge-Caddyfile generation; `makeProvisioner`
  (`docker compose up`), `makeUpgrader` (`pull && up`), `makeEdgeSyncer` (regenerate the
  edge Caddyfile + reload). `index.ts` wires real host I/O when `CONTROL_INSTANCES_DIR` is set.
- `src/app.ts` — REST API + HTML pages.
- `src/render.ts` — landing, wizard, verified + dashboard HTML.

## Auth (two static bearer tokens)

- **`CONTROL_ADMIN_TOKEN`** — the operator, for everything (provision, lifecycle,
  upgrades, the signup queue, `/admin`, edge sync).
- **`CONTROL_PUSH_TOKEN`** — narrow, for **instances only**: authorizes just
  `POST …/claimed` and `POST /api/v1/tenant-usage`. Falls back to the admin token
  when unset.

These are plain tokens — a control plane is an operator service, not a CoActOS
instance/VTA.

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/v1/tenants` | admin | Register + provision a tenant; returns the `coactos://setup` claim link. |
| GET | `/api/v1/tenants` | admin | List tenants. |
| GET | `/api/v1/tenants/:domain` | admin | One tenant. |
| POST | `/api/v1/tenants/:domain/claimed` | push | Record the org's `vtn_did` after device claim. |
| POST | `/api/v1/tenants/:domain/suspend` · `/resume` | admin | Lifecycle. |
| DELETE | `/api/v1/tenants/:domain` | admin | Remove. |
| POST | `/api/v1/tenants/:domain/upgrade` | admin | Upgrade one tenant; `{version}` pins it, no body un-pins to current. |
| POST | `/api/v1/upgrades` | admin | Rolling upgrade of non-pinned tenants to `{version}`. |
| POST | `/api/v1/tenant-usage` | push | Ingest a usage digest (`memberCount`, `adminCount`, …). |
| POST | `/api/v1/edge/sync` | admin | Regenerate the edge Caddyfile + reload. |
| POST | `/api/v1/signups` | public | Request access (rate-limited, no auth) → verify link. |
| GET | `/api/v1/signups/verify?token=…` | public | Confirm email. |
| GET | `/api/v1/signups` | admin | Pending requests. |
| POST | `/api/v1/signups/:id/approve` · `/reject` | admin | Approve (provisions + returns claim link) / reject. |
| GET | `/` | public | Landing page. |
| GET | `/launch` | public | Signup wizard. |
| GET | `/admin` | admin | Dashboard. |
| GET | `/healthz` | public | Health + version. |

## Env

| Var | Purpose |
|---|---|
| `CONTROL_DB` | SQLite path (default `/data/control.db`; `:memory:` for dev). |
| `CONTROL_ADMIN_TOKEN` | Operator token. |
| `CONTROL_PUSH_TOKEN` | Instance push token (optional; falls back to admin). |
| `CONTROL_CURRENT_VERSION` | Version new tenants get; default upgrade target. |
| `RESEND_API_KEY` · `CONTROL_MAIL_FROM` · `CONTROL_NOTIFY_EMAIL` | Email: provider key, sender, and where operator notices go. |
| `CONTROL_PUBLIC_URL` | Public base URL for verification links. |
| `CONTROL_INSTANCES_DIR` | Set to enable real provisioning/upgrading (`instances/<tenant>/.env`). |
| `CONTROL_COMPOSE_FILE` | Path to `deploy/docker-compose.yml`. |
| `CONTROL_WORK_DIR` | Working dir for `docker compose`. |
| `CONTROL_EDGE_CADDYFILE` | Edge Caddyfile to regenerate. |
| `CONTROL_EDGE_COMPOSE` | Path to `deploy/edge/docker-compose.yml`. |
| `HOST` / `PORT` | Listen address / port (default `127.0.0.1:8789`). |

## Email

Sent through Resend when `RESEND_API_KEY` is set (`CONTROL_MAIL_FROM` is the sender). Without
a key, each email is written to the log instead, which is how to get the verify link locally.

| When | To |
|---|---|
| Someone requests an instance | them: a link to confirm their address (never shown on the page) |
| They confirm it | the operator: a request to review |
| The operator approves | them: the claim link |
| The instance is claimed | the operator |

Operator emails go to `CONTROL_NOTIFY_EMAIL`; leave it unset to turn them off.

## Run (local)

```bash
CONTROL_DB=:memory: CONTROL_ADMIN_TOKEN=dev CONTROL_PUBLIC_URL=http://localhost:8789 npm start -w @coactos/control
```

## Real provisioning (host)

```bash
CONTROL_INSTANCES_DIR=/opt/coactos/instances \
CONTROL_COMPOSE_FILE=/opt/coactos/deploy/docker-compose.yml \
CONTROL_WORK_DIR=/opt/coactos/deploy \
CONTROL_EDGE_CADDYFILE=/opt/coactos/deploy/edge/Caddyfile \
CONTROL_EDGE_COMPOSE=/opt/coactos/deploy/edge/docker-compose.yml \
CONTROL_CURRENT_VERSION=1.0.0 \
CONTROL_PUBLIC_URL=https://sovereign.coactos.com \
CONTROL_ADMIN_TOKEN=… CONTROL_PUSH_TOKEN=… \
npm start -w @coactos/control
```

Each instance is pointed at the control plane with `COACTOS_CONTROL_URL` plus
`COACTOS_CONTROL_TOKEN` (set the latter to the control plane's `CONTROL_PUSH_TOKEN`).
