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
| D-14 | A **join request (petition) is distinct from an invitation.** A Space with a **public Join capability** may take petitions from people it does not know; the petition is decided by the Space's **governance** (default: **three members approve**; configurable with its other rules), and approval is what leads the Space to issue an invitation (a **VIC** → **VMC**). Petitions live as app-only data in `@coactos/app-core`. | The public directory + self-join is reinstated **as petitions**, superseding the earlier "dropped" note; it does not contradict the trust model because membership is still issued by the Space, never self-service. |
| D-15 | **Invitations are connection-anchored.** A member may invite (1) a person they hold a **VRC** with — directly; (2) a person known only by an **agent name**; or (3) a person known only by their **VTA DID**. Cases (2)/(3) are subject to the Space's **inviter rules** (e.g. several members must agree). | Encodes the DTG/ToIP credential model: trust is anchored in a relationship, and weaker knowledge buys a heavier approval rule. |
| D-16 | A Space's **join / membership policy is the Space's stack governance**, not app data. It is a **policy binding** on the stack's `request_membership` / `approve_membership` actions (params: `enabled`, `min_approvals`), evaluated by the stack's policy engine; changing it is a **governance-change proposal** (`communities.propose` → member `approve`, signed approvals over a committed hash). Petitions and their **endorsements stay app-only**, as a device-side **mirror** (the Space's server is canonical). | Supersedes the device-local `space_join_policy` added by P6c: a group's rule cannot live on one member's phone, and copies could disagree. `POLICY_ACTIONS` already carries `request_membership`/`approve_membership` and `POLICY_FACTS` carries `min_approvals` — so this needs a catalog rule, not a new mechanism. |
| D-17 | A **central CoActOS directory service** holds **opt-in, Space-signed** listings and serves a **landing page per Space**; it has **no membership authority** — membership is always the Space's VMC. Deploy it **as an L5 app alongside the CoActOS app service** first; a separate central service is a later step. | The stack gives only a *local* "communities I know" list (`governanceDocs()`); global discovery is app-level. Keeping it an index (not an authority) preserves D-14. |
| D-18 | A Space founded through an organization is a **VTC inside that organization's VTN**. The client creates the group on the instance and **formalizes** it; the instance parents the VTC to `app.instance.vtn_identity_uuid`, so a Space can never be an orphan community. The instance is the **system of record** for the Space, and the client carries the organization's `vtnDid` with its saved instance. | Implements "Spaces set up via that server are VTCs within its VTN". Already enforced server-side (`circle-service.formalize`) and pinned by `server/test/circles.test.ts`; the Lobby now uses that path instead of founding a community on the device agent. |
| D-19 | A Space's **server-side data is its formal circle's scope** (`circle_id`) on the instance: the tooling already filters by `circleId`, so a Space's **workspace is that circle's view**. The org-wide scope (`circle_id IS NULL`) is legacy organization-level data. The client converges the Lobby's two Space listings by matching the stack community's `did` to the circle's `vtc_did` — the DID is the join key, so one Space is shown once, with the stack facts and the instance workspace together. | No new data model is needed for Space scoping — the missing piece was routing (a Space's sections defaulting to its circle) plus the DID match. A Space eventually gets its own app DB (D-7/D-18), which this scope is the interim for. |

## Earlier (carried forward from `docs/updates-plan-2026-11-06.md`)

| # | Decision | Date |
|---|---|---|
| D-0.1 | License: **AGPL-3.0-only OR commercial**. | 2026-11-06 |
| D-0.2 | Stack version **pinned to 0.2.0**. | 2026-11-06 |
| D-0.3 | CoActOS is **VTA-agnostic**; one app context `coactos`. | 2026-11-06 |
| D-0.4 | CoActOS is **L5 on the org's utility-server hub** (Shape A: separate app service alongside). | 2026-11-06 |
