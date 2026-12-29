# The public CoActOS instance directory

A **standalone** registry service: organizations opt in to be listed publicly, and
this service holds the signed listings and serves a public index. It is an
**index, never an authority** — each listing is signed by the org's credential-issuer
(`did:peer:4`) key and verified here against that DID, so the directory cannot
invent, alter or authoritatively rank listings.

## Run (local)

```bash
DIRECTORY_DB=:memory: PORT=8788 npm start -w @coactos/directory
```

## Deploy (production — one place CoActOS runs it)

The directory is a single, centrally-operated service (not per-tenant), so it is
deployed from git on its own host — **not** published to an image registry:

```bash
cd directory
cp .env.example .env        # set DIRECTORY_DOMAIN
# place the Cloudflare Origin Certificate in directory/certs/ (see certs/README.md)
docker compose up -d --build
```

Servers use `https://directory.coactos.com` unless `COACTOS_DIRECTORY_URL` names another directory (or `off`).

Before it lists an address, the directory asks the server there (`/.well-known/coactos`) whether it is the
organization in the listing, so that server has to be reachable from the internet over https. After that,
only the same organization can change or withdraw its listing.
The directory keeps its data in the `directory-data` volume (SQLite,
`/data/directory.db`).

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/listings` | Push a listing (populate with `listed: true`, de-populate with `listed: false`). Signed. |
| `GET` | `/api/v1/directory` | The public list (`{ orgs: [...] }`). |
| `GET` | `/` | Human-readable directory page. |
| `GET` | `/healthz` | Health + version. |

Instances push to `COACTOS_DIRECTORY_URL` (`server/src/config.ts`). See `deploy/README.md` for running it as a container.

## Data

SQLite in `/data/directory.db` (the `listings` table). Schema changes are additive.