# CoActOS device shell (S3)

A **Capacitor 8** app with an **embedded Node runtime** running the P2P Trust Stack
as the device's agent. The CoActOS UI lives in the WebView and drives that agent over
the Capacitor Node.js bridge. This mirrors [`TrustStackers/agent-app-mobile`](https://github.com/TrustStackers/agent-app-mobile)
(see `docs/updates-plan-2026-11-06.md` §22–§26 and `docs/s3-trust-flow-mapping.md`).

- **`www/`** — the WebView UI, **generated** by `npm run build:web` (the Expo web export of
  `mobile/`). Generated files (`index.html`, `_expo/`, `assets/`, …) are gitignored; only
  `www/nodejs/` (the embedded agent) is committed here.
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

## Build (a machine with the Android SDK)

```bash
# Toolchain (set once). AGP 8.13 needs a JDK 17–21 — NOT 25:
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"

npm install                 # Capacitor + plugin
npm run setup               # www/nodejs deps + argon2 shim + Node 24 runtime + NDK + C++20 patch
npm run check-bridge        # static check: UI events <-> Node handlers
npm run build:web           # export the Expo web app (from ../mobile) into www/
npm run android:init        # one-time: npx cap add android
npm run setup               # re-run: pin the runtime + NDK in android/variables.gradle
npm run android:build       # cap sync + gradle assembleDebug -> app/build/outputs/apk/debug/
```

`setup` writes into `android/` (all generated; `cap add` recreates it):

- `variables.gradle` — `nodejsMobileAndroidUrl` / `nodejsMobileAndroidSha256` (the Node 24 runtime
  the plugin downloads at Gradle build time) **and** `ndkVersion`.
- `app/build.gradle` + `build.gradle` — read that `ndkVersion` and pin it on every subproject.

**The NDK pin matters.** With no `ndkVersion`, AGP uses its release default and, if that exact
version isn't installed, fetches the SDK repository manifest to download it. On a slow or blocked
link that fetch fails and the build **stalls in a retry loop** (`Still waiting for package
manifests to be fetched remotely`). `setup` pins the newest installed NDK of AGP's major (27).

For the same reason, `setup` pre-seeds three sizeable Google-Maven lint jars (`intellij-core`,
`kotlin-compiler`, `lint-checks`, pinned to AGP 8.13.0's Lint 31.13.0) into `android/local-m2/`
and lists that directory **first** in `allprojects`; AGP's `extractDebugAnnotations` otherwise
resolves them from `dl.google.com` mid-build and "Read timed out"s on the same throttled link.

## iOS

```bash
npm run ios:init     # setup --ios (fetches the Node 24 iOS framework) + npx cap add ios
npm run ios:sync     # setup --ios + cap sync ios
npm run ios:build    # xcodebuild
```

`setup --ios` downloads `NodeMobile.xcframework` + Node headers into the plugin's `ios/libnode/`
and patches `Package.swift` `.gnucxx17` → `.gnucxx20` (the iOS twin of the Android CMake patch);
both are needed for any Node ≥ 22 runtime. `cap sync ios` needs a working CocoaPods.

## Relay / bootstrap

`npm run init:bootstrap -- --host <dns-or-ip> --peer-id <12D3Koo…>` writes
`www/nodejs/bootstrap.env` (the relay this app registers with). A client holds **no seed** — pass
`--seed-hex`/`--words-file` only to *derive* the peer ID. An empty `bootstrap.env` = LAN-only.

## UI

`www/` is **generated** — `npm run build:web` exports the `mobile/` Expo web app into `www/`
(`webDir`); **run it before building the native app.** The app uses `mobile/src/device-bridge.ts` to
drive the embedded agent, and falls back to the instance REST client in a plain browser.

## Still to port from `agent-app-mobile` (license-compatible)

- Confirm the exact **`Nodejs.channel`/`addListener` API** and any further **Gradle runtime
  variable names** against a live build (the runtime + NDK + C++20 pinning is already ported).

## Communication (do not conflate)

- **Trust / network = the stack** (TSP over libp2p): `createAgentStack`'s domains
  (`relationships`, `credentials`, `communities`, `messaging`, `delegations`, `contexts`).
- **UI ↔ agent = the local Capacitor bridge** (`channel.on`/`send`): in-app plumbing only,
  no trust traffic.
