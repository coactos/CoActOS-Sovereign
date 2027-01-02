#!/bin/sh
# Back up a running CoActOS instance: the app SQLite DB, the instance trust DB
# and the generated secrets, into one timestamped directory.
#
#   ./backup.sh                 → ./backups/<UTC timestamp>/
#   ./backup.sh /path/to/dir    → that directory
#   COMPOSE_PROJECT_NAME=coactos-tenant-a ./backup.sh   → one instance on a multi-instance host
#
# The backup contains the secrets volume (the community-key secret): anyone
# holding it can act as the organization. Store it encrypted and off the
# server (for example: tar c backups/<stamp> | age -r <key> > …).
#
# Both databases are SQLite: each is copied with SQLite's own VACUUM INTO, which
# is a consistent snapshot taken while the server runs.
set -eu
cd "$(dirname "$0")"
# Git Bash on Windows would turn paths inside a container, such as /data, into Windows ones.
export MSYS_NO_PATHCONV=1
# A path on this computer, written so that Docker understands it. Only Windows needs that.
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
PROJECT="${COMPOSE_PROJECT_NAME:-coactos}"
# A hosted instance has its settings in ../instances/<domain>/.env; one on a computer of its own in ./.env.
if [ -z "${ENV_FILE:-}" ]; then
  for e in ../instances/*/.env; do
    if [ -f "$e" ] && grep -qx "COMPOSE_PROJECT_NAME=$PROJECT" "$e"; then ENV_FILE="$e"; fi
  done
fi
compose() { docker compose ${ENV_FILE:+--env-file "$ENV_FILE"} -p "$PROJECT" "$@"; }
dest=${1:-./backups/$(date -u +%Y%m%dT%H%M%SZ)}
umask 077
mkdir -p "$dest"

echo "→ app database"
compose exec -T app node server/bin/start.mjs backup-app /data/backup-app.sqlite >/dev/null
compose cp app:/data/backup-app.sqlite "$(native "$dest/app.sqlite")"
compose exec -T app rm -f /data/backup-app.sqlite

echo "→ trust database"
compose exec -T app node server/bin/start.mjs backup-trust /data/backup-trust.db >/dev/null
compose cp app:/data/backup-trust.db "$(native "$dest/trust.db")"
compose exec -T app rm -f /data/backup-trust.db

echo "→ secrets"
compose exec -T app tar -C /secrets -cf - . > "$dest/secrets.tar"

chmod 600 "$dest"/*
echo "→ checksums"
( cd "$dest" && (sha256sum app.sqlite trust.db secrets.tar 2>/dev/null || shasum -a 256 app.sqlite trust.db secrets.tar) > SHA256SUMS )
app_version=$(compose exec -T app node server/bin/start.mjs version)
echo "{\"tag\":\"${COACTOS_VERSION:-latest}\",\"app\":${app_version},\"createdAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}" > "$dest/backup.json"
chmod 600 "$dest/backup.json"
echo "Backup written to $dest"
