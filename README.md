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
| `docs/` | [Plan](docs/plan.md), [decisions](docs/decisions.md), [utility-server integration](docs/utility-server-integration.md), [security review](docs/security-review.md) |

The P2P Trust Stack is consumed as the published **[`@p2p-trust-stack/core`](https://www.npmjs.com/package/@p2p-trust-stack/core)** / **`app-api`** (0.2.0), not a vendored copy.

## Prerequisites

- **Node.js 24 LTS** (the server needs ≥ 22.6 for type stripping; the app's
  React Native toolchain wants 20.19+, 22.13+ or 24.3+).
- **Docker** (for Postgres; and for the production stack).
- For the phone app: **Xcode** with an iOS Simulator (macOS) and/or **Android
  Studio** with an emulator, plus the **Expo Go** app on the simulator or a phone.
- Optional, for the AI assistant: [Ollama](https://ollama.com) with a model
  (for example `ollama pull qwen2.5:7b`), or an Anthropic/OpenAI API key.

Install once:

```bash
npm install
```

## Run it locally (development)

Four pieces: Postgres, the instance server (which also serves the web app),
Metro (the phone app's development server) and, optionally, a local AI model.
Run each in its own terminal from the repository root.

### 1. Postgres (keeps its data between runs)

First time only:

```bash
docker run -d --name coactos-dev-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:55433:5432 -v coactos-dev-pg:/var/lib/postgresql/data postgres:17
```

```bash
docker exec coactos-dev-pg sh -c 'until pg_isready -U postgres; do sleep 1; done; createdb -U postgres coactos_dev'
```

Later, after a stop or a reboot:

```bash
docker start coactos-dev-pg
```

### 2. The web app (build it for the instance to serve)

```bash
cd mobile && CI=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 npx expo export --platform web && cd ..
```

Repeat after changing app code, then restart the server (it registers the
built files when it starts).

### 3. The instance server

First time only, create the generated secrets (setup code, session and key secrets):

```bash
COACTOS_SECRETS_DIR=$PWD/.dev/secrets npm run init-secrets -w @coactos/server
```

Start it (every time):

```bash
COACTOS_DOMAIN=localhost COACTOS_PUBLIC_URL=http://localhost:3001 HOST=127.0.0.1 PORT=3001 COACTOS_DATA_DIR=$PWD/.dev/data COACTOS_SECRETS_DIR=$PWD/.dev/secrets COACTOS_WEB_DIR=$PWD/mobile/dist DATABASE_URL=postgres://postgres:dev@127.0.0.1:55433/coactos_dev npm start -w @coactos/server
```

On first start it prints a **setup code**. Open <http://localhost:3001/setup>,
enter the code and the organization's name, and scan the QR code with the
phone app (next step). The person who scans becomes the founding admin. After
that, <http://localhost:3001> is the web app: sign in by scanning its code with
the phone.

`.dev/` holds the instance trust DB and the secrets; it is ignored by git.

### 4. The phone app (Metro + simulator)

```bash
cd mobile && npx expo start
```

Press `i` for the iOS Simulator or `a` for the Android emulator (it opens in
Expo Go). In the app: create your identity (write down the recovery phrase),
then **Scan a code or paste a link** to set up or join the organization.

- The iOS Simulator reaches the instance at `http://localhost:3001` directly.
- For the Android emulator, forward the port first: `adb reverse tcp:3001 tcp:3001`.
- On a real phone, the instance must be reachable from the phone: run it with
  `COACTOS_PUBLIC_URL=http://<your computer's LAN address>:3001` and `HOST=0.0.0.0`.

### 5. Optional: a local AI model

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
| Instance server | `Ctrl+C` in its terminal. It closes the database and trust DB cleanly | Everything (Postgres and `.dev/`) |
| Postgres | `docker stop coactos-dev-pg` | Everything, in the `coactos-dev-pg` volume |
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
docker rm -f coactos-dev-pg && docker volume rm coactos-dev-pg && rm -rf .dev
```

## Tests

```bash
npm run test:pg-up -w @coactos/server      # a disposable Postgres for the server tests (port 55432)
npm test                                   # trust stack + vta-core + portability gate + client-core + server
npm run test:pg-down -w @coactos/server    # stops it — it was started with --rm, so this also deletes it
npm run typecheck:trust-stack
```

Keep development data in `coactos-dev-pg` (above), not in the test container.

The AI assistant also has an opt-in test against real models:

```bash
COACTOS_LIVE_OLLAMA=http://127.0.0.1:11434/v1 COACTOS_LIVE_OLLAMA_MODEL=qwen2.5:7b node --no-warnings --loader ../test-loader.mjs --test test/ai-live.test.ts
```

Run it from `server/`. Use `COACTOS_LIVE_ANTHROPIC_KEY=sk-ant-…` for Claude.

## Production (Docker Compose)

One organization per instance, on a server with a DNS name and ports 80/443.
Setting up a fresh server for the first time? Follow
[deploy/QUICKSTART.md](deploy/QUICKSTART.md) step by step (DNS first, install
Docker, deploy, claim). The full operator guide (backups, upgrades, AI,
security) is [deploy/README.md](deploy/README.md). In short, from `deploy/`:

```bash
cp .env.example .env            # set COACTOS_DOMAIN
docker compose up -d            # start (or restart after a change)
docker compose logs app | grep "Setup code"
```

| To… | Run (in `deploy/`) | Data |
|---|---|---|
| Start, or apply an upgrade | `docker compose up -d` | kept |
| Stop, keeping the containers | `docker compose stop` | kept |
| Start again after `stop` | `docker compose start` | kept |
| Stop and remove the containers | `docker compose down` | kept (in volumes) |
| Back up | `./backup.sh` | — |

`docker compose down -v` **deletes all data and the organization's secrets**;
only use it to wipe an instance on purpose, after a backup.

## Troubleshooting

- **The web app shows old screens after an export:** restart the instance server.
- **The phone app shows old code:** Metro started in CI mode (`CI=1`) does not
  reload on changes; stop and start Metro, then reopen the app.
- **"Unable to resolve module" in the app after adding a file:** restart Metro.
- **`EBADENGINE` warnings on `npm install`:** you are on an odd-numbered Node
  release; use Node 24 LTS.
