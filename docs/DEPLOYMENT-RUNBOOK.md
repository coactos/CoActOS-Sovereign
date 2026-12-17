# CoActOS-Sovereign — deployment runbook

Get `sovereign.coactos.com` (landing), `directory.coactos.com`, `control.coactos.com`,
`*.coactos.com` tenants, and the mobile apps live on a single Vultr VPS, with
encrypted backups to Cloudflare R2.

## Decisions (locked)

- **Vultr VPS**, 8 GB / 4 vCPU (~$40/mo), Ubuntu 24.04.
- **Backups:** Cloudflare R2, `age`-encrypted (private key off-host).
- **Tenants:** `<org>.coactos.com` (wildcard DNS + wildcard origin cert).
- **Landing:** Cloudflare Pages @ `sovereign.coactos.com`.
- **Directory:** deployed from git (`directory/docker-compose.yml`).
- **Control plane:** runs as Node on the host (it must drive the host's Docker + files).

## 0. Accounts & keys

- [ ] Vultr account.
- [ ] `coactos` GitHub org; repo pushed; GHCR has `ghcr.io/coactos/coactos-instance` (built by `.github/workflows/ci.yml` on tag).
- [ ] Cloudflare: `coactos.com` zone, an R2 bucket, an R2 API token, and Pages.
- [ ] `age` keypair (once): `age-keygen -o /safe/coactos-backup.key.txt` — keep the private key off-host.

## 1. Cloudflare

- [ ] DNS (DNS-only where the edge terminates TLS): `*.coactos.com` A → Vultr IP; plus `directory`/`control` A → Vultr IP (keep `www` → the SaaS host).
- [ ] Origin certificate for `*.coactos.com` (covers all sovereign hostnames) → save the `.pem` + `.key` for the VPS.
- [ ] R2 bucket `coactos-backups` + API token → `rclone config create coactos-r2 s3 provider=Cloudflare endpoint=https://<acct>.r2.cloudflarestorage.com access_key_id=… secret_access_key=…`.
- [ ] Pages project → this repo's `landing/`.

## 2. VPS (Vultr, Ubuntu 24.04)

- [ ] Create the VPS; SSH in.
- [ ] `apt-get update && apt-get install -y docker.io docker-compose-plugin git curl age rclone`.
- [ ] Install Node 24 (for the control plane).
- [ ] `git clone https://github.com/coactos/CoActOS-Sovereign.git /opt/coactos && cd /opt/coactos`.

## 3. Shared edge (Caddy)

- [ ] Put the wildcard cert + key in `deploy/certs/` as `*.coactos.com.pem` / `.key`.
- [ ] `cd deploy/edge && docker compose up -d`.

## 4. Instance directory

- [ ] `cd /opt/coactos/directory && cp .env.example .env` → `DIRECTORY_DOMAIN=directory.coactos.com`.
- [ ] `directory/certs/directory.coactos.com.pem` / `.key` (or the wildcard).
- [ ] `docker compose up -d --build`.

## 5. Control plane

- [ ] `cd /opt/coactos && npm ci`.
- [ ] `cp control/.env.example control/.env` and fill it (see `control/README.md`).
- [ ] Run it (systemd or pm2):
  ```bash
  cd /opt/coactos && npm start -w @coactos/control
  ```
  (with the env from `control/.env` exported, `CONTROL_EDGE_CERT=*.coactos.com`).
- [ ] Public host `control.coactos.com` — add a Host block in the edge → `127.0.0.1:8789`, or its own Caddy.
- [ ] Wire a real `mailer` (default dev no-op returns the verify link inline).

## 6. Landing page (Cloudflare Pages)

- [ ] Deploy `landing/` → Pages @ `sovereign.coactos.com`.
- [ ] Check the two CTAs: hosted → `https://control.coactos.com/launch`; self-host → the repo README.

## 7. Mobile apps

- [ ] Play Console: create the app, Play App Signing (upload key), internal track — see `docs/mobile-release.md`.
- [ ] Apple Developer: register `org.coactos.sovereign`, App Store Connect app, enable TestFlight.
- [ ] Build/sign the device shell (`device-shell/`) per `docs/mobile-release.md` (or use `.github/workflows/release-device.yml` once secrets exist).

## 8. End-to-end smoke test

- [ ] Signup → verify email → approve a **test org** via the control plane; copy the `coactos://setup` link.
- [ ] Claim it in the CoActOS app (device) → founding admin.
- [ ] Confirm `https://<org>.coactos.com` serves + routes through the edge.
- [ ] Upgrade: `POST /api/v1/upgrades {version}` → confirm the new version.
- [ ] Backups: run `offsite-backup.sh`, then `offsite-restore.sh` into a throwaway path — **actually drill the restore**.
- [ ] Directory: list the org → open its signed listing/landing page.

## 9. Share

- [ ] Hand testers: `sovereign.coactos.com` + app download links + the "launch" flow + (for org admins) the claim step in the app.