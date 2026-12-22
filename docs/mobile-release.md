# Releasing the CoActOS device app (Phase 4)

The device app is a **Capacitor shell** (`device-shell/`): the CoActOS UI (a web
export of `mobile/`) in a WebView, an embedded Node agent (`www/nodejs/`), and the
native wrapper. One repo-wide version (`client-core/src/version.ts`) drives the
native identifiers and the in-app version shown on the Profile screen.

## The one source of truth

- `client-core/src/version.ts` → `VERSION` (SemVer), surfaced in the UI, the
  instance's `/healthz` and `/.well-known/coactos`, and the Docker image tag.
- `npm run sync:device-version` writes `VERSION` into:
  - Android `device-shell/android/app/build.gradle` (`versionName`, and
    `versionCode = major*10000 + minor*100 + patch`), and
  - iOS `device-shell/ios/App/App.xcodeproj/project.pbxproj`
    (`MARKETING_VERSION`, `CURRENT_PROJECT_VERSION`).
- `android/` and `ios/` are generated and gitignored, so this is a **build-time**
  step, wired into `device-shell`'s `sync` / `ios:sync` (which run it after
  `cap sync`; run `cap add` first on a fresh checkout).

Bump process: edit `client-core/src/version.ts` **and** the root `package.json`
(`npm run check:version` guards they match), commit, tag `v<version>`, release.

## Freeze the bundle id (never change)

`org.coactos.sovereign` is the app id in `capacitor.config.json` (`appId`), Android
(`applicationId`) and iOS (`PRODUCT_BUNDLE_IDENTIFIER`). Changing it makes a store
treat a release as a **new app**, which orphanes everyone's on-device identity (the
VTA + keys live in native storage keyed to this id). Keep it unchanged forever.

## Upgrade invariant

Identity survives an app update **iff**: same bundle id, installed as an *update*
(never uninstall → reinstall), and the same signing key. The 24-word recovery
phrase is the backstop: it deterministically regenerates the VTA, so a member can
restore on any device and re-link.

## No bootstrap relay

The device app has **no** relay or bootstrap config. A `coactos://` link from a QR code
carries the instance URL and the app talks to it over HTTPS; in-person connections are QR
payloads verified locally; pushes go instance → APNs/FCM. The embedded agent's stack runs
in its LAN-only mode, so nothing in the release path needs a reachable relay.

---

## One-time store setup

### Google Play

1. **Play Console** (play.google.com/console) — accept the ToS and pay the one-time
   US$25 registration if you haven't.
2. **Create the app** — *All apps → Create app*: language "English (US)", name
   "CoActOS", app type "App", free.
3. **Store listing + Data safety + App content** — required before any release.
4. **Play App Signing** — keep the recommended setting ("Let Google manage the app
   signing key"). You create an **upload** key that only CI uses; Google holds the
   real signing key, so a lost upload key can be reset (unlike the signing key).
5. **Generate the upload keystore** (once; keep it only in CI secrets):

   ```bash
   keytool -genkeypair -v -keystore coactos-upload.keystore -alias upload \
     -keyalg RSA -keysize 2048 -validity 10000
   # Play asks for this when you first upload:
   keytool -list -v -keystore coactos-upload.keystore -alias upload
   ```

6. **Internal testing track** — for ad-hoc builds, create it and add testers.

### Apple / TestFlight

1. **Apple Developer Program** (developer.apple.com) — US$99/year, required for any
   device distribution.
2. **Register the bundle id** — *Certificates, Identifiers & Profiles → Identifiers
   → "+" → App IDs* → `org.coactos.sovereign` (Explicit App ID).
3. **App Store Connect** (appstoreconnect.apple.com) → *My Apps → "+"* → New App,
   bundle id `org.coactos.sovereign`.
4. **TestFlight** — enable it on the app; use it for builds before the App Store.
5. **Signing** — either manual (an iOS Distribution certificate + App Store
   provisioning profile, exported as `.p12`/`.mobileprovision` into CI secrets) or
   automatic (Xcode "Automatically manage signing" with a team, or `fastlane match`
   for CI later).

---

## Local release (no CI)

### Android

```bash
cd device-shell
npm ci
npm run build:web               # export mobile/ → www/
npm run android:init            # cap add android (one-time)
npm run sync                    # patches + cap sync + writes VERSION into build.gradle
node scripts/gradle.mjs bundleRelease
# sign the .aab with the upload keystore, then:
# Play Console → Internal testing → Create release → upload app-release.aab
```

### iOS

```bash
cd device-shell
npm ci
npm run build:web
npm run ios:init                # setup --ios + cap add ios (one-time)
npm run ios:sync                # patches + cap sync + writes VERSION into pbxproj
npm run ios:build               # Simulator build (Debug)
```

For TestFlight, open `ios/App/App.xcworkspace` in Xcode: set the team +
`org.coactos.sovereign`, *Product → Archive*, then *Distribute App → App Store
Connect (TestFlight)* — or drive it with fastlane (`fastlane ios beta` using
`upload_to_testflight`).

---

## CI release (automated)

`.github/workflows/release-device.yml` builds the Android release AAB on version
tags and `workflow_dispatch`, applying `VERSION` automatically. To finish it:

- Add a `release` **signingConfig** in `android/app/build.gradle` (or sign the AAB
  in a CI step) using an upload keystore stored as the `ANDROID_KEYSTORE_B64` secret.
- To upload to Play automatically, create a Play Console **service account**
  (*Settings → API access → create*), grant it to the app, and store its JSON as
  `PLAY_SERVICE_ACCOUNT_JSON`.

iOS CI needs a macOS runner + Apple signing and is added once the Apple credentials
exist (see the workflow's iOS comment).