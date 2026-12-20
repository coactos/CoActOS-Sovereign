# CoActOS-Sovereign

Self-hostable decision-making, governance, teams & projects, agreements,
meetings and encrypted chat, built on the P2P Trust Stack. People bring their
own app-neutral identity (VTA) on their phone; CoActOS is one app context on it.

> **Direction (2026-11-29).** CoActOS is moving to a **Trust App on the published
> P2P Trust Stack** (`@p2p-trust-stack` 0.2.0, stack schema 24), organised around a
> personal **PersonalSpace** and shared group **Spaces**, running in a **Capacitor
> shell** with an embedded Node agent. See **[docs/plan.md](docs/plan.md)** — it
> supersedes `docs/coactos-sovereign-plan.md`. The sections below describe the build
> **as it exists today**.

- [Layout](#layout)
- [Prerequisites](#prerequisites)
- [Run it locally (development)](#run-it-locally-development)
- [Stop everything cleanly](#stop-everything-cleanly)
- [Tests](#tests)
- [Production (Docker Compose)](#production-docker-compose)
- [Troubleshooting](#troubleshooting)

## Layout

| Path | What |
|---|---|
| `vta-core/` | App-neutral VTA layer for devices: identity, context keys, credentials (memberships, signatures, relationships), device trust DB |
| `client-core/` | CoActOS on the device: instance protocol, `coactos://` links, API client, sign-in, encrypted chat |
| `app-core/` | CoActOS app data layer for devices: the PersonalSpace SQLite app DB + the asset registry |
| `device-shell/` | The device app: Capacitor 8 + embedded Node agent (the published P2P Trust Stack) + the UI web export |
| `server/` | The instance server (Fastify; **SQLite** app DB; SQLite instance trust DB) |
| `mobile/` | The UI source for iOS, Android and web (Expo) — built to a web export for the device shell and the browser |
| `deploy/` | Docker Compose stack, backups and the operator guide ([deploy/README.md](deploy/README.md); [fresh-machine quickstart](deploy/QUICKSTART.md)) |
| `docs/` | [Plan](docs/plan.md), [decisions](docs/decisions.md), [utility-server integration](docs/utility-server-integration.md), [security review](docs/security-review.md), [releasing & updates](docs/releases-and-updates.md) |

The P2P Trust Stack is consumed as the published **[`@p2p-trust-stack/core`](https://www.npmjs.com/package/@p2p-trust-stack/core)** / **`app-api`** (0.2.0), not a vendored copy.

## Prerequisites

- **Node.js 24 LTS** (the server needs ≥ 22.6 for type stripping; the app's
  React Native toolchain wants 20.19+, 22.13+ or 24.3+).
- **Docker** (for the production Compose stack).
- For the phone app: **Xcode** with an iOS Simulator (macOS) and/or **Android
  Studio** with an emulator, plus the **Expo Go** app on the simulator or a phone.
- Optional, for the AI assistant: [Ollama](https://ollama.com) with a model
  (for example `ollama pull qwen2.5:7b`), or an Anthropic/OpenAI API key.

Install once:

```bash
npm install
```

## Run it locally (development)

Three pieces: the instance server (which also serves the web app and owns its
SQLite app DB), the device app (the Capacitor shell in `device-shell/`), and,
optionally, a local AI model. Run each in its own terminal from the repository
root. No external database is needed — the server uses SQLite.

### 1. The web app (build it for the instance to serve)

```bash
cd mobile && CI=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 npx expo export --platform web && cd ..
```

Repeat after changing app code, then restart the server (it registers the
built files when it starts).

### 2. The instance server

First time only, create the generated secrets (setup code, session and key secrets):

```bash
COACTOS_SECRETS_DIR=$PWD/.dev/secrets npm run init-secrets -w @coactos/server
```

Start it (every time):

```bash
COACTOS_DOMAIN=localhost COACTOS_PUBLIC_URL=http://localhost:3001 HOST=127.0.0.1 PORT=3001 COACTOS_DATA_DIR=$PWD/.dev/data COACTOS_SECRETS_DIR=$PWD/.dev/secrets COACTOS_WEB_DIR=$PWD/mobile/dist npm start -w @coactos/server
```

On first start it prints a **setup code**. Open <http://localhost:3001/setup>,
enter the code and the organization's name, and scan the QR code with the
phone app (next step). The person who scans becomes the founding admin. After
that, <http://localhost:3001> is the web app: sign in by scanning its code with
the phone.

`.dev/` holds the instance trust DB and the secrets; it is ignored by git.

### 3. The device app (the Capacitor shell)

The device app is `device-shell/` — the CoActOS UI (a web export of `mobile/`)
in a WebView with the embedded agent. Build and install it as in
[Part 2 of the runbook](docs/end-to-end-runbook.md) (`npm run build:web` then
`npm run android:build`). For UI work alone, `cd mobile && npm run start` runs
the Expo dev server (the browser target works without the shell).

- The iOS Simulator reaches the instance at `http://localhost:3001` directly.
- For the Android emulator, forward the port first: `adb reverse tcp:3001 tcp:3001`.
- On a real device, the instance must be reachable from it: run it with
  `COACTOS_PUBLIC_URL=http://<your computer's LAN address>:3001` and `HOST=0.0.0.0`.

### 4. Optional: a local AI model

Start Ollama (the macOS app, or `ollama serve`) and pull a model once:

```bash
ollama pull qwen2.5:7b
```

In the app, as an organization admin: **AI assistant → Add a provider →
Local / compatible server**, address `http://localhost:11434/v1`, model
`qwen2.5:7b`, then **Test**.

## Stop everything cleanly

Stop in the reverse order.

| What | How to stop | What is kept |
|---|---|---|
| Metro (phone app) | `Ctrl+C` in its terminal | Nothing to keep; the app on the simulator keeps its identity and wallet |
| Simulator / emulator | Quit Simulator (or `xcrun simctl shutdown all`); close the emulator | The app's data on the simulator |
| Instance server | `Ctrl+C` in its terminal. It closes the app DB and trust DB cleanly | Everything in `.dev/` |
| Ollama | Quit the Ollama app (or stop `ollama serve` with `Ctrl+C`); `ollama stop qwen2.5:7b` only unloads the model | Downloaded models |

If a server or Metro was started in the background, stop it by port (it
receives SIGTERM and shuts down the same way as `Ctrl+C`):

```bash
lsof -ti tcp:3001 | xargs kill      # instance server
```

```bash
lsof -ti tcp:8081 | xargs kill      # Metro
```

To start over from nothing (deletes the development organization, its data
and secrets; people's identities on simulators are not affected):

```bash
rm -rf .dev        # the development instance: app DB, trust DB and secrets
```

## Tests

```bash
npm test -w @coactos/server                 # the server suite runs on SQLite; no Docker needed
npm test                                   # app-core + vta-core + portability gate + client-core + server
```

Tests use their own temporary SQLite databases and never touch `.dev/`.

The AI assistant also has an opt-in test against real models:

```bash
COACTOS_LIVE_OLLAMA=http://127.0.0.1:11434/v1 COACTOS_LIVE_OLLAMA_MODEL=qwen2.5:7b node --no-warnings --loader ../test-loader.mjs --test test/ai-live.test.ts
```

Run it from `server/`. Use `COACTOS_LIVE_ANTHROPIC_KEY=sk-ant-…` for Claude.

## Production (Docker Compose)

The instance deploys as one **Docker Compose stack** — three containers and no
database service:

| Service | Purpose |
|---|---|
| `init` | one-shot: creates any missing generated secrets, then exits |
| `app` | the instance server — setup, API, web app, encrypted-chat relay; app data and the **self-hosted trust DB** are both SQLite in the `appdata` volume |
| `caddy` | HTTPS on 80/443 using a Cloudflare Origin Certificate in `deploy/certs` (the only service with open ports) |

One organization per instance. People identities and keys stay on their phones;
the instance hosts the organization's shared work and **self-hosts the P2P Trust
Stack in-process** (it issues and holds the VTCs, VMCs and VICs in its own SQLite
trust DB), so no separate database or utility server is required to stand it up.

### Deploy from scratch (e.g. `truststackers.coactos.com`)

0. **Server + DNS.** A Linux host with Docker Compose v2, and an `A` record for
   `truststackers.coactos.com` pointing at its public IP. Ports 80 and 443 (and
   UDP 443) must be open — HTTPS is mandatory (the web app needs `crypto.subtle`
   and the phone verifies the certificate).

1. **Get the code** and enter the deploy directory:

   ```bash
   git clone https://github.com/ebjune/CoActOS-Sovereign.git
   cd CoActOS-Sovereign/deploy
   ```

2. **Configure** the one required setting:

   ```bash
   cp .env.example .env
   # edit .env:
   COACTOS_DOMAIN=truststackers.coactos.com
   # recommended for production: pin the image you deploy
   # COACTOS_VERSION=1.0.0
   ```

   Everything else (the session secret, the community-key secret and the
   one-time setup code) is generated into the `secrets` volume on first start —
   operators never handle them.

3. **Build and start** (the first build is slow — it installs dependencies and
   exports the web UI into the image; allow a few minutes and ~2 GB RAM):

   ```bash
   docker compose up -d --build
   docker compose ps                  # wait for app -> healthy, caddy -> running
   ```

4. **Verify before claiming** (these do not consume the setup code):

   ```bash
   dig +short truststackers.coactos.com                 # must print the server's public IP
   curl -sSI https://truststackers.coactos.com/healthz  # expect HTTP/... 200
   docker compose logs app | grep "Setup code"          # your one-time setup code
   ```

   A freshly created DNS record can appear missing just from resolver caching;
   [deploy/QUICKSTART.md](deploy/QUICKSTART.md) §5 explains how to rule that out.

5. **Claim the instance — this creates the admin VTA.** Open
   `https://truststackers.coactos.com/setup`, enter the setup code and the
   organization name ("Trust Stackers"), and a QR appears. On the phone, open
   CoActOS, create your identity (write down the 24-word recovery phrase), scan
   the QR, and choose *Set up and become admin*. That phone's VTA is now the
   organization's founding admin. The setup code works once and is then deleted.

6. **Verify a Space (VTC) end-to-end.** Sign in on the web (scan the sign-in QR),
   create a Space (a team) and **Make it formal**. Formalizing funds the
   community's VTC on the instance's trust DB and gives every member a verifiable
   VMC — proving the sovereign trust path works end-to-end.

### Day-to-day

| To… | Run (in `deploy/`) | Data |
|---|---|---|
| Start, or apply an upgrade | `docker compose up -d` | kept |
| Stop, keeping the containers | `docker compose stop` | kept |
| Start again after `stop` | `docker compose start` | kept |
| Stop and remove the containers | `docker compose down` | kept (in volumes) |
| Back up | `./backup.sh` | → `./backups/<UTC timestamp>/` |

`docker compose down -v` **deletes all data and the organization's secrets** —
only to wipe an instance on purpose, after a backup. Back up daily
(`0 3 * * * cd /opt/coactos/deploy && ./backup.sh`), keep it encrypted and
off-site, and restore with `./restore.sh ./backups/<stamp>`. Updates:
`./backup.sh && docker compose pull && docker compose up -d`.

### The trust hub (optional, later)

By default the instance runs standalone. When you want cross-app interop,
namespaces, VTA recovery or TSP relaying, run the org's own **utility server**
co-located on the same host — **one hub per instance**, per the sovereign
topology decision — and point the instance at it:

```bash
# .env
COACTOS_TRUST_HUB_URL=http://host.docker.internal:8787
COACTOS_TRUST_HUB_VTN=truststackers.coactos.com
```

See [deploy/utility-hub/README.md](deploy/utility-hub/README.md) and
[deploy/README.md](deploy/README.md) for the full operator reference (backups,
the AI assistant, security).


## Troubleshooting

- **The web app shows old screens after an export:** restart the instance server.
- **The phone app shows old code:** Metro started in CI mode (`CI=1`) does not
  reload on changes; stop and start Metro, then reopen the app.
- **"Unable to resolve module" in the app after adding a file:** restart Metro.
- **`EBADENGINE` warnings on `npm install`:** you are on an odd-numbered Node
  release; use Node 24 LTS.

## License & contributing

CoActOS-Sovereign is **source-available** under `AGPL-3.0-only OR
LicenseRef-CoActOS-Commercial`. It is a single-maintainer project: the source is
published so it can be read, audited and self-hosted, but **external code
contributions are not accepted** — see [CONTRIBUTING.md](CONTRIBUTING.md).
