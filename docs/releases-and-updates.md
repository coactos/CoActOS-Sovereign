# Releasing CoActOS-Sovereign and how instances update

A reference for cutting a release and for how running instances discover,
offer and apply updates. Two halves: the **maintainer release process** (you)
and the **update flow** (what an instance does with it).

---

## 1. Versioning — one source of truth

Everything is stamped from a single SemVer constant:

| Where | What |
|---|---|
| `client-core/src/version.ts` | `export const VERSION = …` — the source of truth |
| root `package.json` | `"version"` — must match `VERSION` |
| `scripts/check-version.mjs` (`npm run check:version`) | fails if the two drift |
| Docker image tag | built from the same version (`COACTOS_VERSION`) |
| `/.well-known/coactos` and `/healthz` | report `version` + `gitSha` |

`npm run sync:device-version` keeps the device shell's version in lock-step.
Bump `VERSION` (and root `package.json`) once per release.

## 2. Cutting a release (step by step)

1. Bump `VERSION` in `client-core/src/version.ts` **and** `"version"` in root
   `package.json`. Run `npm run check:version` to confirm they match.
2. Commit, tag the commit with the version (`git tag v1.1.0`), push.
3. On GitHub, create a **Release** (not a bare tag) for that tag:
   - `tag_name` = the version (`v1.1.0`); a leading `v` is optional but stay
     consistent.
   - **Notes**: bullet the user-visible changes (features, fixes). Org admins
     read this, so write it for them, not for developers.
4. Publish. The image for that tag is then served to instances (GHCR).

> Only a **Release** carries notes. A bare git tag compares fine for the
> version number but has nothing to show an admin.

## 3. The `[Security]` convention (severity)

GitHub Releases has no native "security/mandatory" flag, so severity lives in
the **release title** (`name`), as a prefix:

| Title | Severity | Behaviour |
|---|---|---|
| `1.1.0` or `v1.1.0` | `recommended` | shown to admins; they update when convenient |
| `[Security] 1.0.1` | `required` | shown as **must update**; persists until acknowledged **and** applied; never applied silently |

A release title starting with `[Security]` (case-insensitive) ⇒ `required`;
anything else ⇒ `recommended`. Draft / pre-release releases are ignored.

## 4. How an instance learns there is an update

Versions compare by SemVer (`1.0.0 < 1.1.0`). The instance's own version is its
baked-in `VERSION`; "latest" comes from the public GitHub Releases endpoint
`GET https://api.github.com/repos/coactos/CoActOS-Sovereign/releases/latest`
(`tag_name` = version, `body` = notes, `name` = title ⇒ severity).

Two topologies, one rule — the instance always reaches **out** (it is a container
behind Caddy and cannot receive inbound calls):

- **Hosted (control plane).** The control plane fetches the GitHub release once
  (cached) and serves `GET /api/v1/version` to tenants (auth: the instance's
  `CONTROL_PUSH_TOKEN`). `CONTROL_CURRENT_VERSION` stays an override/pin for
  throttling a rollout. Hosted instances only ever talk to the control plane.
- **Standalone (self-hosted).** The instance reads the GitHub endpoint directly.
  The repo defaults to `coactos/CoActOS-Sovereign`, so a standalone user binds
  no extra configuration; only a fork/mirror would override the repo.

(Public GitHub API is fine at an hourly cadence — 60 req/hr per IP unauthenticated.)

## 5. How an update is applied

- **Hosted.** Org admins get a notification + an Updates screen listing the notes.
  For `recommended` they click **Update**; for `required` they click
  **Apply & restart now**. Either way the instance forwards to the control plane's
  upgrader, which rewrites the tenant `.env` to the new version and runs
  `docker compose pull && up -d` (this already exists: `control/src/provision.ts`
  `makeUpgrader`, and `POST /api/v1/tenants/:domain/upgrade`). The container
  restarts on the new image; database migrations run automatically on boot.
- **Standalone.** There is no supervisor with host access, so the instance cannot
  restart itself. The Updates screen shows the notes **and the exact steps**:

  ```bash
  ./backup.sh
  docker compose pull          # pin COACTOS_VERSION in .env to stay on a version
  docker compose up -d
  ```

  A `required` update keeps its banner until the instance sees a changed version
  on the next boot/health-check (which clears the pending flag).

## 6. Configuration reference

Instance server (`server/src/config.ts`):

| Var | Meaning |
|---|---|
| `COACTOS_CONTROL_URL` / `COACTOS_CONTROL_TOKEN` | point the instance at the control plane (hosted) for claim + usage + version |
| `COACTOS_RELEASES_URL` | *standalone only* override: which GitHub repo/endpoint to poll (defaults to `coactos/CoActOS-Sovereign`; ends with `/releases/latest`) |

Control plane (`control/`):

| Var | Meaning |
|---|---|
| `CONTROL_CURRENT_VERSION` | version new tenants get; default upgrade target |
| `CONTROL_PUSH_TOKEN` | scoped token instances use (claim/usage/version) |
| `CONTROL_ADMIN_TOKEN` | operator token for the dashboard/upgrades |
| `CONTROL_INSTANCES_DIR` + `CONTROL_COMPOSE_FILE` + `CONTROL_WORK_DIR` | enable real `makeUpgrader`/provisioning |

## 7. Release checklist

- [ ] `VERSION` and root `package.json` bumped; `npm run check:version` passes
- [ ] commit tagged, pushed
- [ ] GitHub **Release** created with `tag_name` = version and human-facing notes
- [ ] title prefixed `[Security] ` **iff** the release is a mandatory/security fix
- [ ] image for the tag is published to GHCR
- [ ] (hosted) `CONTROL_CURRENT_VERSION` advanced when you want tenants to see it

---

### Status note

The **operator path** above is already in the codebase (`makeUpgrader`, the
upgrade endpoints, `CONTROL_CURRENT_VERSION`, `VERSION` stamping, `docker compose
pull`). The **admin-facing flow** — the version poll, the `GET /version` relay,
the `org.update_available` / `org.update_required` notifications, the Updates
screen and the acknowledge-gated apply — is the next implementation milestone
(the server half is fully headless-testable and does not depend on the push
credentials).

