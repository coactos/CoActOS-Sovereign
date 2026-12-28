#!/bin/sh
# Encrypted copies of the instances on this computer, somewhere else (Cloudflare R2).
#
#   ./offsite-backup.sh            every instance here; this is what runs each night
#   ./offsite-backup.sh <project>  one of them
#
# ./offsite-setup.sh asks for what this needs and keeps it in OFFSITE_CONF. A backup is encrypted to an
# `age` public key before it leaves. The private key is not on this computer, so neither Cloudflare nor
# whoever gets into this computer can read what is there.
set -eu
cd "$(dirname "$0")"
OFFSITE_CONF="${OFFSITE_CONF:-$HOME/.config/coactos/offsite.env}"
[ -f "$OFFSITE_CONF" ] || { echo "Run ./offsite-setup.sh first." >&2; exit 1; }
. "$OFFSITE_CONF"
: "${AGE_RECIPIENT:?}" "${OFFSITE_BUCKET:?}"
keep="${KEEP:-30}"
only="${1:-}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
umask 077

# One hosted instance has one .env under ../instances; an instance on a computer of its own has ./.env.
if ls ../instances/*/.env >/dev/null 2>&1; then set -- ../instances/*/.env; else set -- ./.env; fi
done_any=; failed=
for env in "$@"; do
  project="$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$env" | tail -n 1 | tr -d "\"'")"
  project="${project:-coactos}"
  [ -z "$only" ] || [ "$only" = "$project" ] || continue
  done_any=1
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  to="coactos:$OFFSITE_BUCKET/$project"
  rm -rf "$work/one"; mkdir "$work/one"
  if ENV_FILE="$env" COMPOSE_PROJECT_NAME="$project" ./backup.sh "$work/one/plain" >"$work/log" 2>&1 \
    && tar -czf "$work/one/plain.tar.gz" -C "$work/one/plain" . \
    && age -r "$AGE_RECIPIENT" -o "$work/one/sealed" "$work/one/plain.tar.gz" \
    && rclone copyto "$work/one/sealed" "$to/$stamp.tar.gz.age" \
    && rclone lsf --files-only "$to/" > "$work/list" && grep -qx "$stamp.tar.gz.age" "$work/list"
  then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $project: $stamp is safe ($(wc -c < "$work/one/sealed" | tr -d ' ') bytes)"
    # Only after a new one arrived. The names sort by date.
    grep '^[0-9TZ]*\.tar\.gz\.age$' "$work/list" | sort -r | tail -n "+$((keep + 1))" | while IFS= read -r old; do rclone deletefile "$to/$old"; done
  else
    failed=1
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $project: BACKUP FAILED" >&2
    tail -n 5 "$work/log" >&2
  fi
done
[ -n "$done_any" ] || { echo "There is no instance here${only:+ called $only}." >&2; exit 1; }
[ -z "$failed" ]
