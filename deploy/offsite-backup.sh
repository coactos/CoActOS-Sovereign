#!/bin/sh
# Encrypted copies of the instances on this computer, somewhere else (see BACKUPS.md).
#
#   ./offsite-backup.sh            every instance here; this is what runs each night
#   ./offsite-backup.sh <project>  one of them
#
# ./offsite-setup.sh asks for what this needs and keeps it in OFFSITE_CONF. A backup is encrypted to an
# `age` public key before it leaves. The private key is not on this computer, so neither whoever
# keeps the backups nor whoever gets into this computer can read what is there.
#
# Each instance is told how it went, so its admins can see it in the app and are warned when backups stop.
set -eu
cd "$(dirname "$0")"
OFFSITE_CONF="${OFFSITE_CONF:-$HOME/.config/coactos/offsite.env}"
[ -f "$OFFSITE_CONF" ] || { echo "Run ./offsite-setup.sh first." >&2; exit 1; }
. "$OFFSITE_CONF"
. ./offsite-tools.sh
make_tools
: "${AGE_RECIPIENT:?}" "${OFFSITE_TO:?}"
keep="${KEEP:-30}"
only="${1:-}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
umask 077

# The computer that hosts organizations also has the list of them, with their settings: it goes along as "hosting".
hosting() {
  db="$(sed -n 's/^CONTROL_DB=//p' ../control/.env | tail -n 1 | tr -d "\"'")"
  [ -f "$db" ] || { echo "no database at '$db'"; return 1; }
  mkdir "$work/one/plain"
  node --no-warnings -e 'new (require("node:sqlite").DatabaseSync)(process.argv[1]).exec("VACUUM INTO \x27" + process.argv[2] + "\x27")' "$db" "$work/one/plain/control.db" || return 1
  cp ../control/.env "$work/one/plain/control.env" || return 1
  mkdir "$work/one/plain/instances"
  for e in ../instances/*/.env; do
    [ -f "$e" ] || continue
    cp "$e" "$work/one/plain/instances/$(basename "$(dirname "$e")").env" || return 1
  done
}
instance() { ENV_FILE="$1" COMPOSE_PROJECT_NAME="$2" ./backup.sh "$work/one/plain"; }
# offsite-ok.json or offsite-failed.json, read by server/src/control/backups.ts. Never in the way of a backup.
tell() {
  [ "$1" != hosting ] || return 0
  printf '{"at":"%s","place":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$OFFSITE_PLACE" \
    | docker compose --env-file "$1" -p "$2" exec -T app sh -c "cat > /data/offsite-$3.json.new && mv /data/offsite-$3.json.new /data/offsite-$3.json" >/dev/null 2>&1 || true
}

# One hosted instance has one .env under ../instances; an instance on a computer of its own has ./.env.
if ls ../instances/*/.env >/dev/null 2>&1; then set -- ../instances/*/.env; else set -- ./.env; fi
[ ! -f ../control/.env ] || set -- "$@" hosting
done_any=; failed=
for env in "$@"; do
  if [ "$env" = hosting ]; then project=hosting; else project="$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$env" | tail -n 1 | tr -d "\"'")"; fi
  project="${project:-coactos}"
  [ -z "$only" ] || [ "$only" = "$project" ] || continue
  done_any=1
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  to="$OFFSITE_TO/$project"
  rm -rf "$work/one"; mkdir "$work/one"
  if [ "$env" = hosting ]; then what=hosting; else what=instance; fi
  if "$what" "$env" "$project" >"$work/log" 2>&1 \
    && tar -czf "$work/one/plain.tar.gz" -C "$work/one/plain" . \
    && seal "$AGE_RECIPIENT" "$work/one/plain.tar.gz" "$work/one/sealed" \
    && put "$work/one/sealed" "$to/$stamp.tar.gz.age" 2>>"$work/log" \
    && files "$to" > "$work/list" 2>>"$work/log" && grep -qx "$stamp.tar.gz.age" "$work/list"
  then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $project: $stamp is safe ($(wc -c < "$work/one/sealed" | tr -d ' ') bytes)"
    # Only after a new one arrived. The names sort by date.
    grep '^[0-9TZ]*\.tar\.gz\.age$' "$work/list" | sort -r | tail -n "+$((keep + 1))" | while IFS= read -r old; do remove "$to/$old"; done
    tell "$env" "$project" ok
    [ -z "${OFFSITE_DONE:-}" ] || echo "$project" >> "$OFFSITE_DONE"
  else
    failed=1
    tell "$env" "$project" failed
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $project: BACKUP FAILED" >&2
    tail -n 5 "$work/log" >&2
  fi
done
[ -n "$done_any" ] || { echo "There is no instance here${only:+ called $only}." >&2; exit 1; }
[ -z "$failed" ]
