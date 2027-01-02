# Developing CoActOS Sovereign

For working on the code. To run a server for your organization, follow the
[README](README.md) instead.

## Layout

| Path | What |
|---|---|
| `server/` | The server of one organization (Fastify, SQLite) |
| `mobile/` | The app's screens (Expo and React Native Web), exported for the phone app and for browsers |
| `device-shell/` | The phone app: Capacitor with an embedded Node agent, around the screens from `mobile/` |
| `client-core/` | What the app and the browser share: the protocol with the server, `coactos://` links, sign-in, encrypted chat |
| `app-core/` | The Personal Space database on the phone |
| `vta-core/` | Identity, keys and credentials on the phone |
| `deploy/` | Docker Compose setup, backups and the operator guide |
| `directory/` | The public directory of organizations |
| `control/` | The service that hosts many organizations on one computer |
| `agent-service/` | The service that runs hired AI agents |
| `landing/` | The website |

## Prerequisites

- **Node.js 24 LTS.** The server needs 22.6 or newer.
- For the phone app: **Android Studio** or, on a Mac, **Xcode**.
- Optional, for the AI assistant: [Ollama](https://ollama.com) with a model, or an
  Anthropic or OpenAI API key.

Install once, in the top folder of the repository:

```bash
npm install
```

## Run it locally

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

First time only, create the data folder and the generated secrets (setup code, session
and key secrets):

```bash
mkdir -p .dev/data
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

The device app is `device-shell/`: the CoActOS UI (a web export of `mobile/`) in a
WebView, with an embedded Node agent. [device-shell/README.md](device-shell/README.md)
says how to build and install it. For UI work alone, `cd mobile && npm run start` runs
the Expo dev server, and the browser target works without the shell.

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
| Metro (the Expo dev server) | `Ctrl+C` in its terminal | Nothing to keep |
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
npm test                                   # every workspace, and the portability check
```

Tests use their own temporary SQLite databases and never touch `.dev/`.

The AI assistant also has an opt-in test against real models:

```bash
COACTOS_LIVE_OLLAMA=http://127.0.0.1:11434/v1 COACTOS_LIVE_OLLAMA_MODEL=qwen2.5:7b node --no-warnings --loader ../test-loader.mjs --test test/ai-live.test.ts
```

Run it from `server/`. Use `COACTOS_LIVE_ANTHROPIC_KEY=sk-ant-…` for Claude.

## Troubleshooting

- **The web app shows old screens after an export:** restart the instance server.
- **The Expo dev server shows old code:** Metro started in CI mode (`CI=1`) does not
  reload on changes. Stop and start it.
- **"Unable to resolve module" in the app after adding a file:** restart Metro.
- **`EBADENGINE` warnings on `npm install`:** you are on an odd-numbered Node
  release; use Node 24 LTS.
