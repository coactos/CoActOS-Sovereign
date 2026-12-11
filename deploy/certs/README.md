# Cloudflare Origin Certificates (deploy/certs)

Place the Cloudflare Origin Certificate for this instance here, named after the
domain in `.env` (the `COACTOS_DOMAIN`):

    deploy/certs/<COACTOS_DOMAIN>.pem
    deploy/certs/<COACTOS_DOMAIN>.key

For `COACTOS_DOMAIN=truststackers.coactos.com` that is:

    deploy/certs/truststackers.coactos.com.pem
    deploy/certs/truststackers.coactos.com.key

- Create it in Cloudflare: **SSL/TLS → Origin Certificates → Create
  Certificate**. A `*.coactos.com` wildcard covers one subdomain such as
  `truststackers.coactos.com`.
- The private key is a secret — these files are gitignored (`.pem` and `.key`
  under this directory) and never committed.
- Set Cloudflare's **SSL/TLS mode to `Full (strict)`**.
- Regenerating a lost certificate is fine; the organization's identity and keys
  live in the `appdata` and `secrets` volumes, not here.