# Building the CoActOS UI

`mobile/` is the CoActOS **UI source** (Expo + React Native Web). It is **not** built as
a native app: the device app is the **Capacitor shell** in `device-shell/`, which loads
this app as a **web export** into its WebView alongside the embedded Node agent. The
same export is served to desktop browsers by the instance.

## Build the UI into the device shell

```bash
cd device-shell
npm run build:web        # exports mobile/ -> device-shell/www/
npm run android:build    # or: npm run ios:sync && npm run ios:build
```

See [device-shell/README.md](../device-shell/README.md) for the full native build
(Node 24 runtime, NDK, C++20 patch, iOS).

## Develop the UI

```bash
cd mobile
npm run start            # Expo dev server (web + native targets)
npm run web              # browser only
```

Inside the shell the UI runs the **device** flows (`inDeviceShell()` is true); in a plain
browser it is a **linked client** authorized by the phone.

## Why the shell, not an Expo native build

The P2P Trust Stack agent needs a real Node runtime (`node:sqlite`, libp2p/TSP), which
Expo cannot host. The Capacitor shell + embedded Node (`@capawesome/capacitor-nodejs`)
provides it, so the device app is the shell - not an Expo/EAS binary. See
[docs/plan.md](../docs/plan.md) §4.
