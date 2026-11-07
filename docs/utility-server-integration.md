# Utility-server integration — CoActOS as a Layer-5 Trust Application

**Purpose.** How CoActOS's **app layer** (its org-instance server) attaches to the
**utility server** — the org's VTN hub — so that trust runs on the stack and CoActOS
keeps only its app-only functionality. Pairs with `docs/s3-trust-flow-mapping.md` and
`docs/updates-plan-2026-11-06.md` §26/§27.

## What the utility server is (recap)

`TrustStackers/utility-server` — a standalone TS/Node (Fastify) app on **YugabyteDB** that
implements the full P2PTS schema and exposes it as a REST API, **layer by layer**:

1. L1 Infrastructure — identities, DID docs, keys, rotation log, witness attestations
2. L2 Trust Spanning — relationships + live libp2p/TSP messaging
3. L3 Trust Tasks — credentials (VMC/VEC/VRC/delegation), status lists, nonces
4. L4 Governance — memberships, personhood, governance docs, delegations, grants
5. **L5 Trust Applications — composed app views (profiles, dashboards, DTG graph)**

It is a **first-class VTA on the libp2p/TSP network**, not just a REST DB behind a wall:
agents reach it with `connectivity.connectUtility(oobi)` / `connectVtn(vtnKey)`. It **serves
one VTN** (the organization). It is AGPL-3.0-only; auth is deferred (a plugin hook).

## CoActOS's place: L5 — **Option A, adopted** (2026-11-06)

CoActOS is **one L5 Trust Application** on that hub. Two shapes existed; **A is adopted**:

- **A — separate app service (adopted).** CoActOS's own Fastify service runs **alongside**
  the utility server. It uses the utility server for all **trust** (via the stack: TSP +
  REST L1–L4) and owns only its **app-only** data + routes. Least coupling to the AGPL
  repo; CoActOS keeps its own release cadence.
- **B — contribute L5 routes into the utility server** (not taken: couples CoActOS's
  release cycle to the AGPL repo's).

**Implemented:**

- `server/src/config.ts` — `trustHub` (`COACTOS_TRUST_HUB_URL`, `COACTOS_TRUST_HUB_VTN`);
  unset = standalone (no behavior change).
- `deploy/.env.example`, `deploy/docker-compose.yml` — the vars flow to the `app` service.
- `deploy/utility-hub/README.md` — the runbook (hub on the same host; ports; TLS; licensing).
- `server/test/config.test.ts` — pins standalone-by-default + the hub seam.

## The two channels (do not conflate)

| Channel | Protocol | Carries |
|---|---|---|
| **Trust** | **TSP over libp2p** (the stack) — agents `connectUtility`/`connectVtn`; the utility server's domains (`relationships`, `credentials`, `communities`, `delegations`, `contexts`) | identities, credentials, relationships, communities, governance, messaging |
| **App-only** | CoActOS's own HTTP (the app service), per org | decisions, votes, agreements, meetings, metrics, notifications, audit, AI, chat content |

The app service talks to the utility server for trust and serves its own app data; **no trust
fact is invented or duplicated** — it is referenced by UUID.

## Data placement (§27)

Per org:
- **Device:** stack trust DB (`P2PTS/vta/<agent>/`) + CoActOS app DB (`P2PTS/trust-apps/coactos/<org>/`).
- **Hub:** the utility server's trust DB (its YugabyteDB) + the CoActOS app layer's store (the
  same `app.*` schema, hosted for the org). Server authoritative; the device holds the subset
  relevant to the user.

## What CoActOS's app service does NOT do

It does **not** issue or store trust: no VMC/VRC/VIC minting, no DID/rotation handling, no
relationship ceremony, no credential status lists — those are the utility server's (via the
stack). It **does** store/serve the app-only records and references trust entities by UUID
(`identity_uuid`, `credential_uuid`, `vtc_identity_uuid`, …).

## Deployment (one org = one hub)

Utility server (+ YugabyteDB) · CoActOS app service · Caddy (TLS) — as containers on the org's
host. Agents: the device shell (`device-shell/`) → `connectVtn(vtnKey)` to the org's hub. The
existing Docker + DNS model (§11/§19) is preserved; the utility server replaces the bespoke
"instance trust + relay" role.

## Migration (see the trust-flow mapping)

1. Stand up the utility server for the org VTN (LAN first, then a relay).
2. Move trust flows onto the stack (mapping doc §5/§7 first — no `createVtc` needed).
3. Keep the app service for app-only data; drop its trust endpoints as the mapping lands.

## Open items

- The utility server's **auth** (deferred) — CoActOS supplies it (the plugin hook, or the app service).
- **YugabyteDB vs plain Postgres** for a single-node hub.
- Where the app service's store lives relative to the hub's DB (separate schema in the same
  Postgres, or its own).
- How CoActOS's app routes are exposed at L5 (under the utility server's `/…` or its own port).
