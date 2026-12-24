# CoActOS device shell (S3)

A **Capacitor 8** app with an **embedded Node runtime** running the P2P Trust Stack
as the device's agent. The CoActOS UI lives in the WebView and drives that agent over
the Capacitor Node.js bridge. This mirrors [`TrustStackers/agent-app-mobile`](https://github.com/TrustStackers/agent-app-mobile)
(see `docs/updates-plan-2026-11-06.md` §22–§26 and `docs/s3-trust-flow-mapping.md`).

- **`www/`** — the WebView UI, **generated** by `npm run build:web` (the Expo web export of
  `mobile/`). Generated files (`index.html`, `_expo/`, `assets/`, …) are gitignored; only
  `www/nodejs/` (the embedded agent) is committed here.
- **`www/nodejs/`** — the embedded Node app (the stack agent): `index.js` (composition
  root), `app.js` / `vta.js` (the app-data and VTA layers), `vta.bundle.mjs` (built).
- **`patches/argon2-shim/`** — a pure-JS `@node-rs/argon2` stand-in (copied from
  `agent-app-mobile`; native N-API addons don't load in the embedded runtime on Android).

## Biometric unlock (D-25)

The passphrase is the base; biometrics only make a launch quicker. After a **passphrase**
unlock the shell offers to keep that passphrase in the OS keystore, so a later launch can
offer "Unlock with Face ID / fingerprint" — and typing the passphrase always remains
available, so changing your biometrics can never lock you out of your identity.

- The dependencies are `@aparajita/capacitor-biometric-auth` (the prompt) and
  `@aparajita/capacitor-secure-storage` (the keystore) — both **Swift, so Swift Package
  Manager takes them**. `npx cap sync` wires them into `android/` and `ios/`.
- They are also in **`mobile/package.json`**, because the UI is the web export and it has to
  carry their JS half; the two manifests must stay on the same versions. `mobile/src/biometric.ts`
  imports them and is the only file that names them — the screens reach it through a locally
  declared port (the way `mobile/src/device-bridge.ts` reaches the Node plugin). If the plugins
  ever need replacing, that one file changes.
- The policy (enrol after a proof, one keystore entry per identity, cancel vs failure,
  turning it off) is tested without a device: `npm test -w @coactos/mobile`.

**What the gate actually is**, so nobody over-reads it: the item is stored
`whenPasscodeSetThisDeviceOnly` — device-only, never iCloud, needs a device passcode — and
the biometric check gates the *read* in our code. That is the strongest thing these plugins
expose; it is not OS-enforced per-item protection, and the passphrase remains the real
protection of the identity.

### Verifying on a device

```bash
npm install                 # the two plugins
npm run setup               # publishes the shell's deps, patches, and pins JDK 21
npm run build:web           # the UI that has the lock screen
npm run android:build       # cap sync + gradle assembleDebug
# or, on an iPad/Mac with Xcode:
npm run ios:build
```

Then, in the app: create the identity with a passphrase → accept **"Turn on … unlock"** →
kill and relaunch → the lock screen offers **"Unlock with ⟨Face ID / fingerprint⟩"**; type
the passphrase instead and it works too; use **"Turn off … unlock"** on the identity screen
and the next launch asks for the passphrase only.

Both platforms were built from this tree while adding it (Android `assembleDebug` →
`app-debug.apk` with the plugin classes in `classes11/12.dex`; iOS `xcodebuild` → the plugin
objects and `KeychainSwift` linked into `App.app/App.debug.dylib`). A device without biometry
enrolled simply never offers the option.

**Three things found the hard way, worth not rediscovering:**

1. **A JDK 25 breaks the Android build** — with no `JAVA_HOME` set, Gradle takes the first
   `java` on PATH, and a JDK 25 fails while *evaluating* `settings.gradle` with
   `BUG! … Unsupported class file major version 69` (69 is Java's class-file version — the
   message says nothing about Java). It has to be **JDK 21**: Capacitor compiles for
   Java 21, so 17 fails too (`invalid source release: 21`). `npm run setup` finds JDK 21 and
   pins it (`org.gradle.java.home`, and `gradle/gradle-daemon-jvm.properties`, which Android
   Studio reads), and `npm run android:build` runs
   Gradle through `scripts/gradle.mjs`, which sets it. Override with `COACTOS_JAVA_HOME`.
2. **`capacitor-native-biometric` cannot be used here** (it was the first candidate): it is
   CocoaPods-only, so Capacitor's SPM path silently skipped it on iOS — and giving it a
   `Package.swift` fails, because Swift Package Manager refuses a target with mixed
   Swift **and** Objective-C sources, which its iOS side is. Hence the two Aparajita plugins.
3. **These plugins must be *imported*, not read off `Capacitor.Plugins`.** Both put their
   public API in a JS layer that the import registers and that turns our calls into the single
   options object Capacitor's native bridge takes; the bridge's own injected stubs would call
   methods the native side does not have (the keystore's are `internalSetItem`, not `set`), and
   the prompt plugin registers as **`BiometricAuthNative`**, not `BiometricAuth`. Getting this
   wrong is invisible: the port returns null, the UI reports "no biometrics on this device", and
   you simply get the passphrase with no prompt and no error. `mobile/test/biometric.test.ts`
   now asserts the port is live whenever the platform is native.

## Camera and other WebView permissions

The UI is a web app in a WebView, so whatever it asks the OS for goes through Capacitor — and
Capacitor only ever *asks* for a permission the app has **declared**. An undeclared one is
denied instantly, with no dialog, which reads as "this app has no camera and no way to give it
one" — exactly how the QR scanner failed once:

- `android/app/src/main/AndroidManifest.xml` declares **`CAMERA`**, and
  `ios/App/App/Info.plist` declares **`NSCameraUsageDescription`** — both for the scanner.
  With the declaration in place the WebView's own `getUserMedia` prompts properly on both
  platforms: on Android Capacitor's `BridgeWebChromeClient.onPermissionRequest` turns the
  page's video-capture request into the runtime `CAMERA` dialog (and `Bridge` sets
  `mediaPlaybackRequiresUserGesture=false`), and on iOS `CAPBridgeViewController` builds the
  WKWebView with `allowsInlineMediaPlayback = true` and
  `mediaTypesRequiringUserActionForPlayback = []`.

### The scanner: WebView camera on Android, native AVFoundation on iOS

`mobile/src/qr-scanner.tsx` picks the camera by platform.

- **Android and every browser** use the WebView's own live preview (`getUserMedia`) that jsQR
  reads as it updates. That works and is left alone.
- **iOS** uses the `QrScan` plugin in `patches/ios-qr-scanner/QrScanPlugin.swift`: a full-screen
  `AVCaptureSession` preview with `AVCaptureMetadataOutput` reading QR codes, reporting each
  read to JS (`scan`) and carrying JS's one line of text (`setMessage`, `stop`).
  `mobile/src/native-qr.ts` is the port; JS still deduplicates, as it does for the WebView
  feed.

**Why iOS cannot use the WebView camera for this** — and why stream handling cannot fix it:

- WebKit bug [275527](https://bugs.webkit.org/show_bug.cgi?id=275527) reproduces **only in
  WKWebView**, not Safari ("We only reproduced in iOS WKWebview"): the capture fails, the
  video track goes **muted** and the preview freezes on its last frame.
- WebKit bug [252465](https://bugs.webkit.org/show_bug.cgi?id=252465) is the same failure on
  iOS 18.0.x (`A MediaStreamTrack ended due to a capture failure`), and it is **sticky**:
  reopening streams, reloading the page, reinstalling the app and even restarting the phone
  did not clear it for its reporters — a fresh launch, a device restart or an iOS update did.
  WebKit 284232 (Dec 2024, in the GPU process) fixed the bundle-id lookup behind part of it,
  which is why it comes and goes by iOS version. `gruhn/vue-qrcode-reader#298`, a QR library
  that hit the same wall, closed with "no known fix available".
- That is what the multi-code exchange hit on the iPhone: the first fresh stream delivered a
  frame, then the capture died and stayed dead, leaving every attempt at "Captured 1 of 3".
  A watchdog or a reopened stream cannot recover a failure that is not per-stream.

Do not point iOS back at `getUserMedia`, and do not switch the scanner to
`@capacitor/camera` photos: `getPhoto` opens the system camera full screen and returns one
still per shot, so a single photo of a dense, chunked QR code is all there is to decode and
nothing can be retried. The native scanner reads continuously while the other phone's codes
cycle past.

**Registering the plugin.** `cap sync ios` builds `packageClassList` in
`ios/App/App/capacitor.config.json` from the plugin sources it finds in `node_modules`, and
`ios/` itself is generated (`cap add ios`) and gitignored — so the plugin's source lives in
`patches/ios-qr-scanner/QrScanPlugin.swift` and `scripts/patch-ios-scanner.mjs` installs it
after every `cap add ios` / `cap sync ios` (`npm run ios:init` and `npm run ios:sync` run
it): it copies the file into `ios/App/App/`, adds it to the App target in
`ios/App/App.xcodeproj/project.pbxproj`, and points `SceneDelegate.swift` at
`BridgeViewController` — a `CAPBridgeViewController` subclass whose `capacitorDidLoad()`
calls `bridge?.registerPluginInstance(QrScanPlugin())`. Lose that step and the JS port has
nothing behind it (the scanner reports that the camera could not be opened); `npm run
ios:build` re-installs it and rebuilds.

`Info.plist` also still carries **`NSPhotoLibraryUsageDescription`** /
**`NSPhotoLibraryAddUsageDescription`**, and `@capacitor/camera` stays pinned in both
`device-shell/package.json` and `mobile/package.json` for photo sharing; the scanner does not
call it.

Add any later capability that needs the OS (microphone, photos, location) in **both** places, or
the feature will look missing rather than asked-for. `mobile/src/qr-scanner.tsx` is the pattern
to copy: name the failure, and leave a way through that does not need the permission (the paste
field under the scanner on the add screen).

## Push notifications (APNs + FCM)

The device app receives native push; the instance server sends content-free
wake-ups (see `mobile/src/push.ts` — the only file that names the plugin — and
`server/src/push`). The plugins are pinned in **both** `device-shell/package.json`
(native) and `mobile/package.json` (the WebView's JS half): `@capacitor/push-notifications`
(^8.1.3, matching Capacitor 8). `npx cap sync` wires its native code; `npm run sync` does.

- **Android** — nothing else to hand-edit: `google-services.json` lives in
  `android/app/` (gitignored), the `com.google.gms.google-services` plugin applies in
  `app/build.gradle` when that file is present, and `AndroidManifest.xml` declares
  `POST_NOTIFICATIONS` (Android 13+). Build with `npm run android:build`.
- **iOS** — additionally needs the **capability**, which only Xcode can write: open
  `ios/App/App.xcodeproj`, select the App target → **Signing & Capabilities** →
  **+ Capability** → add **Push Notifications** *and* **Background Modes → Remote
  notifications** (this creates the `aps-environment` entitlement). Then
  `npm run ios:build`.
- iOS push needs a **physical device**, not the simulator. The token's environment
  (sandbox = Xcode dev build, production = TestFlight/App Store) is set by how the app
  is signed, and the instance picks the matching APNs key via `COACTOS_APNS_ENVIRONMENT`.

On sign-in the app asks for permission and registers the device token with the instance
(`registerPushToken`); a browser/plain-web app never touches any of this.

## Two hard gotchas (handled here; see `www/nodejs/index.js`)


1. **Set `P2PTS_HOME` before importing the stack** — `@p2p-trust-stack/app-api` has a
   module-level side effect (`AgentRegistry` → `ensureP2ptsHome()` mkdir); Android's
   `/data/.p2pts` isn't writable. We set it to `app.datadir()/p2pts` *before* the
   dynamic import.
2. **The plugin's default runtime is Node 18.20.4** — no `node:sqlite` (needs ≥ 22.5).
   `scripts/setup.mjs` pins a Node 24 build (and must evict a cached 18 runtime).

## Build (a machine with the Android SDK)

```bash
# Toolchain (set once). The Android build needs JDK 21, not 17 and not 25:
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

## Brand assets (icon + splash)

The logo lives in `../mobile/assets/` — three tracked PNGs, everything else is generated:

| file | size | what |
| --- | --- | --- |
| `icon.png` | 1024², **opaque** | the app icon (gradient border + mark); `mobile/app.json`'s `expo.icon` |
| `icon-mark.png` | 1024², transparent | the mark alone — Android adaptive foreground, splash screens |
| `icon-512.png` | 512², opaque | the store-listing icon (Play Console wants 512×512) |

`scripts/patch-icons.mjs` cuts every platform size out of those three (pure Node + zlib, so it
also runs on the Linux CI runner — no `sips`, no `sharp`). It writes into the generated trees,
so `npm run android:init` / `npm run ios:init` and every `sync` / `ios:sync` re-apply it:

- `mipmap-{mdpi..xxxhdpi}/ic_launcher.png` (48–192) and `…_round.png` — legacy launcher icon
  (API 24–25); `…_foreground.png` (108–432) — the 108dp **adaptive** layer, mark inside the
  66dp safe zone, white plate from `values/ic_launcher_background.xml`.
- `drawable{,-port-*,-land-*}/splash.png` — white launch background with the mark.
- `AppIcon.appiconset/AppIcon-512@2x.png` — the single-size 1024 AppIcon (no alpha; the App
  Store rejects an alpha icon) and `Splash.imageset/splash-2732x2732*.png`.

Changed the logo? Drop the new files in and run `npm run icons` — that also refreshes the
tracked derivatives (`mobile/assets/favicon.png`, the Expo `android-icon-*`/`splash-icon.png`
names, `../landing/` icons and the `../store/` Play graphics), then commit them.

## iOS

```bash
npm run ios:init     # setup --ios (fetches the Node 24 iOS framework) + npx cap add ios
npm run ios:sync     # setup --ios + cap sync ios
npm run ios:build    # xcodebuild
```

`setup --ios` downloads `NodeMobile.xcframework` + Node headers into the plugin's `ios/libnode/`
and patches `Package.swift` `.gnucxx17` → `.gnucxx20` (the iOS twin of the Android CMake patch);
both are needed for any Node ≥ 22 runtime. `cap sync ios` needs a working CocoaPods.

## UI

`www/` is **generated** — `npm run build:web` exports the `mobile/` Expo web app into `www/`
(`webDir`); **run it before building the native app.** The app uses `mobile/src/device-bridge.ts` to
drive the embedded agent, and falls back to the instance REST client in a plain browser.

The screens reach the agent through `mobile/src/shell-host.ts`, which `device.web.ts` hands them
**as if** it were the phone's VTA layer — so a method it does not implement throws on the device,
not at build time (`d.vta.exportSeedPhrase is not a function` left the app on its error screen
once). `npm test -w @coactos/mobile` now checks that statically: every `.vta.<method>` a screen
calls must exist on `ShellAgentHost`, and every op the host sends must be registered in
`www/nodejs/` (the `von('…')`/`on('…')` handlers).

## Still to port from `agent-app-mobile` (license-compatible)

- Confirm the exact **`Nodejs.channel`/`addListener` API** and any further **Gradle runtime
  variable names** against a live build (the runtime + NDK + C++20 pinning is already ported).

## Communication (do not conflate)

- **Trust / network = the stack** (TSP over libp2p): `createAgentStack`'s domains
  (`relationships`, `credentials`, `communities`, `messaging`, `delegations`, `contexts`).
- **UI ↔ agent = the local Capacitor bridge** (`channel.on`/`send`): in-app plumbing only,
  no trust traffic.
