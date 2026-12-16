# Cloudflare Origin Certificate

Place the certificate and key here (gitignored) — the filename must match
`DIRECTORY_DOMAIN`:

- `directory/certs/<DIRECTORY_DOMAIN>.pem`
- `directory/certs/<DIRECTORY_DOMAIN>.key`

Create them in Cloudflare (SSL/TLS → Origin Certificates) and set the zone's
SSL/TLS mode to **Full (strict)**. See `deploy/certs/README.md` for the same
convention used by instance deployments.