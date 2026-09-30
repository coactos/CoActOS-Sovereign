# Building the CoActOS app for devices

The app uses native modules (`expo-camera`, `expo-sqlite`, `expo-secure-store`),
so **Expo Go cannot run it**. An installable build means a real native build
(Expo calls this "prebuild" + Gradle/Xcode).

- [Android: build an APK](#android-build-an-apk)
- [iOS (not yet validated)](#ios-not-yet-validated)
- [Notes](#notes)

Push notifications are not wired up yet (they need `expo-notifications` and an
EAS project id), so device builds do not receive push. Everything else works.

## Android: build an APK

You do **not** need an Expo/EAS account, or a Google Play account, to sideload an
APK to test devices.

### Prerequisites

The native build needs a **vanilla JDK 17 or 21**, the Android SDK, and the NDK
version React Native pins.

> **Do not build with Android Studio's bundled JDK.** Its runtime is JDK 25
> (`/Applications/Android Studio.app/Contents/jbr/Contents/Home`,
> `JAVA_VERSION="25.0.3"`), which prints JEP-472 `System.load` warnings on
> stderr. Android Gradle Plugin's prefab step treats that stderr as fatal and
> fails with
> `IllegalStateException: WARNING: A restricted method in java.lang.System has been called`.
> Install and use a plain JDK instead:

```bash
brew install openjdk@21

export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"

"$JAVA_HOME/bin/java" -version          # a vanilla JDK (17 or 21, not 24+)
ls "$ANDROID_HOME/platforms"            # an android-36 platform (compileSdk 36)
ls "$ANDROID_HOME/build-tools" "$ANDROID_HOME/platform-tools/adb"
```

React Native 0.86.3 pins NDK **27.1.12297006**
(`node_modules/react-native/gradle/libs.versions.toml`). Install it if missing
(Gradle can also auto-fetch it, since the SDK licenses are accepted):

```bash
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "ndk;27.1.12297006"
```

### 1. Generate the native project

`mobile/android/` is generated (Continuous Native Generation) and git-ignored.
Never edit it by hand — change `mobile/app.json` or a config plugin instead.

```bash
cd mobile
npx expo prebuild --platform android
```

### 2. Build the release APK

```bash
cd android
./gradlew assembleRelease
```

Output: `mobile/android/app/build/outputs/apk/release/app-release.apk`.

If the build fails with `A restricted method in java.lang.System has been
called`, you are building with Android Studio's bundled JDK 25. Point `JAVA_HOME`
at a vanilla JDK (see Prerequisites), run `./gradlew --stop`, and rebuild.

### 3. Install on a test device

```bash
"$ANDROID_HOME/platform-tools/adb" install -r \
  mobile/android/app/build/outputs/apk/release/app-release.apk
```

Or copy the `.apk` to the phone and enable "Install unknown apps" for the file
manager.

### 4. Verify it runs (recommended)

Boot an emulator, install, and walk onboarding once. This exercises the SQLite
migrations, Android Keystore and device crypto without needing an instance:

```bash
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/emulator/emulator" -list-avds
"$ANDROID_HOME/emulator/emulator" -avd <name> &          # add -no-window to run headless

"$ANDROID_HOME/platform-tools/adb" wait-for-device
"$ANDROID_HOME/platform-tools/adb" install -r mobile/android/app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME/platform-tools/adb" shell monkey -p org.coactos.sovereign -c android.intent.category.LAUNCHER 1
```

Create an identity, confirm the recovery phrase, then open **Diagnostics** on the
home screen: it runs the on-device trust-stack probe and everything should pass
(13/13 as of this writing — did:scid:vh with pre-rotation, HPKE, VSC build/verify,
15 migrations / 23 tables, Keystore round trip).

### Smaller APKs (optional)

The default build packs all four ABIs and comes out around 130 MB. Almost every
modern phone only needs `arm64-v8a`, which roughly halves it. Pass the choice on
the command line — do not edit `android/gradle.properties`, which is generated:

```bash
cd android
./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
```

### Signing

Expo's generated `android/` signs the **release** build with the **debug
keystore** (`~/.android/debug.keystore`). That is fine for testing: Android only
requires that updates to an installed app be signed with the same key, so keep
that file. It is not suitable for the Play Store. For that, generate a release
keystore and wire it up with a config plugin (never by editing `android/` by
hand).

## iOS (not yet validated)

Stub — the steps for later. macOS with Xcode is required.

Already configured in `app.json`: bundle identifier `org.coactos.sovereign`,
scheme `coactos`, tablet support.

Prerequisites:

- **Xcode** and an iOS Simulator (present on this machine: Xcode 26.1.1).
- **CocoaPods.** On this machine `pod` currently crashes on the system Ruby 2.6
  (`uninitialized constant ActiveSupport::LoggerThreadSafeLevel::Logger`); fix
  it first, for example `brew install cocoapods`.
- **Apple Developer Program** membership ($99/year) to install on *physical*
  devices (Ad Hoc or TestFlight). The Simulator needs no membership; a free
  Apple ID can install on one device via Xcode for 7 days.

Sketch of the steps (to be completed and validated):

```bash
cd mobile
npx expo prebuild --platform ios   # generates ios/ (also git-ignored)
npx expo run:ios                   # Simulator or a connected device
```

For a distributable build, open the generated `ios/*.xcworkspace` in Xcode, set
the signing team, and Archive — or use EAS with an Apple account. Keep the native
project generated; do not edit `ios/` by hand.

TODO: fix CocoaPods, validate on the Simulator, decide local Xcode vs EAS,
document Ad Hoc vs TestFlight, and add `expo-notifications` + the EAS project id
when push is wanted.

## Notes

- **EAS vs local build:** EAS (`npx eas-cli@latest build`) builds in Expo's
  cloud and needs an Expo account; a local build needs the toolchain above but
  no account. Both produce the same app; see [eas.json](eas.json) for EAS
  profiles (`preview` produces an APK).
- **Play Console:** a Google Play developer account is only needed to publish to
  the Play Store, or to use its Internal testing track. Sideloading needs no
  account.
