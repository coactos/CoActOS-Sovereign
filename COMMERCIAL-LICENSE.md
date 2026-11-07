# Licensing — CoActOS-Sovereign

CoActOS-Sovereign is **dual-licensed**:

- **AGPL-3.0-only** — free to use, modify and self-host for community and
  non-commercial use. Operating a CoActOS instance for others over a network
  triggers AGPL-3.0 §13: you must offer users the Corresponding Source of your
  modified version. See [`LICENSE`](./LICENSE).
- **Commercial license** — for commercial use, or where AGPL-3.0 obligations
  (copyleft, source disclosure, §13 network interaction) are not acceptable.
  Contact the maintainers for terms.

## Third-party components

CoActOS-Sovereign is built on the **P2P Trust Stack**:

| Component | License |
|---|---|
| `@p2p-trust-stack/core` | GPL-3.0-only OR LicenseRef-TrustStackers-Commercial |
| `@p2p-trust-stack/app-api` | GPL-3.0-only OR LicenseRef-TrustStackers-Commercial |
| `utility-server` (hosting hub) | AGPL-3.0-only OR LicenseRef-TrustStackers-Commercial |

GPLv3 and AGPLv3 are compatible and combine into **AGPLv3**, so a CoActOS
instance that links the stack is conveyed under **AGPL-3.0-only** (or the
commercial track). Each component keeps its own `LICENSE`/`NOTICE`; see the
installed packages under `node_modules/@p2p-trust-stack/`.
