#!/bin/sh
# Once per computer: nightly encrypted backups to Cloudflare R2. Asks for everything, makes the first
# backup, and checks that it can be read again. Run it again to change something.
#
# Have ready, from the R2 page at dash.cloudflare.com: a private bucket, and an API token with
# "Object Read & Write" for that bucket only. Cloudflare shows the token's values once.
set -eu
cd "$(dirname "$0")"
here="$(pwd)"
OFFSITE_CONF="${OFFSITE_CONF:-$HOME/.config/coactos/offsite.env}"
export OFFSITE_CONF
umask 077

for tool in age rclone; do
  command -v "$tool" >/dev/null 2>&1 && continue
  if command -v apt-get >/dev/null 2>&1; then echo "Installing $tool"; apt-get install -y "$tool" >/dev/null
  elif command -v brew >/dev/null 2>&1; then echo "Installing $tool"; brew install "$tool" >/dev/null
  else echo "Install $tool first, then run this again." >&2; exit 1; fi
done

ask() { printf '%s: ' "$1" >&2; IFS= read -r answer; printf '%s' "$answer" | tr -d ' \r'; }
fits() { printf '%s' "$1" | grep -Eq "$2" || { echo "$3" >&2; exit 1; }; }
bucket="$(ask 'Bucket name')"
fits "$bucket" '^[a-z0-9][a-z0-9-]{1,62}$' 'That is not a bucket name.'
endpoint="$(ask 'Endpoint (https://….r2.cloudflarestorage.com)')"
fits "$endpoint" "${OFFSITE_ENDPOINTS:-^https://[a-z0-9.]+\.r2\.cloudflarestorage\.com/?$}" 'That is not an R2 endpoint.'
key="$(ask 'Access Key ID')"
fits "$key" '^[A-Za-z0-9]+$' 'That is not an access key.'
[ ! -t 0 ] || { stty -echo; trap 'stty echo' EXIT INT TERM; }
secret="$(ask 'Secret Access Key (does not show)')"
[ ! -t 0 ] || { stty echo; trap - EXIT INT TERM; echo >&2; }
fits "$secret" '^[A-Za-z0-9]+$' 'That is not a secret key.'
recipient="$(ask 'Public backup key, starting with age1 (press Enter to make a new key)')"
new_key=
if [ -z "$recipient" ]; then
  new_key="$HOME/coactos-backup-key.txt"
  [ ! -e "$new_key" ] || { echo "There is a key in $new_key already. Give its public key, or move it away first." >&2; exit 1; }
  age-keygen -o "$new_key" 2>/dev/null
  recipient="$(age-keygen -y "$new_key")"
fi
fits "$recipient" '^age1[a-z0-9]+$' 'That is not a public backup key. It starts with age1.'

mkdir -p "$(dirname "$OFFSITE_CONF")"
cat > "$OFFSITE_CONF" <<CONF
# Written by offsite-setup.sh. Secret: whoever has this can delete the backups, but not read them.
OFFSITE_BUCKET=$bucket
AGE_RECIPIENT=$recipient
KEEP=${KEEP:-30}
export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_COACTOS_TYPE=s3
export RCLONE_CONFIG_COACTOS_PROVIDER=Cloudflare
export RCLONE_CONFIG_COACTOS_ENDPOINT=${endpoint%/}
export RCLONE_CONFIG_COACTOS_ACCESS_KEY_ID=$key
export RCLONE_CONFIG_COACTOS_SECRET_ACCESS_KEY=$secret
export RCLONE_CONFIG_COACTOS_NO_CHECK_BUCKET=true
CONF

echo "Making the first backup"
./offsite-backup.sh
if [ -n "$new_key" ]; then
  echo "Reading it back"
  . "$OFFSITE_CONF"
  rclone lsf "coactos:$bucket/" | sed 's#/$##' | while IFS= read -r project; do AGE_IDENTITY="$new_key" ./offsite-restore.sh "$project" latest --check; done
fi

log="$(dirname "$OFFSITE_CONF")/offsite.log"
if [ "$(uname)" = Darwin ]; then
  plist="$HOME/Library/LaunchAgents/com.coactos.offsite-backup.plist"
  mkdir -p "$(dirname "$plist")"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.coactos.offsite-backup</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>$here/offsite-backup.sh</string></array>
<key>EnvironmentVariables</key><dict><key>OFFSITE_CONF</key><string>$OFFSITE_CONF</string><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>15</integer></dict>
<key>StandardOutPath</key><string>$log</string><key>StandardErrorPath</key><string>$log</string>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)" "$plist" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist"
  echo "It runs every night at 3:15, or when this Mac wakes up after that. Docker has to be running. The log is $log"
elif [ -d /run/systemd/system ]; then
  cat > /etc/systemd/system/coactos-offsite-backup.service <<UNIT
[Unit]
Description=Encrypted backups of CoActOS instances
After=docker.service network-online.target
[Service]
Type=oneshot
Environment=OFFSITE_CONF=$OFFSITE_CONF HOME=$HOME
ExecStart=/bin/sh $here/offsite-backup.sh
UNIT
  cat > /etc/systemd/system/coactos-offsite-backup.timer <<UNIT
[Unit]
Description=Encrypted backups of CoActOS instances, every night
[Timer]
OnCalendar=*-*-* 03:15:00
RandomizedDelaySec=20m
Persistent=true
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now coactos-offsite-backup.timer >/dev/null 2>&1
  echo "It runs every night. See how it went: journalctl -u coactos-offsite-backup"
else
  echo "Nothing here can run it every night. Add this to cron: OFFSITE_CONF=$OFFSITE_CONF $here/offsite-backup.sh"
fi
if [ -n "$new_key" ]; then
  echo
  echo "IMPORTANT: $new_key is the only key that opens the backups. Put it in your password manager now,"
  echo "then delete that file here. Without it the backups can't be read by anyone, you included."
  echo "For another computer, use the same key. Its public part is $recipient"
fi
