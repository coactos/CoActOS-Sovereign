#!/bin/sh
# Restore a CoActOS instance from a directory written by backup.sh.
#
#   ./restore.sh ./backups/<stamp>
#
# Replaces the current app database, trust DB and secrets. Run it on a fresh
# or broken instance; it asks before overwriting anything.
set -eu
cd "$(dirname "$0")"
src=${1:?usage: ./restore.sh <backup directory>}
for f in postgres.dump trust.db secrets.tar SHA256SUMS; do
  [ -f "$src/$f" ] || { echo "missing $src/$f" >&2; exit 1; }
done
( cd "$src" && (sha256sum -c SHA256SUMS 2>/dev/null || shasum -a 256 -c SHA256SUMS) ) || { echo "checksums do not match" >&2; exit 1; }

printf 'This replaces the database, trust DB and secrets of this instance. Type "restore" to continue: '
read answer
[ "$answer" = "restore" ] || { echo "Nothing changed."; exit 1; }

echo "→ stopping the app"
docker compose stop app caddy

echo "→ secrets"
docker compose run --rm --no-deps --entrypoint sh app -c 'rm -rf /secrets/* && tar -C /secrets -xf -' < "$src/secrets.tar"

echo "→ app database"
docker compose up -d postgres
until docker compose exec -T postgres pg_isready -U coactos -d coactos >/dev/null 2>&1; do sleep 1; done
# The database password now comes from the restored secrets; set it on the running server to match.
docker compose exec -T postgres sh -c 'psql -U coactos -d coactos -v ON_ERROR_STOP=1 -c "ALTER USER coactos PASSWORD '"'"'$(cat /secrets/postgres_password)'"'"'"' >/dev/null
docker compose exec -T postgres pg_restore -U coactos -d coactos --clean --if-exists --no-owner < "$src/postgres.dump"

echo "→ trust database"
docker compose run --rm --no-deps --entrypoint sh app -c 'mkdir -p /data/trust && rm -f /data/trust/instance-trust.db* && cat > /data/trust/instance-trust.db' < "$src/trust.db"

echo "→ starting"
docker compose up -d
echo "Restored from $src. Check: docker compose logs app"
