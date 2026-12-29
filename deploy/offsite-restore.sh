#!/bin/sh
# Look at the encrypted backups elsewhere, check one, or restore one.
#
#   ./offsite-restore.sh <project>                    which backups there are
#   ./offsite-restore.sh <project> <backup> --check   fetch it, decrypt it and look whether it is whole; changes nothing
#   ./offsite-restore.sh <project> <backup>           put it in place of what the instance has now (asks first)
#
# <backup> may be "latest", or a file you fetched yourself: ./20260101T031500Z.tar.gz.age
# AGE_IDENTITY is the file with the private key (default ~/coactos-backup-key.txt).
set -eu
cd "$(dirname "$0")"
OFFSITE_CONF="${OFFSITE_CONF:-$HOME/.config/coactos/offsite.env}"
[ -f "$OFFSITE_CONF" ] || { echo "Run ./offsite-setup.sh first." >&2; exit 1; }
. "$OFFSITE_CONF"
. ./offsite-tools.sh
make_tools
project="${1:?Say which instance: ./offsite-restore.sh <project>}"
from="${OFFSITE_TO:?}/$project"
stamp="${2:-}"
[ -n "$stamp" ] || { files "$from" | sed -n 's/\.tar\.gz\.age$//p' | sort; exit 0; }
[ "$stamp" != latest ] || stamp="$(files "$from" | sed -n 's/\.tar\.gz\.age$//p' | sort | tail -n 1)"
[ -n "$stamp" ] || { echo "There are no backups of $project." >&2; exit 1; }
AGE_IDENTITY="${AGE_IDENTITY:-$HOME/coactos-backup-key.txt}"
[ -f "$AGE_IDENTITY" ] || { echo "The private key is needed: put it in $AGE_IDENTITY, or name its file in AGE_IDENTITY." >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
umask 077
if [ -f "$stamp" ]; then cp "$stamp" "$work/sealed"; stamp="$(basename "$stamp" .tar.gz.age)"; else get "$from/$stamp.tar.gz.age" "$work/sealed"; fi
unseal "$AGE_IDENTITY" "$work/sealed" "$work/plain.tar.gz"
mkdir "$work/plain"
tar -xzf "$work/plain.tar.gz" -C "$work/plain"

# The list of organizations and their settings, from the computer that hosts them. Put back by hand, see README.md.
if [ "$project" = hosting ]; then
  node --no-warnings -e 'const d=new (require("node:sqlite").DatabaseSync)(process.argv[1]);if(d.prepare("PRAGMA integrity_check").get().integrity_check!=="ok")process.exit(1);console.log(d.prepare("SELECT count(*) AS n FROM tenants").get().n+" organizations, whole")' "$work/plain/control.db"
  if [ "${3:-}" = --check ]; then echo "The backup of $project from $stamp can be restored. Nothing was changed."; exit 0; fi
  cp -R "$work/plain" "./hosting-$stamp"
  echo "It is in $(pwd)/hosting-$stamp. It has secrets in it: delete it when you are done."
  exit 0
fi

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
