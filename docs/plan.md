# CoActOS Sovereign — Plan (current)

**Status:** Current and authoritative for new work · **Updated:** 2026-11-29
**Built on:** `@p2p-trust-stack/core` + `@p2p-trust-stack/app-api` **0.2.0** (stack schema 24), pinned exactly · dual-licensed **AGPL-3.0-only OR commercial**.

> **Supersedes** `docs/coactos-sovereign-plan.md` (the vendored-`src/` era) and folds in `docs/updates-plan-2026-11-06.md`. The old plan is kept for history with a SUPERSEDED banner. Dated decisions live in `docs/decisions.md`.

## 1. North star

CoActOS Sovereign is a **trust app on the published P2P Trust Stack**, consumed as the app context `contextId: "coactos"`. It has two halves:

- **Personal.** A private space — the **PersonalSpace** — where a person manages their own identity (their VTA, agent name(s), profile/RCard claims, default public profile) and keeps **assets** they choose to share or not.
- **Social.** Group **Spaces** where people collaborate. Each Space carries the tooling CoActOS already offers: members, teams & projects, chat, meetings, votes, metrics, purpose, tensions, roles, decisions, agreements, rules, AI assistant and audit log.

Principles:

- A person's identity is a standard stack **VTA**, not a CoActOS account; CoActOS is one context on it and works with any stack-issued VTA.
- The stack vocabulary is **obscured** by the app UI — a Space *is* a VTC, but the user only ever sees "Space".
- **Private keys stay on the person's device**, in the embedded agent.

## 2. Product model

Three top-level functions:

- **Profile** — set up and manage your identity: your VTA (surfaced as "your identity"), agent name(s), profile/RCard claims, and your default public profile. Backed by the stack's `identity` / `names` / `profiles` domains, obscured behind simple UI.
- **Connections** — create and manage **VRCs** with other people (scan each other's QR codes, exchange OOBIs over Signal, etc.) and track each connection, including whether it is direct or through a Space.
- **Lobby** — a panel for each Space you belong to; found your own Space (through an organization, so it is a **VTC inside that organization's VTN** — D-18); see and accept invitations to join. A Space with a **public Join capability** also takes **join requests** (petitions) from people it does not know, decided by the Space's **governance** (see D-16). A member can **invite** someone they hold a **VRC** with directly, or someone known only by an **agent name** or their **VTA DID** (subject to the Space's inviter rules). A petition is *not* an invitation — approval is what leads the Space to invite. There is no self-service join: **membership is always issued by the Space** (a VMC from a VIC).

**Where the rules live.** A Space's rules — including its join policy — are the **Space's own governance** (stack policy), not app data: the app *reads and proposes* them, never stores them (D-16). The existing app-level "Rules" screen covers **app-only** actions; the trust-flavoured ones (invite, membership) belong on the stack's policy (open item, §13).

Everything else lives **inside a Space** — the old Home/Productivity/Governance/Admin navigation becomes the inside of a GroupSpace.

## 3. Obscuring layer

The app never shows stack vocabulary. Mapping:

| The user sees | The stack is doing |
|---|---|
| Space | a **VTC** (community) with its own governance rules |
| Organization / CoActOS Server | a **VTN** (served by the utility server / hub) |
| Your identity | a **VTA** (`did:scid:vh`) |
| Connection | a **VRC** (relationship credential) |
| Membership / Membership Level | a **VMC** (membership credential) |
| Invitation | a **VIC** |
| Assent / signature | a **VSC** (verified signature credential) |
| Delegation | a **VDC** |
| Profile / claims | `profiles` / `profile_claims` |

## 4. Runtime & targets

- **Device (mobile)** — the **Capacitor shell** in `device-shell/`, with an **embedded Node agent** running the published stack. This is required: the stack needs a real Node runtime (`node:sqlite`, libp2p/TSP) and Expo cannot host one. The shell also hosts the device's app databases.
- **UI inside the shell** — the **Expo web export** (`mobile/` → `device-shell/www/`), shipped as-is. The **native Expo build is retired** as the device app. Moving to a plain-web UI (React + Vite) shared by shell and browser is a **later, separately-justified option**, not part of the first phases (see §13).
- **Desktop browser** — the same web app, served by the CoActOS instance. A browser holds no identity: it is a **linked client**, authorized by the phone (stack `contexts` + `delegations` on the same VTA).
- **Keys** — held by the embedded agent on the device, unlocked by passphrase. A biometric gate is an app-level addition (Capacitor plugin), not a change to where keys live.

## 5. Architecture

```
Device (mobile)                          Desktop browser
+-------------------------------+        +-------------------------------+
| Capacitor shell               |        | Web app (same code, served    |
|  WebView UI (Expo web export) |        |  by the CoActOS instance)     |
|  --- bridge (local only) ---  |        |  holds NO identity of its own |
|  Embedded Node agent          |        +--------------+----------------+
|   stack trust DB + keys       |                       | authorized by the
|   PersonalSpace app DB        |                       | phone (contexts +
|   GroupSpace replica(s)       |                       | delegations)
+---------------+---------------+                       |
                | TSP / libp2p (trust)                  | HTTPS (app-only)
                v                                       v
        +-------------------- CoActOS server (L5, app-only) ----------------+
        |  GroupSpace app DBs (SQLite) - app-only routes - serves web app  |
        +------------------------------+----------------------------------+
                                       | alongside
                       +---------------v---------------+
                       | Utility server (VTN hub, L5)  |  stack trust, TSP
                       +-------------------------------+
```

## 6. Data model

Two databases, associated by UUID/DID only — **no cross-database foreign keys**:

- **Stack trust DB** (owned by the stack; in the agent on device, on the hub for the org): identity, DID docs, keys, rotation log, relationships, credentials (VMC/VIC/VRC/VSC/VDC), governance, profiles, claims.
- **CoActOS app DB** (owned by CoActOS): everything app-only — decisions, votes, tensions, agreements' text & signer sets, meetings, metrics, purpose, notifications, audit, chat content, **assets**. References stack entities by UUID/DID.

Placement — **one app DB per Space**:

| DB | Type | Lives | Holds |
|---|---|---|---|
| **PersonalSpace** | personal | device only (agent) | personal app data + **assets** + profile presentation prefs (pointers to stack-owned profiles/claims) |
| **GroupSpace** | group | server-authoritative (CoActOS server); device replica of the user-relevant subset | group tooling data + **shared assets** |

- **SQLite everywhere** for app data, device *and* server: `node:sqlite` inside the device agent, and on the server behind a **pg-compatible shim** (`server/src/db/sqlite.ts`) so the ported SQL is unchanged. The stack/hub store is separate (upstream uses Yugabyte).
- Stack-owned facts are **never** duplicated into the app DB — only referenced.
- **Governance rules are stack-owned too.** A Space's rules (its join policy among them) are the community's **policy bindings**, evaluated by the stack's policy engine — not app rows. The app reads them (and proposes changes through governance); it never stores them (D-16).

## 7. Asset model

An **asset = content + an identity attestation + sharing/permission metadata.** A personal asset is attested with a **self-issued signature credential** (D-20), its content is bound either as a **live reference** or **pinned to a digest**, and it has a **version chain** where a change supersedes the previous version (D-21).

- **Content** — one of: a **local file** (document, image) stored on device; an **external resource** (e.g. a Google Doc) the owner wants to make verifiable; or an **app-native object** (an agreement, a decision proposal, a document created in CoActOS).
- **Attestation** — a stack **signature credential (VSC)** binding the content to a verified DID, for **provenance, ownership and sharing**. Reuses the existing signature flow (`signArtifact` / `keepSignature`).
- **Permissions** — app-data rules in the owning Space's DB, **revocable**, granting access to a **connection** (VRC) or a **Space**. A shared asset is normally a reference, not a copy.

**GroupSpaces hold shared assets**: PersonalSpace assets their owner shares *into* the Space, plus assets created *by* the group (agreements, decisions, shared documents).

- **Open questions** (tracked in §13): hash-pinned vs URL-referenced external content and version handling; verifying external assets may need the hub's DID resolver.
> Note: "PersonalSpace is device-only" describes the *metadata and locally stored files*; externally-hosted content lives wherever it lives.

## 8. Deployment

- **A PersonalSpace needs no server.** It lives entirely on the device.
- **A GroupSpace requires a CoActOS server and a utility server** (the org's **VTN hub**). A person either deploys their own CoActOS server, or joins someone else's and is granted permission to create a group.
- **Shape A (adopted):** the CoActOS app service runs **alongside** the utility server. All **trust** goes through the stack over TSP/libp2p against the hub; CoActOS owns only its **app-only** data and routes (see `docs/utility-server-integration.md`).
- **Directory & landing pages (P10, D-17).** A **central CoActOS directory service** holds **opt-in, Space-signed** listings and serves a **landing page per Space** (`/s/<space>`): name/kind, purpose, member count, and *how to join* — a **Petition** action when the Space's governance allows it, otherwise "invitation only". It is an **index, never an authority**: membership stays the Space's VMC. It is also the requester side of the join flow (a petition needs a shared store to reach the Space's members).

## 9. UI / IA

- Top level: **Profile · Connections · Lobby**.
- A **Space** contains the collaboration tooling (the old Home/Productivity/Governance/Admin navigation, reorganised), including VRC badges on member panels.
- The detailed UI notes in `docs/Notes for CoActOS Sovereign.md` are folded here and annotated as partly superseded.

## 10. Stack alignment

- Consume `@p2p-trust-stack/core` + `app-api` **0.2.0** (stack schema **24**) as a **dependency**. **Delete the vendored `src/` (schema 15)** and repoint `vta-core` / `client-core` onto the packages.
- `vta-core` remains the documented **device bridge** to stack formats until a native `Host` ships upstream.
- Retire the bespoke device↔instance **trust** plumbing per `docs/s3-trust-flow-mapping.md`: the `coactos://setup|join|connect|link` trust links, the relayed VRC ceremony (D17), the auth challenge/response for trust, and credential-sync polling — replaced by stack flows over TSP.
- Remove `src/platform/fpts-home.ts`; adopt the stack's `P2PTS` home (`P2PTS_HOME`).

## 11. Repository layout (target)

| Path | What |
|---|---|
| `device-shell/` | **The device app**: Capacitor 8 + embedded Node agent (stack) + the UI web export. |
| `mobile/` | The UI source (Expo). Built to a web export for the shell and the browser; **not** shipped as a native app. |
| `server/` | The CoActOS instance: **app-only (L5)** service + per-Space app DBs (SQLite) + serves the web app. |
| `vta-core/` | Device bridge to the stack formats (until a native host ships). |
| `client-core/` | CoActOS on the device: instance app-client, chat, links. |
| `app-core/` | CoActOS app data layer for devices: the per-Space SQLite app DB (PersonalSpace) + the asset registry. |
| `deploy/` | Docker Compose: the CoActOS server + utility-server hub. |
| ~~`src/`~~ | **Removed** (vendored stack, schema 15). |
| `docs/` | This plan; integration notes; S3 retirement list; security review. |

## 12. Roadmap

| Phase | Deliverable |
|---|---|
| **P0 · Docs** | This plan + `docs/decisions.md`; supersede the stale docs. **(done)** |
| **P1 · Stack alignment (A0)** | ✅ Done 2026-11-29 — vendored `src/` (schema 15) deleted; `vta-core`/`client-core`/server + all tests repointed to `@p2p-trust-stack` 0.2.0 (schema 24, device migrations regenerated); `check:portability` walks the package's shipped `src/`; root deps pruned. |
| **P2 · Runtime** | ✅ Done 2026-11-29 — the Capacitor shell is the device app; the native Expo build is retired (no native scripts/EAS/native onboarding screens); `mobile/` is the UI source, built as a web export for the shell + browser. PersonalSpace → P3. |
| **P3 · Data model** | ✅ Done 2026-11-29 — **P3a:** the device PersonalSpace app DB + asset registry (`app-core`). **P3b:** the server app DB is **SQLite** (a pg-compatible shim over `node:sqlite`); the whole server suite runs without Postgres. |
| **P4 · Profile** | ✅ Done 2026-11-29 — the **Profile screen** (`mobile/src/app/profile.tsx`) over the agent's `names.*`/`profiles.*` ops: your identity, profiles + claims, the default public profile, and registered agent names. (Top-level navigation → P8.) |
| **P5 · Connections** | ✅ the **Connections screen** (`mobile/src/app/connections.tsx`) over the agent's stack-native `relationships.*`/`oobi` ops: your OOBI, connect by OOBI, the relationship list, disconnect. ✅ **The bespoke relayed ceremony is retired** (P8, D17): `org/[instance]/connect.tsx` and `connection/[id].tsx` are deleted and a scanned `coactos://connect` link now points at Connections. |
| **P6 · Lobby & Spaces** | ✅ **P6a** — the Lobby screen (`mobile/src/app/spaces.tsx`) over the agent's `communities.*`/`credentials.*` ops: your Spaces, invitations (a **VIC** → accepting issues the membership **VMC**), founding a Space (a VTC under an org VTN). ✅ **P6b** — invitations are **connection-anchored**: a member invites someone they hold a **VRC** with and hands over the VIC's **OOBI**; agent-name- and DID-level invitations are subject to the Space's inviter rules. ✅ **P6c** — **join requests (petitions)**: `@coactos/app-core` records petitions + per-member **endorsements** (an app-only **mirror**); a petition is **not** an invitation. ✅ **P6c′** — the **policy left the device** (D-16): a Space's join policy is the **Space's own governance**; the Lobby surfaces pending **governance proposals** to **co-sign** (and the client exposes the `communities.propose` path) instead of editing a device-local `space_join_policy`. Petitions are recorded as endorsements and the Space decides. ⏳ Relocating the group tooling inside a Space → P8. |
| **P7 · Web login via device** | ✅ Done 2026-11-29 — a browser is authorised by a **stack delegation** (D-29): the phone's VTA signs a `DelegationCredential` over the browser's **own** sign-in and chat keys (`EmbeddedVtaLayer.delegateDeviceKeys`, exposed through the agent as `vta.delegateDevice`), the instance verifies it against the member's rotation log and requires it to name exactly the keys the browser asked for, and the **chat directory** verifies the same credential per device — so a server-minted device fails and cannot get sender keys. The `coactos-link/v1` statement, its `linkNonce` and the phone's context-key approval are **retired**; `app.linked_devices.approval` became `delegation`. One behavioural change: a browser must now present a chat key, because the delegation names it. |
| **P8 · UI / IA** | ✅ Done 2026-11-29 — **the top level is Profile · Connections · Lobby** (`mobile/src/tabs.tsx`); the transitional `home.tsx` is gone and a new identity lands in the Lobby. ✅ a **Space detail** (`mobile/src/app/space/[uuid].tsx`): header, roster and governance from the stack (`communities.detail`), plus the **workspace** — so the tooling (chat, meetings, decisions, votes, tensions, agreements, teams & projects, roles, rules, metrics, purpose) is reached from *inside* the Space. ✅ the **bespoke relayed connect ceremony is retired** (`connect.tsx` + `connection/[id].tsx` deleted; D17/P5). ✅ **a Space is founded through its organization** (D-18): the Lobby creates the group on the instance and formalizes it, so the VTC is parented to that organization's VTN; the org's `vtnDid` is carried with the saved instance, listed with its Spaces, and each Space opens its workspace (`/org/<instance>/group/<id>`). ✅ **the two Space listings converge** (D-19): a Space appears once — the stack community and the organization's formal circle are matched by DID (`community.did === circle.vtc_did`) — and its **workspace is the Space's own scope** on the instance (`?circleId=`), reached from `/space/<uuid>`. ⏳ the remaining Space-data questions are now **decided** rather than open: a per-Space app DB is deferred until a Space can be hosted elsewhere (D-24), and org-wide data stays org-level (D-28); replication of a VTC into the agent is P11. |
| **P9 · Deployment** | ✅ Done 2026-11-29 — the compose stack is **app + Caddy + the one-shot `init`**: Postgres is fully removed (the service, `pgdata`, the `postgres_password` secret, and the `pg_dump`/`pg_restore` paths — backups now snapshot SQLite with `VACUUM INTO`). The **image builds again**: the Dockerfile still copied the deleted `src/` and `agent-app/` (P1) and omitted the `app-core` workspace, so `docker compose up --build` could not work; fixed and verified with a real `docker build` plus `docker compose config`. The hub stays a separate service (Option A, its own repo — `deploy/utility-hub/`), attached with `COACTOS_TRUST_HUB_URL`. |
| **P10 · Directory & Space landing pages** | ✅ Done 2026-11-29 (**D-30**) — **Listings**: opt-in (`PUT`/`DELETE /api/v1/spaces/:id/listing`, admin, signed on the phone), signed by the **Space itself** (its VTC's C-DID key, the same key that issues its VMCs) over a `coactos-space-listing/v1` descriptor stored verbatim and published with the signer's public key, so anyone can verify it; served as `GET /api/v1/directory` + `/api/v1/space?did=…` and as a **server-rendered landing page** at `/s/<space>` — a link that works with no app, saying how one may join (a **petition** when the Space's governance allows it, else "invitation only"). **Petitions** (the requester side) live on the **Space's server** (`app.space_petitions` + endorsements): filed with a signed `coactos-petition/v1` statement, endorsed only by that Space's members (signed `coactos-endorse/v1`), with the bar **captured at filing** from the Space's own `request_membership` binding; reaching it **admits** the petitioner through the ordinary VMC path. Still an index, never an authority (D-17). **UI**: the Space screen has a *Directory & joining* section — an admin "List this Space"/update/withdraw (with the landing link), petitions to endorse or decline for members, and "Ask to join"/withdraw for everyone else; the **Lobby** shows petitions from the Space's server (falling back to the device mirror only for Spaces with no reachable server) and says the Space's own bar. |
| **P11 · Space data & the hub** | 🟡 **Ours landed 2026-11-29 (D-31)** — the device side of replication: a **Space-signed** `coactos-space-records/v1` snapshot (`vta-core/src/space/records.ts`: `buildSpaceRecords` / `verifySpaceRecords` / `spaceRecordsDigest` / `projectSpaceSubset` / `isNewerSpaceRecords`) applied into the app-DB **mirror** (`app-core` migration 0005: `applySpaceMirror` / `spaceMirror`), with the subset rule and the "only ever newer" rule tested both ways — a replayed snapshot cannot weaken a Space's rules, and what a device does not keep is reported rather than stored. ⏳ **Pending (hub, its own repo)**: `registerMaterializer` for `governance` / `vtc-membership` (both `notWired` in the catalog) so they project the Space's rows **and sign that envelope with the Space's community key** — then a device can pull them (`ExchangeQueryParticipant`) or take the queue-row fan-out. Also pending: the hub's **DID resolver** for assets whose signer is unknown (item 8), and VTC replication into the agent (item 13c). |

## 13. Open items

1. ~~External content binding~~ — **done 2026-11-29 (D-21)**: an asset declares how its content is bound (`reference` = a path/link that may change, the attestation binding the descriptor; `pinned` = bound to a `contentDigest`), and versions are a **chain** (`asset_version`): changed content is a new version that supersedes the old, while an attestation stays stamped on the version it covered. In the UI: pin on create, **Versions** per asset, and "Record a new version".
2. **GroupSpace replication** — **P11 (hub + ours)**: the CRE RecordSets already exist (`exchange:governance` / `:vtc-membership` / `:credential`, `target: 'peer'`, `recordedBy: 'server'`); the *materializers* are the server's, so the moving part is the hub's wiring. **Ours is done (P11/D-31)**: the device half is `vta-core`'s Space-signed snapshot + the subset and monotonic rules, applied into the `app-core` mirror — verified by tests, and portable (no hub needed to test it). The hub's remaining contract is small and explicit: register the two materializers (both `notWired`) so they project the Space's rows **and sign the `coactos-space-records/v1` envelope with the Space's community key**.
3. ~~Server app-DB shape~~ — **decided (D-24)**: one SQLite file per instance, with a Space as its formal circle's scope; a per-Space file only when a Space can be hosted by another server.
4. ~~"Associated with a server" + "permission to create a group"~~ — **already enforced**: the instance's own membership gates every app call (`requireMember`) and creating a Space requires the app's `group.create` action at `circle-service.create`. A stack *grant* stays an option, not a gap (see D-27).
5. ~~Public Space directory + join-request flow~~ — **done 2026-11-29 (P10 / D-30)**: an opt-in, **Space-signed** listing (`app.space_listings`, verified against the signer key that travels with it), a **landing page per Space** at `/s/<space>` (server-rendered, so a link works without the app), and the **requester side** of the join flow on the Space's own server: petitions + endorsements with the bar from the Space's stack governance and admission through the ordinary VMC path. The **phone UI** for these (list/petition/endorse screens) is the remaining piece. A **join request is not an invitation**, and it never admits anyone by itself (D-14 / D-16).
6. ~~Biometric gate~~ — **done 2026-11-29 (D-25)**: the passphrase stays the base and is now what a launch actually asks for (the agent's seed is sealed at boot); after a passphrase unlock the shell offers to keep the passphrase in the OS keystore, and a later launch offers "Unlock with ⟨Face ID / fingerprint⟩" with typing always available. Two SPM-ready plugins (`@aparajita/capacitor-biometric-auth` + `-secure-storage`) are imported by one file (`mobile/src/biometric.ts`) and pinned in **both** `device-shell/package.json` (the native side) and `mobile/package.json` (the WebView's JS half); the policy has 11 tests in the new `mobile` test suite, and **both platforms were built** while adding it (Android APK + iOS app, plugins linked). A device without biometry is simply never offered it. **Your on-device run is the last step** — `device-shell/README.md` has the steps and what to check. Bonus finding: an Android build on a **JDK 25** dies evaluating `settings.gradle`, so `npm run setup` now pins a JDK 17–21 (and `android:build` goes through `scripts/gradle.mjs`).
7. ~~Long-term UI tech~~ — **decided (D-26)**: keep the Expo web export (already the image's build path and what the device shell wraps).
8. **Verification of external assets** — **P11 (hub)**: resolving an *unknown* DID needs the hub's resolver. Verifying a credential we already hold needs nothing new — the signer's rotation log travels inside it, which is how the VSC and self-attestation paths already work.
9. ~~Personal asset attestation~~ — **done 2026-11-29 (D-20)**: a personal asset is attested with a **self-issued Signature Credential** (`intent: 'self-attest'`, `community` = the signer's own VTA DID, `membershipDigest` = the digest of their own context delegation). `vta-core` gained `attestArtifact` (verified: the same verifier a community signature uses), the agent gained `app.asset.attest`, and the PersonalSpace screen has an **Attest** action — the asset keeps the credential's uuid and the signed digest. The digest covers the asset's **descriptor** (`urn:coactos:asset:<uuid>`), not its bytes: which binding to use is still item 1.
10. ~~Server app DB (P3b)~~ — **done (2026-11-29)**: the server app DB is SQLite and the pg path is gone. **P9 removed the last vestige:** the `postgres` service, the `pgdata` volume, the `postgres_password` secret and the `pg_dump`/`pg_restore` backup path are deleted — backups now use SQLite's `VACUUM INTO` (`server/src/index.ts backup-app` / `backup-trust`).
11. ~~Reading a Space's policy~~ — **done 2026-11-29 (D-22)**: `PolicyService` resolves a community's rules through the stack's own engine (`resolveCommunityRules` / `resolveCommunityClaimTypes`) plus what this node has recorded, served by `GET /api/v1/community-policy?did=…`. The Space detail shows the applied rules, the claim types it may issue, and how many rule types the catalog defines.
12. ~~The app "Rules" vs stack policy~~ — **done (D-22 + D-27)**: a Space's rules are read and applied through the stack's engine, and the split is recorded — **stack policy** governs trust acts at issuance, the app's `GOVERNED_ACTIONS` govern app-only acts and mirror the rest.
13. **Space-scoped server data & the two listings** — **done in P8 (D-19)** for scoping and the DID match. What remains is now decided or routed: (a) **org-wide attribution** — **decided (D-28)**: it stays org-level; (b) **a per-Space app DB** — **decided (D-24)**: deferred until a Space can be hosted elsewhere; (c) **VTC → device replication** — **P11 (hub)**.

**Cost per item:** §14 below sets out which layer each one touches — our workspaces, the stack packages (`@p2p-trust-stack/*`, pinned 0.2.0), or the hub.

## 14. Who changes what (what "updating the stack" would mean)

An open item's cost depends on **which layer** it touches — three of them:

- **Ours** — our workspaces: `vta-core`, `client-core`, `app-core`, `server`, `mobile`, `device-shell`, `deploy`. Changeable at will.
- **The stack packages** — `@p2p-trust-stack/core` + `app-api`, pinned **exactly at 0.2.0** (D-0.2). A change here means a new upstream version and a deliberate bump.
- **The hub** — `utility-server` (its own repo: deployed, not imported). Replication (`exchange`/CRE) and the DID resolver live there.

| Open item | Touches | What that means |
|---|---|---|
| 2 · GroupSpace replication | **hub** (sets ship in the package); our half **landed** | the CRE RecordSets exist (`exchange:governance`, `:vtc-membership`, `:credential`, `:governance-proposal`); the server owns their materializers. Our side is done and tested (`vta-core/src/space/records.ts` + `app-core`'s mirror, D-31) — the hub's materializer must project the Space's rows **and sign the `coactos-space-records/v1` envelope** with the Space's community key |
| 3 · Server app-DB shape | **ours** | the instance's own SQLite layout |
| 4 · "Associated with a server" + creating a group | **ours** | `group.create` is already a governed action; a stack grant only if we want it verifiable |
| 5 · Directory + landing pages (P10) | **ours** | ✅ landed: `server/src/directory/{space-directory-service,landing-page}.ts`, migration `0019_space_directory.sql`, `/s/<space>`; entries are Space-signed |
| 6 · Biometric gate | **ours** | a Capacitor plugin |
| 7 · Long-term UI tech | **ours** | Expo web export vs React + Vite |
| 8 · Verifying external assets | **hub** | depends on its DID resolver |
| 11 · Reading a Space's policy | **ours** | The stack's `0020_community_policy_bindings.sql` runs in the **device trust DB too** (vta-core's generated migrations include it), and `core` exports `resolveCommunityRules(db, communityUuid)` — so the app can read a Space's rule itself, from a DB it already opens. No upstream change. (`app-api` still has no read, but we don't need it.) |
| 12 · App Rules vs stack policy | **ours** (either way) | A rule is **a row**, not code: `trust_task_templates` (family `'rule'`) holds the rule body as JSON (`when`/`require`/`decision`/`params`), read at decision time by `resolveCommunityRules`, and `core` ships `trust-task-catalog-repo`. `POLICY_ACTIONS` already has `request_membership` and `POLICY_FACTS` already has `min_approvals`, so a join-request rule is an **insert**, not a package change. The one caveat is *consistency*, below. |
| 13(b) · a Space's own app DB | **ours** | server layout |
| 13(c) · VTC replication into the agent | **hub** (sets ship in the package) | `exchange:governance` / `:vtc-membership` / `:credential` are `target: 'peer'` with `recordedBy: 'server'` — the design is server→agent on connect. The *materializers* are the server's (`registerMaterializer`), so the work is the hub's wiring, not ours. (App-level *state* can still sync over our own API; we already do that for invitations.) |
| 13(a) · org-wide data attribution | **ours** | a server decision (keep org-level, or attribute to a Space) |

### Does a new governance rule need a package change?

**No — it is an insert.** The catalog is deliberately "policy as data": the rule *definition* is a JSON `template` row, and the *evaluator* is generic code that reads it. So adding a join-request rule means inserting one `trust_task_templates` row (family `'rule'`) plus the community's `community_policy_bindings` row that applies it, with `params` (e.g. `min_approvals: 3`). `core` exposes `trust-task-catalog-repo` and `seedDefaultBindings`, so we can do this from **our** code against the DBs we own (the instance's trust DB, the device agent's).

Two caveats worth knowing (both about *consistency*, not capability):

**How it travels — the CRE (Computed Record Exchange) is *shipped*, not just designed.** `core/exchange` defines it, and the sets that matter here are:

| RecordSet | target | resync | recorded by | what it carries |
|---|---|---|---|---|
| `governance` | `peer` | `on-connect` | `server` | thresholds **and `bindings`** (its ACL lists `include: ['thresholds','bindings']`) |
| `governance-proposal` | `peer` | `on-demand` | `server` | the immutable proposal (how a **change** travels) |
| `governance-events` | `utilities` | `on-demand` | `server` | server ↔ server policy broadcast (pubsub, `REPLICATION_TOPIC`) |

So the picture you described is the design: a community's governance — **including its policy bindings, i.e. params like `min_approvals`** — is **recorded at the server** and reaches members' devices on connect (with a fan-out that reaches offline members too).

**The one exception: the catalog itself is not in any RecordSet.** No materializer covers `trust_task_templates`; upstream's convention is that catalog rows are seeded by the package migration, i.e. the catalog is a **shared, globally-identical vocabulary**, while *bindings* are per-community state that replicates. That splits the work cleanly:

- **Bindings (per Space, with params) — ours to write; they replicate** by design.
- **Rule definitions — upstream** (a catalog row in the package), which is the correct ask for a rule that *every* node — and every other app — should read the same way.

One caveat on the hub: in the package the `governance` materializer is registered by the server (`registerMaterializer`; `notWired` by default), so **governance replication from our instance depends on the hub's wiring** — the "trust-flow wiring in progress" our runbook already notes.

**Implemented (D-22):** `server/src/policy/policy-service.ts` does exactly this — it reads a community's rules through the stack's own resolver (`GET /api/v1/community-policy`), applies one as a binding for a rule type the catalog defines (`POST /api/v1/community-policy/bindings`), and **refuses any rule the catalog lacks** rather than writing a binding the stack would silently ignore.

**Implementing rule definitions on our node (D-23):** `applyCoactosRuleCatalog` (`server/src/trust/coactos-rule-catalog.ts`) seeds our rules into this node's catalog when the trust DB opens.

### Writing a rule — what the engine actually requires

Found while building D-23, and worth knowing before writing another rule:

- **`valueFact` must name a fact declared in the platform's catalogue** (`POLICY_FACTS`). The engine *refuses* an unknown one, so a configurable rule's knob has to be one of the declared names — a CoActOS-invented param name does not work. `min_approvals` is the catalogue's slot for exactly this ("binding-supplied minimum approvals for a configurable rule").
- **All bound rules share ONE flat fact bag per community** (`resolveCommunityRules` merges their params), and it is **last-writer-wins** in `(priority IS NULL), priority, rule_type` order. The platform's own `vic-issue` template declares `min_approvals` with default **1**, so binding it next to a rule that wants 3 silently wins (it sorts after `task:coactos:*`). Rows with a non-null `priority` sort *first* — i.e. they lose the merge — so `priority` is **not** a precedence knob here.


**Rule of thumb (already followed):** extend **our** layers using the stack's existing primitives, and never fork its wire formats or constants. §13.9 is the model — a self-issued Signature Credential reusing the stack's credential builder and verifier, so **no upstream change and no version bump**. Policy is the same story: rules are **data** (catalog rows), so adding one is an insert in our layer, not a patch to the package. Where we must *not* improvise is **`exchange`/CRE replication** (§13.2, §13.13c): it already ships as declared RecordSets, and the hub owns their materializers — so the work there is the hub's wiring plus our consumption, never a parallel implementation.



## 15. References

- `docs/decisions.md` — the decision record (dated).
- `docs/utility-server-integration.md` — CoActOS as L5 on the utility server.
- `docs/s3-trust-flow-mapping.md` — the trust-flow → stack-domain retirement list.
- `docs/security-review.md` — security findings.
- **Superseded / historical:** `docs/coactos-sovereign-plan.md`, `docs/updates-plan-2026-11-06.md`, `docs/Notes for CoActOS Sovereign.md`.