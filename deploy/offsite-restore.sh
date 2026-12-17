#!/bin/sh
# Download, decrypt and restore a tenant backup from R2.
#
#   AGE_IDENTITY=/path/to/age-key.txt COMPOSE_PROJECT_NAME=coactos-<tenant> ./offsite-restore.sh <stamp>
#
# Env:
#   AGE_IDENTITY    path to the age private key              [required]
#   RCLONE_REMOTE   rclone remote name for the R2 bucket     [required]
#   RCLONE_PREFIX   bucket path prefix (default backups/<project>)
set -eu
cd "$(dirname "$0")"
PROJECT="${COMPOSE_PROJECT_NAME:-coactos}"
: "${AGE_IDENTITY:?Set AGE_IDENTITY (path to the age private key)}"
: "${RCLONE_REMOTE:?Set RCLONE_REMOTE (the rclone R2 remote name)}"
command -v age >/dev/null 2>&1 || { echo "offsite-restore: age is not installed" >&2; exit 1; }
command -v rclone >/dev/null 2>&1 || { echo "offsite-restore: rclone is not installed" >&2; exit 1; }

prefix="${RCLONE_PREFIX:-backups/$PROJECT}"
stamp="${1:?usage: ./offsite-restore.sh <stamp>}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM

rclone copyto "$RCLONE_REMOTE:$prefix/$stamp.tar.gz.age" "$work/backup.tar.gz.age"
age -d -i "$AGE_IDENTITY" -o "$work/backup.tar.gz" "$work/backup.tar.gz.age"
mkdir -p "$work/plain"
tar xzf "$work/backup.tar.gz" -C "$work/plain"

./restore.sh "$work/plain"
echo "Restored $stamp from $RCLONE_REMOTE"