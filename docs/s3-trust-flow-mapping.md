# S3 work list — CoActOS trust flows → P2P Trust Stack domains

**Purpose.** The concrete checklist for moving CoActOS's **trust** communication off its bespoke
device↔instance plumbing and onto the P2P Trust Stack (TSP over libp2p), served by the org's
**utility server** (the VTN hub). Trust is not compromised: every trust fact stays on the stack.
Only the *transport of trust flows* changes; CoActOS's **app-only** data (below) is unaffected.

**Ground truth.** The current bespoke surface lives in `client-core/src/instance-client.ts`
(REST methods) and `client-core/src/protocol.ts` (`coactos://setup|join|link|connect` links;
`SignedPurpose = setup|join|login|link|formalize`). The replacement domains come from
`@p2p-trust-stack/app-api`'s `TrustStack`.

Legend: **Retires** = server/device code that goes away once the stack path lands.

---

## 1. Organization creation & claim

| | |
|---|---|
| **Current** | `GET /setup/start` → `coactos://setup?...`; phone signs `signedStatement('setup', …)`; `POST /api/v1/setup/enroll` → server calls `registerIdentity` + `createCommunity` (VTN) + `admitWithCredential`. |
| **Stack** | The utility server serves the VTN; the founding admin's agent calls `communities.create({ kind: 'vtn' })` and the founding VMC is minted (option (a): instance-held, stack-authorized issuer key — plan §18/§21). |
| **Retires** | `/setup/start`, `/setup/enroll`, the `coactos://setup` link, the bespoke `createCommunity` (once §21's `createVtc` adoption is unblocked by S3). |

## 2. Invite & join (VIC → VMC)

| | |
|---|---|
| **Current** | `createInvite` → `coactos://join?...`; `inviteInfo(token)`; `join(...)` with `signedStatement('join', …)` → server `registerIdentity` + `admitWithCredential`. |
| **Stack** | `communities.invite(did, …)` issues a **VIC**; the invitee lists `credentials.invitations()` and calls `credentials.acceptInvitation(uuid)`; approval by a configured number of members → **VMC**. |
| **Retires** | `app.invites`, `/invites`, `/join`, the `coactos://join` link, the join-token + signed-statement path. |

## 3. Sign-in / session

| | |
|---|---|
| **Current** | `challenge(did)` → `login({ did, nonce, signature, delegation })` → bearer access token (`identity/tokens.ts`). |
| **Stack** | The agent authenticates with `identity.sign` over the TSP session; the CoActOS context is a provisioned `contexts` entry with a self-issued `delegations` credential (as today, verified through the stack). Bearer tokens remain only for the app-only REST layer, not for trust. |
| **Retires** | (partial) the bespoke DID challenge/response for *trust*; keep a thin app session for app-only data. |

## 4. Linked browser (a second device on the same VTA)

| | |
|---|---|
| **Current** | `createLinkSession` → `coactos://link?...`; phone `approveLink(sessionId, signature)`; browser holds its own keys certified by the phone. |
| **Stack** | `contexts.provision` (a second device gets an app context on the same VTA) + `delegations`; the stack's `Host`/keystore holds the browser/device keys. **Landed (P7, D-29):** the phone's VTA signs a `DelegationCredential` over the **browser's own** keys (`vta-core.delegateDeviceKeys`), the instance verifies it against the member's rotation log and requires it to name exactly the keys the browser requested, and chat peers verify the same credential per device. |
| **Retires** | the bespoke `coactos-link/v1` **statement** + its `linkNonce` + the phone's context-key approval signature (✅ done). The link **session** remains as the transport — a thin wrapper carrying the context request, which this mapping allowed. |

## 5. In-person connection + peer VRC (currently the relayed ceremony, D17)

| | |
|---|---|
| **Current** | `startInPersonConnection` → `coactos://connect?...`; server relays the RFI/RFA handshake and each side's VRC (`relationship-service.ts`; divergence D17). |
| **Stack** | `relationships.oobi()` (show) / `relationships.connect(oobi)` (scan) → **RFI/RFA ceremony over TSP** → `relationships.vrc(peerDid)` / `relationships.dtgVrc(peerDid)`. |
| **Retires** | the relayed ceremony (`app.relationship_sessions`, the upload/receive relay), divergence **D17**, the `coactos://connect` link. |

## 6. Formalize a group (VTC + VMCs)

| | |
|---|---|
| **Current** | `formalizeCircle(id, { nonce, signature })` with `signedStatement('formalize', ...)` -> `createCommunity` (VTC under the org VTN) + `admitWithCredential` for each member. |
| **Stack** | `communities.create({ kind: 'vtc', parentCommunityUuid })` -> **VTC** with its own DID; members get **VMCs** via the invite/approve/mint flow. |
| **Retires** | the `formalize` signed statement; the bespoke VTC creation (server-side) once section 21 is unblocked. |

## 7. Membership credentials (VMC) - issue / sync / revoke

| | |
|---|---|
| **Current** | `myCredentials(token)` (REST) + `syncCredentials` pulls VMCs to the device; revocation via status lists. |
| **Stack** | `credentials.list` / `credentials.signatures`; revocation via `credentials.revoke` + status lists; replication via `exchange`/CRE between the device's trust DB and the utility server. |
| **Retires** | `/api/v1/me/credentials` polling; the bespoke device sync loop. |

## 8. Signed acts (VSC): agreements, decisions, role/meeting attestations

| | |
|---|---|
| **Current** | Signature ceremonies (`signatureRequests`/`signingRequest`/`submitSignature`), `app.signature_ceremonies` + `app.ceremony_signers`; the VSC itself is stored in the instance trust DB (divergence D16). |
| **Stack** | `credentials.issue` / `credentials.signatures` (the stack's signature credentials) over TSP; the artifact text (agreements/decisions) is CoActOS **app data** whose signed assent is a stack credential. |
| **Retires** | (partial) the ceremony *transport*; the app keeps the ceremony *workflow* and stores the artifact, referencing the stack credential by UUID. |

## 9. Chat / messaging

| | |
|---|---|
| **Current** | Bespoke relay + Sender Keys E2E (`chat-service`, long-poll `/chat/events`). |
| **Stack** | `messaging.send` / `messaging.transcript` (over TSP). Evaluate: move the transport to the stack; keep or adopt the stack's group protocol (the plan's D8 seeks an MLS-style protocol in `src/`). |
| **Retires** | the bespoke chat relay + push queue (long polling); chat transport moves onto the stack. |

## 10. Relationships graph

| | |
|---|---|
| **Current** | `pendingConnections`, relationship pages. |
| **Stack** | `relationships.list` / `get` / `verify` / `graph`. |
| **Retires** | the bespoke relationship read paths. |

---

## What stays CoActOS app-only (NOT on the stack)

Decisions, votes, tensions, agreements' text & signer sets, meetings, metrics, purpose, notifications,
audit, AI, and chat *content* - the app layer's data. Lives on the **utility server** (org hub,
canonical) **and** on the **device's local trust-app DB** (`P2PTS/trust-apps/coactos/<org>/coactos.db`,
the subset relevant to the user), associated to the stack by UUID (plan section 16/27).

## Server-side retirements (summary)

- The **relayed VRC ceremony** + `app.relationship_sessions` relay (**D17**).
- The `coactos://` **trust** links (`setup`/`join`/`connect`) - replaced by stack OOBI/VIC flows.
- The bespoke **auth challenge/response for trust** and the **credential-sync polling**.
- The bespoke **chat relay** + Sender-Keys transport (transport moves to the stack).

## 11. Join policy, membership rules & discovery

| | |
|---|---|
| **Current** | `app.governance_rules` — a per-action condition tree (org → group inheritance) with `app.governance_changes` as an audit trail; `client-core/src/governance.ts` fixes the governed actions in code. Covers *"who may do X"*; there is **no** notion of *"N members must endorse"*. Membership is a server-side row. |
| **Stack** | Rules are **policy bindings** to catalog rule templates (`community_policy_bindings` → `PolicyRuleV2[]`), evaluated by the stack's `PolicyEngine`; `POLICY_ACTIONS` already carries `request_membership` / `approve_membership` and `POLICY_FACTS` carries `min_approvals`. A change is a **signed governance-change proposal** (`communities.propose` → `approve`), edited as `GovernanceChange.bindings[{ op, ruleType, enabled, params }]`. Decisions are richer than yes/no (`requireConsent { approverSet, minApprovals, excludeRequester }`). |
| **Retires** | the device-local `space_join_policy` (P6c); ultimately the **trust-flavoured** half of `app.governance_rules` (`org.invite`, membership, `group.formalize`). |
| **Stays app-only** | the **petitions** (join requests) and their endorsements — workflow data, mirrored per device, canonical on the Space's server. |
| **Gap** | `app-api` 0.2.0 exposes no **read** of a community's resolved bindings, so the app proposes/co-signs but cannot yet display a Space's current rule. |
| **Discovery (new)** | a **central CoActOS directory** (opt-in, Space-signed listings) + a **landing page per Space** — an index, never an authority (D-17, P10). The stack offers only a *local* "communities I know" list. |



1. Section 21 (`createVtc`/Model A) is blocked until both device and server run the published stack - i.e. until S3's device shell lands.
2. Section 5 (in-person VRC over TSP) and section 7 (credential sync via `exchange`) are the highest-value trust-flow moves and can land first (they don't need `createVtc`).
3. Everything still passes through the **utility server** as the org VTN hub; CoActOS keeps a thin app-only layer for the app-only data.
