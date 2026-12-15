#!/bin/sh
# Restore a CoActOS instance from a directory written by backup.sh.
#
#   ./restore.sh ./backups/<stamp>
#   COMPOSE_PROJECT_NAME=coactos-tenant-a ./restore.sh ./backups/<stamp>
#
# Replaces the current app database, trust DB and secrets. Run it on a fresh
# or broken instance; it asks before overwriting anything.
set -eu
cd "$(dirname "$0")"
PROJECT="${COMPOSE_PROJECT_NAME:-coactos}"
src=${1:?usage: ./restore.sh <backup directory>}
for f in app.sqlite trust.db secrets.tar SHA256SUMS; do
  [ -f "$src/$f" ] || { echo "missing $src/$f" >&2; exit 1; }
done
( cd "$src" && (sha256sum -c SHA256SUMS 2>/dev/null || shasum -a 256 -c SHA256SUMS) ) || { echo "checksums do not match" >&2; exit 1; }

printf 'This replaces the database, trust DB and secrets of this instance. Type "restore" to continue: '
read answer
[ "$answer" = "restore" ] || { echo "Nothing changed."; exit 1; }

echo "→ stopping the app"
docker compose -p "$PROJECT" stop app caddy

echo "→ secrets"
docker compose -p "$PROJECT" run --rm --no-deps --entrypoint sh app -c 'rm -rf /secrets/* && tar -C /secrets -xf -' < "$src/secrets.tar"

echo "→ app database"
# Drop the WAL/SHM sidecars too: a restored snapshot must not be paired with a
# journal from the database it is replacing.
docker compose -p "$PROJECT" run --rm --no-deps --entrypoint sh app -c 'mkdir -p /data && rm -f /data/app.sqlite /data/app.sqlite-wal /data/app.sqlite-shm && cat > /data/app.sqlite' < "$src/app.sqlite"

echo "→ trust database"
docker compose -p "$PROJECT" run --rm --no-deps --entrypoint sh app -c 'mkdir -p /data/trust && rm -f /data/trust/instance-trust.db* && cat > /data/trust/instance-trust.db' < "$src/trust.db"

echo "→ starting"
docker compose -p "$PROJECT" up -d
echo "Restored from $src. Check: docker compose -p $PROJECT logs app"
