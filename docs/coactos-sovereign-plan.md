> **⚠️ SUPERSEDED (2026-11-29).** This plan describes the **vendored-`src/` era** (schema 15, "no libp2p", Postgres app DB). The current plan is **[docs/plan.md](plan.md)**, which moves CoActOS onto the published `@p2p-trust-stack` 0.2.0 (schema 24), introduces PersonalSpace/GroupSpace, and restructures the UI to Profile/Connections/Lobby. Kept for history. IGNORE THIS PLAN ENTIRELY. DO NOT EVEN BOTHER READING FROM HERE.


# CoActOS-Sovereign — Architecture & Implementation Plan

**Date:** 2026-09-24
**Status:** All open decisions resolved (2026-09-24); ready for Phase 1
**Source applications:** CoActOS (`tfm-application`), fpcrowdfund (`FPTS/fpcrowdfund`)
**Trust layer:** P2P Trust Stack (`src/`, vendored from fpcrowdfund; to be refreshed from lp2ptoip)

**Interoperability principle:** A person's VTA is **not** a CoActOS identity. It is a standard P2P Trust Stack VTA that the person brings to CoActOS and takes to every other VTA-driven app. CoActOS is one **app context** on that VTA (`contextId: "coactos"`), following lp2ptoip's *One SCID, Many Apps, Many Devices* architecture (`docs/one-scid-many-apps-architecture.md`). Everything CoActOS stores that belongs to the person (credentials, relationships, signatures) uses standard formats that any conforming app can read and verify.

**Purpose:** Recast the decision-making, governance, projects & teams, and agreements functions of CoActOS as a self-hostable application built on the P2P Trust Stack. People hold their own keys on their own devices; organizations run their own instances. The application facilitates trust **between people** — the organization is a container (a VTN) whose governance rules apply to verified members, not a party that vouches for or signs on behalf of its members.

---

## Table of Contents

1. [Decisions Confirmed](#1-decisions-confirmed)
2. [Architecture Overview](#2-architecture-overview)
3. [Trust Model](#3-trust-model)
4. [Identity, Keys & Authentication](#4-identity-keys--authentication)
5. [Signed Acts](#5-signed-acts)
6. [Governance Rules](#6-governance-rules)
7. [Chat & Notifications](#7-chat--notifications)
7a. [Meetings](#7a-meetings)
8. [AI Assistance](#8-ai-assistance)
9. [Data Model Mapping (CoActOS → Sovereign)](#9-data-model-mapping-coactos--sovereign)
10. [Trust Stack Integration Notes](#10-trust-stack-integration-notes)
11. [Technology Stack](#11-technology-stack)
12. [Directory Structure (Target)](#12-directory-structure-target)
13. [Implementation Phases](#13-implementation-phases)
14. [Open Decisions](#14-open-decisions)
15. [Risks](#15-risks)

---

## 1. Decisions Confirmed

| Topic | Decision |
|---|---|
| VTA ownership | The VTA belongs to the **person's VTA layer**, not to CoActOS. CoActOS is an app context provisioned from it (§4). A VTA created anywhere (agent-app, fpcrowdfund, another VTA app) works in CoActOS, and a VTA first created during CoActOS onboarding is an ordinary FPTS VTA usable everywhere else. |
| Key custody | Root keys stay in the VTA layer **on the person's device** (iOS Keychain / Android Keystore). CoActOS holds only its **HKDF-derived context keys**. Instances store public keys only (`custody='remote'`). |
| Key backup | **Root:** standard stack mechanisms only (24-word seed phrase, QR device transfer, stack recovery), never a CoActOS-specific format. **CoActOS context state** (e.g., chat sender-key state): a passphrase-encrypted blob on the instance, opaque to the operator. |
| Deployment | **Self-hostable instances**, **one organization per instance**, shipped as a Docker Compose stack reachable at a DNS name (HTTPS/WSS). **Postgres is bundled in the stack. No Neon, no external-database option.** Goal: the easiest possible deployment (§11a). Instance maintenance (backups, upgrades) is handled by the hosted-instance maintenance package, not by the app. |
| Where people's VTAs live | **On their own devices, in the agent's trust database** (the VTA meta DB holding private keys, credentials and DID data). The hosted instance is centralized app infrastructure. It is never where anyone's VTA lives, and it holds only public keys and replicated copies of credentials. |
| Trust DB tiers | **Device** trust DB (expo-sqlite; person's own identity, credentials, peers) + **instance** trust DB (Postgres; org VTN/VTC identities, member public keys, memberships, replicated credentials from in-app activity). See §4a. |
| Group formality | Teams/projects are either **formal** (VTC-backed, VMCs, own admission policy) or **informal** (plain app records, members drawn from verified org members). Informal can be upgraded to formal. See §3.1. |
| Transport | **No libp2p.** Devices talk to instances over HTTPS + WebSocket. TSP messages, where used, ride over an HTTPS/WSS `TspTransport` adapter. |
| Multi-org | One device VTA can join organizations on **many instances** (org switcher in the app). Membership and credentials are **instance-scoped** — each instance invites and verifies under its own governance. |
| Client | **React Native / Expo** (iOS, Android, web), TypeScript end to end. |
| Trust stack reuse | Copy `src/` **unmodified**; replace wholesale from lp2ptoip when it stabilizes. App code never edits `src/`. |
| Trust schema | **Schema 15** (fpcrowdfund `src/`) for now. Instance trust DB on SQLite until the lp2ptoip sync brings a matched `src/` + Postgres migrations (UUID-first). App layer uses UUIDs only. |
| DID methods | **`did:scid:vh` exclusively for VTAs** (people): verifiable history, pre-rotation, `alsoKnownAs`, rotation log, witnesses. **`did:peer:4` for communities** (org VTN, formal VTCs) and for other identifiers that are never rotated: community DIDs don't need scid:vh's features. This matches schema 15's `createVtc`. |
| Formally signed acts | **Agreement signatures, final decision records, role assignments, peer VRCs.** Votes, consent/objections, comments are recorded but **not** individually signed. Signed acts use a new **Verified Signature Credential (VSC)** through the existing credential workflow (§5). |
| Agreement signers | **Follow the group** (live signer list), verified at signing time (§5.4). |
| Chat privacy | **End-to-end encrypted in v1.** The instance operator cannot read message content (§7). |
| Organization signatures | The org VTN is **not** a default signer of anything. Governance rules may require it (or a group VTC) as a signer. |
| Scope in | Decision processes + quick votes, tensions, purpose, governance metrics, AI decision assistant, circles/teams/projects + members + invites, roles, agreements (scoped signer sets), chat, notifications, **meetings** (governance and group meetings, §7a; added 2026-09-25). |
| Scope out | Tasks/workboards, OKRs/accountability/compliance, budgets/escrow/financials, billing/subscriptions, learning/skills/courses, personal calendar events and interview scheduling, tours, time tracking. |
| Migration | Clean break. CoActOS code is reference material only; no data import. |
| AI | Each operator supplies their own provider key; design for local LLMs as well. |

---

## 2. Architecture Overview

```
 ┌──────────────────────────────── Person's device ───────────────────────────────────────┐
 │  VTA LAYER (shared, app-neutral — FPTS_HOME/vta/ equivalent)                           │
 │   root + pre-rotated keys (Keychain/Keystore) · did:scid:vh rotation log · name        │
 │   credentials: VMCs, VRCs, VSCs (standard DTG VCs, presentable in any VTA app)         │
 │   context registry: coactos, crowdfund, agent-web, …                                   │
 │          │ provisions context "coactos" (HKDF-derived keys + binding)                  │
 │          ▼                                                                              │
 │  COACTOS APP CONTEXT (Expo app — FPTS_HOME/contexts/coactos/ equivalent)               │
 │   context signing + agreement keys · instance registry · E2E chat state · org caches   │
 └───────────────┬──────────────────────────────┬──────────────────────────────────────────┘
                 │ HTTPS (REST) + WSS (realtime)│ HTTPS to a different instance
                 ▼                              ▼
 ┌──────────────── Instance: org.example.com ───────────────┐   ┌── Instance: other.org ──┐
 │  Fastify server (Docker)                                 │   │  same image, own VTN,   │
 │   • setup wizard  • challenge/response auth  • REST API  │   │  own members, own rules │
 │   • WS gateway    • push dispatcher  • AI provider layer │   └─────────────────────────┘
 │  TRUST DB (SQLite, persistent volume)  ◄─ identity_uuid ─►  APP DB (bundled Postgres)  │
 │   identities, DID docs, VTN/VTC keys,     bridge           circles, roles, decisions,   │
 │   memberships, VMCs, credentials                           agreements, chat, purpose…   │
 │  Redis: WS fan-out, per-user delivery queues, job queue                                 │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
```

*(The instance trust DB is SQLite on the instance's data volume until the lp2ptoip sync; after that it moves into the bundled Postgres, in a separate `trust` schema (§4a).)*

The Trust DB / App DB boundary follows fpcrowdfund exactly: the trust DB knows nothing about decisions or agreements; the app DB knows nothing about DID methods or key material. `identity_uuid` (UUIDv5 of the DID) is the bridge.

---

## 3. Trust Model

| CoActOS concept | Sovereign representation |
|---|---|
| User | The person's own **VTA** (app-neutral, held in their device's VTA layer), acting in CoActOS through the `coactos` context. Registered at each instance as `custody='remote'`. |
| Tenant / organization | **VTN** created by the setup wizard. Keys held by the instance (`custody='local'`); governed by its founding admins, whose device signatures authorize ceremonies (M-of-N). |
| Formal team / project | **VTC** affiliated with the org VTN. Created through a ceremony signed by its founding admins' devices. |
| Informal team / project | Plain app record; no VTC, no VMCs. See §3.1. |
| Membership (org or group) | **VMC** issued by the VTN/VTC under its governance policy. Group membership requires active org membership. |
| "Verified member" | Holder of an active, unrevoked VMC for that community. This is the gate every governance rule starts from. |
| Person-to-person trust | **Peer VRC** minted by both parties after a relationship handshake (`src/relationship/`). Lives in each person's wallet; the instance only relays. |
| Endorsement | *(Nice-to-have, later phase)* a person-issued credential about another person. |

### 3.1 Formal and informal groups

| | **Formal** | **Informal** |
|---|---|---|
| Trust representation | VTC affiliated with the org VTN | None — app DB record only |
| Membership | VMC issued under the group's admission policy | Added by the group's creator/admins; must be verified **org** members |
| Governance rules | Own rules (override org defaults) | Inherits org defaults; may set lightweight app-layer rules |
| Decisions, votes, tensions, agreements, chat | Yes | Yes — signatures are still by verified people |
| Creation cost | Ceremony (background, 1-of-1 by default) | Instant |
| Typical use | Standing teams, funded projects, anything with accountability | Quick working groups, one-off tasks, spikes |

- **Upgrade** informal → formal: a ceremony creates the VTC, then VMCs are issued to the current members (each admission still passes the new policy). Records, decisions and agreements carry over unchanged; history notes the date the group became formal.
- **No downgrade** in v1: revoking a VTC is a governance act, not a toggle.
- **Nesting**: informal groups may sit under formal groups or the org. Formal groups may only sit under the org or another formal group (so the VTN → VTC affiliation chain stays unbroken).
- The org's governance rules decide who may create formal groups and who may create informal ones.

### 3.2 Instance-scoped credentials

**Credentials are instance-scoped.** When someone uses their VTA at a second instance, they are formally invited and verified there under that instance's rules, producing new, separate VMCs. Instances do not read or rely on each other's memberships. The only thing that travels is the person's DID (and any VRCs they choose to present).

---

## 4. Identity, Keys & Authentication

### 4.0 The VTA layer and the CoActOS context

CoActOS never owns a person's root identity. On the device there are two layers, matching `FPTS_HOME/vta/` and `FPTS_HOME/contexts/<contextId>/` in the one-SCID-many-apps architecture:

| Layer | Holds | Who may use it |
|---|---|---|
| **VTA layer** (app-neutral) | Root signing + agreement keys, pre-rotated next keys, `did:scid:vh` rotation log, `alsoKnownAs` / human name, the person's **credentials** (VMCs, VRCs, VSCs), context registry | Any VTA app the person provisions |
| **CoActOS context** (`contextId: "coactos"`) | HKDF-derived context signing + agreement keys (`fpts-context:coactos:sign` / `:agree`, the derivation already in lp2ptoip's `agent-app/src/context-manager.ts`), instance registry, E2E chat state, cached org data | CoActOS only; revocable by deleting it, with no rotation and no effect on other apps |

**Both layers live on the person's own devices. Nothing identity-related lives in the hosted instance** except public keys and replicated copies of credentials.

**Where a VTA lives (one VTA, many devices).** The P2P Trust Stack's primary VTA host is the **agent-app on a laptop or desktop**: the VTA and its keys in `FPTS_HOME/vta/` (SQLite + keystore), unlocked with the VTA passphrase. Phones are the newer host. The same VTA moves between them by seed phrase or QR transfer (one-SCID doc §13; interop tested in both directions in `vta-core`).

| Where CoActOS runs | Who holds the VTA | How CoActOS gets its context keys |
|---|---|---|
| Phone app | `vta-core` embedded (MVP) → lp2ptoip mobile agent app | `EmbeddedVtaLayer` now; `ExternalAgentHost` via app-to-app handoff later |
| Web app on a laptop **with the agent-app** | The agent-app (`FPTS_HOME`) | `ExternalAgentHost` to the local agent-app: the browser asks, the agent-app asks the person (passphrase), then hands over the derived `coactos` context keys + delegation. **Needs an agent-app provisioning API upstream** (and the U4 fix). |
| Web app on a laptop **without the agent-app** | The person's phone | **Linked browser**: the browser makes its own non-extractable key and shows it as a QR code; the phone scans it and signs a short-lived, revocable delegation for that key in that organization. |

Either way the browser ends up with a key backed by a delegation the instance verifies identically. Acts that should need the VTA itself (VRCs, identity changes, and optionally agreement signatures) can require the phone or the agent-app.

**Who hosts the VTA layer on a phone.** On iOS and Android, apps from *different publishers* cannot share a keychain or files. So the long-term answer is lp2ptoip's planned **mobile agent app**:

```
 ┌──────────── one phone ────────────────────────────────────────────────┐
 │  Mobile agent app (future)            CoActOS app                     │
 │  Keychain: ROOT keys                  Keychain: coactos CONTEXT keys  │
 │        ▲  1. "provision coactos" (deep link + CoActOS ephemeral key)  │
 │        │  2. person approves in the agent (biometric)                 │
 │        └─ 3. context keys + VDC, encrypted to the ephemeral key, ──►  │
 │              returned via callback link                               │
 └───────────────────────────────────────────────────────────────────────┘
```

Everything stays on the device. The agent app keeps the root, and CoActOS only ever receives its derived context keys. Any VTA app from any publisher can use the same handoff.

**MVP (until the mobile agent app exists): embedded VTA layer.** CoActOS carries the VTA layer inside its own app sandbox: a separate module, `vta-core`, with standard formats, standard derivation, and root and context keys in separate keychain items. `client-core` talks to it only through an `AgentHost` interface:

- `EmbeddedAgentHost` (MVP): the VTA layer inside CoActOS.
- `ExternalAgentHost` (later): the deep-link handoff above.

When the mobile agent app ships, the person moves their root into it (seed phrase or QR transfer), CoActOS deletes its embedded root copy, and it keeps working through `ExternalAgentHost`. The same SCID is used throughout. `vta-core` is written so it can seed lp2ptoip's mobile agent app rather than compete with it.

### 4.1 Getting a VTA into CoActOS

On first run CoActOS offers, in this order:

1. **Use my existing VTA.** Provision the `coactos` context from the VTA layer already on the device (the mobile agent app, once it exists).
2. **Bring my VTA from another device.** Standard `importSeedPhrase` or QR transfer (one-scid-many-apps §13), then fetch and verify the rotation log (§12.2 of that doc).
3. **Create a new VTA.** Runs the **standard** `ScidVhAgent.create` flow into the VTA layer, not into CoActOS storage. The result is an ordinary FPTS VTA, named at the VTA level (the person's name, not an app alias), with the seed phrase shown and confirmed. CoActOS then provisions its context from it like any other app would.

In all three cases the SCID is the same one every other VTA app sees.

**Resolution anchors (MVP):** CoActOS instances serve their members' rotation logs over HTTPS (`GET /did/<scid>/log`) as the `src` resolution anchor. Because `did:scid:vh` logs are self-certifying (SCID = hash of genesis, hash chain, signatures), a verifier doesn't have to trust the instance serving them. Publishing to the standard FPTS anchors (bootstrap/utility servers) is added once they expose HTTPS endpoints.

### 4.1a Seed-derived rotation keys (stack-wide convention, not CoActOS's)

Every signing key the VTA will ever use is derived deterministically from the 24-word seed:

```
root seed (256-bit, the BIP-39 phrase)              → key index 0 (exactly what exportSeedPhrase encodes today)
sk[n][c] = HKDF-SHA256(ikm = root seed,
                       salt = "p2pts/scid-vh/rotation/v1",
                       info = n ‖ c)                → Ed25519 seed for rotation index n, candidate c
```

- **Pre-rotation:** at inception (and at every rotation to index `n`) the device commits to the hashes of the index `n+1` candidates (`computeNextKeyCommitments`), which supports `did:scid:vh`'s multi-candidate `nextKeyCommitments`.
- **Recovery:** enter the phrase → fetch the rotation log → derive index 0, 1, 2… until the derived key matches the log's current key → restored at the current state, with the next keys ready.
- **Security property:** pre-rotation protects against compromise of a *device* key. It does **not** protect against compromise of the seed phrase itself, because the seed yields all future keys. The seed phrase must stay offline.
- **Build now, upstream later** (a tracked divergence, §10a). The derivation is a property of the VTA, so other agents must eventually restore it the same way. Until upstream adopts it:
  - it is versioned (`scheme: "p2pts-seed-rotation/v1"`) and recorded in the VTA's local metadata;
  - index 0 is identical to today's `exportSeedPhrase`, so a VTA that hasn't rotated restores in any current agent;
  - only a VTA that has rotated needs a v1-aware agent to restore from the seed phrase alone. Rotation is rare (months), and the embedded `vta-core` is that agent in the meantime.

**Device portability:** `ScidVhMethod` takes an optional `RotationLogStore`. `src/did/rotation-log-store.ts` only *type*-imports `node:sqlite`, so `client-core` supplies an expo-sqlite-backed store. lp2ptoip's `ContextManager` is Node-only (`node:crypto`, `node:fs`). `client-core` re-implements its HKDF derivation with `@noble/hashes`, byte-for-byte compatible, and cross-checks it against test vectors generated by the lp2ptoip code.

### 4.1b Binding the context key to the VTA: Verified Delegation Credential

Instances and other apps must be able to verify that a signature made with the CoActOS context key **is the person's VTA acting**. We use the **Verified Delegation Credential (VDC)** proposed in the DTG working group. `CredentialFactory` already has it in schema 15 (`DelegationCredential`, `vc_type = 'delegation'`, built with `buildDtgCredential`):

```jsonc
{
  "type": ["VerifiableCredential", "DTGCredential", "DelegationCredential"],
  "issuer": "did:scid:vh:1:…person",               // signed by the ROOT key, on device
  "credentialSubject": {
    "id": "did:scid:vh:1:…person",                  // delegating to itself…
    "delegate": { "publicKeyMultibase": "z6Mk…", "keyAgreementMultibase": "z6LS…" },   // …in the form of the context keys
    "context": "coactos",
    "purposes": ["authentication", "assertionMethod", "keyAgreement"],
    "rootKeyVersion": 3                             // rotation index of the signing root key
  },
  "validUntil": "…"
}
```

- Presented at join and login, attached to (or referenced by) every VSC, and used to find a member's chat key-agreement key.
- **Revoked** through the status-list mechanism when the person revokes the CoActOS context. No rotation is needed and other apps aren't affected.
- **Rotation:** after a root rotation the device re-issues the VDC under the new root. VSCs made earlier still verify, because verification uses the root key and VDC that were valid at `validFrom`.
- **Fit with `CredentialFactory`:** the registry marks VDC as `community-governed` with a ceremony, which suits delegation *within a community*. A person delegating to their own context key is `self-issued` and signed on the device, so it goes through the same holder-signed ingestion path as VSCs (§5.6). Upstream note: allow a `self-issued` governance model for `DelegationCredential`. The Verified Authorization Credential (VAC) isn't needed for MVP.

### 4.2 Joining an instance

1. The user opens an invite link or scans a QR code: `https://org.example.com/join/<token>`.
2. The app fetches `/.well-known/coactos` → instance name, org VTN DID, policy summary.
3. `POST /auth/join` with `{ did, contextBinding, inviteToken, signature }`. The instance resolves the DID from standard anchors, verifies the context binding (§4.1b), and the signature over a server-issued nonce proves possession of the context key.
4. The server calls `createRemoteVta()` (custody `remote`) and records a **pending** org membership.
5. Governance policy decides admission (auto-accept on valid invite, or admin approval). On admission the VTN issues a VMC; the device stores a copy.

### 4.3 Login (challenge/response)

Uses the existing `src/services/vta-auth.ts`:

```
device → GET  /auth/challenge?did=…     ← { nonce, expiresAt }    (issueChallenge)
device → POST /auth/verify { nonce, signature }                    (verifyChallenge)
       ← { accessToken (≈15 min), refreshToken (device-bound) }
```

Mobile clients use bearer tokens rather than cookie sessions. The challenge is signed with the **CoActOS context key** and verified via its binding to the VTA, so the root key is not used for routine logins. Refresh re-signs a challenge silently (biometric unlock), so no private key leaves the device and no password is sent at login.

### 4.4 Backup & recovery

- **The VTA (root):** only the stack's standard mechanisms: seed phrase, QR device transfer, and the stack's recovery service (`src/services/recovery.ts` / utility-server recovery backup). CoActOS offers these flows but defines no format of its own, so a VTA recovered anywhere is recovered everywhere.
- **The CoActOS context:** context keys are **re-derived** from the root (HKDF), so they need no backup. The only CoActOS-specific state worth backing up is E2E chat key state. That goes in an encrypted blob on the instance: Argon2id → `encKey` (never leaves the device) + `authKey` (gates download, rate-limited), XChaCha20-Poly1305. It's opaque to the operator.

### 4.5 Multi-instance

The app keeps an instance registry (`url`, VTN DID, access token, cached VMCs). One VTA across all instances. Each instance sees the same DID and derives the same `identity_uuid`.

---

## 4a. Trust Databases

There are three trust-DB tiers across the wider stack. This app uses two of them.

| Tier | Where | Engine | Holds |
|---|---|---|---|
| **Device: VTA layer** (app-neutral) | Each person's phone/computer | **The agent's trust database** (standard trust-stack schema): in `vta-core` for MVP, in the mobile agent app later. This is the VTA meta DB, where the person's private-key references, credentials and DID data live | Own VTA identity + DID doc + rotation log; key **references** (private keys in Keychain/Keystore); the person's **credentials** from every app and instance: VMCs, peer VRCs, VSCs; peers' DID docs |
| **Device: CoActOS context** | Same device | `expo-sqlite` in CoActOS's own storage | Context keys (derived), instance registry, chat state, cached org data: nothing another app needs |
| **Instance** | The org's hosted Docker deployment (a server, not a user device) | SQLite on the data volume now; bundled Postgres (`trust` schema) after the lp2ptoip sync | Org VTN + VTC identities and their keys; member VTAs as `custody='remote'` (public keys only); memberships, governance, VMCs issued; **replicated credentials from in-app activity** (agreement signatures, decision records, role assignments); nonces |
| Utility server | Trust Stackers network infrastructure | YugabyteDB | Network-level services (name registry, identity lookup). Not required by this app; optional integration later. |

**How this maps onto the existing code:**

- `src/db/data-source.ts` is the seam. Every repository in `src/db/repositories/` depends only on `DataSource` (plus `uuid`), so the same repositories run on all tiers.
- **Instance → Postgres:** lp2ptoip's `utility-server/src/db/yugabyte-data-source.ts` is already a `pg.Pool`-backed `DataSource` (placeholder conversion, SERIALIZABLE transactions with retry). It works against plain Postgres, so after the sync the instance trust DB moves into the bundled Postgres (`trust` schema) with no extra infrastructure. The app's copy lives in `server/src/db/`, not `src/`.
- **Device → expo-sqlite:** a small `DataSource` adapter in `client-core` over expo-sqlite's async API. Migrations are bundled as strings (the Node migrator reads files via `node:fs`).
- **Replication:** when a person signs something, the signed credential is stored in the instance trust DB and pushed to each participant's **VTA-layer** credential store, not the CoActOS context. The device copy is the person's own proof: it survives the instance going away, and other VTA apps can present it.

**Schema-version caveat (important for Phase 1):**

| Source | Trust schema version |
|---|---|
| fpcrowdfund `src/` (what we vendor now) | 15 |
| lp2ptoip `src/` | 19 |
| lp2ptoip `utility-server` Postgres migrations | 20 (includes 0018/0019 "UUID-first" redefinition; drops `identities.peer_id`) |

The Postgres migrations available today do **not** match fpcrowdfund's schema-15 code (e.g., `createVtc` checks `peer_id`, which the Postgres schema no longer has). `src/` and its Postgres migrations must come from the same upstream commit. **Decision:** stay on schema 15 with a SQLite instance trust DB until the lp2ptoip sync.

**App-layer discipline that makes the later sync painless:** the app refers to trust entities **only by UUID** (`identity_uuid`, `credential_uuid`, `membership_uuid`) and never by integer `id`. That's already the fpcrowdfund bridge convention, and it is exactly what upstream's UUID-first schema moves to.

---

## 5. Signed Acts

### 5.1 Why a new credential kind

The DTG credential types in `src/services/credential-factory/` cover relationships (VRC), membership (VMC), invitations (VIC), personas (VPC), endorsements (VEC) and third-party witnessing (VWC). None of them expresses **first-person assent**: "I, this verified member, agree to this exact artifact."

- A VWC means a *third party* attests to someone else's event.
- A VEC means a *community* vouches for a credential.

Reusing either would mislead verifiers. So we define one new kind, the **Verified Signature Credential (VSC)** (confirmed name and meaning; taken to the DTG working group **after** it's proven in this app), and run it through the same issue → verify → revoke lifecycle the factory already uses for the other kinds.

### 5.2 VSC shape

W3C VC built with `buildDtgCredential({ subtype: 'SignatureCredential', … })` (eddsa-jcs-2022 DataIntegrityProof):

```jsonc
{
  "type": ["VerifiableCredential", "DTGCredential", "SignatureCredential"],
  "issuer": "did:scid:vh:1:…signer",              // the signer's VTA (the person, not CoActOS)
  "validFrom": "2026-…",
  "credentialSubject": {
    "id": "urn:coactos:<orgVtnDid>:agreement:<uuid>:v3",   // the signed artifact
    "signedDigest": "sha256:…",                  // JCS digest of the canonical artifact
    "artifactType": "agreement",                 // agreement | decision-record | role-assignment | role-acceptance
    "intent": "assent",                          // assent | attest-outcome | assign | accept
    "community": "did:peer:4:…vtc",               // VTC (formal group) or org VTN (informal group / org level)
    "membershipDigest": "sha256:…",              // digest of the signer's VMC: ties the act to verified membership
    "signerCapacity": { "roleId": "…" },         // optional: signing as a role holder
    "taskContext": "<threadId>"                  // the signing ceremony
  },
  "proof": { … }
}
```

- **One VSC per signer**, not one multi-signature credential. This supports live signer lists, people signing at different times, and individual withdrawal.
- **Built and signed on the device.** `buildDtgCredential` is pure JS, so the private key never leaves the device. The instance only verifies and stores. The proof's `verificationMethod` is the CoActOS context key, and the VSC carries (or references) its binding to the VTA (§4.1b), so any VTA app can verify it without trusting CoActOS.
- **App-neutral.** Nothing in a VSC requires CoActOS to interpret it. The `urn:coactos:…` subject only names the artifact; the claim fields are generic. Other VTA apps can issue and verify VSCs for their own artifacts.

### 5.3 Lifecycle, reusing the existing workflow

| Stage | Mechanism |
|---|---|
| Issue | Device builds and signs the VSC. The instance runs `verifyDtgProof` against the signer's key **as of `validFrom`** (resolved from the `did:scid:vh` rotation log), checks `signedDigest` matches the artifact, and checks the VMC behind `membershipDigest` was active at signing. Then it stores the VSC in trust `credentials` + `credential_signatures` and replicates it to the participants' device trust DBs. |
| Aggregate | A signing **ceremony** per artifact (agreement ratification, decision finalization, role assignment + acceptance), modeled on `tx/ceremony-coordinator.ts`: proposal = artifact digest; approvals = VSCs; completion rule comes from governance rules (all, quorum, specific roles). |
| Verify | Proof + key-at-time + digest + membership-at-time + status list. Works offline from the device copy. |
| Revoke | Withdrawal (e.g., leaving an agreement) or supersession via the status-list mechanism (`status_lists`). A new agreement version needs new VSCs; old ones remain valid for the old digest. |

### 5.4 Which acts produce VSCs

| Act | Intent | Signer(s) by default |
|---|---|---|
| Agreement signature | `assent` | Each member of the live signer set (§5.5) |
| Final decision record | `attest-outcome` | ADVICE / CONSULTATIVE / INDIVIDUAL_ACTION → the decider; CONSENT / CONSENSUS / INTEGRATIVE → the facilitator; governance rules may add co-signers (participants, role holders, or the VTC/VTN), but the org is **never** a default signer |
| Role assignment | `assign` then `accept` | Assigner, then assignee |
| Peer relationship | — | Existing peer VRC (`src/relationship/vrc-mint.ts`), not a VSC |

**Decision records** also carry `recordsDigest`: a hash over the unsigned votes, consent responses and objections at finalization. Individual responses stay lightweight, but they can't be changed afterward without detection.

### 5.5 Live agreement signer lists

- The signer set is a **group reference** (a formal or informal group, the whole org, or named people), evaluated live.
- **Ratification:** the agreement becomes ACTIVE when the governance rule's threshold is met among the members at publication (default: all).
- **Joiners:** people who become verified members later appear as *outstanding signers* and are prompted to sign. Governance rules decide consequences, e.g., "may not propose decisions in this group until signed."
- **Leavers:** removed from the outstanding list; their VSC stays in the history.
- Every signature checks membership **at the moment of signing**.

### 5.6 Where the code lives (schema 15, `src/` unmodified)

`CredentialFactory`'s kind union, `CREDENTIAL_REGISTRY` and builder switch are closed inside `src/`, and its `mint()` expects a server-held signing key. So in v1:

- `server/src/credentials/app-credential-factory.ts` wraps the `src/` factory. DTG kinds are delegated to it; `SignatureCredential` is handled with the same primitives (`buildDtgCredential`, `verifyDtgProof`, `credentialsRepo`, status lists).
- Storage uses `vc_type = 'custom_endorsement'`, the factory's existing catch-all for kinds with no dedicated column value (VIC and VPC already use it). An app-side index records the real kind.
- **Upstream proposal:**
  - add `SignatureCredential` to `CredentialKind`, `CREDENTIAL_REGISTRY` and a `vc_type` value;
  - add a **holder-signed ingestion path** (`ingest(presignedVc)` → verify + store), which every device-held-key flow needs, not just this one;
  - once proven here, bring the VSC shape to the DTG working group.

  After the sync, the wrapper is deleted and existing VSCs are re-tagged in place.

---

## 6. Governance Rules

Two layers:

1. **Trust layer (VTN/VTC policy)** — the existing `JsonPolicyEngine` (`src/services/policy-engine.ts`) governs admission, VMC issuance/revocation, admin changes, affiliation. Its action set is fixed by `src/`, so the app does not extend it.
2. **App layer (group governance rules)** — a small rule engine in the app, using the **same condition-tree shape** (`all` / `any` / `not` + facts). Rules are set per org, can be overridden per group, and are resolved hierarchically the way `resolveEffectivePolicy` works for VTN→VTC. Examples:
   - who may open a decision process / quick vote / tension in this group
   - allowed decision types per entity and quorum/threshold settings
   - who must sign a decision record or an agreement (including the VTC/VTN, if a group chooses)
   - whether new members must sign existing active agreements on joining

Leaf facts: `actor_is_verified_member`, `actor_is_group_admin`, `actor_holds_role(roleId)`, `actor_is_org_admin`, `subject_is_verified_member`.

**As built (Phase 6).** Leaf facts: `actor_is_verified_member`, `actor_is_group_member`, `actor_is_group_admin`, `actor_is_org_admin`, `actor_holds_role`. Subject facts are not needed yet: every endpoint already requires the subject to be a verified org member. Governed actions: `org.invite`, `group.create`, `group.edit`, `group.members`, `group.admins`, `group.formalize`, `role.define`, `role.assign`, `rules.edit`; `org.invite` and `group.formalize` are set only at org level. A group's rule applies to it and the groups inside it; otherwise the org rule, else the built-in default. Fixed guarantees that no rule can remove: org admins can always change rules; anyone may leave a group or step down from a role; a group keeps at least one admin; making a group formal is signed on the phone. Phases 7–8 add their actions (opening decisions, votes, tensions, agreement signers) to the same catalog.

---

## 7. Chat & Notifications

### 7.1 Requirements

- End-to-end encrypted: the instance operator cannot read message content.
- Works when recipients are offline (phones).
- Conversations: one per group (formal or informal), direct messages, ad-hoc groups.
- No dependency on a not-yet-built upstream group protocol.

### 7.2 v1 design: Sender Keys over the trust stack's primitives

A well-understood scheme (the Signal "Sender Keys" group design), built in `client-core` from primitives already in `src/crypto/primitives.ts` (HPKE X25519/ChaCha20-Poly1305, HKDF, SHA-256):

1. Each **device** that sends in a conversation creates a *sender key* (chain key + Ed25519 signing key for that chain).
2. It distributes the sender key to every other member **pairwise**: HPKE-sealed to each member's **CoActOS context agreement key** (bound to their VTA per §4.1b). These distribution envelopes are TSP messages (`src/tsp/message.ts`) from the sender's VID to each recipient's VID.
3. Messages are encrypted **once** with a key from the sender's hash-ratcheted chain and signed with the chain signing key. The instance stores and fans out only ciphertext.
4. **Membership change** (someone leaves or is removed): every remaining sender rotates their sender key and redistributes it. Removed members cannot read new messages.
5. **Joiners** receive current sender keys only, so they can read **from join time onward and never earlier history**. This is enforced cryptographically: pre-join messages were encrypted under chain keys the joiner never receives, and there is no history re-share feature.

**As built (Phase 9).**
- Recipients are **devices**: each member's phone (chat key = its CoActOS context agreement key, delegated by the VTA) and each linked browser (its own X25519 chat key, covered by the phone-signed link approval, whose nonce now includes the full SHA-256 of the browser's keys). Before sealing a sender key, a device verifies every recipient device itself (VTA log → delegation → browser approval), so an instance cannot slip in a device of its own.
- Sender keys are sealed with the trust stack's HPKE in **Auth mode** (`hpkeAuthSeal`, sender device's agreement key), which authenticates the sending device; TSP framing is not used for these envelopes.
- Every change of members **or of their devices** starts a new epoch; devices make a fresh sender key on their next message. A member sees messages of the epochs they belonged in.
- Devices keep each received chain's starting point so history stays readable (weaker forward secrecy than Signal's deletion of old keys; for the Phase 12 review).
- The link code is computed on each side from the keys (previously the browser showed a code sent by the server).

### 7.3 Delivery (unchanged from CoActOS's model, now carrying ciphertext)

**As built (Phase 9): no Redis.** An instance runs one app process, so fan-out is in-process and Postgres is both the history and the offline queue (each device keeps a read cursor). Clients long-poll (`/chat/events`, up to 25 s), which needs no extra infrastructure and passes any proxy. Redis was removed from the compose stack; it can return if an instance ever runs several app processes. The original design follows for reference.


- WebSocket gateway; Redis pub/sub for fan-out; a Redis Stream per device as the offline queue; Postgres for encrypted history (`payload` = ciphertext, `encoding` = scheme version).
- **Push via Expo Push (APNs/FCM) with content-free notifications** ("New message in Team X"). The app fetches and decrypts on open. Twilio/SMS or email later, as an optional content-free channel.
- Quick votes started from a conversation are ordinary vote records (not chat content), so they stay visible to governance and metrics.

### 7.4 What the operator can still see (stated plainly in the app)

Metadata: who is in which conversation, who sent a message when, and message sizes. Not content.

### 7.5 Consequences

- No server-side message search; search is on-device.
- The AI assistant cannot read chat. It works on decisions, proposals and comments, which are not encrypted.
- Multi-device: each device holds its own sender chains. Restoring from backup restores the chat key state, so history stays readable.
- This is custom protocol code built on standard primitives, so it needs a **dedicated security review** before release (Phase 12).

### 7.6 Later

Replace Sender Keys with an MLS-style group protocol in lp2ptoip's `src/` (better post-compromise security, efficient large-group rekeying). Messages carry an `encoding` version, so both schemes can coexist during migration.

### 7.7 Notifications (Phase 9)

A per-person feed, ported from CoActOS's notification feed for the features in scope: roles (offered, accepted, declined, interest in a role you manage), agreements (to sign when published or when you join; in force), decisions (you are part of one, next step, record to sign, decided), quick votes (opened, result), tensions (raised about you), and being added to a group. Rows live in Postgres; the app shows them with an unread count, updated live through the same long-poll channel as chat. Devices that are not connected get a push that carries no details ("You have something new to look at"), so nothing about the organization's business reaches Apple, Google or Expo. Meetings (§7a) add invitations, changes, cancellations and reminders.

---

## 7a. Meetings

Added to scope on 2026-09-25: governance meetings and other group meetings are central to how small organizations and communities govern together. Ported from CoActOS's calendar events, limited to meetings of the organization and its groups (no personal calendar events, no interview scheduling).

**What a meeting is**
- Belongs to a group (team/project) or the organization, or is about a tension or a decision; can also be a small ad-hoc meeting between named people.
- Kinds: **governance** (roles, rules, agreements, processing tensions), **tactical/operational**, **retrospective**, **other**.
- Title, description, start/end (or all day), place and/or an external video link (no video hosting on the instance), facilitator, participants with RSVP (invited / going / maybe / not going).
- **Recurrence**: daily/weekly/monthly with interval, weekdays, end by date or count; single occurrences can be moved or cancelled; RSVPs per occurrence.

**Agenda and outcomes**
- Ordered agenda items (tension, proposal, review, check-in, other) with time allocated and status; participants can propose items before the meeting.
- A governance meeting's agenda can be built from the group's open tensions; an item can open a decision in live mode ("Decide now", the realtime process of Phase 7) or link an existing decision.
- Notes, action items and links during the meeting; at the end, **minutes** listing attendance, items covered, decisions opened or made (with links to their signed records) and action items.
- **Signed minutes (optional, per governance rule)**: the facilitator attests the minutes with a Verified Signature Credential (`artifactType: 'meeting-minutes'`, intent `attest-outcome`), like a decision record.

**Around the meeting**
- Notifications (§7.7): invited, changed, cancelled, reminder before start (in-process scheduler), RSVPs to the organizer; each meeting links to its group's chat.
- **Calendar subscription**: each person gets a private iCalendar feed URL (secret token, revocable) so meetings show in their own calendar apps. The app states what this exposes: meeting titles and times go to whichever calendar service the person subscribes with.
- Governance rule `meeting.schedule` (default: members of the group; organization-wide meetings: any member), managed like the other rules (§6).
- Visibility follows the group: meeting details and notes are readable by the group's members (organization-wide meetings by everyone). Notes are not end-to-end encrypted, like decisions and agreements; chat stays the private channel.

**Acceptance**: a recurring governance meeting whose agenda is built from open tensions; participants RSVP; in the meeting a tension is processed into a consent decision with "Decide now"; the facilitator signs the minutes; invitations, changes and reminders arrive as notifications; a participant subscribes to the iCalendar feed.

---

## 8. AI Assistance

- Port the decision-assistant capabilities (`decisionAIService.ts`: proposal analysis, finalization analysis, suggestion extraction from comments) plus purpose-alignment checks.
- **Provider layer**: `anthropic` (default), `openai` and **`openai-compatible`** (any base URL — covers Ollama, LM Studio, vLLM, llama.cpp server, i.e., local LLMs). Ordered fallback list, as in CoActOS `aiService.ts`.
- The operator configures providers/keys in the setup wizard and admin settings. Keys are stored encrypted in instance config, never sent to clients.
- Per-org usage metering (port `AIUsage`) so operators can see cost.
- AI is optional. Every feature must work with AI disabled.

**As built (Phase 10).** No SDKs: providers are called over HTTP with `fetch`. Organization admins set providers up in the app (one organization per instance); every member uses the assistant. As in CoActOS, it runs as part of finalizing decisions (final review of undiscussed changes, AI decision summary kept with the record) and in guided drafting conversations for purpose, roles, agreements and projects. In decision material people's names become P1, P2, …; the assistant never receives chat or private tensions. See the Phase 10 row for details.

---

## 9. Data Model Mapping (CoActOS → Sovereign)

`tenantId` disappears everywhere (one org per instance — confirmed). `userId` becomes `identity_uuid`.

| CoActOS model(s) | Sovereign | Notes |
|---|---|---|
| User, UserProfile, TenantProfile | trust `identities` + app `member_profiles` | Display name, avatar, bio, pronouns. No email required. |
| Tenant | instance config + org VTN | |
| UserTenant | trust `memberships` (org VTN) + app `org_members` | Admin flag, status |
| Circle (COMMONS) | the org itself | |
| Circle (TEAM/PROJECT) + Team + Project | `circles` (`kind: team \| project`, `formality: formal \| informal`, `team_type`, `status`, dates, `parent_circle_id`, `vtc_identity_uuid` nullable, `formalized_at`) | Collapses three tables into one. WORKSPACE/CONNECTION/CUSTOM dropped. |
| CircleMember | app `circle_members` (+ trust `memberships` for formal groups) | |
| Role, CircleRole, RoleInterest | `roles`, `role_assignments` (+ signatures), `role_interests` | Budget fields dropped; `requiredSkills` becomes free-text tags |
| Invite | `invites` | Link/QR token; email optional |
| DecisionProcess, DecisionProcessStep, DecisionParticipant, DecisionObjection, DecisionComment, DecisionProcessTemplate | same, renamed snake_case | Consolidate CoActOS's two decision APIs (`/processes/*` and `/:decisionId/*`) into one |
| DecisionLog | `decision_records` + `decision_record_signatures` | Adds `records_digest`, `payload`, signatures |
| DecisionEntityType | `org, team, project, individual, role_acceptance, agreement_signed` | FINANCE_* dropped |
| QuickVote, QuickVoteParticipant, QuickVoteResponse | `votes`, `vote_participants`, `vote_responses` | COLLABORATORS scope dropped |
| Tension | `tensions` | |
| OrganizationPurpose (+History) | `purpose`, `purpose_history` | |
| GovernanceMetrics, MetricSnapshot | `governance_metrics`, `metric_snapshots` | Accountability/compliance scores and meetings dropped (out of scope) |
| Agreement, AgreementTemplate | `agreements`, `agreement_templates`, `agreement_signers`, `agreement_signatures` | Replaces `requiredSigners`/`signedBy` JSON with tables |
| Conversation, ConversationParticipant, Message, MessageReaction | `conversations`, `conversation_participants`, `messages`, `message_reactions` | `payload` + `encoding` (see §7.2) |
| Notification | `notifications`, `push_tokens` | |
| AIConversation, AIMessage, AIUsage | `ai_conversations`, `ai_messages`, `ai_usage` | |
| *(new)* | `signed_acts` (common envelope store), `key_backups`, `governance_rules` | |

---

## 10. Trust Stack Integration Notes

Issues found in `src/`, to be handled **without editing `src/`**:

| Issue | Handling |
|---|---|
| `src/{did,relationship,vtc}/*` import the `IdentityResolver` type from `../../agent-app/src/identity-resolver.js` | Vendor that single file to `agent-app/src/identity-resolver.ts` at the repo root so relative paths resolve. Record it in `UPSTREAM.md`; ask upstream to move it into `src/`. |
| `createVtc` (schema 15) rejects founding admins with `peerId === null` (heuristic for "real Agent App VTA") | While on schema 15, populate `peer_id` with a routing handle (e.g., `https:<identity_uuid>@<instance-host>`). Upstream schema 20 moves peer addressing to `peer_endpoints`, so this workaround goes away at the sync. |
| OOBIs and DID service entries assume libp2p (`peerId` + multiaddrs) | Use an HTTPS endpoint in the TSP service entry; implement `TspTransport` (`src/transport/types.ts`) over HTTPS/WSS in `server/src/transport/`. |
| `crypto/seed-phrase.ts` imports `node:crypto` (`createHash`) | Metro resolver alias maps `node:crypto` → a tiny shim over `@noble/hashes` for the mobile bundle. |
| `keystore/sqlite-keystore.ts` uses native `@node-rs/argon2` | Used server-side only (for VTN/VTC keys). Devices use `expo-secure-store`; backup KDF uses a mobile Argon2id implementation. |
| `src/` ships only a SQLite `DataSource` | Postgres `DataSource` adapted from lp2ptoip's `YugabyteDataSource` lives in `server/src/db/`; expo-sqlite `DataSource` lives in `client-core`. Neither touches `src/`. |
| `db/migrate-via-datasource.ts` reads migrations from disk | Fine on the server; the device bundles migration SQL as strings. |
| Context registry (`ContextManager`) lives in lp2ptoip `agent-app/`, Node-only, and isn't in fpcrowdfund's schema-15 `src/` | `client-core` re-implements the derivation compatibly with shared test vectors; propose moving the pure derivation into `src/` upstream |
| No context-key → SCID binding exists yet | Self-issued VDC (§4.1b) |
| `CredentialFactory` kinds are closed; `mint()` assumes a server-held signing key | App-layer wrapper for `SignatureCredential` + holder-signed ingestion (§5.6); propose upstream. |
| Utility-server-only migration `0020_namespace_config` (binds a namespace for `vta:<namespace>:<name>` names to a VTN) | Not in `src/`; not needed in v1. **Evaluate at the lp2ptoip merge**: an instance also serves exactly one VTN, so it becomes relevant if instances issue human-readable member names (`alsoKnownAs`). |

**Portable to the device as-is (pure JS):** `crypto/primitives`, `crypto/cesr`, `crypto/codes`, `did/numalgo4|create|resolve|verify|did-peer4-method`, `tsp/*`, `vtc/vtc|codec`, `relationship/oobi`. `client-core` imports only from this allowlist, and CI fails if the mobile bundle pulls anything else from `src/`.

**Syncing upstream:** `UPSTREAM.md` records the source commit of `src/`. A `scripts/sync-trust-stack.sh` replaces `src/`, re-runs the trust stack tests and the portability check, and reports any API breakage in the app layer.

### 10a. Divergence Ledger (to square up with lp2ptoip later)

Deviating from lp2ptoip to reach MVP is acceptable, as long as every deviation is written down. The repo keeps `docs/lp2ptoip-divergences.md` (the same practice as fpcrowdfund's `lp2ptoip-sync-divergences.md`). Initial entries:

| # | Divergence | Lives in | Upstream resolution |
|---|---|---|---|
| D1 | `SignatureCredential` (VSC) kind + holder-signed ingestion path | `server/src/credentials/`, `client-core` | Add kind + `ingest()` to `CredentialFactory`; DTG WG after proving |
| D2 | Self-issued `DelegationCredential` for context-key binding | same | Allow `self-issued` governance for VDC |
| D3 | Seed-derived rotation keys (`p2pts-seed-rotation/v1`) | `vta-core` | Adopt in `src/crypto/seed-phrase.ts` / `ScidVhMethod` |
| D4 | Context-key derivation re-implemented in pure JS (compatible with `agent-app/src/context-manager.ts`) | `vta-core` | Move pure derivation into `src/` |
| D5 | Embedded VTA layer (`vta-core`) on mobile | `vta-core` | Becomes / merges into the lp2ptoip mobile agent app |
| D6 | HTTPS `TspTransport` + instance-served rotation logs; `peer_id` populated with a routing handle | `server/src/transport/` | TSP v3 transport work; HTTPS anchors on bootstrap/utility servers |
| D7 | Postgres `DataSource` for the instance trust DB (from `YugabyteDataSource`), used after the sync | `server/src/db/` | Add `connectionString` upstream |
| D8 | Sender Keys E2E group chat | `client-core` | MLS-style group protocol in `src/` |
| D9 | `IdentityResolver` shim copied from `agent-app/` | `agent-app/src/identity-resolver.ts` | Move into `src/` |
| D10 | Schema 15 vs. upstream's UUID-first schema 19/20, and utility-only `0020_namespace_config` | vendored `src/` | Re-vendor after the TSP v3 overhaul; evaluate 0020 then |
| D11 | Device runtime shims (`node:crypto` alias, minimal `crypto.subtle`, Buffer/random polyfills) | `vta-core/src/shims/`, `mobile/metro.config.js` | Device-portable build of `src/` |
| D12 | Bundled SQLite migrator for devices | `vta-core/src/db/` | Async, filesystem-free migrator in `src/` |
| D13 | `createCommunity` keeps community + C-DID secret keys (encrypted); otherwise identical to `createVtc` | `server/src/trust/` | lp2ptoip already stores community keys |

*The live ledger is `docs/lp2ptoip-divergences.md`; known upstream bugs found while vendoring are in `UPSTREAM.md`.*

**Keeping the sync cheap:** all divergences live **outside** `src/`, behind small interfaces (`AgentHost`, `DataSource`, `TspTransport`, the credential wrapper), and the app refers to trust entities by UUID only.

---

## 11. Technology Stack

| Layer | Technology |
|---|---|
| Server runtime | Node.js 22+, TypeScript (ESM), Fastify 5 |
| App DB | PostgreSQL, **bundled in the compose stack**, `app` schema, standard `pg` (node-postgres) driver, SQL migrations applied automatically at startup |
| Instance trust DB | Same Postgres, `trust` schema, via `pg.Pool` `DataSource` (from lp2ptoip utility server); SQLite fallback |
| Device trust DB | `expo-sqlite` via `client-core` `DataSource` adapter |
| Realtime / queues | WebSocket (socket.io or `ws`), Redis (pub/sub, streams, jobs) |
| Push | Expo Push Service (APNs / FCM) |
| Client | Expo (React Native) + Expo Router, TypeScript; `expo-secure-store`, `expo-local-authentication`, `expo-camera` (QR) |
| Shared | `client-core` (portable trust-stack subset + API client + signing), `shared/` (types, canonical payloads, rule engine) |
| AI | Anthropic SDK, OpenAI-compatible HTTP client |
| Distribution | One `docker-compose.yml`: `app` + `postgres` + `redis` + `caddy` (automatic HTTPS). See §11a. |
| Tests | Node native test runner (server, trust stack), Jest (Expo) |

### 11a. Deployment: as easy as possible

Target operator experience:

```bash
# on a server with Docker, with DNS for org.example.com pointing at it
curl -fsSL https://…/coactos/install.sh | sh     # or: download docker-compose.yml + .env.example
# edit one value in .env:  COACTOS_DOMAIN=org.example.com
docker compose up -d
# open https://org.example.com/setup, scan the setup QR with the CoActOS app → org is live
```

| Service | Image | Notes |
|---|---|---|
| `app` | `coactos/instance` | Fastify server; runs app-DB and trust-DB migrations on start; serves the setup wizard until configured |
| `postgres` | `postgres:17` (pinned major) | Internal network only, never published to the host; data on the `pgdata` volume |
| `caddy` | `caddy:2` | The only published ports (80/443); automatic Let's Encrypt certificates for `COACTOS_DOMAIN`; proxies HTTPS/WSS to `app` |

- **One required setting:** `COACTOS_DOMAIN`. The database password and session and key secrets are generated on first start into the `secrets` volume. Operators never handle them. (No Redis: see §7.2 as built.)
- **Volumes to back up:** `pgdata` (Postgres), `appdata` (instance trust DB) and `secrets` (generated passwords and the community-key secret; without it the org's keys can't be decrypted); Caddy's certificate volumes are optional. `deploy/backup.sh` and `restore.sh` do this (Phase 12). See `deploy/README.md`.
- **Setup is claim-protected:** only someone with the one-time setup code from the app log can open an enrollment session, so nobody can claim a freshly deployed instance by reaching it first.
- AI providers are set up by organization admins in the app, not in `.env` (Phase 10). Push credentials come with the app store builds.

---

## 12. Directory Structure (Target)

```
CoActOS-Sovereign/
├── src/                          # P2P Trust Stack — vendored, never edited
├── agent-app/src/identity-resolver.ts   # vendored shim required by src/
├── UPSTREAM.md                   # src/ provenance + sync procedure
├── shared/                       # canonical payloads, rule engine, API types
├── vta-core/                     # embedded, app-neutral VTA layer (root keys, rotation, credentials, contexts)
├── client-core/                  # CoActOS context: AgentHost, signing, VSCs, E2E chat, API client
├── server/
│   └── src/
│       ├── app.ts  config.ts  index.ts
│       ├── setup/                # first-launch wizard (org VTN, AI, push config)
│       ├── db/                   # trust-connection.ts, postgres/ (adapter, migrations)
│       ├── auth/                 # challenge/response, tokens, join, key backup
│       ├── transport/            # HTTPS/WSS TspTransport
│       ├── governance/           # app-layer rule engine + membership checks
│       ├── modules/
│       │   ├── org/  circles/  members/  invites/  roles/
│       │   ├── decisions/  votes/  tensions/  purpose/  metrics/
│       │   ├── agreements/  signed-acts/
│       │   ├── chat/  notifications/
│       │   ├── relationships/    # peer VRC relay
│       │   └── ai/
│       └── realtime/             # WS gateway, Redis adapters
├── mobile/                       # Expo app
│   └── app/                      # (onboarding)/ (instances)/ [org]/decisions|agreements|circles|roles|chat|…
├── docker/  Dockerfile  docker-compose.yml
├── scripts/sync-trust-stack.sh
└── docs/
```

---

## 13. Implementation Phases

Each phase ends with passing tests and a demoable slice.

| Phase | Scope | Exit criteria |
|---|---|---|
| **0. Plan** | This document; resolve §14 | Open decisions answered |
| **1. Scaffold & vendoring** | Copy `src/` + resolver shim, `UPSTREAM.md`, workspaces, trust-stack tests green; `client-core` portability check with Metro; expo-sqlite `DataSource` running the trust migrations + repositories on device | Trust stack tests pass in the new repo; Expo app signs/verifies with `src/crypto` and reads/writes its device trust DB ✅ Done 2026-09-24: 200/200 trust-stack tests, 21/21 vta-core tests, portability gate, 11/11 device checks on the iOS simulator (Expo SDK 57). Android and web not yet run. |
| **2. Instance foundation** | Fastify server, bundled Postgres app schema (`pg`), instance trust DB on SQLite (schema 15) on the `appdata` volume, generated secrets, setup wizard (founding admin enrolls by scanning setup QR from the app → org VTN ceremony), Docker image + compose stack with Caddy (§11a) | On a fresh server: set `COACTOS_DOMAIN`, `docker compose up -d`, finish setup → configured instance with an org VTN over HTTPS ✅ Done 2026-09-24: 11/11 server tests (incl. row-for-row parity with `createVtc`); fresh install, setup over HTTPS via Caddy, restart persistence and upgrade verified on a local compose stack. Setup enrollment used a simulated device; the phone flow comes in Phase 3. Image not yet published to a registry. |
| **3. Identity & auth** | `vta-core` embedded VTA layer behind `AgentHost` (import / create a **standard** VTA), seed phrase + v1 rotation derivation, `coactos` context provisioning + self-issued VDC, instance-served rotation logs, secure storage; join/challenge/verify/refresh; invites; encrypted key backup + restore; multi-instance registry | Two devices join one instance; one device joins two instances. **Interop:** a VTA created in lp2ptoip's agent-app joins a CoActOS instance; a VTA created during CoActOS onboarding restores in agent-app from its seed phrase with the same SCID; a VSC made in CoActOS verifies in agent-app. ✅ Done 2026-09-25: vta-core 32/32 (incl. both interop directions with the upstream agent path), client-core 3/3, server 17/17; on the iOS simulator 15/15 device checks incl. live setup → sign-in → invite → restore, and a manual walkthrough of the real screens (create identity, confirm phrase, join by invite, sign in). Not yet: Android, QR scanning on a real camera, key rotation flow. |
| **4. App shell (phone + web)** | Expo Router shell shared by iOS, Android and web (wide layout on laptops): onboarding, organization switcher, org home, member directory, profiles. **Web sign-in:** linked browser via the phone (non-extractable browser key + phone-signed delegation, list/revoke on the phone); `ExternalAgentHost` interface for the laptop agent-app path (stand-in until lp2ptoip ships a provisioning API). Instance serves the web build at its own domain. | Runs on iOS simulator, Android emulator and web; a laptop browser signs in by scanning with the phone ✅ Done 2026-09-25: Expo Router shell on iOS, Android and web; linked-browser sign-in verified live (browser QR → phone approves with matching code → browser signed in → phone revokes → browser signed out); server 28/28 incl. 8 linked-browser and 3 web-serving tests; Docker image builds and serves the web app. Agent-app path waits on upstream R1. |
| **5. Circles, membership & roles** | Informal groups first (instant), then formal groups as VTCs via ceremonies, informal → formal upgrade, VMC issuance/revocation per policy, circle hierarchy + nesting rules, roles, signed role assignment + acceptance, role interests | Admin creates team; members admitted per policy; role assigned and accepted with signatures ✅ Done 2026-09-25: informal teams/projects with nesting, members and group admins; formal upgrade signed on the phone (`coactos-formalize/v1`) creates a did:peer:4 VTC affiliated with the org VTN and issues VMCs to its members; org and group VMCs issued on join/setup/formalize and revoked through the status list on removal; the phone keeps them with its identity; roles with offer → accept/decline, step down, interests. Server 44/44 (circles, roles, membership credentials); verified live on the iOS simulator (set up org → create team → make formal → define, offer and accept a role) and on a linked laptop browser. Signatures on role assignment/acceptance move to Phase 6b (VSCs), as planned. Nested formal groups are nested in the app only; every VTC is affiliated with the org VTN (UPSTREAM.md U8). |
| **6. Governance rules** | App-layer rule engine, org defaults, per-group overrides, admin UI | Rules enforced on the endpoints built so far ✅ Done 2026-09-25: rule engine in `client-core/src/governance.ts` (same `all`/`any`/`not` tree as `JsonPolicyEngine`), nine governed actions covering every endpoint so far, defaults equal to the Phase 5 permissions, org rules with per-group overrides inherited by nested groups, org-only rules (inviting, making a group formal), change history, and a Rules screen for the org and each group on phone and web. Buttons follow the server's permissions. client-core 9/9, server 51/51 (7 governance); verified live on the iOS simulator (change a rule, see it enforced and recorded) and on a linked browser. |
| **6b. Signature credentials** | `SignatureCredential` (VSC) build on device, verify/store/replicate on instance, status-list revocation, signing-ceremony aggregator; first used by role assignment + acceptance | Role assignment produces two verifiable VSCs, verifiable offline from the device copy ✅ Done 2026-09-25: VSC build/verify in `vta-core` (portable; key-at-time from the rotation log; delegation embedded; context key as did:key), signing ceremonies on the instance (ordered signers, per-signer community and status-list slot, membership-at-signing check, revocation on decline/withdraw/end/leave), role offers are drafts until the offerer signs (“assign”) and are accepted by signing (“accept”). Laptops can prepare an offer; phones show “Waiting for your signature” and a review screen. vta-core 37/37 (5 VSC), server 56/56 (5 ceremony); verified live: offer prepared on the laptop, signed and accepted on the iPhone simulator, both VSCs stored with status slots. Divergence D16, upstream request R3. |
| **7. Decisions, votes & tensions** | Port decision processes (all types, async + realtime), steps, participants, objections, comments, templates, proposal history; quick votes; tensions → proposals; decision records attested by VSC with `recordsDigest` | Full consent process end to end with a verifiable signed record ✅ Done 2026-09-25: all six decision types from CoActOS's templates (consent, consensus, integrative, advice, consultative, individual action), async or live (auto-refreshing) mode, steps with guidance (advance, skip, reopen with reason, pause, cancel), participants and facilitator, threaded comments with questions/suggestions/advice and suggestion status, proposal amendments with full version history (amending clears stated positions), consent positions and objections (raise, work on, resolve, withdraw), consensus agree/stand aside/block. Finalizing records the outcome and asks the attester (decider, or facilitator for group processes) to sign the decision record on their phone (VSC attest-outcome); the record carries recordsDigest over positions, objections and proposal versions, re-checkable from the app; an unsigned record can be taken back and corrected. Quick votes (yes/no, pick one, pick any, ranked with instant runoff; anonymous option; voter snapshot; close on all voted, deadline or by the creator). Tensions (group or private visibility) become proposals and resolve when the decision completes. New governed actions: decision.start, vote.start, tension.raise. Server 63/63 (7 decision/vote/tension tests); verified live: proposed and run on the laptop, record signed on the iPhone simulator, digest check on the laptop; a yes/no vote from the laptop. Not yet: org-defined templates (built-ins only), governance rules adding co-signers to records, notifications (Phase 9), AI summaries (Phase 10). |
| **8. Agreements** | Templates, drafting, live signer sets (people/groups), versioning, VSC signing, ratification, outstanding signers for joiners, withdrawal | Group agreement ratifies; a new member is prompted and signs; a leaver drops off the outstanding list ✅ Done 2026-09-25: agreements for a group or the organization from CoActOS's templates (charter, communication norms, code of conduct, working agreement) or blank; signed by a live set (the group's members, everyone, or named people); drafts are editable, publishing freezes the text as the signed artifact; ratification by all or a majority of the signers at publication (leavers drop off, also re-checked when someone leaves); a new version stays pending while the previous one remains in force, then supersedes it; joiners appear as outstanding signers and are listed under “Agreements for you to sign”; each signature is a VSC (assent) made on the phone; withdrawing a signature or retiring the agreement revokes signatures via the status list. New governed action agreement.manage. Server 67/67 (4 agreement tests); verified live: working agreement drafted and published on the laptop, signed on the iPhone simulator, in force on both. Not yet: governance consequences for unsigned agreements (e.g. “may not propose decisions until signed”), org-defined templates. |
| **9. Chat & notifications** | E2E Sender Keys in `client-core`, circle/DM/group conversations, rekey on membership change, WS + Redis delivery of ciphertext, offline queue, content-free Expo Push, in-chat votes | Offline member receives push and decrypts backlog on reconnect; removed member cannot decrypt new messages; DB contains no plaintext ✅ Done 2026-09-25 (push: server side): Sender Keys chat in `client-core/src/chat/` (HPKE-Auth key delivery to verified devices, HMAC chain, ChaCha20-Poly1305 + Ed25519 per message), group conversations that follow group membership, direct messages, small groups, votes started in a conversation (the chat carries only a pointer), long-poll delivery, unread counts, content-free push through Expo's service to registered devices. client-core 12/12 (3 chat crypto), server 74/74 (7 chat: offline push + backlog, linked browser, removal, joiner, no plaintext in DB, forged directory entries, long-poll wake-up, in-chat vote). Verified live: phone ↔ linked browser in Kitchen's group chat, both directions, live delivery; the browser correctly cannot read what predates it; demo DB holds only ciphertext. Notifications (§7.7): feed with unread count for roles, agreements, decisions, votes, tensions and group membership, live via the shared event bus, detail-free push to devices not connected; server 7 notification tests. Not yet: the app does not register for push (needs `expo-notifications` and an EAS project id); on-device message search; chat key backup on restore. |
| **9b. Meetings** | Meetings for the organization, groups, tensions/decisions and ad-hoc groups (§7a): kinds, times, place/video link, facilitator, RSVPs, recurrence with per-occurrence changes; agendas (proposed items, built from open tensions, time allocated); "Decide now" from an agenda item; notes, action items, minutes, optional facilitator-signed minutes (VSC); notifications and reminders; private iCalendar feed; governance rule `meeting.schedule`; screens on phone and web | A recurring governance meeting processes a tension into a consent decision via its agenda; minutes signed; invitations and reminders arrive; the iCalendar feed shows the series ✅ Done 2026-09-25: meetings for a group, the whole organization or chosen people (governance, tactical, retrospective, other), once or repeating daily/weekly/every N weeks/monthly at the same local time in the meeting's time zone (Intl-based, no library; DST-safe); per-occurrence move, cancel and RSVP; series RSVP; facilitator; place and https video link. Each occurrence opens a session: agenda items from anyone invited (kind, time needed), the group's open tensions added in one step (private tensions stay out), reorder, take up now/done/next time, outcomes; "Decide now" opens a live consent decision with the invitees, linked to the tension. Notes, attendance and action items; closing writes the minutes, which the facilitator (or organizer) can sign on their phone (VSC attest-outcome, artifact type meeting-minutes). Notifications for invitations, RSVPs (to the organizer), changes, cancellations, minutes and signing; reminders from an in-process scheduler (each occurrence once, skipped for 'not going'). Private iCalendar feed per member (hashed token, shown once, rotate or remove), with cancelled occurrences marked. Governed action `meeting.schedule` (default: any verified member). Home shows "Coming up". Server 87/87 (6 meeting tests); verified live: scheduled a monthly governance meeting on the laptop, ran the agenda, Decide now, closed it, and signed the minutes on the iPhone simulator (same fingerprint on both). Not yet: calendar-app date pickers (text date/time inputs), per-person action-item owners in the UI, meetings linked from tension and decision screens. |
| **10. Purpose, metrics & AI** | Purpose + history, governance metrics/snapshots, AI provider layer (incl. local), decision assistant | Assistant works with Anthropic and with a local Ollama model ✅ Done 2026-09-25: organization purpose (mission, vision, values, keywords) with every version kept (who, why, optionally the decided decision that adopted it), members notified, governed action `purpose.edit` (default org admins); a group's purpose is its description. Governance metrics per month/quarter/year for the organization or a group (decisions started/made, average time to decide, objections raised/resolved, votes and turnout, tensions raised/resolved (private ones never counted), meetings and attendance, agreements ratified, people taking part) plus a "now" view (members, roles filled, open tensions, decisions in progress, agreements in force); the current period is live, closed periods are stored once as snapshots. AI provider layer over plain HTTP (no SDKs): Anthropic Messages API (default model claude-sonnet-5), OpenAI, and any OpenAI-compatible server (Ollama, LM Studio, vLLM, llama.cpp), JSON mode where supported; ordered fallback; keys AES-256-GCM-encrypted at rest and never returned; per-call metering with an admin usage view; 100 calls per person per hour. Org admins set providers up; every member uses the assistant (governed action `ai.assist`, default verified members). **AI used where CoActOS uses it:** (1) finalizing a decision runs the AI check automatically (reused while nothing changes): content added to the proposal that nobody discussed blocks finalizing until the runner asks for a final review and every participant approves (or asks for changes, which the runner answers by amending); open suggestions and unanswered questions warn but do not block; if the provider is unreachable, finalizing goes ahead without it; the AI decision summary (summary, key discussion points, integrated suggestions, participant and comment counts) is kept with the decision record and shown with it, labeled AI-generated and outside the signed artifact. The sentences added since the original proposal are listed for the model, which made a 7B local model catch undiscussed additions it otherwise missed. (2) Guided drafting conversations (ported prompts, adapted: no skills, budgets or task boards in Sovereign): organization purpose, roles (purpose, responsibilities, accountabilities, decision rights), agreements, and projects (goals, timeline, suggested roles created with the project if ticked); one question at a time, then "Use this" fills the form for review; private to the person; need the same permission as the form. Also: on-demand proposal review (clarity, missing information, questions, risks, purpose alignment) and suggestions pulled from the discussion. Names become P1, P2, … in decision material and are restored in answers; the assistant never sees chat or private tensions. Server 98/98 plus an opt-in live test (`COACTOS_LIVE_OLLAMA` / `COACTOS_LIVE_ANTHROPIC_KEY`) that passed against Ollama qwen2.5:7b (~30 s: review, finalize check that flagged an undiscussed €2,000 stove, final review, saved summary, a role conversation); verified live in the browser with qwen2.5:7b: provider added and tested, finalizing with the saved summary, a role drafted in conversation filling the form. Not yet: a run against the real Anthropic API (needs a key); AI setup in the operator's setup wizard; CoActOS's personal-purpose coach, document drafting, learning coach and app-help assistant (their features are not in Sovereign). |
| **11. Peer VRCs** | In-person QR exchange and instance-relayed relationship ceremony; wallet view; (optional) endorsements | Two people mint mutual VRCs ✅ Done 2026-09-26: the upstream ceremony (RFI/RFA handshake, personhood acknowledgement, each side mints a peer VRC and sends it to the other) relayed by the instance instead of TSP (divergence D17). In person: one shows a single-use QR code (10 minutes), the other scans it, both screens show the same 6-digit safety code; relayed: "We know each other" on a member's page, the other person is notified. Each person presses "I know them", which signs a request/acceptance with their own VTA key (verified by the instance and by the other phone against the signer's rotation log); each phone then mints a `RelationshipCredential` (upstream's claim fields plus method and key version) and they swap them through the instance, which verifies and deletes them once delivered. Each phone's trust DB holds both VRCs (`vc_type = 'vrc'`) and a `relationships` row (bidirectional, established, personhood verified). Wallet view on the phone: people you know, memberships, signatures. Connection steps are serialized on the phone (the VTA database takes one transaction at a time). Tests: vta-core 40/40 (3 new), server 101/101 (3 new). Verified live on the iPhone simulator: a relayed request from a scripted member confirmed on the phone, and an in-person code pasted on the phone with matching safety codes; the phone's wallet shows both people with both credentials held. Not yet: endorsements (optional in this phase); membership names in the wallet (it shows the community DID); presenting a VRC to a third party; revoking a relationship. |
| **12. Hardening & distribution** | Security review, rate limits, audit log, backups of trust DB volume, operator docs, app store builds | Release candidate ✅ Done 2026-09-26 (release candidate except the store builds, which need the project's Expo/EAS account): security review in `docs/security-review.md` with 8 findings fixed and tested (ceremony view limited to those involved; proxy trust limited to private networks; AI provider addresses cannot reach link-local/metadata and redirects are refused; per-address and per-member limits; setup endpoints limited; CSP with hash-allowed setup script, HSTS, COOP, permissions policy; audit log; backups). Audit log: every change and every sign-in/join/setup attempt (route, ids, who, address, outcome; never bodies), org admins read it in the app, kept a year. `deploy/backup.sh` / `restore.sh` (Postgres dump, consistent trust-DB copy via `backup-trust`, secrets, checksums; owner-only files, ignored by git), tested on the Docker stack: backup, damage, restore, data and secrets back, app healthy. Operator guide rewritten (install, backups, upgrades, AI with local models, security, what the operator sees); `.env.example`; `host.docker.internal` for local models. App store: `eas.json` profiles and build numbers. Server production dependencies: no advisories; the Expo toolchain has 13 moderate (two packages), fixed by an Expo update not applied here. Tests: server 107/107 (6 new security tests). Not yet: store builds and push registration (need the EAS account); an external security review before production. |
| **Later** | MLS-style group protocol upstream (replaces Sender Keys), lp2ptoip sync (UUID-first schema, Postgres trust DB, VSC upstreamed, `0020_namespace_config` evaluation), SMS/email notification channels, data export | — |

---

## 14. Open Decisions

*None outstanding.* Resolved 2026-09-24:

- Formal/informal groups (§3.1); one org per instance; trust DB tiers (§4a)
- Schema 15 now; Postgres instance trust DB at the lp2ptoip sync
- Live agreement signer lists (§5.5)
- VSC name and meaning confirmed; DTG working group after proving (§5)
- E2E chat in v1; joiners read only from join time (§7)
- `did:scid:vh` exclusively for VTAs; `did:peer:4` for VTNs/VTCs and other never-rotated identifiers
- VTA is app-neutral; CoActOS is the `coactos` app context (§4.0)
- VTA layer on the device: embedded `vta-core` for MVP, handing off to lp2ptoip's mobile agent app when it ships (§4.0)
- Context-key binding by self-issued Verified Delegation Credential (§4.1b)
- Seed-derived rotation keys built now, upstreamed later (§4.1a)
- CoActOS instances serve members' rotation logs for now (§4.1)
- Deviating from lp2ptoip to reach MVP is acceptable; every deviation is tracked (§10a)

New questions that come up during implementation will be added here.

---

## 15. Risks

| Risk | Mitigation |
|---|---|
| Upstream `src/` changes break app layer on sync | Allowlisted imports, adapter boundary, sync script runs full test suite |
| Lost device + no seed phrase = VTA lost | Strong onboarding UX around the seed phrase; QR transfer to a second device; the stack's recovery service (`src/services/recovery.ts`) |
| Backup blob brute force | Argon2id with mobile-appropriate but high cost; `authKey` gate; rate limiting; passphrase strength requirement |
| VTC ceremonies make creating a team feel heavy | Single-admin (1-of-1) default policy; ceremony runs in background with a single device signature |
| Custom E2E chat protocol | Standard Sender Keys design on vetted primitives; dedicated security review; MLS upstream later |
| Seed phrase compromise exposes all future keys | Offline-storage guidance in onboarding; seed never stored unencrypted on device after confirmation; social recovery later |
| CoActOS drifts into an app-specific identity | VTA layer kept app-neutral; interop acceptance tests in Phase 3 run against lp2ptoip's agent-app |
| Upstream dependencies (binding, seed convention, HTTPS anchors) delay Phase 3 | Raise them with lp2ptoip now; Phases 1–2 don't depend on them |
| VSC is a non-standard DTG type | Built on the standard DTG VC envelope and proof suite; propose to DTG WG; `custom_endorsement` storage until upstreamed |
| Chat metadata visible to operator | Stated plainly in-app; content-free push |
| Instance trust DB on SQLite until the Postgres switch | Lives on the `appdata` volume, covered by the maintenance package's volume backups; moves into bundled Postgres at the lp2ptoip sync |
