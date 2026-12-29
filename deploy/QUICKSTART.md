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
   Create the A record (for example `coactos.example.com` → the server's
   public IP) and wait for it to resolve. Any hostname you control works; it
   does not have to match the organization's name.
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
git clone https://github.com/coactos/CoActOS-Sovereign.git
cd CoActOS-Sovereign/deploy
```

## 3. Configure

```bash
cp .env.example .env
```

Set the one required value in `.env`:

```bash
COACTOS_DOMAIN=coactos.example.com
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

**First, check DNS.** Caddy cannot obtain a certificate until your hostname
resolves publicly to this server — Let's Encrypt has to reach this machine at
that name to prove you control it. So a name that does not resolve yet gets no
certificate, and browsers report the site as not secure:

```bash
dig +short coactos.example.com            # should print this server's public IP
```

An A record's TTL does not delay it appearing; TTL only controls how long
resolvers cache it. But a name that was *queried before the record existed* can
be negatively cached, so also try a public resolver:

```bash
dig +short coactos.example.com @1.1.1.1
dig +short NS coactos.example.com         # then query that nameserver directly
```

If the authoritative nameserver returns the IP but your resolver does not, it is
just caching — nothing is wrong. Verify with `dig @<authoritative nameserver>`,
not `ping`: an A record's TTL controls caching, and a *negative* answer (NXDOMAIN)
can be cached for as long as the zone's SOA minimum (which is sometimes 24 hours),
so a resolver can keep saying "unknown host" after the record exists.

Common reasons a name never resolves, all of which mean "the record does not
exist in the authoritative zone" rather than "still propagating":

- **The record was added at the registrar**, but the domain's nameservers point
  somewhere else (a host or CDN). Add it where `dig +short NS <domain>` points.
- **The hostname is reversed.** Read DNS right-to-left: `a.b.com` lives in the
  zone for `b.com`. A name is only usable if you control its parent zone.
- **A CDN is proxying the record.** A Cloudflare-proxied ("orange cloud") record
  answers with the CDN's IPs, not this server, so the certificate challenge can
  never reach Caddy. Set the record to **DNS only** (grey cloud).
- **The record points at the wrong address** — a web host or CDN, not this
  server's public IP.

**Then check the stack and the certificate:**

```bash
docker compose ps                                     # app healthy, caddy running
docker compose logs app | grep "Setup code"
docker compose logs caddy | grep -i -E 'certificate|acme|error'
curl -sSI https://coactos.example.com/healthz         # expect: HTTP/... 200
```

Open `https://coactos.example.com/setup` in a browser. The instance is up and
unclaimed when the page loads with no certificate warning.

> **Accessing it by IP address will always warn.** Public CAs do not issue
> certificates for bare IP addresses, so Caddy serves its own self-signed one and
> the browser says "connection is not secure". That is expected, not a fault.
> Ports 80 and 443 must be reachable from the internet, or the certificate
> challenge fails. Use the hostname.

> **The hostname is permanent once you claim the instance.** `COACTOS_DOMAIN` is
> written into every signed statement and stored with the organization, so pick
> the final hostname now. Renaming afterwards breaks existing signatures and
> `coactos://` links.

> **Hostname typing rules:** `COACTOS_DOMAIN` is a bare lowercase hostname, for
> example `coactos.example.com` or `truststackers.coactos.com` — no `https://`,
> no trailing slash. It must be a name whose DNS *you* control, and its A record
> must point at this server. Any name works; it does not have to be a subdomain
> of the organization's name.

**To prove the deployment before DNS is ready (optional, pre-claim only):** point
`COACTOS_DOMAIN` at a hostname that resolves to this server's IP automatically,
for example `203.0.113.10.sslip.io`, run `docker compose up -d`, and confirm a
real certificate appears. Switch back to your final hostname *before* claiming
the instance (see the note above).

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

Open `https://coactos.example.com/` → it shows a sign-in QR → scan it with
the same phone app and approve the browser. The web session and the phone app
now act as the same VTA.

## 8. Set up backups

Do this before people start to use it. If this computer breaks without a backup, everything is gone, the
organization's identity included.

```bash
./offsite-setup.sh
```

It asks where the backups should go: storage you rent, a drive you have already (Google Drive, OneDrive, Dropbox), or
a disk of your own. **[BACKUPS.md](BACKUPS.md)** helps you choose and says what each place needs. Save the private key
it makes in your password manager: without it nobody can open the backups.

## Operating the instance

- **Backups** run every night after step 8. Admins see the last one in the app.
  `./backup.sh` makes a copy on this computer right now, in `./backups/<UTC timestamp>/`.
  That copy is not encrypted and contains the organization's secrets.
- **Restore:** `./restore.sh ./backups/<stamp>`.
- **Upgrade:** `./backup.sh && docker compose pull && docker compose up -d`.

See [README.md](README.md) for what runs, what to back up, the AI assistant and
the security notes.

## Troubleshooting

- **No certificate, or `https://` fails right after start:** the DNS record was
  not resolving when Caddy first ran. Fix DNS, then
  `docker compose restart caddy`.
- **"Connection is not secure" when browsing by IP address:** expected. Public
  CAs do not issue certificates for bare IPs, so Caddy serves its own
  self-signed certificate. Use the hostname.
- **`app` never becomes healthy:** `docker compose logs app`. A
  `COACTOS_DOMAIN is required` error means `.env` is missing or unset.
- **Setup page says the instance is already set up:** something (or someone)
  already claimed it. `docker compose down -v` wipes it — data and secrets
  included — only on purpose, then start again.
