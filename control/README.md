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
- `src/auth.ts` — signing in: passkeys, sessions, the admin token.
- `src/agents.ts` — which organizations may have hosted agents, and the connection to the agent server.
- `src/push.ts`, `src/push-gateway.ts` — notifications on phones whose app is closed.
- `src/render.ts` — sign-in, dashboard, wizard, verified and claim pages.

## Signing in

Open the control plane's address. Strangers see a sign-in page and nothing else. The first time,
sign in with `CONTROL_ADMIN_TOKEN` and press **Add a passkey**. From then on Touch ID, a phone or a
security key is enough. If every passkey is lost, the token still works. A browser gets a session of
30 days, never the token itself. Passkeys belong to the host name in `CONTROL_PUBLIC_URL`, so they
have to be added again if that changes.

`/launch` and `/claim` are the only pages for others. Nothing here links to them: `/launch` is
reached from the landing page, and a claim link has a key in it and is sent by email.

## Agents

**Connect the agent server** on the dashboard gives one command to run on that server (see
`agent-service/README.md`). It then asks here every 20 seconds or so what each organization may have,
and says what its agents cost. Nothing connects to it, and its own ceiling can't be raised here.

**Switch on AI agents** for an organization hosted here puts `COACTOS_AGENTS_TOKEN` in its `.env` and
restarts it. For one that is not, you get the line to put there. Setting the number to 0 stops its
agents, and so does suspending the organization. Lines added to an organization's `.env` by hand are
kept when it is upgraded.

## Notifications on phones

A notification for a closed app has to be signed with the app's own Apple and Google keys, so only this
service has them. A phone registers here and gets a random handle for each organization; the
organization's server sends with that handle and never sees the phone's real address. Any server may
send, hosted here or not. What arrives is the organization's name and one of two fixed texts. Nothing
that is sent is stored, only the phone's address, under the hash of its handle.

Put the keys in one folder that only root can read, outside the repository, and nothing else in it:

- Apple's `.p8` keys as they were downloaded (`AuthKey_<key id>.p8`), one or more. Which of them fits a
  phone, and whether its app came from the store or a computer, is found by trying.
- Google's service account key, any name ending in `.json` (Firebase console → Project settings →
  Service accounts). This is not the app's `google-services.json`.

At the start the log says `notifications: iPhone on, Android on`.

## Tokens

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
| GET | `/` | public | Sign in. |
| GET | `/launch` | public | Signup wizard, reached from the landing page. |
| GET | `/claim?domain=…&key=…` | public | Claim link for the founding admin. |
| GET | `/api/v1/agents` | admin | Agents, limits and costs. |
| PUT | `/api/v1/agent-orgs` | admin | What an organization may have: `{address, slots, mostRunCents, mostMonthCents}`. |
| POST | `/api/v1/agent-orgs/token` | admin | A new token for its server. |
| POST | `/api/v1/agent-host/code` | admin | A code to connect the agent server. |
| POST | `/api/v1/agent-host/link` · `/sync` | code · agent server | Used by the agent server. |
| POST · DELETE | `/api/v1/push/phones` | public | A phone registers, or takes itself off. |
| POST | `/api/v1/push/send` | handle | Tell phones that there is something new. |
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
| `CONTROL_PUBLIC_URL` | Its own public address, for links and passkeys. |
| `CONTROL_LANDING_URL` | Landing page the sign-in page links to (optional). |
| `CONTROL_INSTANCES_DIR` | Set to enable real provisioning/upgrading (`instances/<tenant>/.env`). |
| `CONTROL_COMPOSE_FILE` | Path to `deploy/docker-compose.yml`. |
| `CONTROL_WORK_DIR` | Working dir for `docker compose`. |
| `CONTROL_EDGE_CADDYFILE` | Edge Caddyfile to regenerate. |
| `CONTROL_EDGE_COMPOSE` | Path to `deploy/edge/docker-compose.yml`. |
| `CONTROL_PUSH_KEYS` | Folder with the Apple and Google keys. Unset = no notifications to closed apps. |
| `CONTROL_APNS_TEAM_ID` · `CONTROL_APNS_BUNDLE_ID` | The Apple team of the app, and its id (default `org.coactos.sovereign`). |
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
CONTROL_PUBLIC_URL=https://control.coactos.com \
CONTROL_ADMIN_TOKEN=… CONTROL_PUSH_TOKEN=… \
npm start -w @coactos/control
```

Each instance is pointed at the control plane with `COACTOS_CONTROL_URL` plus
`COACTOS_CONTROL_TOKEN` (set the latter to the control plane's `CONTROL_PUSH_TOKEN`).
