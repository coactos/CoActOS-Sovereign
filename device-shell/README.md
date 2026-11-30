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

## Biometric unlock (D-25)

The passphrase is the base; biometrics only make a launch quicker. After a **passphrase**
unlock the shell offers to keep that passphrase in the OS keystore (Keychain / Keystore)
behind a biometric-gated access option, so a later launch can offer "Unlock with Face ID /
fingerprint" — and typing the passphrase always remains available, so changing your
biometrics can never lock you out of your identity.

- The dependency is `capacitor-native-biometric@^4.2.2` (in this package's `package.json`).
  `npx cap sync` copies its native code into `android/` / `ios/`.
- The UI does **not** import it: `mobile/src/biometric.ts` reaches it through the Capacitor
  global (`Capacitor.Plugins.NativeBiometric`) with a locally declared port — the same way
  `mobile/src/device-bridge.ts` reaches the Node plugin. So if this plugin ever needs
  replacing, exactly one file names it.
- The policy (enrol after a proof, one keystore entry per identity, cancel vs failure,
  turning it off) is tested without a device: `npm test -w @coactos/mobile`.

### Verifying on a device

```bash
npm install                 # picks up capacitor-native-biometric
npm run setup
npm run build:web           # the UI that has the lock screen
npm run android:build       # cap sync + gradle assembleDebug
# or, on an iPad/Mac with Xcode:
npm run ios:build
```

Then, in the app: create the identity with a passphrase → accept **"Turn on … unlock"** →
kill and relaunch → the lock screen offers **"Unlock with ⟨Face ID / fingerprint⟩"**; type
the passphrase instead and it works too; use **"Turn off … unlock"** on the identity screen
and the next launch asks for the passphrase only.

**One caveat, found while adding it:** this plugin's `android/build.gradle` is from the
plugin's Capacitor ≤7 era (a `jcenter()` repository, its own `com.android.tools.build:gradle:3.6.1`
buildscript classpath and a `lintOptions` block). It reads the app's `compileSdkVersion`
et al. from `rootProject.ext`, so it usually builds under Capacitor 8 — but if Gradle
rejects it, the fix is contained: patch the plugin the way `patches/argon2-shim/` already
patches another dependency, or swap to a Capacitor-8-era pair (`@aparajita/capacitor-biometric-auth`
for the prompt plus a secure-storage plugin for the keystore) — changing only
`mobile/src/biometric.ts`, whose port mirrors the surface we use.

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
