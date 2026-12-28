#!/bin/sh
# Look at the encrypted backups elsewhere, check one, or restore one.
#
#   ./offsite-restore.sh <project>                    which backups there are
#   ./offsite-restore.sh <project> <backup> --check   fetch it, decrypt it and look whether it is whole; changes nothing
#   ./offsite-restore.sh <project> <backup>           put it in place of what the instance has now (asks first)
#
# <backup> may be "latest". AGE_IDENTITY is the file with the private key (default ~/coactos-backup-key.txt).
set -eu
cd "$(dirname "$0")"
OFFSITE_CONF="${OFFSITE_CONF:-$HOME/.config/coactos/offsite.env}"
[ -f "$OFFSITE_CONF" ] || { echo "Run ./offsite-setup.sh first." >&2; exit 1; }
. "$OFFSITE_CONF"
project="${1:?Say which instance: ./offsite-restore.sh <project>}"
from="coactos:${OFFSITE_BUCKET:?}/$project"
stamp="${2:-}"
[ -n "$stamp" ] || { rclone lsf --files-only "$from/" | sed 's/\.tar\.gz\.age$//' | sort; exit 0; }
[ "$stamp" != latest ] || stamp="$(rclone lsf --files-only "$from/" | sed -n 's/\.tar\.gz\.age$//p' | sort | tail -n 1)"
[ -n "$stamp" ] || { echo "There are no backups of $project." >&2; exit 1; }
AGE_IDENTITY="${AGE_IDENTITY:-$HOME/coactos-backup-key.txt}"
[ -f "$AGE_IDENTITY" ] || { echo "The private key is needed: put it in $AGE_IDENTITY, or name its file in AGE_IDENTITY." >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
umask 077
rclone copyto "$from/$stamp.tar.gz.age" "$work/sealed"
age -d -i "$AGE_IDENTITY" -o "$work/plain.tar.gz" "$work/sealed"
mkdir "$work/plain"
tar -xzf "$work/plain.tar.gz" -C "$work/plain"

if [ "${3:-}" = --check ]; then
  ( cd "$work/plain" && (sha256sum -c SHA256SUMS 2>/dev/null || shasum -a 256 -c SHA256SUMS) )
  env="${ENV_FILE:-}"
  [ -n "$env" ] || for e in ../instances/*/.env ./.env; do
    if [ -f "$e" ] && [ "$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$e" | tail -n 1 | tr -d "\"'")" = "$project" ]; then env="$e"; fi
  done
  for db in app.sqlite trust.db; do
    docker compose ${env:+--env-file "$env"} -p "$project" run --rm --no-deps -T --entrypoint sh app -c \
      'cat > /tmp/x.db && node --no-warnings -e "const d=new (require(\"node:sqlite\").DatabaseSync)(\"/tmp/x.db\");const r=d.prepare(\"PRAGMA integrity_check\").get().integrity_check;if(r!==\"ok\"){console.error(r);process.exit(1)}"' < "$work/plain/$db"
    echo "$db: whole"
  done
  tar -tf "$work/plain/secrets.tar" | grep -q community_key_secret
  echo "secrets: there"
  echo "The backup of $project from $stamp can be restored. Nothing was changed."
  exit 0
fi
COMPOSE_PROJECT_NAME="$project" ./restore.sh "$work/plain"
