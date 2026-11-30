#!/bin/sh
# Back up a running CoActOS instance: the app SQLite DB, the instance trust DB
# and the generated secrets, into one timestamped directory.
#
#   ./backup.sh                 → ./backups/<UTC timestamp>/
#   ./backup.sh /path/to/dir    → that directory
#
# The backup contains the secrets volume (the community-key secret): anyone
# holding it can act as the organization. Store it encrypted and off the
# server (for example: tar c backups/<stamp> | age -r <key> > …).
#
# Both databases are SQLite: each is copied with SQLite's own VACUUM INTO, which
# is a consistent snapshot taken while the server runs.
set -eu
cd "$(dirname "$0")"
dest=${1:-./backups/$(date -u +%Y%m%dT%H%M%SZ)}
umask 077
mkdir -p "$dest"

echo "→ app database"
docker compose exec -T app node server/bin/start.mjs backup-app /data/backup-app.sqlite >/dev/null
docker compose cp app:/data/backup-app.sqlite "$dest/app.sqlite"
docker compose exec -T app rm -f /data/backup-app.sqlite

echo "→ trust database"
docker compose exec -T app node server/bin/start.mjs backup-trust /data/backup-trust.db >/dev/null
docker compose cp app:/data/backup-trust.db "$dest/trust.db"
docker compose exec -T app rm -f /data/backup-trust.db

echo "→ secrets"
docker compose exec -T app tar -C /secrets -cf - . > "$dest/secrets.tar"

chmod 600 "$dest"/*
echo "→ checksums"
( cd "$dest" && (sha256sum app.sqlite trust.db secrets.tar 2>/dev/null || shasum -a 256 app.sqlite trust.db secrets.tar) > SHA256SUMS )
echo "{\"version\":\"${COACTOS_VERSION:-latest}\",\"createdAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}" > "$dest/backup.json"
chmod 600 "$dest/backup.json"
echo "Backup written to $dest"
