#!/bin/sh
# Encrypt a tenant backup with `age` and upload it to R2 via rclone.
#
# The backup dir (app.sqlite, trust.db, secrets.tar from ./backup.sh) is tarred,
# encrypted to an age public key, uploaded, and the plaintext is wiped. The age
# PRIVATE key lives off-host: without it the R2 objects are unreadable ciphertext
# for the storage provider and anyone else.
#
# Env:
#   AGE_RECIPIENT   age public key (encryption)              [required]
#   RCLONE_REMOTE   rclone remote name for the R2 bucket     [required]
#   RCLONE_PREFIX   bucket path prefix (default backups/<project>)
#   KEEP            encrypted backups to retain (default 7)
#
#   COMPOSE_PROJECT_NAME=coactos-<tenant> ./offsite-backup.sh
set -eu
cd "$(dirname "$0")"
PROJECT="${COMPOSE_PROJECT_NAME:-coactos}"
: "${AGE_RECIPIENT:?Set AGE_RECIPIENT (the age public key)}"
: "${RCLONE_REMOTE:?Set RCLONE_REMOTE (the rclone R2 remote name)}"
command -v age >/dev/null 2>&1 || { echo "offsite-backup: age is not installed" >&2; exit 1; }
command -v rclone >/dev/null 2>&1 || { echo "offsite-backup: rclone is not installed" >&2; exit 1; }

prefix="${RCLONE_PREFIX:-backups/$PROJECT}"
keep="${KEEP:-7}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM

# 1. Local backup (project-scoped, same as backup.sh).
./backup.sh "$work/plain"

# 2. Tar, then encrypt to the recipient public key.
tar czf "$work/backup.tar.gz" -C "$work/plain" .
age -r "$AGE_RECIPIENT" -o "$work/backup.tar.gz.age" "$work/backup.tar.gz"

# 3. Upload the ciphertext to R2.
rclone copyto "$work/backup.tar.gz.age" "$RCLONE_REMOTE:$prefix/$stamp.tar.gz.age"

# 4. Retention: keep the newest $keep, delete the rest (filenames sort chronologically).
rclone lsf --files-only "$RCLONE_REMOTE:$prefix/" 2>/dev/null | sort > "$work/list"
total="$(wc -l < "$work/list" | awk '{print $1}')"
to_delete="$(( total - keep ))"
if [ "$to_delete" -gt 0 ]; then
  head -n "$to_delete" "$work/list" | while IFS= read -r f; do
    [ -n "$f" ] && rclone delete "$RCLONE_REMOTE:$prefix/$f"
  done
fi

echo "Encrypted backup uploaded: $prefix/$stamp.tar.gz.age"