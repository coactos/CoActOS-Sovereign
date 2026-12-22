# Store listing assets

What Play Console and App Store Connect ask for before a listing can go live. The two image
files here are **generated** by `device-shell`'s `npm run icons`
(`scripts/patch-icons.mjs --assets`) from `mobile/assets/icon{,-512,-mark}.png` — don't hand-edit
them; replace the source logo and re-run.

| file | size | where it goes |
| --- | --- | --- |
| `play-icon-512.png` | 512×512, opaque, ≤ 1 MB | Play Console → Main store listing → App icon |
| `play-feature-graphic-1024x500.png` | 1024×500, opaque | Play Console → Main store listing → Feature graphic |

## Still to supply (copy and screenshots — not generated)

### Google Play

- **Phone screenshots** — 2–8, PNG or JPEG, 16:9 or 9:16, each side 320–3840 px, no alpha.
  Good first set from the device app: lock screen, home, a decision, the QR scanner, profile.
- **7" and 10" tablet screenshots** — up to 8 each; only needed if the listing is offered to
  tablets (it is — there is no `supports-screens` restriction).
- **App name** (≤ 30 chars: `CoActOS`), **short description** (≤ 80), **full description** (≤ 4000).
- **Privacy policy URL** — Play requires a reachable one. The landing site has no privacy page
  yet; adding `landing/privacy.html` and publishing it as
  `https://sovereign.coactos.com/privacy` is the cheapest route.
- **Data safety** form and **Content rating** questionnaire — web forms in the Console.
- **App access** — Play wants a way in for a reviewer. CoActOS has no server-side account:
  the identity is created on-device and an instance is claimed by scanning a QR. Write the
  reviewer note around that (or point at a demo instance).

### App Store

- **iPhone 6.9" screenshots** — 1320×2868 or 2868×1320, required. 6.5" (1284×2778) and 5.5"
  (1242×2208) are optional but useful for older devices.
- **iPad 13" screenshots** — 2064×2752 or 2752×2064, required because the app targets iPad
  (`TARGETED_DEVICE_FAMILY = "1,2"`).
- **App Privacy** answers (App Store Connect → App Privacy) and an **App Review** note
  (same "no account, identity on device" explanation).
- **Support URL** and **Privacy Policy URL**.
- The 1024×1024 icon is **not** uploaded separately — it ships in the build
  (`ios/App/App/Assets.xcassets/AppIcon.appiconset/`, written by `patch-icons.mjs`).
