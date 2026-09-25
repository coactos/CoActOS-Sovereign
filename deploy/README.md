# Deploying a CoActOS instance

One organization per instance. You need a server with Docker (Compose v2), a
DNS name pointing at it, and ports 80 and 443 open.

```bash
cp .env.example .env          # set COACTOS_DOMAIN=org.example.com
docker compose up -d
docker compose logs app | grep "Setup code"
```

Open `https://<your domain>/setup`, enter the setup code and the organization's
name, and scan the QR code with the CoActOS app. The person who scans it becomes
the organization's founding admin. The setup code works once; after setup it
is deleted and never regenerated.

## What runs

| Service | Purpose |
|---|---|
| `init` | Runs once per start: creates any missing generated secrets, then exits |
| `app` | The instance server (setup, API) |
| `postgres` | App database (internal network only) |
| `redis` | Realtime fan-out and delivery queues (internal network only) |
| `caddy` | HTTPS on 80/443 with automatic certificates |

## Data

| Volume | Holds | Back up? |
|---|---|---|
| `pgdata` | App database | Yes |
| `appdata` | Instance trust DB (org VTN, member public keys, credentials) | Yes |
| `secrets` | Generated passwords and the community-key secret | Yes: without it the org's keys cannot be decrypted |
| `redisdata` | Delivery queues | Recommended |
| `caddydata`, `caddyconfig` | TLS certificates | Optional (re-issued automatically) |

People's own identities (VTAs) and private keys live on their devices, never
on the instance.

## Local test run

`COACTOS_DOMAIN=localhost` makes Caddy use its own local CA. To finish setup
without the phone app (throwaway identity, for testing only):

```bash
NODE_TLS_REJECT_UNAUTHORIZED=0 npm run dev-enroll -w @coactos/server -- '<coactos://setup?... link>' "Your Name"
```
