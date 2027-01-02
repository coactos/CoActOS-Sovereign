# The org's trust hub, alongside CoActOS (Option A)

> **Planned, not working yet.** The CoActOS server reads the two trust hub settings but does not
> use them so far. You do not need any of this to run CoActOS.

The **hub** is the org's VTN: a `utility-server` — a first-class VTA on libp2p/TSP
that owns trust (L1–L4) and composes app views (L5). CoActOS's app service runs
**alongside** it and owns only app-only data. See
[`../../docs/utility-server-integration.md`](../../docs/utility-server-integration.md).

```
        ┌───────────── host ─────────────────────────────────────────────┐
        │  utility-server (hub)            CoActOS instance              │
        │    :8787 REST API   ◄──────────  app :3000 ──► Caddy :443      │
        │    :8788 DID resolver            (app-only data, SQLite)      │
        │    :4003 libp2p/TSP                                             │
        │    YugabyteDB (trust)            SQLite (app data)             │
        └────────────────────────────────────────────────────────────────┘
                        ▲ TSP/libp2p                ▲ TSP/libp2p
                    devices (device-shell)     members' devices
```

## 1. Run the hub (its own repo)

The hub is AGPL-3.0-only and lives in its own repo — it is **not** vendored here:

```sh
git clone https://github.com/TrustStackers/utility-server
cd utility-server
npm install
npm run init:bootstrap -- --host relay.example.com --peer-id <12D3Koo…>   # writes ./.env
docker compose up -d          # YugabyteDB (≈15s to healthy)
npm start                     # :8787 API, :8788 resolver, :4003 libp2p — auto-migrates
```

Sanity check: `curl -s localhost:8787/help` lists the API routes.

**No relay yet?** The hub still starts in LAN-only mode, and the setup wizard still
works — agents just have to be on the same network.

## 2. Run CoActOS alongside it

```sh
cd CoActOS-Sovereign/deploy
cp .env.example .env
#   COACTOS_DOMAIN=org.example.com
#   COACTOS_TRUST_HUB_URL=http://host.docker.internal:8787
#   COACTOS_TRUST_HUB_VTN=org.example.com
docker compose up -d
```

`extra_hosts` in `docker-compose.yml` already maps `host.docker.internal`, so the
container reaches the hub on the host. If the hub runs in its own container network
instead, use its service name — the URL is the only coupling.

## 3. Ports and TLS

| Surface | Port | Reach | Notes |
|---|---|---|---|
| CoActOS app (behind Caddy) | 443 | public | the org's UI |
| Hub REST API | 8787 | LAN / private | admin + app-service calls |
| Hub DID resolver | 8788 | **public** | the one hub surface meant to be internet-facing; proxy it via Caddy if needed |
| Hub libp2p/TSP | 4003 | public (NAT/relay) | agents dial the relay, not this port directly |

## Data and licensing

- **Trust** lives in the hub's **YugabyteDB** (serializable txns — name registry, VTC
  governance, VRC issuance). **App-only** data lives in CoActOS's SQLite DB; the two
  reference each other by UUID.
- The hub is **AGPL-3.0-only**. Operating it is free; if you **modify** it and let
  users interact over a network, §13 requires offering the Corresponding Source
  (a link to the tagged commit you deploy suffices). A commercial license is
  available — see the hub's `COMMERCIAL-LICENSE.md`.
- CoActOS itself is `AGPL-3.0-only OR LicenseRef-CoActOS-Commercial`.

## What's next

Wiring the trust → stack-domain flows (in-person VRC over TSP; credential sync via
`exchange`/CRE) is tracked in
[`../../docs/s3-trust-flow-mapping.md`](../../docs/s3-trust-flow-mapping.md) §5/§7 —
it needs no `createVtc`, so it can land before §21.
