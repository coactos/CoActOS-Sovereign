# CoActOS device shell (S3)

A **Capacitor 8** app with an **embedded Node runtime** running the P2P Trust Stack
as the device's agent. The CoActOS UI lives in the WebView and drives that agent over
the Capacitor Node.js bridge. This mirrors [`TrustStackers/agent-app-mobile`](https://github.com/TrustStackers/agent-app-mobile)
(see `docs/updates-plan-2026-11-06.md` §22–§26 and `docs/s3-trust-flow-mapping.md`).

- **`www/`** — the WebView UI (`index.html`, `main.js`, `styles.css`). This is a
  minimal scaffold; the plan is to drop the **Expo web export** here.
- **`www/nodejs/`** — the embedded Node app (the stack agent): `index.js` (composition
  root), `bootstrap.env` (relay config).
- **`patches/argon2-shim/`** — a pure-JS `@node-rs/argon2` stand-in (copied from
  `agent-app-mobile`; native N-API addons don't load in the embedded runtime on Android).

## Two hard gotchas (handled here; see `www/nodejs/index.js`)

1. **Set `P2PTS_HOME` before importing the stack** — `@p2p-trust-stack/app-api` has a
   module-level side effect (`AgentRegistry` → `ensureP2ptsHome()` mkdir); Android's
   `/data/.p2pts` isn't writable. We set it to `app.datadir()/p2pts` *before* the
   dynamic import.
2. **The plugin's default runtime is Node 18.20.4** — no `node:sqlite` (needs ≥ 22.5).
   `scripts/setup.mjs` pins a Node 24 build (and must evict a cached 18 runtime).

## Build (on a machine with the Android SDK)

```bash
npm install                 # Capacitor + plugin
npm run setup               # install www/nodejs deps + argon2 shim (+ runtime pin once android/ exists)
npm run check-bridge        # static check: UI events <-> Node handlers
npm run build:web           # export the Expo web app (from ../mobile) into www/
npm run android:init        # one-time: npx cap add android
npm run setup               # re-run: pin the Android Node 24 runtime
npm run android:build       # cap sync + gradle assembleDebug  -> APK
```

## Relay / bootstrap

`npm run init:bootstrap -- --host <dns-or-ip> --peer-id <12D3Koo…>` writes
`www/nodejs/bootstrap.env` (the relay this app registers with). A client holds **no seed** — pass
`--seed-hex`/`--words-file` only to *derive* the peer ID. An empty `bootstrap.env` = LAN-only.

## UI

The committed `www/` is a minimal fallback. `npm run build:web` exports the `mobile/` Expo web app
into `www/` (`webDir`); the app uses `mobile/src/device-bridge.ts` to drive the embedded agent, and
falls back to the instance REST client in a plain browser.

## Still to port from `agent-app-mobile` (license-compatible)

- The **iOS** runtime path (Android is the reference; the C++20 plugin patch is already here at
  `patches/capacitor-nodejs-cxx20.patch`, applied by `npm run setup`).
- Confirm the exact **`Nodejs.channel`/`addListener` API** and the **Gradle runtime
  variable names** against `@capawesome/capacitor-nodejs` (agent-app-mobile is the reference).

## Communication (do not conflate)

- **Trust / network = the stack** (TSP over libp2p): `createAgentStack`'s domains
  (`relationships`, `credentials`, `communities`, `messaging`, `delegations`, `contexts`).
- **UI ↔ agent = the local Capacitor bridge** (`channel.on`/`send`): in-app plumbing only,
  no trust traffic.
