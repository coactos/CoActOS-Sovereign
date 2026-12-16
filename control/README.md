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
- `src/provisioning` (next increment) — the real `docker compose` + edge reload
  behind a `Provisioner`; for now it's an injectable no-op (tests inject a mock).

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