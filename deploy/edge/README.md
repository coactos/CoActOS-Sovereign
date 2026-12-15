# Shared edge (multi-instance)

The **edge** is the single public surface that fronts every CoActOS instance on
one host. Each instance's own stack (`../docker-compose.yml`) runs **without**
its `caddy` service when multiple instances share a host — you start only
`init` and `app`:

```bash
COMPOSE_PROJECT_NAME=coactos-tenant-a APP_PORT=3001 docker compose -p coactos-tenant-a up -d init app
```

The edge terminates TLS for every domain (Cloudflare Origin Certificates in
`../certs/`) and routes each `Host:` to its instance's loopback port:

1. Add one block per tenant to `Caddyfile` (see the comments there), pointing at
   `host.docker.internal:<APP_PORT>`.
2. Reload: `docker compose exec -w /etc/caddy edge caddy reload`.

Isolation holds: each instance keeps its own volumes/network; the loopback port
+ edge route is the only coupling. For a single standalone instance you do not
need the edge — the per-instance `caddy` service in `../docker-compose.yml` does
the same job for one domain.