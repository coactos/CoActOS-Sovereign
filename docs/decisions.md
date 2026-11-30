# Decision record — CoActOS Sovereign

Dated decisions, newest first. Supersedes the "Decisions Confirmed" section of the old plan (`docs/coactos-sovereign-plan.md`).

## 2026-11-29

| # | Decision | Rationale |
|---|---|---|
| D-1 | CoActOS Sovereign is a **trust app on the published P2P Trust Stack** (`@p2p-trust-stack` 0.2.0, schema 24), consumed as the `coactos` context. | The stack is now a released npm package; the vendored copy is retired. |
| D-2 | **Delete the vendored `src/` (schema 15)** and move `vta-core`/`client-core` onto `0.2.0` (schema 24). | One stack generation; stop maintaining a fork. |
| D-3 | The product has two halves: a personal **PersonalSpace** and group **Spaces**. | Personal identity/assets + group collaboration. |
| D-4 | Group **Spaces are VTCs**; the stack vocabulary is **obscured** by the UI. | Users see "Space", not "VTC". |
| D-5 | **The device app is the Capacitor shell** with an embedded Node agent. The **native Expo build is retired**; the Expo UI ships as the shell's **web export**. | The stack needs a Node runtime that Expo cannot host; keeps the existing UI for now. |
| D-6 | The **desktop browser is a linked client** authorized by the phone. | A browser holds no identity. |
| D-7 | **One app DB per Space** (PersonalSpace on device; GroupSpace on the server with a device replica), associated to the stack by UUID/DID. | Matches the personal/group split and the `trust-apps/coactos/<org>` shape from the Nov doc. |
| D-8 | **SQLite for all CoActOS app data; Postgres is dropped.** | Bundled Postgres was only the app DB, never the stack's; SQLite fits both device and server. |
| D-9 | **Assets = content + identity attestation (VSC) + revocable sharing permissions.** | Provenance/ownership/sharing for local files, external resources and app-native objects. |
| D-10 | GroupSpace requires a **CoActOS server + a utility server (VTN hub)**; PersonalSpace needs no server. | Trust hub is required for org trust. |
| D-11 | Top-level UI = **Profile · Connections · Lobby**; the collaboration tooling moves inside a Space. | Simplification + the personal/social split. |
| D-12 | Bespoke device↔instance **trust** plumbing is retired in favor of stack flows (TSP). | See `docs/s3-trust-flow-mapping.md`. |
| D-13 | The **server app DB is SQLite** — a pg-compatible shim over `node:sqlite`. Postgres is **removed** (`db/pg.ts` + the `pg` dependency deleted). | One engine everywhere (plan §6); the server suite needs no Docker or external database. |

## Earlier (carried forward from `docs/updates-plan-2026-11-06.md`)

| # | Decision | Date |
|---|---|---|
| D-0.1 | License: **AGPL-3.0-only OR commercial**. | 2026-11-06 |
| D-0.2 | Stack version **pinned to 0.2.0**. | 2026-11-06 |
| D-0.3 | CoActOS is **VTA-agnostic**; one app context `coactos`. | 2026-11-06 |
| D-0.4 | CoActOS is **L5 on the org's utility-server hub** (Shape A: separate app service alongside). | 2026-11-06 |
