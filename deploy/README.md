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
| `caddy` | HTTPS on 80/443 using the Cloudflare Origin Certificate in deploy/certs; the only service with open ports |

## Cloudflare Origin Certificates

This instance serves HTTPS from a Cloudflare Origin Certificate you provide —
a pair of files mounted read-only into Caddy. It is **not** issued or renewed by
Let's Encrypt, so there is no rate limit, and it survives image rebuilds because
it is bind-mounted, not container state.

1. In Cloudflare: **SSL/TLS → Origin Certificates → Create Certificate** for
   `*.coactos.com` (a wildcard covers any one subdomain such as
   `truststackers.coactos.com`), then download the PEM and the key.
2. Save them as, e.g.:
   - `deploy/certs/truststackers.coactos.com.pem`
   - `deploy/certs/truststackers.coactos.com.key`
   The filename must be `<COACTOS_DOMAIN>.pem` / `.key` (the Caddyfile looks it up
   by the domain). The directory is gitignored — the key is a secret.
3. Set Cloudflare's **SSL/TLS mode to `Full (strict)`**, then
   `docker compose up -d`.

Losing the origin certificate is not catastrophic: regenerate it in Cloudflare.
The organization's identity and keys live in `appdata` and `secrets`, never in
the certificate.

## Data and backups

| Volume | Holds | Back up? |
|---|---|---|
| `appdata` | The app SQLite DB (including chat history as ciphertext) and the instance trust DB (the organization's identity, members' public keys, credentials) | Yes |
| `secrets` | Generated keys: the session secret, the community-key secret and the one-time setup code | Yes: without it the organization's keys cannot be decrypted |
| `caddydata`, `caddyconfig` | (unused) ACME state | Optional — can be removed now that TLS is a mounted Cloudflare cert |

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

### Offsite (encrypted) backups

Every night, each instance on this computer is backed up, encrypted with `age`, and sent to a private
**Cloudflare R2** bucket. The key that opens the backups is not kept on this computer: Cloudflare, or whoever
gets into this computer, can't read them.

Make the bucket and an API token ("Object Read & Write", for that bucket only) on the R2 page of the
Cloudflare dashboard. Then run this once. It asks for the rest, makes the first backup, reads it back, and
runs every night from then on (systemd on Linux, launchd on a Mac):

```bash
./offsite-setup.sh
```

It encrypts with `age` and sends with `rclone`. On Debian and Ubuntu it installs them; on a Mac, or where they
can't be installed, it runs them in a small Docker image instead, so an older computer will do too.

```bash
./offsite-backup.sh                                # all of them now
./offsite-restore.sh <project>                     # which backups there are
./offsite-restore.sh <project> latest --check      # can the newest be restored? Changes nothing
./offsite-restore.sh <project> latest              # restore it (asks first)
```

On the computer that hosts organizations there is also a project called `hosting`: the list of them, and the
`.env` files of the control service and of each organization. Restoring it only puts these files in a folder here.
To use them, stop `coactos-control`, put `control.db` where `CONTROL_DB` points (and remove its `-wal` and `-shm`
files), `control.env` at `control/.env`, and each `instances/<domain>.env` at `instances/<domain>/.env`.

The last two need the private key in `~/coactos-backup-key.txt`. Take it from your password manager, and delete
the file afterwards. The newest 30 backups are kept (`KEEP`). `<project>` is `COMPOSE_PROJECT_NAME` in the `.env`.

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

After upgrading to 1.0.5 or later from an earlier version, check the identities
the instance already holds. This only reads:

```bash
docker compose exec app node server/bin/start.mjs check-identities
```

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

For local testing set `COACTOS_DOMAIN=localhost` and generate a certificate for it
(e.g. `mkcert localhost`), placing it as `deploy/certs/localhost.pem` /
`deploy/certs/localhost.key`. To finish setup without the phone app (throwaway
identity, for testing only):

```bash
NODE_TLS_REJECT_UNAUTHORIZED=0 npm run dev-enroll -w @coactos/server -- '<coactos://setup?... link>' "Your Name"
```
