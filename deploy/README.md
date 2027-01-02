# Running a CoActOS instance

One organization per instance. People's identities and keys stay on their
phones; the instance hosts the organization's shared work (governance,
decisions, agreements, meetings, encrypted chat) and relays between people.

To set up a new server, follow [the README](../README.md#install-it) step by step. This file
is the reference for running one.

## What runs

| Service | Purpose |
|---|---|
| `init` | Runs once per start: creates any missing generated secrets, then exits |
| `app` | The instance server (setup, API, web app, encrypted chat relay) — its data is SQLite in `appdata` |
| `caddy` | HTTPS on 80/443; the only service with open ports |

## HTTPS

HTTPS is required: browsers allow the encryption that CoActOS uses only on a secure page, and
phones check the server's certificate. With the included web server there are two ways, chosen in `.env`:

| `COACTOS_CADDYFILE` | Certificate | Use it when |
|---|---|---|
| `./Caddyfile.auto` (set in `.env.example`) | Caddy gets and renews one by itself | The name points straight at this server |
| not set | A Cloudflare Origin Certificate you put in `certs/` | The name is behind Cloudflare's proxy |

[certs/README.md](certs/README.md) explains the second way. Losing a certificate does no harm:
the organization's identity and keys are in `appdata` and `secrets`.

## Using your own web server

If a web server or a tunnel on this computer already handles HTTPS, let it pass the name on to
CoActOS and leave the included one out:

1. If the included web server has been running, remove it with `docker compose rm -sf caddy`.
   Then delete the line `COMPOSE_PROFILES=standalone` from `.env`, and run
   `docker compose up -d --build`. CoActOS now listens on
   `http://127.0.0.1:3000`, which only this computer can reach. To use another port, set
   `APP_PORT`.
2. Point your web server at that address. It has to have a certificate that phones and browsers
   trust, and pass on the original name.

For Caddy, this is all it needs:

```
coactos.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

For nginx:

```nginx
server {
    listen 443 ssl;
    server_name coactos.example.com;
    ssl_certificate     /path/to/certificate.pem;
    ssl_certificate_key /path/to/key.pem;
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

With a tunnel, such as Cloudflare Tunnel, set `http://127.0.0.1:3000` as the service it leads to.

If your web server runs in a Docker container itself, `127.0.0.1` means that container. On
Docker Desktop, use `host.docker.internal:3000` instead.

## Data and backups

| Volume | Holds | Back up? |
|---|---|---|
| `appdata` | The app SQLite DB (including chat history as ciphertext) and the instance trust DB (the organization's identity, members' public keys, credentials) | Yes |
| `secrets` | Generated keys: the session secret, the community-key secret and the one-time setup code | Yes: without it the organization's keys cannot be decrypted |
| `caddydata`, `caddyconfig` | The certificate Caddy got by itself | No: it gets a new one |

Back up while the instance runs:

```bash
./backup.sh                     # → ./backups/<UTC timestamp>/
```

It writes `app.sqlite`, `trust.db` (both consistent snapshots taken with
SQLite's `VACUUM INTO` while the server runs), `secrets.tar` and checksums,
readable only by you. **The backup
contains the secrets**: whoever holds it can act as the organization. Encrypt
it and keep it off the server. The next part does that by itself, every night.

Restore onto a fresh or broken instance (it checks the checksums and asks
before overwriting anything):

```bash
./restore.sh ./backups/<stamp>
```

### Offsite (encrypted) backups

Every night, each instance on this computer is backed up, encrypted with `age`, and sent somewhere else: Cloudflare
R2, Amazon S3, Google Cloud Storage, Backblaze B2, anything else that works like S3, Google Drive, OneDrive, Dropbox,
or a folder such as an external disk. The key that opens the backups is not kept on this computer, so whoever stores
them, or gets into this computer, can't read them. Admins see the last one in the app, and are warned when they stop.

**[BACKUPS.md](BACKUPS.md) is the guide**: how to choose a place, what each needs, and how to get a backup back.

```bash
./offsite-setup.sh              # on Linux, put sudo in front of this and the commands below
```

It asks for everything, makes the first backup, and runs every night from then on (systemd on Linux, launchd on a
Mac, Task Scheduler on Windows). It uses `age` and `rclone` where they are installed, and a small Docker image where they are not.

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
git pull
docker compose up -d --build
```

Database changes run automatically when the app starts. The server is built from the source
code, so its version is that of the code you have. If your `.env` was made before January 2027,
remove its `COACTOS_VERSION` line, which labels every build with an old number. If you start with
`--profile standalone`, you can add `COMPOSE_PROFILES=standalone` there instead.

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

For local testing, set `COACTOS_DOMAIN=localhost` and keep `COACTOS_CADDYFILE=./Caddyfile.auto`.
Caddy then makes a certificate of its own, which browsers
warn about. To finish setup without the phone app (throwaway identity, for testing only):

```bash
NODE_TLS_REJECT_UNAUTHORIZED=0 npm run dev-enroll -w @coactos/server -- '<coactos://setup?... link>' "Your Name"
```
