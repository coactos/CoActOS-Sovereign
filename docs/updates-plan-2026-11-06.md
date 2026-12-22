> **ℹ️ FOLDED IN (2026-11-29).** This document's direction has been carried forward into **[docs/plan.md](plan.md)** and its decision record `docs/decisions.md`. Kept as the history of the S0–S6 reasoning and the §2x sections that led to the current architecture.


# CoActOS-Sovereign — Application Updates Plan

**Date:** 2026-11-06 · **Status:** Draft for review
**Built on:** `@p2p-trust-stack/core` + `@p2p-trust-stack/app-api` **0.2.0** (TrustStackers; Node >= 22.5)
**Companion notes:** `docs/Notes for CoActOS Sovereign.md`
**Supersedes (for new work):** the vendored-`src/` assumptions in `UPSTREAM.md`, `docs/coactos-sovereign-plan.md` §10, and `docs/lp2ptoip-divergences.md`

## 1. Principle

CoActOS is a **Trust App** on the published P2P Trust Stack. It consumes the stack as a dependency (not the vendored `src/` snapshot), lives under the stack's data home, and stays **VTA-agnostic** (any stack-issued VTA works). CoActOS is one app context (`contextId: "coactos"`).

## 2. Packages & integration

| Package | Role | Notes |
|---|---|---|
| `@p2p-trust-stack/core` 0.2.0 | Protocol engine | subpaths: `crypto` (incl. PQC ML-KEM/ML-DSA), `did` (`did:peer:4`, `did:scid:vh`), `keystore`, `tsp` (v3), `transport`, `relationship`, `vtc`, `tx`, `exchange` (CRE), `db` (+ 20 migrations), `services` (VTA/VTC, profiles, recovery, policy engine, credential factory), `platform`, `config`, `util` |
| `@p2p-trust-stack/app-api` 0.2.0 | Agent API | `createAgentStack()` -> `TrustStack` domains: identity, connectivity, relationships, messaging, credentials, communities, names, profiles, contexts, delegations; 30-event catalogue; `Host` seam; `asContext()` |

- **Server** (Node 24) depends on `core` (+ `services`/`db`/`exchange`) and, where the full agent runtime is wanted, `app-api`.
- **Device** uses `createAgentStack({ host })` with a **non-Node `Host`** — but the stack states *only `NodeHost` exists; browser/native bindings are deferred*. So the repo keeps **`vta-core` as the device bridge** (same formats/paths) until a native host ships.
- **License:** dual GPL-3.0-only OR commercial (TrustStackers); the repo has no `LICENSE` today.

## 3. Data architecture (P2PTS) — two DBs, UUID-associated

Directory is **`P2PTS`** (`~/Library/Application Support/P2PTS/`; env var `P2PTS_HOME` overrides; other-OS defaults per `core/platform/p2pts-home.ts`).

```
~/Library/Application Support/P2PTS/
├── config.yaml
├── vta/
│   └── <agent>/                       <- one per VTA
│       ├── p2pts-database.db          <- STACK trust DB (stack schema + migrations)
│       ├── p2pts-keystore.db          <- encrypted key material
│       └── tx-coordinator.db          <- stack tx coordination
├── trust-apps/
│   └── coactos/
│       └── <org>/                     <- per-organization CoActOS Trust App
│           └── coactos.db             <- CoActOS app DB (CoActOS schema + migrations)
├── contexts/                          <- stack per-app context data (published name)
└── names/
```

| Tier | Owner | Location | Migrations |
|---|---|---|---|
| Stack trust DB / keystore / tx | **Stack** | `P2PTS/vta/<agent>/...` | stack's (`core/db` + `migrations/`, `SCHEMA_VERSION`) |
| **CoActOS app DB** | **CoActOS** | `P2PTS/trust-apps/coactos/<org>/coactos.db` | CoActOS's (`server/migrations/*` for the instance; a device app-store for the phone) |

Rules:
- **Association by UUID/DID only** (`identity_uuid`, `credential_uuid`, `membership_uuid`). No cross-DB FKs.
- App DB holds CoActOS-only records (circles, roles, decisions, votes, agreements, meetings, metrics, chat ciphertext, notifications, audit) + references into the stack DB.
- Its tables for credentials/participation already exist stack-side: `credentials`, `credential_signatures`, `delegations`, `relationships`, `governance`, `grants`, `profiles`, `profile_claims`, `personhood_events`, `rotation_log`, ...
- The app DB is **per org** (multi-org device => one `coactos.db` per org). One org per instance on the server.
- **Migrate:** delete `src/platform/fpts-home.ts` + all `FPTS_HOME`; adopt `core/platform`; remove the stray `/FPTS/` folder. *(The `/FPTS/` folder still being created is the live symptom.)*

## 4. Concept -> stack API

| CoActOS | Stack (0.2.0) |
|---|---|
| VTA | `identity.create/import/current/sign` |
| Context `coactos` | `contexts.provision`, `asContext('coactos', {allow})` |
| VTN / VTC | `communities.create({kind:'vtn'|'vtc'})`, `detail/parents/invite` |
| VMC | `communities.invite` + `credentials.issue`; `credentials.revoke` |
| VRC | `relationships.oobi/connect/verify/vrc/dtgVrc/graph` |
| **VSC** (assent) | `credentials.issue` (signature credential) + `credentials.signatures` |
| VEC / VWC | `credentials.issue` (via `core/services` credential factory) |
| **VDC** (delegation) | `delegations.create/list/revoke` |
| Profiles/claims | `profiles.*` |
| Replication | `core/exchange` (CRE) |
| Governance ceremonies | `communities.propose/approve/governanceProposals/ceremonyLog` |

## 5. Part A — Verifiable participation (on the stack)

- **A0 Alignment pass:** adopt the packages; re-baseline schema (**vendored 15 -> shipped 24**; see §10); retire covered divergences (D2/D3/D4/D6/D10/D13/D14/D16/D17 candidates); pick the license; delete `fpts-home.ts`.
- **A1 Server on `core`:** VTN/VTC/VMC via the stack; instance trust DB per D7.
- **A2 Device host:** `vta-core` as the documented bridge to the stack formats (native host deferred upstream); `contexts.provision('coactos')`.
- **A3 Verifiable participation:** signed **ballots** (`artifactType:'vote-ballot'`), signed decision participation (or record-only — decide), agreements via `credentials`+`communities`, **VEC**/**VWC** via the factory, **VDC** via `delegations`.
- **A4 Profiles/personas:** adopt `profiles` for profile/claims.
- **A5 Transport/chat/relationships:** evaluate replacing the relayed VRC ceremony (D17) and chat transport with `relationships`/`messaging`/`transport`.

## 6. Part B — UI / IA refresh

Header (Notifications, **Create Connection**, Profile) · Profile page (This Browser, DID, Membership Level) · menu regroup (Home · Productivity: Members+badges, Teams, Projects, Chat, Meetings, Votes, Metrics · Governance: Purpose, Tensions, Roles, Decisions, Agreements, Rules · Admin: AI Assistant, Audit Log) · VRC badges on member panels · Purpose redesign · schedule by Start/End + TZ dropdown + 12h · document-grade agreement editor · surfaced formal/informal groups. Data comes from the stack's `profiles`/`communities`/`credentials` domains (Membership Level from the VMC).

## 7. Cross-cutting

Dependency + workspace changes; schema re-baseline; `client-core` typed wrappers; keep `check:portability` green; tests per change; docs (`lp2ptoip-divergences.md`, `coactos-sovereign-plan.md` §10, `security-review.md`, new `docs/stack-integration.md`); no deploy-infra change.

## 8. Open questions

1. ~~License~~ — **RESOLVED (2026-11-06):** CoActOS is dual-licensed **AGPL-3.0-only OR commercial** (see §12).
2. ~~Version~~ — **RESOLVED (2026-11-06):** pinned **`0.2.0`** exactly.
3. **Signed ballots vs. `anonymous` votes**; and how deep to sign decision participation.
4. **Org identifier** for `trust-apps/coactos/<org>/` — slug of the org name, or the instance host (e.g. `coactos.example.com`)? *(Recommend instance-host slug: stable + already the instance-registry key.)*
5. **Instance storage** — keep the instance's CoActOS app DB in Postgres (`app.*`, as today/D7), or mirror the filesystem trust-app layout under the container's data volume?
6. **Chat/transport** — keep Sender-Keys E2E + relayed VRC, or migrate to `messaging`/TSP v3?
7. **Purpose (B6)** — need the intended flow (original CoActOS isn't in this repo).

## 9. Sequencing

**S0** verify packages in-repo -> **S1** server on `core` -> **S2** device bridge (`vta-core`) -> **S3** verifiable participation -> **S4** UI/IA -> **S5** delegations/profiles/transport -> **S6** hosting: CoActOS as a Layer-5 trust app on a per-org utility server (see §11).

## 10. S0 verification findings (2026-11-06)

Verified by installing the packages into the repo (`npm i --no-save @p2p-trust-stack/core@0.2.0 @p2p-trust-stack/app-api@0.2.0`) and reading the shipped `src/` + `dist/`.

- **Schema:** the stack ships **`SCHEMA_VERSION = 24`** with **20 migrations** (`0001_identities` ... `0020_community_policy_bindings`). The vendored repo is schema **15** -> the re-baseline is **15 -> 24** (not 20).
- **Storage is Node-only:** `node:sqlite` is imported in 14 files (`keystore/sqlite-keystore`, `db/connection`, `db/migrate`, `db/data-source`, `relationship/store`, `vtc/store`, `did/rotation-log-store`, `did/name-resolver`). Confirms the browser/native path is deferred upstream; the device keeps `vta-core` as the bridge.
- **`DataSource` is pluggable:** an async interface mirroring `node:sqlite` `DatabaseSync` (`get`/`all`/`run`/`exec`), documented for SQLite, PostgreSQL/YugabyteDB, "or any future backend". So a server Postgres `DataSource` is feasible; a device `Host` would additionally need a non-`node:sqlite` **keystore + connection** (`Host` accepts `transport`/`keystore`/`dataSource`).
- **`platform` helpers:** `resolveP2ptsHome()`, `ensureP2ptsHome()`, `getP2ptsPaths()` (-> `contextsDir`), `getVtaPaths(agent)`, `getContextPaths(contextId)`, `ensureContextDir(...)`; filename constants `p2pts-database.db`, `p2pts-keystore.db`, `tx-coordinator.db` (`VTA_*_FILENAME`).
- **`contexts/` vs `trust-apps/`:** the published stack's per-app area is **`P2PTS_HOME/contexts/<contextId>/`** (`getContextPaths`/`ensureContextDir`); the string `trust-app` does **not** exist as a folder in 0.2.0. CoActOS's `trust-apps/coactos/<org>/coactos.db` is a **local/newer convention** beside the stack's `contexts/`. **Decision:** adopt `trust-apps/` as the CoActOS convention and do not rely on the stack's `getContextPaths` layout (or migrate to it).
- **Runtime:** Node **v23.6.0** (odd release) -> `EBADENGINE` warnings on install; use **Node 24 LTS** per the repo README.
- **No files persisted:** install used `--no-save` (no `package.json`/lock change). S1 begins with a real, saved install.

- **Import convention:** stack subpaths resolve to **full file paths** (`@p2p-trust-stack/core/platform/p2pts-home.js`); the directory shorthand `@p2p-trust-stack/core/platform` does **not** resolve (no `dist` barrels). Verified here: `resolveP2ptsHome()` -> `~/Library/Application Support/P2PTS`; `getVtaPaths('Erika')` -> `.../vta/Erika/{p2pts-database.db,p2pts-keystore.db,tx-coordinator.db}`; `@p2p-trust-stack/app-api` imports (experimental `node:sqlite` warning).
- **S1 started (2026-11-06):** `@p2p-trust-stack/core@0.2.0` + `@p2p-trust-stack/app-api@0.2.0` added to root `package.json` (exact); `LICENSE` (AGPL-3.0) + `COMMERCIAL-LICENSE.md` added; repeatable check `npm run stack:smoke`.

**Go/No-Go: GO.** The packages install cleanly; the server path (Postgres `DataSource` + Node runtime) is viable today; the device path stays on `vta-core` as planned.


## 11. Hosting: the instance as a utility-server-backed hub

Today one organization = one DNS-domain Docker deployment (Fastify app + Postgres + Caddy). Keep the deployment ergonomics, but re-base the trust/hub role on the stack's **utility server**.

**What a utility server is** — `TrustStackers/utility-server` (https://github.com/TrustStackers/utility-server.git, `main`, TypeScript, **AGPL-3.0**): a standalone TS/Node (Fastify) app on **YugabyteDB** (PG wire protocol) that implements the full P2PTS schema and exposes it as a REST API organized by layer:

1. L1 Infrastructure — identities, DID docs, keys, rotation log, witness attestations
2. L2 Trust Spanning — relationships + live libp2p/TSP messaging
3. L3 Trust Tasks — credentials (VMC/VEC/VRC/delegation), status lists, nonces
4. L4 Governance — memberships, personhood events, governance docs, delegations, grants
5. L5 Trust Applications — composed views (profiles, dashboards, DTG graph)

It is a **first-class VTA on the libp2p/TSP network** (not just a REST DB); it reuses core transport/crypto/DID/TSP. Layout: `src/server.ts` (Fastify builder), `src/node/{vta,libp2p-node,tsp-bridge}`, `src/routes/layer1..5/`, `src/plugins/{auth.ts (explicit no-op, future hook), error-handler}`, `migrations/` (PG-compatible copies), `ui/`. A utility server **serves a VTN**; several may serve the same VTN; agents connect via `connectUtility()` / `joinVtn()`.

**Mapping:** CoActOS organization == a VTN == served by a utility server (the org hub). One org per instance stays true.

**Decision: Option A.** CoActOS is a Layer-5 Trust App on a per-org utility server hub; Docker + DNS + Caddy retained; per-org CoActOS DB at `P2PTS/trust-apps/coactos/<org>/coactos.db`.

**Options considered:**
- **A (chosen) — CoActOS as a Layer-5 Trust App on a per-org utility server.** A utility server per org VTN is the trust hub; CoActOS's functions (agreements, decisions, votes, meetings, chat, AI, web UI) become a trust-app layer that uses the utility server for all trust ops and keeps its own per-org CoActOS DB (`P2PTS/trust-apps/coactos/<org>/coactos.db`). Deployment stays Docker + DNS + Caddy (+ YugabyteDB/PG). Keeps all functionality and the current deployment model.
- **B — Extend the utility server itself** (fork/contribute `TrustStackers/utility-server`; add CoActOS routes under L5 + the plugin/auth hook). One process/hub, but couples CoActOS to an AGPL repo and its release cycle.
- **C — Keep the bespoke instance server** and embed the utility-server role in-process. Most work, least stack-native.

**Device/browser paradigm (kept):** the official device is `agent-app-mobile` (Capacitor + embedded Node runtime + WebView; runs the published stack; creates the VTA and registers with a utility server). CoActOS either adopts that embedded-Node approach or keeps its Expo app with the `vta-core` bridge; either way the phone holds the VTA and the browser signs in through it (linked-browser).

**Caveats:** utility-server is **not an npm package** (separate repo, **AGPL-3.0-only**; §13 = operators must offer source); **YugabyteDB required** (PG-wire) with its own migrations; **auth deferred** there (CoActOS supplies it).

## 12. Licensing

CoActOS-Sovereign is **dual-licensed**: **AGPL-3.0-only** (free for community use) **OR** a commercial license (commercial use) — see `LICENSE` and `COMMERCIAL-LICENSE.md`.

Dependencies: `@p2p-trust-stack/core` and `@p2p-trust-stack/app-api` are dual **GPL-3.0-only OR TrustStackers-Commercial**; the hosting `utility-server` is **AGPL-3.0-only**. GPLv3 and AGPLv3 combine into AGPLv3, so a CoActOS instance linking the stack is conveyed under AGPL-3.0-only (or the commercial track).

## 13. S1 progress (app-layer port)

Port order: **server trust layer -> services -> client-core/vta-core**; delete vendored `src/` only at the end.

- **Wrapper added (done):** `server/src/stack/index.ts` — the one seam the server imports the stack through. Re-exports `@p2p-trust-stack/core/platform` helpers (`resolveP2ptsHome`, `getP2ptsPaths`, `getVtaPaths`, `getContextPaths`, filename constants, …) and adds the CoActOS convention: `trustAppDir(org)` / `trustAppDbPath(org)` -> `<P2PTS>/trust-apps/coactos/<org>/coactos.db`. Test: `server/test/stack.test.ts` (3/3 pass); server `tsc` clean.
- **Next:** port the server trust layer (`server/src/trust/*`, `signatures/*`, `identity/*`) module-by-module onto `@p2p-trust-stack/core` (+ `app-api` for the org-VTN agent stack), then services, then `client-core`/`vta-core`. Remove `src/platform/fpts-home.ts` (dead) as part of that pass.


**Open questions:** Does one utility server serve one VTN (one org) or several? YugabyteDB required, or is plain Postgres acceptable for a single-node org hub? Org identifier for the trust-app dir — the VTN DID/key, or the instance host?


## 14. Mobile, multi-org, VTN/VTA & invites

The mobile paradigm is kept: the **phone holds the VTA**; the app connects to **many organizations** (one per utility server = one **VTN**); the **seed/founding-admin VTA creates the VTN** and invites admins/members; **QR codes create VRCs** and carry invites; the **browser** signs in through the phone (linked browser).

Mapping to the stack (`app-api`):

| Model | Current app | Stack API |
|---|---|---|
| Connect to multiple orgs | `SavedInstance` registry / org switcher (`mobile/src/device.ts`) | `connectivity.vtns()` (one `VtnOptionDto` per VTN key) + `connectVtn(vtnKey)` / `connectUtility(oobi)` |
| A utility server/org is a VTN | instance | VTN; the utility server serves it |
| Seed admin creates the org | `coactos://setup` (`createCommunity`) | `communities.create({ kind: 'vtn' })` signed by the founding VTA; co-admins via `adminCandidates()` + ceremonies (`propose`/`approve`) |
| Invite admins/members | `createInvite` -> `coactos://join` | `communities.invite(did, ...)` -> **VIC**; invitee `credentials.invitations()` -> `acceptInvitation(uuid)` |
| QR creates a VRC | `coactos://connect` + 6-digit safety code | `relationships.oobi()` (show) / `connect(oobi)` (scan) -> RFI/RFA -> `relationships.vrc(peerDid)` / `dtgVrc(peerDid)` |
| QR invites into an org | `coactos://join` | VIC / `connectVtn` target, consumed by `acceptInvitation` |
| Browser access | `coactos://link` (linked browser) | unchanged (phone signs; browser = second device on the same VTA) |

Today's link kinds (`client-core/src/protocol.ts`: `setup | join | link | connect`) map onto: `setup` -> create VTN; `join` -> connectVtn / acceptInvitation (VIC); `link` -> linked browser; `connect` -> OOBI/VRC.

**Device reality:** the stack is Node-only (native host deferred); the official device is `agent-app-mobile` (embedded Node runtime). CoActOS either adopts that or keeps its Expo app with the `vta-core` bridge — either way the phone holds the VTA, joins N VTNs, and the browser signs in through the phone.


## 15. S1 port map (vendored `src/` -> `@p2p-trust-stack/core`)

The published `core` ships the **same module names** as the vendored `src/`, so the port is largely a path rewrite — **but the DB schema is shared and coupled (15 -> 24)**, so the trust layer (DB opener + repositories + migrations) must move **as one coordinated unit**, not file-by-file.

| Vendored `src/` | Published `@p2p-trust-stack/core` |
|---|---|
| `src/db/data-source` | `core/db/data-source` |
| `src/db/sqlite-data-source` | `core/db/sqlite-data-source` |
| `src/db/uuid-helpers` | `core/db/uuid-helpers` |
| `src/db/repositories/*-repo` | `core/db/repositories/*-repo` (same names) |
| `src/keystore/sqlite-keystore` | `core/keystore/sqlite-keystore` |
| `src/services/{vta,vtc,did-manager,dtg-credential}` | `core/services/{...}` |
| `src/did/{rotation-log-store,did-peer4-method}` | `core/did/{...}` |
| `agent-app/src/identity-resolver` | `core/services/identity-resolver` |

- **Migrations:** SQLite -> `runMigrations(ds.getRawDb(), getMigrationsDir())` (sync); Postgres -> `runDataSourceMigrations(ds, dir)` (async; **Postgres-only ledger SQL**, UPSTREAM U3). Proven in `server/test/stack-db.test.ts`.
- **vta-core re-exports (non-mechanical):** `primitives` -> `core/crypto`; but the VSC (`signature-credential`), peer-VRC handshake, `verifyVtaLog` and context `delegation` are the **device layer** — reconcile with the stack's `credentials` / `relationships` / `delegations` domains (S2/S3), not a path swap.
- **Scope:** 13 server files import vendored `src/`; 10 import `@coactos/vta-core`.


## 16. CoActOS app data (the trust app DB)

CoActOS keeps its **own** database — the **trust app DB** — separate from the stack trust DB. Everything CoActOS-specific lives there; none of it is owned by the stack.

**Owners & locations**

| Tier | Owner | Location |
|---|---|---|
| Stack trust DB | the stack | device: `P2PTS/vta/<agent>/p2pts-database.db`; instance: SQLite in `appdata` now -> Postgres `trust` at D7 |
| CoActOS app DB | CoActOS | device: `P2PTS/trust-apps/coactos/<org>/coactos.db`; instance: Postgres schema `app` |

**Split rule.** A fact goes in the **stack DB** if it is a portable, verifiable trust fact any VTA app could read (identities, DIDs, keys, rotation logs, witness attestations, relationships, communities/memberships, governance, credentials + signatures, delegations, grants, profiles, status lists, names, nonces). Everything specific to CoActOS's functionality goes in the **app DB**. The stack has no notion of a "decision" or a "meeting".

**The app DB (current `app.*` schema — 17 migrations, ~57 tables).** Groups: instance/setup; members/contexts/invites/auth/linked-devices; circles; roles + interests; governance rules/changes; decisions (+ steps/participants/comments/objections/proposal_versions/records/final_reviews/final_review_responses); votes (+ voters/responses); tensions; agreements (+ versions/signatures/named_signers); meetings (+ participants/sessions/rsvps/agenda/reminders/calendar feeds); chat (conversations/members/messages/key envelopes/sender keys/cursors/devices); notifications; purpose/metrics/AI; signature ceremonies; relationship sessions; audit log.

**Association (by UUID/DID only; no cross-DB FKs).** The app tables already carry the references — `identity_uuid` (~105 uses), `vtc_identity_uuid`, `vtn_identity_uuid`, `vtc_did`, `vtn_did`, `credential_uuid`, `status_list_uuid`, `community_did`:
- `app.members.identity_uuid` -> stack `identities.uuid` (the member's VTA)
- `app.circles.vtc_did` / `vtc_identity_uuid` -> the formal group's stack **VTC**
- `app.ceremony_signers.credential_uuid` -> the stack `credentials.uuid` (the **VSC**)
- `app.agreement_signatures` -> stack `credential_signatures`; `app.relationship_sessions` -> the stack `relationships` (**VRC**)

**Overlap that shrinks over time.** A few app tables are *orchestration* over things the stack now owns (`signature_ceremonies`, `relationship_sessions`, membership mirrors). They keep the workflow and reference the stack by UUID; the credentials/relationships live in the stack DB. `app.relationship_sessions` can collapse into the stack's `relationships`; `app.signature_ceremonies` stays as ceremony bookkeeping over stack credentials.

**Migrations — two ledgers, never mixed.** The stack's migrations ship with the package (`core/db`, schema 24) and migrate the trust DB. CoActOS owns `server/migrations/*` (`app` schema, 0001-0017) and a parallel device app-schema set for `coactos.db`. The DB-layer proof (`server/test/stack-db.test.ts`) exercises only the former.

**Consequence for the port.** Most of the app is unchanged: the app DB keeps its tables and its own migrations. The trust layer (a) moves trust facts to/from the stack DB and (b) references them by UUID (already the convention). The app's data-based functionality — decisions, votes, agreements, meetings, chat, metrics, purpose, AI, notifications, audit — remains app-side.


## 17. S1 trust-layer step: the UUID-first delta

Applying the mechanical path rewrite (vendored `src/` -> `@p2p-trust-stack/core`) surfaced the core delta: **the published stack (schema 24) is UUID-first; the server trust layer was written against schema 15's integer ids.** `tsc` reported **86 errors** across 7 files, rippling into any file that uses the trust entity types (e.g. `circle-service`). This is the trust-layer step's real work, done as one coordinated unit.

| Schema-15 (current) | Schema-24 (published) |
|---|---|
| `Identity.id`, `DidDocumentRow.id`, `StatusListRow.id`, `CredentialRow.id`, `MembershipRow.id` | `.uuid` (no integer id) |
| `MembershipRow.membershipCredentialId` | `membershipCredentialUuid` |
| `CredentialRow.statusListId` | `statusListUuid` |
| `repo.findById(tx, id)` | `repo.findByUuid(tx, uuid)` |
| `CreateCredentialInput.issuerIdentityId` | `issuerIdentityUuid` |
| `CreateMembershipInput.memberIdentityId` | `memberIdentityUuid` |
| `CreateStatusListInput.communityIdentityId` | `communityIdentityUuid` |
| `CreateFlipInput.statusListId` | `statusListUuid` |
| `DidManager.createCommunityDid(identityId)` | `createCommunityDid(identityUuid)`; `createMemberDid(memberUuid, communityUuid)` |

Files touched: `app.ts`, `identity/member-identity.ts`, `identity/member-service.ts`, `setup/setup-service.ts`, `signatures/signature-service.ts`, `trust/create-community.ts`, `trust/membership-credentials.ts`, `circles/circle-service.ts`.

**Execution:** reapply the one-pass path rewrite, convert integer-id usage to UUID usage site by site, `tsc` to green, then run the trust-dependent tests (needs `test:pg-up`). The `vta-core` device layer (signature/VRC/delegation stores) still uses the vendored repos and ports in S2/S3 so the DB stays schema-consistent end-to-end. The tree was returned to green after this discovery (no half-migrated state left in the working tree).


## 18. S1 decision — community/key model (direction)

**Direction (maintainer):** adopt the stack's `createVtc` and use the stack's credentials properly end to end:
- A **VTC** is created when a CoActOS team/project is made **formal** — it gets its own persistent **DID** (`createVtc`), on the stack.
- Membership = **invite (VIC) -> approval by a configured number of members -> VMC** (the stack's mint flow).
- **VTAs** stay the person-level baseline (portable across trust apps); all credentials (VTA/VTN/VTC/VIC/VMC/VRC/VSC/VEC/VWC/VDC) are used per the stack.
- This **retires D13's hand-rolled `createCommunity`** and its bespoke server-held community key.

**Clarifying "no persistent community key":** the community's **DID + public key** are persistent (identity + rotation log). What `createVtc` does not retain is the community's **private signing key** — so the community cannot itself sign *new* credentials after creation; later issuance is **authorized by admins** (the governance guard matches `actor_is_admin` on resolved primary DIDs) and signed by an **authorized signer** (admin/issuer DID), or recorded record-only. That is the stack's model.

**Open point — where post-creation issuance is signed:**
- (a) **Instance-held issuer:** the instance holds an authorized issuer/admin **context key** (encrypted) and signs server-side via `mintMembershipVmc(signerSecretKey)` — keeps today's "approve in-app -> VMC appears" UX with a *proper stack* issuer key.
- (b) **Device-signed:** the approving admin's agent signs; the instance records — purest per the stack.

Recommendation: **(a) now, converging to (b)** as the target.

**Port progress this pass (reverted to keep green):** rewriting `membership-credentials.ts` to UUID-first plus fixing `app.ts`/`circle-service.ts`/`member-service.ts`/`setup-service.ts` took the compile from **86 -> ~55 errors**. Remaining after this decision: replace `create-community.ts` with `createVtc` + the invite/approve/mint VMC flow, `signature-service.ts` (~16, mechanical), `member-identity.ts` (~6, rotation via `rotation-repo`/`persistPushedRotationLog`), and 3 test files.



## 19. S1 status & the `vta-core` boundary

- **The stack gives option (a) for free.** `DidManager.resolveCommunitySigningKey(uuid)` ("Model A custody") + `COMMUNITY_KEY_PASSPHRASE` — the community signing key is persisted encrypted on the host and resolvable to sign VICs/VMCs *after* community creation. So an "instance-held issuer key" is a **stack feature**, not a bespoke divergence. (Prefer this over CoActOS's own `community_key_secret` when we wire it.)
- **The remaining compile errors sit on the `vta-core` device-layer boundary.** `signature-service.ts` (VSC sign/verify/**store** via `recordSignatureCredential`) and `member-identity.ts` (rotation via `appendRotationEntries`/`readRotationLog`) call `vta-core`, whose stores write the trust DB through the **vendored** repos (integer-id). Completing them requires porting `vta-core`'s `signature-store` (+ `rotation-log-rows`) onto the published `rotation-repo`/`credentials`/`credential-signatures` — i.e., the S2 reconciliation bleeds into S1 here.
- **State:** the partial server port is preserved on branch **`s1-trust-layer-wip`** (86 -> ~30 errors): `trust-db.ts`, `membership-credentials.ts`, `create-community.ts` rewritten UUID-first; `app.ts`/`circle-service.ts`/`member-service.ts`/`setup-service.ts` fixed. `main` is green (`tsc` 0, stack tests 4/4).
- **Next:** continue on `s1-trust-layer-wip` — port the `vta-core` credential/rotation stores, then the 3 test files, to green.
## 20. S2: adopting the stack's `createVtc` wholesale

Running `create-community.test.ts` at runtime (in-memory trust DB) showed our `createCommunity` diverges from the stack's `createVtc`:
- `createVtc` writes **14 default `community_policy_bindings`** (the stack's policy system) and **mints the founding-admin VMC at creation** (`credentials: 1`). Ours writes neither.
- `createVtc` persists the community signing key via **Model A custody** (`DidManager`, `COMMUNITY_KEY_PASSPHRASE`); `resolveCommunitySigningKey` retrieves it — so the instance can still sign later VMCs, the stack's way.

**Next alignment step:** replace the hand-rolled `createCommunity` + bespoke `communitySigner`/`admitWithCredential` with the stack's `createVtc` + `DidManager.resolveCommunitySigningKey` + `mintMembershipVmc`. That adopts the policy bindings + Model A key custody + the founding VMC, matching the option-(a) decision (instance-held, stack-authorized issuer key) and removing the last bespoke divergence.

**Status:** the server trust layer now typechecks **green (0 errors)**; `create-community.test.ts` (3/3) and the stack tests (4/4) pass on branch `s1-trust-layer-wip`. The Postgres-backed suites (membership-credentials, signatures, ...) need Docker and were not run.

## 21. S2 item 1 is coupled to the device layer

Adopting the stack's `createVtc` wholesale (which mints the founding VMC via `mintMembershipVmc`, building it with the **published** DTG builder) is **incompatible with the current device layer**: `vta-core` (Metro-bundled, Node-free) verifies VMCs with the **vendored** `verifyDtgProof`, which rejects the published builder's proof format (confirmed: the agreements suite failed when the server used the published builder and passed with the vendored one).

Therefore the server keeps the **vendored DTG format** for issued credentials until the device moves to the stack (`agent-app-mobile`, embedded Node), at which point both sides can use the published builder and `createVtc` / `mintMembershipVmc` / `DidManager.resolveCommunitySigningKey` (Model A) can be adopted. Until then the correct, verified state is the current **hybrid**: published stack for **storage** (UUID-first schema 24) + vendored **wire formats** for credentials/rotation. `main` = 368 tests, 0 fail.

**Next options:** (S3) migrate the device to the embedded-Node stack (unblocks `createVtc`/Model A); or continue app features (S4 UI/IA) that don't touch the credential wire format.

## 22. S3: device on the embedded-Node stack (plan + first proof)

**Goal:** the CoActOS device runs the published `@p2p-trust-stack/*` as its agent (not the Metro-bundled `vta-core`), so device and server use ONE stack (storage + wire formats) — which unblocks `createVtc`/Model A (§21) and the full credential story (VTA/VTN/VTC/VMC/VRC/VIC/VSC/VEC/VWC/VDC).

**Proven (first step):** `scripts/agent-spike.mjs` runs `createAgentStack({ host: createNodeHost({ home }) })` in plain Node -> creates a VTA (`did:scid:vh:1:...`), returns an OOBI, and exposes the `identity`/`relationships`/`credentials`/`communities`/`profiles`/`contexts`/`delegations` domains.

**Approach (`agent-app-mobile` pattern):** a Capacitor shell + embedded Node runtime (`@capawesome/capacitor-nodejs` / nodejs-mobile) running `createAgentStack`; the UI is CoActOS's **Expo web build** in a WebView, driven by the Node agent over an event bridge. The device VTA keys live in the OS secure store via the stack's `Host`/keystore.

**What retires / changes:**
- `vta-core` (device VTA layer) + the hand-rolled trust calls in `client-core` -> replaced by `TrustStack` domain calls.
- The UI<->agent event bridge replaces direct expo-sqlite / vta-core access.
- Once on the stack, both sides use the published DTG builder -> adopt `createVtc` / `mintMembershipVmc` / `DidManager.resolveCommunitySigningKey`.

**Open decisions:** Capacitor+WebView vs RN+embedded-Node; the bridge protocol; bootstrap/relay config; keystore mapping; how much of `client-core`'s instance/client logic remains.

## 23. S3 device agent (module)

`device-agent/` is the embedded-Node agent the phone runs. `openDeviceAgent({ home, name, passphrase })` wraps `createAgentStack` + `createNodeHost` and returns the live `TrustStack`. Test `device-agent/test/agent.test.ts` proves it creates a `did:scid:vh` VTA, returns an OOBI, and exposes every `TrustStack` domain (`identity`/`relationships`/`credentials`/`communities`/`profiles`/`contexts`/`delegations`).

Deliberately **not yet a workspace** — adding one would require the Dockerfile to copy its `package.json` too. Run its test directly: `node --no-warnings --loader ./test-loader.mjs --test device-agent/test/agent.test.ts`.

**Next:** the shell (Capacitor + nodejs-mobile) that runs this agent alongside the Expo web UI, plus the UI<->agent event bridge; then swap `vta-core`/`client-core` trust calls for `TrustStack` domain calls.

## 24. S3 bridge (UI <-> agent)

`device-agent/src/bridge.ts` is the typed contract the WebView UI uses: `handleAgentRequest(stack, { id, op })` dispatches `identity.current`, `identity.oobi`, `credentials.list` (and returns errors for unknown ops) against the `TrustStack`. Test `device-agent/test/bridge.test.ts`. Extend `AgentRequest` as the app needs more domains.

**Next (S3 shell):** the Capacitor + nodejs-mobile shell that runs this agent alongside the Expo web UI, wiring this bridge over the shell's postMessage; then retire `vta-core`/`client-core` trust calls in favor of `TrustStack` domain calls, and finally adopt `createVtc`/`mintMembershipVmc`/Model A (plan §21).

## 25. S3 shell: follow `agent-app-mobile` patterns (verified against its source)

Read the actual repo (`package.json`, `capacitor.config.json`, `www/nodejs/index.js`, `www/`). The CoActOS device shell should mirror it:

- **Stack:** Capacitor 8 (`@capacitor/{core,android,ios,cli}`) + `@capawesome/capacitor-nodejs` ~0.2.
- **`capacitor.config.json`:** `{ appId, appName, webDir: "www", plugins: { Nodejs: { nodeDir: "nodejs", startMode: "auto" } } }`.
- **Layout:** `www/` = WebView UI (`index.html`/`main.js`/`styles.css`); `www/nodejs/` = embedded Node project (`index.js` = composition root, committed `bootstrap.env`); `patches/`; `scripts/` (`setup.mjs` vendors the stack + shims argon2 + patches the plugin; `init-bootstrap.mjs`; `check-bridge.mjs`/`check-ui.mjs`; `run-android/ios.mjs`).
- **Bridge = Capacitor's `bridge` module** (`require('bridge')` via NODE_PATH -> `const { channel, app } = bridge`): UI fires `channel.on('<op>', payload)`; Node replies `send('<event>', data)` (`status` progress + terminal events + `hello`/`ready`). One op per event.
- **App-api only:** the app programs against `@p2p-trust-stack/app-api`; `runtime/*` never imported; `@p2p-trust-stack/core` only for the OOBI helper.

**Two hard gotchas (from their code) the CoActOS shell MUST handle:**
1. **Import the stack dynamically, after setting `process.env.P2PTS_HOME`.** Importing `@p2p-trust-stack/app-api` has a module-level side effect (`new AgentRegistry()` -> `ensureP2ptsHome()` mkdir); Android's default `/data/.p2pts` is not writable -> crash. Set `P2PTS_HOME` to `app.datadir()` first.
2. **The `nodejs-mobile` default runtime is Node 18.20.4** - no `node:sqlite` (needs >=22.5) and no `WebAssembly` on iOS (libp2p-noise needs WASM; the plugin adds a `deps/polywasm` polyfill). `scripts/setup.mjs` must upgrade/patch the runtime, and probe both at boot.

**CoActOS variation:** agent-app-mobile uses a plain-JS UI; CoActOS's is Expo, so the shell loads the **Expo web export** into `www/` (still plain files).

**Correction to §22/§24:** the bridge is Capacitor's `channel`/`send` (not a bespoke postMessage); `device-agent/src/bridge.ts` should be wrapped by (or expressed as) `channel.on`/`send` handlers (same idea as their `check-bridge`).

## 26. Communication: the trust fabric is TSP/libp2p (the stack); the UI bridge is local-only

Two DIFFERENT communication concerns — not to be conflated:

1. **Trust / network (device<->device, device<->utility server, agent<->agent): TSP over libp2p — the stack.** `createAgentStack` builds the transport; the `TrustStack` domains (`relationships.connect(oobi)`, `credentials.*`, `communities.*`, `messaging.send`, `delegations.*`, `contexts.*`) ARE the TSP comms. CoActOS must NOT invent a protocol here — `device-agent` only calls stack domains.
2. **Local UI<->agent (WebView UI <-> the embedded Node runtime in the same app): Capacitor's `bridge` (`channel.on`/`send`) — NOT a network protocol, carries NO trust traffic.** This is exactly what `agent-app-mobile` does: the in-app plumbing that lets the UI drive its own agent. It must not be confused with, or replace, TSP.

**The real place CoActOS is bespoke and should move onto the stack: device<->instance.** Today the app talks to its org instance over a bespoke REST API (`client-core/src/instance-client.ts`, bearer tokens, `coactos://` links, the relayed relationship ceremony D17, a bespoke chat relay). Stack-native means those **trust** flows use the app-api domains over **TSP/libp2p** against the **utility server** (the org VTN hub): `relationships` (OOBI -> RFI/RFA -> VRC), `credentials` (VMC/VIC/signatures), `communities` (invite/propose/approve), `messaging` (chat), `delegations`, `contexts`. CoActOS keeps only its **app-only** data (decisions, agreements, votes, meetings, metrics, ...) as a **Layer-5** layer on that same utility server.

**Decisions to confirm:** (i) move device<->instance trust + messaging onto the stack (retire the bespoke REST/relay for trust); (ii) keep app-only data as utility-server L5; (iii) keep the thin local UI<->agent bridge (unavoidable).

## 27. Data placement (confirmed)

§26's "decisions" were muddy; the maintainer's intent is:

- **Trust is not compromised.** The full stack (TSP/libp2p; VTA/VTN/VTC/VMC/VRC/VIC/VSC/VEC/VWC/VDC) is the whole point, used per the stack everywhere it is needed.
- **App-only data lives in TWO places per org:** the **utility server** (the org hub — canonical for the org) **and the local agent trust app on the device** (`P2PTS/trust-apps/coactos/<org>/coactos.db`) — the subset **relevant to that user** (their decisions, agreements they are party to, their meetings, their chats, the org's purpose/metrics). Both are CoActOS-owned DBs, associated to the stack by UUID (§16).
- **The local UI<->agent channel is fine** (Capacitor `channel`/`send`; local, non-trust).

So per org: **stack trust DB + CoActOS app DB on the device**, and **stack trust DB + CoActOS app DB on the utility server**; **TSP/libp2p for all trust traffic**; CoActOS's own sync for app data (server authoritative, device holds the relevant subset).

**Next:** (a) the trust-flow -> `TrustStack`-domain mapping (the S3 work list — what on the server side retires); (b) the app-data sync model (server <-> device, per-user relevance).

## 28. S3 shell scaffolded (`device-shell/`)

Scaffolded the Capacitor shell, mirroring `agent-app-mobile`: `device-shell/` with `package.json`
(Capacitor 8 + `@capawesome/capacitor-nodejs`), `capacitor.config.json` (`webDir: "www"`,
`plugins.Nodejs.{nodeDir,startMode}`), the WebView UI (`www/index.html`, `main.js`, `styles.css`),
the embedded Node app (`www/nodejs/{index.js,bootstrap.env,package.json}`), the pure-JS argon2 shim
(`patches/argon2-shim/`), and `scripts/{setup.mjs,check-bridge.mjs}`.

- `www/nodejs/index.js` sets `P2PTS_HOME` to `app.datadir()/p2pts` BEFORE the dynamic stack import
  (Android gotcha), then wires the Capacitor `channel.on`/`send` bridge to `identity.current`,
  `relationships.oobi/list`, `credentials.list`, `communities.list`.
- `scripts/setup.mjs`: install `www/nodejs` deps, swap `@node-rs/argon2` for the shim, pin the Android
  Node-24 runtime (needs the SDK to build the APK), verify (shim + a VTA smoke).
- `scripts/check-bridge.mjs`: static check (passes) - every UI `send('<op>')` has a Node
  `channel.on('<op>')` and every Node terminal event is rendered.
- Not a workspace (keeps the Docker build untouched). Build steps in `device-shell/README.md`.

**To port from `agent-app-mobile`:** the iOS path + the C++20 plugin patch; confirm the exact
`Nodejs.channel` API + Gradle runtime variable names; drop the Expo web export into `www/`.
(The `init-bootstrap.mjs` + relay item from the original list was **dropped**: the app has no
relay. Instances are reached over HTTPS from a scanned `coactos://` link, in-person connections
exchange QR payloads verified locally, and `www/nodejs/index.js` never read `bootstrap.env`.)

## 29. S3 build-readiness: bootstrap, plugin patch, Expo web (a/b/c)

Pulled the three remaining `agent-app-mobile` pieces so the shell is build-ready.

**(a) bootstrap + plugin patch.** *(The bootstrap half was later removed — nothing in the app reads `bootstrap.env`; see the note above.)* `device-shell/scripts/init-bootstrap.mjs` (copied verbatim;
GPL-3.0-only OR commercial, Trust Stackers) writes `www/nodejs/bootstrap.env` from a relay host plus
`--peer-id` (or `--seed-hex`/`--words-file` to *derive* it — the seed is never written: a client holds
no key material). `npm run init:bootstrap`. `patches/capacitor-nodejs-cxx20.patch` sets
`CMAKE_CXX_STANDARD 20` (Node 24's V8 headers hard-require it); `scripts/setup.mjs` now applies it in a
new idempotent step **[2]**.

**(b) utility-server integration.** `docs/utility-server-integration.md`: CoActOS is **L5** on the org
VTN hub. **Shape A** (recommended): CoActOS's app service runs *alongside* the utility server — trust
via the stack/TSP, app-only data + routes owned by CoActOS. Distinguishes the two channels (trust =
TSP; app-only = CoActOS HTTP), per-org data placement, one-org-one-hub deployment, and migration order.

**(c) Expo web export.** `device-shell/scripts/build-web.mjs` (`npm run build:web`) exports the
`mobile/` Expo web app into `device-shell/www/` (the `webDir`). New `mobile/src/device-bridge.ts` is the
WebView side of the UI↔agent channel — **local-only**, `inDeviceShell()` gates the embedded agent vs
the instance REST client — so the real UI can drive the embedded agent. `.gitignore` excludes the
export bundle (`www/_expo`, `www/assets`); the committed `www/` stays the fallback dev UI.

**Remaining:** the iOS runtime path; confirm the exact `Nodejs.channel` API + Gradle runtime variable
names against a live build.

