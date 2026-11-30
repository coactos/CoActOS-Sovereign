> **⚠️ LARGELY SUPERSEDED (2026-11-29).** These divergences came from deviating from the *vendored* stack `src/` (schema 15). CoActOS is moving onto the **published** `@p2p-trust-stack` **0.2.0** (schema 24), which dissolves most of them (`docs/plan.md`). Kept for history; revisit each entry as `src/` is deleted.


# Divergences from lp2ptoip (to square up later)

Deviating from lp2ptoip to reach MVP is acceptable, as long as every deviation is
recorded here. All of them live **outside** the vendored `src/`, behind small
interfaces (`AgentHost`, `DataSource`, `TspTransport`, the credential wrapper),
and the app refers to trust entities by UUID only.

Status: **active** = in the code now; **planned** = designed, not yet built.

| # | Divergence | Lives in | Status | Upstream resolution |
|---|---|---|---|---|
| D1 | `SignatureCredential` (VSC) kind + holder-signed ingestion path | `server/src/credentials/`, `client-core` | planned (Phase 6b) | Add kind + `ingest()` to `CredentialFactory`; take to DTG WG after proving |
| D2 | Self-issued `DelegationCredential` binding a context key to the VTA | `vta-core/src/identity/delegation.ts`, server | **active** | Allow `self-issued` governance for VDC (registry has it as community-governed) |
| D3 | Seed-derived rotation keys (`p2pts-seed-rotation/v1`) | `vta-core/src/identity/seed-keys.ts`, `create-from-seed.ts` | **active** | Adopt in `src/crypto/seed-phrase.ts` / `ScidVhMethod` |
| D4 | Context-key derivation re-implemented on @noble (compatible with lp2ptoip `agent-app/src/context-manager.ts`; see UPSTREAM.md U4) | `vta-core/src/context/derive.ts` | **active** | Move the pure derivation into `src/`; fix U4 |
| D5 | Embedded VTA layer (`vta-core`) on mobile | `vta-core/` | **active** (foundation) | Becomes / merges into the lp2ptoip mobile agent app |
| D6 | HTTPS `TspTransport` + instance-served rotation logs; `peer_id` holds a routing handle (`https://<domain>/m/<identity-uuid>`) | `server/src/setup/`, `server/src/transport/` | **active** (routing handle); transport planned (Phase 3) | TSP v3 transport work; HTTPS anchors on bootstrap/utility servers |
| D7 | Postgres `DataSource` for the instance trust DB in the bundled Postgres (from lp2ptoip `YugabyteDataSource`), used after the sync | `server/src/db/` | planned (at lp2ptoip sync) | Add `connectionString` upstream |
| D8 | Sender Keys E2E group chat | `client-core` | planned (Phase 9) | MLS-style group protocol in `src/` |
| D9 | `IdentityResolver` shim copied from `agent-app/` | `agent-app/src/identity-resolver.ts` | **active** | Move into `src/` |
| D10 | Schema 15 vs. upstream UUID-first schema 19/20; utility-only `0020_namespace_config` | vendored `src/` | **active** | Re-vendor after the TSP v3 overhaul; evaluate 0020 then |
| D11 | Device runtime shims: `node:crypto` → `vta-core/src/shims/node-crypto.ts` (Metro alias); minimal `crypto.subtle` (HMAC, HKDF, digest) for Hermes; Buffer / getRandomValues / randomUUID polyfills; blobs bound to expo-sqlite as plain `Uint8Array` (binding a polyfilled `Buffer` froze the JS thread) | `vta-core/src/shims/`, `vta-core/src/device-polyfills.ts`, `mobile/metro.config.js` | **active** | Upstream device-portable build of `src/` (no `node:crypto` in `seed-phrase.ts`) |
| D12 | Bundled SQLite migrator for devices (ledger-compatible with `src/db/migrate.ts`, fixes UPSTREAM.md U2) | `vta-core/src/db/run-bundled-migrations.ts` | **active** | Async, filesystem-free migrator in `src/`; fix U2/U3 |
| D13 | `createCommunity`: schema-15 `createVtc` step for step (did:peer:4, same rows; parity-tested) but keeps the community and C-DID secret keys, encrypted with the instance's `community_key_secret` (UPSTREAM.md U6) | `server/src/trust/create-community.ts` | **active** | Retire at the sync (lp2ptoip already stores community keys encrypted) |
| D14 | Async, row-compatible rotation-log reader/writer for devices (upstream `RotationLogStore` is sync `node:sqlite`; UPSTREAM.md U5) | `vta-core/src/identity/rotation-log-rows.ts` | **active** | Async `RotationLogStore` over `DataSource` in `src/` |
| D15 | Formal-group hierarchy kept in the app DB: every group VTC is affiliated directly with the org VTN, whatever its place in the tree (UPSTREAM.md U8) | `server/src/circles/circle-service.ts` | **active** | VTC-under-VTC affiliation upstream |
| D16 | Verified Signature Credential (`SignatureCredential`, plan §5): not a `CredentialKind` in schema 15, so stored as `custom_endorsement` with `claim.kind = 'SignatureCredential'` (issuer = subject = signer). Built on the device; the proof's `verificationMethod` is the context key as a `did:key`, with the VTA's delegation embedded as `credentialSubject.signerDelegation`, so it verifies from the signer's rotation log alone. Revocation uses a slot on the signer's community status list, allocated by the instance before signing | `vta-core/src/credentials/`, `server/src/signatures/` | **active** | Upstream kind + `vc_type` + holder-signed ingestion (R3); re-tag rows in place |
| D17 | Peer VRC ceremony relayed by the CoActOS instance instead of TSP (plan Phase 11): the RFI/RFA handshake becomes a request and an acceptance (over the request's digest), each a JCS-canonical message signed with the person's current VTA (did:scid:vh) key and verified against their rotation log; bound to the instance, a session id and a nonce; "I know this person" (the personhood ack) is the act of signing. Each side then mints a `RelationshipCredential` with upstream's `mintPeerVrc` claim fields (`relationshipType: peer-relationship`, `rfiDigest`, `rfaReplyDigest`, `establishedAt`) plus `method` (in_person / relayed) and `rootKeyVersion`, signed by the VTA key (`#key-1`), stored as `vc_type = 'vrc'` with a `relationships` row (bidirectional, established, personhood acknowledged → verified when the other VRC is kept). The instance verifies and relays both messages and VRCs and deletes them once delivered. In-person pairing uses a single-use QR code and a 6-digit safety code from the nonce and both DIDs | `vta-core/src/credentials/relationship-credential.ts`, `vta-core/src/identity/vta-layer.ts`, `server/src/relationships/` | **active** | When lp2ptoip's mobile agent app ships, run the upstream TSP ceremony between agents (the instance can relay TSP envelopes) and accept upstream VRCs; the VRC claim fields already match |

## Upstream requests (not divergences)

| # | Request | Why |
|---|---|---|
| R1 | Agent-app context-provisioning API + consent screen, reachable from web apps on the same machine | Lets the CoActOS web app on a laptop use the VTA already in the agent-app (`FPTS_HOME`), instead of linking through a phone |
| R2 | Fix agent-app context derivation (UPSTREAM.md U4) | Prerequisite for R1 |
| R3 | `SignatureCredential` in `CredentialKind` / `CREDENTIAL_REGISTRY` / `vc_type`, and a holder-signed ingestion path (`ingest(presignedVc)` → verify + store) in `CredentialFactory` | Devices hold the keys; the factory's `mint()` assumes a server-held key. Needed by any device-signed credential, not only VSCs (D16) |
