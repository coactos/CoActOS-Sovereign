# CoActOS instance: fresh-machine quickstart

Stand up one CoActOS instance on a server that has never run Docker. This covers
the **instance only**. Claiming it needs the phone app — build that with
[mobile/BUILD.md](../mobile/BUILD.md).

The full operator reference — what runs, backups, restores, upgrades, the AI
assistant and security — is [README.md](README.md).

## Before you start

Two one-time things, both required:

1. **A DNS name for the instance, resolving to this server.** Caddy obtains a
   Let's Encrypt certificate on its first start using an HTTP-01 challenge, so
   the name must already resolve to the server *before* you start the stack.
   Create the A record (for example `coactos.truststackers.com` → the server's
   public IP) and wait for it to propagate.
2. **Ports 80 and 443 open** (TCP, and UDP 443 for HTTP/3). Nothing else is
   published to the host.

HTTPS is not optional: the web app uses `crypto.subtle`, which browsers only
expose in a secure context, and the phone app verifies the instance's
certificate. A bare `http://<ip>` cannot work.

## 1. Install Docker and git

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER" && newgrp docker
```

Check both are ready:

```bash
docker compose version
git --version
```

## 2. Get the code

The instance image is not published to a registry yet, so the server builds it
from the repository:

```bash
git clone https://github.com/ebjune/CoActOS-Sovereign.git
cd CoActOS-Sovereign/deploy
```

## 3. Configure

```bash
cp .env.example .env
```

Set the one required value in `.env`:

```bash
COACTOS_DOMAIN=coactos.truststackers.com
```

Everything else (the database password, the session secret and the
community-key secret) is generated on first start into the `secrets` volume.
Operators never handle them.

## 4. Start

```bash
docker compose up -d --build
docker compose ps
```

The first build is the slow one: it installs the app's dependencies and exports
the Expo web bundle into the image. Give it a few minutes and at least ~2 GB of
RAM. `app` should become `healthy`. Later starts are just `docker compose up -d`
(see Upgrades in [README.md](README.md)).

## 5. Verify (this does not consume the setup code)

```bash
curl -sSI https://coactos.truststackers.com/healthz   # expect: HTTP/... 200
docker compose logs app | grep "Setup code"
```

Then open `https://coactos.truststackers.com/setup` in a browser. If the page
loads with no certificate warning, the instance is up and unclaimed.

## 6. Claim the instance

The instance stays open until someone with the setup code claims it. You need
the CoActOS app on a phone — build it with
[mobile/BUILD.md](../mobile/BUILD.md) — and a laptop browser is part of this
flow too.

1. **Phone:** open CoActOS, create your identity, and write down the 24-word
   recovery phrase.
2. **Laptop:** on `/setup`, enter the setup code and the organization's name
   (for example "Trust Stackers"). A QR code appears.
3. **Phone:** *Scan a code* → scan that QR → *Set up and become admin*.

That phone's VTA is now the organization's founding admin. The setup code works
once; after this it is deleted and never regenerated.

> **Do not run `npm run dev-enroll` against a real instance.** The app-free test
> helper claims the instance with a throwaway identity and permanently deletes
> the one-time setup code. Use it only on a throwaway test deployment.

## 7. Sign in on the web (same identity as the phone)

Open `https://coactos.truststackers.com/` → it shows a sign-in QR → scan it with
the same phone app and approve the browser. The web session and the phone app
now act as the same VTA.

## Operating the instance

- **Back up** while it runs: `./backup.sh` → `./backups/<UTC timestamp>/`.
  Schedule it (for example `0 3 * * * cd /opt/coactos/deploy && ./backup.sh`),
  keep it encrypted and off the server. The backup contains the organization's
  secrets.
- **Restore:** `./restore.sh ./backups/<stamp>`.
- **Upgrade:** `./backup.sh && docker compose pull && docker compose up -d`.

See [README.md](README.md) for what runs, what to back up, the AI assistant and
the security notes.

## Troubleshooting

- **No certificate, or `https://` fails right after start:** the DNS record was
  not resolving when Caddy first ran. Fix DNS, then
  `docker compose restart caddy`.
- **`app` never becomes healthy:** `docker compose logs app`. A
  `COACTOS_DOMAIN is required` error means `.env` is missing or unset.
- **Setup page says the instance is already set up:** something (or someone)
  already claimed it. `docker compose down -v` wipes it — data and secrets
  included — only on purpose, then start again.
