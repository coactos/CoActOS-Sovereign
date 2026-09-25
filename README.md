# CoActOS-Sovereign

Self-hostable decision-making, governance, teams & projects, and agreements,
built on the P2P Trust Stack. People bring their own app-neutral VTA; CoActOS
is one app context on it. See [docs/coactos-sovereign-plan.md](docs/coactos-sovereign-plan.md).

## Layout

| Path | What |
|---|---|
| `src/` | P2P Trust Stack, vendored **unmodified** ([UPSTREAM.md](UPSTREAM.md)) |
| `agent-app/src/identity-resolver.ts` | Upstream file that `src/` type-imports (vendored) |
| `test/` | Vendored trust-stack tests |
| `vta-core/` | App-neutral VTA layer for devices: portable trust-stack subset, device trust DB, context keys, runtime shims |
| `server/` | Hosted instance server (Fastify; Postgres app DB; SQLite instance trust DB) |
| `deploy/` | Docker Compose stack for operators ([deploy/README.md](deploy/README.md)) |
| `client-core/` | CoActOS app context on the device: instance protocol, `coactos://` links, API client, sign-in |
| `mobile/` | Expo app for iOS, Android **and web** (Expo Router). Phone: identity (create/restore VTA, recovery phrase), join/set up organizations, approve linked browsers. Web: sign in by scanning with the phone; the instance serves it at its own domain |
| `docs/` | Plan and [divergences from lp2ptoip](docs/lp2ptoip-divergences.md) |
| `scripts/sync-trust-stack.sh` | Re-vendor `src/` from upstream and re-verify |

## Commands

```bash
npm install
npm run test:pg-up -w @coactos/server      # disposable Postgres for server tests
npm test                                   # trust stack + vta-core + portability gate + client-core + server
npm run typecheck:trust-stack
cd mobile && npx expo start --ios          # run the app (EXPO_PUBLIC_AUTORUN_PROBE=1 also runs the device probe → PROBE_RESULT in the log)
```

Requires Node ≥ 22.6 (`--experimental-strip-types`).
