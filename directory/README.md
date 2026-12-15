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

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/listings` | Push a listing (populate with `listed: true`, de-populate with `listed: false`). Signed. |
| `GET` | `/api/v1/directory` | The public list (`{ orgs: [...] }`). |
| `GET` | `/` | Human-readable directory page. |
| `GET` | `/healthz` | Health + version. |

Instances push to it by setting `COACTOS_DIRECTORY_URL=https://<directory-host>`
(`server/src/config.ts`). See `deploy/README.md` for running it as a container.

## Data

SQLite in `/data/directory.db` (the `listings` table). Schema changes are additive.