> **⚠️ SUPERSEDED (2026-11-29).** The vendored `src/` is being **retired**: CoActOS consumes the published `@p2p-trust-stack` **0.2.0** (schema 24) as a dependency instead (`docs/plan.md`, decision D-2). This file documents the vendored snapshot (schema 15) and its sync procedure, kept for history until `src/` is deleted.


# Vendored P2P Trust Stack: provenance and sync

`src/` is the P2P Trust Stack, copied **unmodified**. Application code never edits it.
Deviations needed for the MVP live outside `src/` and are tracked in
[docs/lp2ptoip-divergences.md](docs/lp2ptoip-divergences.md).

## Current source

| Item | Value |
|---|---|
| Copied from | `~/FPTS/fpcrowdfund` (`src/`, clean working tree) |
| fpcrowdfund commit | `b75814ddcb00162c14235931c480733d093ee034` (2026-09-04) |
| Trust schema version | 15 (`src/db/SCHEMA_VERSION`) |
| Copied on | 2026-09-24 |
| Also copied | `agent-app/src/identity-resolver.ts` (unmodified). `src/` type-imports it via `../../agent-app/src/identity-resolver.js` |
| Tests copied | `test/**` except `test/agent/agent.test.ts` (needs the full agent-app) |
| Test loader | `test-loader.mjs` (unmodified) |

Verification at copy time: `diff -r` against the source showed no differences.

## Next sync: lp2ptoip, after the TSP v3 overhaul

The next refresh comes from `~/FPTS/lp2ptoip` (last seen at `8918af9`, 2026-09-23,
trust schema 19; utility-server Postgres migrations at 20). It brings the
UUID-first schema (0018/0019) and matched Postgres migrations.

Procedure:

1. Replace `src/` (and `agent-app/src/identity-resolver.ts` if `src/` still imports it) wholesale.
2. `npm run gen:migrations -w @coactos/vta-core` to re-bundle the device migrations.
3. `npm test` (trust-stack suite + vta-core tests + portability gate).
4. Re-run the device probe (`cd mobile && npx expo start --ios`, look for `PROBE_RESULT`).
5. Walk [docs/lp2ptoip-divergences.md](docs/lp2ptoip-divergences.md): retire every entry upstream now covers.
6. Decide on utility-server-only migration `0020_namespace_config` (see D10).
7. Update the table above.

## Known upstream issues found while vendoring

| # | Issue | Where | Impact here |
|---|---|---|---|
| U1 | `test/relationship/e2e-direct-mode.test.ts` calls `RelationshipStore.initSchema()`, which no longer exists, then leaves libp2p nodes open, so the process never exits. Fails the same way in fpcrowdfund. | test | Excluded from `test:trust-stack` (libp2p direct mode is not used by CoActOS). |
| U2 | `src/db/migrate.ts` records `__schema_version__:<n>` but looks it up with `filename = '__schema_version__'`, so its "database is newer than this app" guard never fires. | `src/db/migrate.ts` | vta-core's device migrator uses a prefix match. |
| U3 | `src/db/migrate-via-datasource.ts` creates its ledger with Postgres-only SQL (`EXTRACT(EPOCH FROM NOW())::BIGINT`), so it cannot run on SQLite. | `src/db/migrate-via-datasource.ts` | vta-core bundles its own SQLite-compatible migrator. |
| U4 | lp2ptoip `agent-app/src/context-manager.ts`: `ed25519PublicKeyFromSeed` imports a JWK private key without `x`, so every context derivation throws. It also returns 64-byte secret keys (seed‖pub), while `src/crypto/primitives.ts` uses 32-byte keys. No upstream test covers it. | lp2ptoip agent-app | vta-core re-implements the derivation (same seed; standard public key). Tested against Node's own crypto replaying upstream's steps. |
| U5 | `src/did/rotation-log-store.ts` is a synchronous `node:sqlite` class; `ScidVhMethod` calls `getLog` / `getLatestEntry` synchronously. | `src/did/` | Devices need an in-memory log cache loaded from the async trust DB (Phase 3). |
| U6 | `createVtc` discards the secret keys of both the community DID and its C-DID (credential issuer), so a community it creates can never sign a VMC. lp2ptoip has since started encrypting them. | `src/services/vtc.ts` | Server uses `createCommunity` (D13). |
| U7 | `DidManager.createMemberDid` generates a member's M-DID on the community's host and discards its secret key, so members can never use their M-DID. | `src/services/did-manager.ts` | Mirrored for parity in D13. Phase 5 does not use M-DIDs: each VMC's subject is the member's own VTA DID. |
| U8 | `createVtc` only accepts a VTN as its parent, so a VTC cannot sit under another VTC. | `src/services/vtc.ts` | A formal group nested under another formal group is still a VTC affiliated with the org VTN; the nesting lives in the app database (`app.circles.parent_circle_id`). Revisit at the sync. |
