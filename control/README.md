# The CoActOS-Sovereign hosting control plane

A **standalone** service (clone of the `directory/` pattern) that owns the tenant
registry and the API the customer wizard, admin dashboard and metering all build on.
It holds **no identity**: a tenant's founding admin is established on the customer's
device (VTA) when they claim the instance — the control plane only records the
resulting `vtn_did`.

## What's here

- `src/db.ts` — SQLite `tenants` table (domain, project, port, status, usage, vtn_did).
- `src/alloc.ts` — pure subdomain/port/project allocation.
- `src/app.ts` — REST API + HTML dashboard, behind a shared `CONTROL_ADMIN_TOKEN`.
- `src/provision.ts` — tenant `.env` + edge-Caddyfile generation and the real
  `docker compose` orchestration (`makeProvisioner`). `index.ts` wires it to host
  I/O (child_process/fetch) when `CONTROL_INSTANCES_DIR` is set; tests inject a
  fake `ProvisionerIO`.

## API (authenticated with `Authorization: Bearer <CONTROL_ADMIN_TOKEN>`)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/tenants` | Register + provision a tenant; returns the `coactos://setup` claim link. |
| GET | `/api/v1/tenants` | List tenants (dashboard). |
| GET | `/api/v1/tenants/:domain` | One tenant. |
| POST | `/api/v1/tenants/:domain/claimed` | Record the org's `vtn_did` after device claim. |
| POST | `/api/v1/tenants/:domain/suspend` / `/resume` | Lifecycle. |
| DELETE | `/api/v1/tenants/:domain` | Remove. |
| POST | `/api/v1/tenant-usage` | Ingest a usage digest (members, admins, AI, storage). |
| GET | `/` | Dashboard. |
| GET | `/healthz` | Health. |

## Run (local)

```bash
CONTROL_DB=:memory: CONTROL_ADMIN_TOKEN=dev npm start -w @coactos/control
```

## Real provisioning (host)

Point the control plane at the host; it then writes each tenant's `.env`,
runs `docker compose --env-file … up -d init app`, reads the one-time setup code,
and returns the `coactos://setup` claim link:

```bash
CONTROL_INSTANCES_DIR=/opt/coactos/instances \
CONTROL_COMPOSE_FILE=/opt/coactos/deploy/docker-compose.yml \
CONTROL_WORK_DIR=/opt/coactos/deploy \
COACTOS_VERSION=1.0.0 \
CONTROL_ADMIN_TOKEN=… \
npm start -w @coactos/control
```

The shared edge Caddyfile is regenerated from all tenants via `edgeCaddyfile()`;
regeneration + `caddy reload` is plumbed as a follow-up (the pure renderer is
ready and tested).