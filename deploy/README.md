# Running a CoActOS instance

One organization per instance. People's identities and keys stay on their
phones; the instance hosts the organization's shared work (governance,
decisions, agreements, meetings, encrypted chat) and relays between people.

Setting up a fresh server for the first time? Follow [QUICKSTART.md](QUICKSTART.md)
step by step (DNS first, install Docker, deploy, claim). The rest of this file is
the operator reference.

## Install

You need a server with Docker (Compose v2), a DNS name pointing at it, and
ports 80 and 443 open.

```bash
cp .env.example .env          # set COACTOS_DOMAIN=org.example.com
docker compose up -d
docker compose logs app | grep "Setup code"
```

Open `https://<your domain>/setup`, enter the setup code and the organization's
name, and scan the QR code with the CoActOS app. The person who scans it becomes
the organization's founding admin. The setup code works once; after setup it
is deleted and never regenerated. Guessing it is limited to 10 tries a minute
per address.

## What runs

| Service | Purpose |
|---|---|
| `init` | Runs once per start: creates any missing generated secrets, then exits |
| `app` | The instance server (setup, API, web app, encrypted chat relay) — its data is SQLite in `appdata` |
| `caddy` | HTTPS on 80/443 with automatic certificates; the only service with open ports |

## Data and backups

| Volume | Holds | Back up? |
|---|---|---|
| `appdata` | The app SQLite DB (including chat history as ciphertext) and the instance trust DB (the organization's identity, members' public keys, credentials) | Yes |
| `secrets` | Generated keys: the session secret, the community-key secret and the one-time setup code | Yes: without it the organization's keys cannot be decrypted |
| `caddydata`, `caddyconfig` | TLS certificates | Optional (re-issued automatically) |

Back up while the instance runs:

```bash
./backup.sh                     # → ./backups/<UTC timestamp>/
```

It writes `app.sqlite`, `trust.db` (both consistent snapshots taken with
SQLite's `VACUUM INTO` while the server runs), `secrets.tar` and checksums,
readable only by you. **The backup
contains the secrets**: whoever holds it can act as the organization. Encrypt
it and keep it off the server, for example
`tar c backups/<stamp> | age -r <recipient> > coactos-<stamp>.tar.age`.
Run it daily from cron, for example `0 3 * * * cd /opt/coactos/deploy && ./backup.sh`.

Restore onto a fresh or broken instance (it checks the checksums and asks
before overwriting anything):

```bash
./restore.sh ./backups/<stamp>
```

People's own identities (VTAs), private keys and relationship credentials live
on their phones, never on the instance: a backup cannot restore them, and
losing the instance does not lose them. Each person keeps their own recovery
phrase.

## Upgrades

```bash
./backup.sh
docker compose pull             # or set COACTOS_VERSION in .env to a newer version
docker compose up -d
```

Database migrations run automatically when the app starts. Pin
`COACTOS_VERSION` in production so upgrades happen only when you choose.

## The AI assistant (optional)

Everything works without AI. An organization admin can add AI providers in
the app (AI assistant): Anthropic (an API key), OpenAI, or any
OpenAI-compatible server. For a local model on this server, run Ollama on the
host and add a "Local / compatible server" provider with the address
`http://host.docker.internal:11434/v1` and a model you have pulled (for
example `qwen2.5:7b`). API keys are stored encrypted and never shown again.
Providers cannot point at link-local addresses (cloud metadata services).

What the assistant sees: a decision's text and discussion (with people's names
replaced), and what someone types into a drafting conversation. It never sees
chat or private tensions. With a local model nothing leaves your server.

## Security

- **Rate limits:** 600 API calls a minute per address, 120 changes a minute
  per member, tighter limits on sign-in, joining, setup and public lookups.
  Only Caddy (a private address) may set the client's address; nobody can spoof
  it from outside.
- **Audit log:** every change and every sign-in, joining or setup attempt is
  recorded (who, when, from which address, what kind of change, the outcome),
  never the content. Organization admins read it in the app (Audit log).
  Entries are kept for a year.
- **Headers:** a strict Content-Security-Policy on every page, HSTS, no
  framing, no sniffing, no referrers.
- **What the operator can see:** the organization's governance, decisions,
  agreements and meetings (they are the organization's shared record),
  who chats with whom and when, but not what they say (chat is end-to-end
  encrypted on people's devices).
- Keep the server patched, restrict SSH, and keep backups encrypted and off-site.

## Local test run

`COACTOS_DOMAIN=localhost` makes Caddy use its own local CA. To finish setup
without the phone app (throwaway identity, for testing only):

```bash
NODE_TLS_REJECT_UNAUTHORIZED=0 npm run dev-enroll -w @coactos/server -- '<coactos://setup?... link>' "Your Name"
```
