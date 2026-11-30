# CoActOS Sovereign — End-to-End Runbook

How to stand up a CoActOS **organization instance** (its web UI), connect the **phone app**,
and — once you want the trust-hub architecture — run the **utility server** and the **device
shell** alongside it. Every block says **where** to run it.

> **Readiness first (what's wired today, 2026-11-07):**
>
> | Component | Status |
> |---|---|
> | CoActOS instance (`deploy/`: app + Postgres + Caddy) | ✅ Ready |
> | CoActOS web UI (browser, `/setup` + `/`) | ✅ Ready — baked into the Docker image |
> | CoActOS **phone app** (`mobile/`, Expo) | ✅ Buildable & sideloadable |
> | Trust **hub** ("utility server", Option A) | 🟡 Runbook ready; **trust-flow wiring in progress** (`docs/s3-trust-flow-mapping.md`) |
> | **Device shell** (`device-shell/`, embedded-Node agent) | 🟡 `app-debug.apk` already built; agent↔hub wiring in progress |
>
> Two different apps, don't conflate them:
> - **`mobile/`** — the CoActOS phone app. This is the one a *member* uses to create an identity,
>   claim/join an org, sign into the web app. **You still need to build it** (Part 2).
> - **`device-shell/`** — the S3 *device agent*: the same CoActOS UI in a WebView with an embedded
>   Node runtime running the P2P Trust Stack. Its debug APK is **already built** (Part 5).

## Architecture and ports

```
┌──────────── org host ───────────────────────────────────────────┐
│  utility-server (hub)            CoActOS instance               │
│    :8787 REST (private)    ◄──   app :3000 ──► Caddy :443        │
│    :8788 DID resolver (public)    (Postgres = app-only data)     │
│    :4003 libp2p/TSP                                                │
│    (YugabyteDB = trust)                                            │
└───────────────────────────────────────────────────────────────────┘
        ▲  TSP/libp2p            ▲  coactos:// links + REST (https://domain)
   device-shell            members' phones (mobile/) + browsers
```

- **CoActOS instance** = the org's app server. Its web UI is served on `https://<domain>/`.
- **hub** ("utility server") = the org's VTN on the trust stack (optional in the short term; the
  standalone instance already works without it).

## Prerequisites

| Machine | Needs |
|---|---|
| **Server** (org host) | Docker + Compose v2; a DNS A record for the org; ports 80/443 open. |
| **Laptop** (build + browser) | Node ≥ 22.6, a vanilla JDK 17 **or 21** (not 25), Android SDK + NDK `27.1.12297006` (for building the phone app and/or device shell). |
| **Phone** | Android with sideloading enabled ("install unknown apps"). |

---

## Part 1 — Start the CoActOS instance (run on the **server**)

1. **DNS first.** Create an A record `coactos.example.com` → this server's public IP and wait for
   it to resolve *before* starting. HTTPS is mandatory (the web app needs `crypto.subtle`).

```bash
# Docker (if not installed)
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"      # then log out/in

# code
git clone https://github.com/ebjune/CoActOS-Sovereign.git
cd CoActOS-Sovereign/deploy

# configure
cp .env.example .env
#   .env:  COACTOS_DOMAIN=coactos.example.com

# start (first build is the slow one: installs deps + exports the Expo web bundle; ≥2 GB RAM)
docker compose up -d --build
docker compose ps                     # `app` should report healthy

# get the ONE-TIME setup code
docker compose logs app | grep "Setup code"
```

2. **Open the UI** in a browser: `https://coactos.example.com/`. For claiming, go to
   `https://coactos.example.com/setup`.

---

## Part 2 — Build the CoActOS phone app and claim the org (run on the **laptop**, then the **phone**)

The phone app uses native modules (`expo-camera`, `expo-sqlite`, `expo-secure-store`), so it
needs a real native build — **Expo Go cannot run it**.

```bash
# once: toolchain
brew install openjdk@21
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "ndk;27.1.12297006"

cd mobile
npx expo prebuild --platform android    # generates mobile/android/ (git-ignored)
cd android
./gradlew assembleRelease               # → mobile/android/app/build/outputs/apk/release/app-release.apk
```

Install on a phone:

```bash
"$ANDROID_HOME/platform-tools/adb" install -r app/build/outputs/apk/release/app-release.apk
# or copy the .apk to the phone and allow "install unknown apps"
```

**Claim the instance (links Part 1 → Part 2):**

1. **Phone:** open CoActOS → create your identity → **write down the 24-word recovery phrase**.
2. **Laptop:** on `https://coactos.example.com/setup`, enter the setup code + org name → a QR appears.
3. **Phone:** *Scan a code* → scan the QR → *Set up and become admin*.

> The setup code is one-time; the person who scans it becomes the org's founding admin.

---

## Part 3 — Sign in on the web (run in the **browser** + **phone**)

Open `https://coactos.example.com/` → it shows a sign-in QR → scan it with the same phone app and
approve. The browser session and the phone now act as the same identity (VTA).

---

## Local dev — sign in from a physical phone (ngrok tunnel)

`COACTOS_DOMAIN=localhost` is fine for a browser or the **emulator**, but a real phone can't reach
`https://localhost` (that's the phone itself) and won't trust Caddy's self-signed cert. To let a
phone take part (claim, join, or approve a browser sign-in) during development, expose the
instance through a tunnel with a public HTTPS cert — no DNS or server needed:

```bash
brew install ngrok && ngrok config add-authtoken <token>   # free account at ngrok.com
```

The app's HTTP port must be published on a host loopback first (add once to
`deploy/docker-compose.yml`, under the `app` service):

```yaml
    ports:
      - "127.0.0.1:3000:3000"   # local loopback for the ngrok/cloudflared tunnel
```

Then:

```bash
docker compose up -d          # recreate app with the port (compose also forwards COACTOS_PUBLIC_URL)
ngrok http 3000               # prints a public URL, e.g. https://xyz.ngrok-free.app
```

In `deploy/.env`:

```bash
COACTOS_PUBLIC_URL=https://xyz.ngrok-free.app
docker compose up -d          # recreate app with the new public URL
```

Reload the web page — its setup / join / sign-in QR codes now advertise the tunnel URL, and a
phone scans them over the internet with a certificate it trusts.

- Keep the ngrok process running. The URL is **random per launch** on the free tier; if ngrok
  restarts, update `COACTOS_PUBLIC_URL` and `docker compose up -d` again (a static-domain plan,
  or Cloudflare Tunnel / Tailscale Funnel, avoids that).
- **Dev only** — remove the `127.0.0.1:3000` publish (and the tunnel) before a real deployment.
- A phone approving a sign-in must already be a **member** (or the admin) of the org — i.e. *the
  same identity* that claimed/joined it. Restore that identity on the phone from its 24-word
  recovery phrase, or invite the phone's identity as a member.

---

## Part 4 — The trust hub (utility server, "Option A") — ⚠️ in progress

The hub ("utility server") is the org's VTN on the P2P Trust Stack. It is a **separate, AGPL-3.0-only
repo** (`TrustStackers/utility-server`) and is **not** vendored here. The CoActOS side exposes the
config seam (`COACTOS_TRUST_HUB_URL` / `COACTOS_TRUST_HUB_VTN`); the *individual trust flows*
through the hub are still being wired — see `docs/s3-trust-flow-mapping.md` (§1–§10) and
`docs/utility-server-integration.md`. You can start both today; nothing breaks if you skip this part.

### 4a. Run the hub (on the **server**, its own directory)

```bash
git clone https://github.com/TrustStackers/utility-server
cd utility-server
npm install
# register the hub with a relay (skip for LAN-only):
npm run init:bootstrap -- --host relay.example.com --peer-id <12D3Koo…>   # writes ./.env
docker compose up -d                      # YugabyteDB (trust store)
npm start                                 # :8787 REST, :8788 DID resolver, :4003 libp2p

curl -s localhost:8787/help              # sanity: lists API routes
```

### 4b. Point CoActOS at it (on the **server**)

In `CoActOS-Sovereign/deploy/.env` add, then restart:

```bash
COACTOS_TRUST_HUB_URL=http://host.docker.internal:8787
COACTOS_TRUST_HUB_VTN=coactos.example.com

docker compose up -d
```

(`extra_hosts` in `docker-compose.yml` already maps `host.docker.internal` to the host, so the
container reaches the hub. Ports: hub REST `8787` private, hub resolver `8788` public, hub TSP `4003`.)

> ⚠️ **Status caveat:** this wires the *seam*, not the *flows*. Organization claim, invites, and
> relationship ceremonies still run over CoActOS's own paths until the mapping doc items land
> (§5 in-person VRC and §7 credential sync are the first, and don't need `createVtc`).

---

## Part 5 — The device shell (embedded-Node agent) — ⚠️ in progress

The device shell runs the **published P2P Trust Stack as an embedded Node agent** in a Capacitor
app (S3). Its debug APK is **already built** at:
`device-shell/android/app/build/outputs/apk/debug/app-debug.apk` (210 MB — debug packs all 3 ABIs).

```bash
cd device-shell
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"   # NOT JDK 25
export PATH="$JAVA_HOME/bin:$PATH"

# point the agent at a relay the org/hub uses (skip → LAN-only):
npm run init:bootstrap -- --host <relay-dns-or-ip> --peer-id <12D3Koo…>   # writes www/nodejs/bootstrap.env

# (re)build if you changed anything (fully offline now: runtime + lint deps are pinned/preseeded)
npm run setup            # pins Node 24 runtime, NDK 27, C++20, preseeded lint jars
npm run android:build    # → android/app/build/outputs/apk/debug/app-debug.apk

"$ANDROID_HOME/platform-tools/adb" install -r android/app/build/outputs/apk/debug/app-debug.apk
```

> **`www/` is generated, not committed.** `npm run build:web` exports the `mobile/` Expo web app into
> `www/` (keeping `www/nodejs/`, the embedded agent). Run it **before** `npm run android:build` /
> `ios:build` on a fresh checkout — otherwise the shell has no UI. (`sync`/`ios:sync` run `bundle:vta`
> but *not* `build:web`.)

> For the full `.env`/build gotchas (Node 24 runtime pin, NDK pin, Google-Maven lint-jar preseed,
> iOS), see `device-shell/README.md`.

---

## Local-only smoke test (no cloud, no phone)

On any machine with Docker (the **server** or the **laptop**):

```bash
cd CoActOS-Sovereign/deploy
cp .env.example .env
#   COACTOS_DOMAIN=localhost        (Caddy uses its own local CA)
docker compose up -d --build
docker compose logs app | grep "Setup code"
```

Claim it without the phone (throwaway identity, **testing only** — it permanently burns the setup
code; never against a real instance):

```bash
NODE_TLS_REJECT_UNAUTHORIZED=0 npm run dev-enroll -w @coactos/server -- '<coactos://setup?... link>' "Your Name"
```

Then open `https://localhost/` in a browser.

---

## Quick reference

| What | Where | Command |
|---|---|---|
| Start instance | server | `cd CoActOS-Sovereign/deploy && docker compose up -d --build` |
| Setup code | server | `docker compose logs app \| grep "Setup code"` |
| Claim org | laptop + phone | `/setup` → enter code → scan QR on phone |
| Back up | server | `cd deploy && ./backup.sh` |
| Restore | server | `cd deploy && ./restore.sh ./backups/<stamp>` |
| Upgrade | server | `./backup.sh && docker compose pull && docker compose up -d` |
| Build phone app | laptop | `cd mobile && npx expo prebuild --platform android && cd android && ./gradlew assembleRelease` |
| Build device shell | laptop | `cd device-shell && npm run android:build` |
| Hub API sanity | server | `curl -s localhost:8787/help` |

## Troubleshooting

- **No certificate / `https://` fails after start** — the DNS A record wasn't resolving when Caddy
  first ran. Fix DNS, then `docker compose restart caddy`.
- **"Connection not secure" browsing by IP** — expected (CAs won't issue certs for bare IPs). Use
  the hostname.
- **`app` never becomes healthy** — `docker compose logs app`; a `COACTOS_DOMAIN is required` means
  `.env` is missing/unset.
- **Setup page says "already set up"** — it was claimed. `docker compose down -v` (destructive) to
  reset.
- **Android build stalls on a download** — covered by `setup`'s pins; see `device-shell/README.md`
  (NDK pin + preseeded lint jars) and `mobile/BUILD.md` (JDK must be 17/21, not 25).

