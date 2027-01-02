#!/bin/sh
# Once per computer: nightly encrypted backups to a place you choose. Asks for everything, makes the first
# backup, and checks that it can be read again. Run it again to change something.
#
# BACKUPS.md says how to get what each place needs.
set -eu
cd "$(dirname "$0")"
here="$(pwd)"
OFFSITE_CONF="${OFFSITE_CONF:-$HOME/.config/coactos/offsite.env}"
export OFFSITE_CONF
umask 077

ask() { printf '%s: ' "$1" >&2; IFS= read -r answer; printf '%s' "$answer" | tr -d ' \r'; }
line() { printf '%s: ' "$1" >&2; IFS= read -r answer; printf '%s' "$answer" | tr -d '\r'; }
secretly() {
  [ ! -t 0 ] || { stty -echo; trap 'stty echo' EXIT INT TERM; }
  ask "$1 (does not show)"
  [ ! -t 0 ] || { stty echo; trap - EXIT INT TERM; echo >&2; }
}
fits() { printf '%s' "$1" | grep -Eq "$2" || { echo "$3" >&2; exit 1; }; }

cat >&2 <<'MENU'
Where should the backups go? BACKUPS.md compares these places and says what each one needs.

  Storage you rent
    1  Cloudflare R2
    2  Amazon S3
    3  Google Cloud Storage
    4  Backblaze B2
    5  Another service that works like S3
  A drive you have already
    6  Google Drive
    7  OneDrive
    8  Dropbox
  Close by
    9  A folder on this computer, such as an external disk or a network drive

MENU
provider=; region=; endpoint=; kind=; signed_in=; to=
case "$(ask 'Number')" in
  1) place='Cloudflare R2'; provider=Cloudflare ;;
  2) place='Amazon S3'; provider=AWS ;;
  3) place='Google Cloud Storage'; provider=GCS; endpoint=https://storage.googleapis.com ;;
  4) place='Backblaze B2'; provider=Other ;;
  5) place='S3 storage'; provider=Other ;;
  6) place='Google Drive'; kind=drive ;;
  7) place=OneDrive; kind=onedrive ;;
  8) place=Dropbox; kind=dropbox ;;
  9) place='A folder' ;;
  *) echo 'That is not one of the numbers.' >&2; exit 1 ;;
esac

if [ -n "$provider" ]; then
  bucket="$(ask 'Bucket name')"
  fits "$bucket" '^[a-z0-9][a-z0-9.-]{1,62}$' 'That is not a bucket name.'
  case "$place" in
    'Cloudflare R2')
      endpoint="$(ask 'Endpoint (https://….r2.cloudflarestorage.com)')"
      fits "$endpoint" '^https://[a-z0-9.]+\.r2\.cloudflarestorage\.com/?$' 'That is not an R2 endpoint.' ;;
    'Amazon S3')
      region="$(ask 'Region (such as us-west-2)')"
      fits "$region" '^[a-z]{2}(-[a-z]+)+-[0-9]$' 'That is not a region.' ;;
    'Backblaze B2')
      endpoint="$(ask 'Endpoint (s3.….backblazeb2.com)')"
      endpoint="https://${endpoint#https://}"
      fits "$endpoint" '^https://s3\.[a-z0-9-]+\.backblazeb2\.com/?$' 'That is not a Backblaze endpoint.'
      region="${endpoint#https://s3.}"; region="${region%%.*}" ;;
    'S3 storage')
      endpoint="$(ask 'Endpoint (https://…)')"
      fits "$endpoint" "${OFFSITE_ENDPOINTS:-^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$}" 'That is not an address that starts with https://.'
      region="$(ask 'Region (press Enter if it has none)')"
      fits "$region" '^[A-Za-z0-9-]*$' 'That is not a region.' ;;
  esac
  key="$(ask 'Access key ID')"
  fits "$key" '^[A-Za-z0-9]+$' 'That is not an access key.'
  secret="$(secretly 'Secret access key')"
  fits "$secret" '^[A-Za-z0-9/+=]+$' 'That is not a secret key.'
  to="coactos:$bucket"
elif [ -n "$kind" ]; then
  signed_in=1
  to='coactos:CoActOS backups'
else
  to="$(line 'Folder (its full path)')"
  case "$to" in '~/'*) to="$HOME/${to#??}" ;; esac
  # Dragging a folder into a Mac's Terminal puts a backslash before each space.
  to="$(printf '%s' "$to" | sed -e 's/\\\(.\)/\1/g' -e 's/ *$//' -e 's#//*$##')"
  fits "$to" "^/[^\"\$\`\\\\']+$" 'Give the full path, starting with /, and without quotes in it.'
  [ -d "$to" ] || { echo "There is no folder $to. Make it first, or connect its disk." >&2; exit 1; }
  if [ "$(df -P "$to" | awk 'NR==2{print $1}')" = "$(df -P "$HOME" | awk 'NR==2{print $1}')" ]; then
    echo >&2
    echo "This folder is on the same disk as this computer's own files. When that disk breaks, or the computer is" >&2
    echo "stolen, the backups are gone too, unless something copies this folder elsewhere." >&2
    [ "$(ask 'Use it anyway? (yes or no)')" = yes ] || exit 1
  fi
  : > "$to/.coactos-backups"
fi
OFFSITE_TO="$to"; OFFSITE_PLACE="$place"; OFFSITE_SIGNED_IN="$signed_in"
. ./offsite-tools.sh
make_tools

if [ -n "$kind" ]; then
  id=; secret=
  if [ "$kind" = drive ]; then
    echo "Google wants every program to have its own client ID. BACKUPS.md says how to make one." >&2
    id="$(ask 'Client ID')"
    fits "$id" '^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$' 'That is not a Google client ID.'
    secret="$(secretly 'Client secret')"
    fits "$secret" '^[A-Za-z0-9_-]+$' 'That is not a client secret.'
  fi
  {
    echo '[coactos]'; echo "type = $kind"
    # Only what these backups put there themselves, not the rest of the drive.
    [ "$kind" != drive ] || printf 'scope = drive.file\nclient_id = %s\nclient_secret = %s\n' "$id" "$secret"
  } | docker run --rm -i -v "$TOOLS_VOLUME:/signin" "$TOOLS_IMAGE" sh -c 'umask 077; cat > /signin/new.conf'
  cat >&2 <<SIGNIN

Now sign in to $place. In a moment there is a link here that starts with http://127.0.0.1:53682
Open it in a browser on this computer, and allow it.

If this is a server without a browser: on your own computer, open a second terminal, connect to this server with
  ssh -L 53682:localhost:53682 <the same as you use to connect to this server>
and leave that open. Then open the link in the browser on your own computer.

SIGNIN
  # The page one comes back to listens inside the container only: socat lets this computer, and nobody else, reach it.
  docker run --rm -v "$TOOLS_VOLUME:/signin" -e RCLONE_CONFIG=/signin/new.conf -p 127.0.0.1:53682:53683 "$TOOLS_IMAGE" sh -c '
    socat TCP-LISTEN:53683,fork,reuseaddr TCP:127.0.0.1:53682 &
    rclone config update coactos config_is_local=true config_refresh_token=true 2>&1 >/dev/null </dev/null | while IFS= read -r l; do
      case "$l" in *http://127.0.0.1:53682/auth*) echo "Open this link: http://127.0.0.1:53682/auth${l##*53682/auth}" ;; *ERROR*|*CRITICAL*|*Failed*) echo "$l" ;; esac
    done
    grep -q "^token = ..*" /signin/new.conf && mv /signin/new.conf /signin/rclone.conf' >&2 || { echo "Signing in did not work. Run this again." >&2; exit 1; }
  echo "Signed in to $place" >&2
fi

recipient="$(ask 'Public backup key, starting with age1 (press Enter to make a new key)')"
new_key=
if [ -z "$recipient" ]; then
  new_key="$HOME/coactos-backup-key.txt"
  # Left from a run that did not get to the end: the same key again, so nothing made with it is lost.
  if [ -s "$new_key" ]; then echo "Using the key that is in $new_key" >&2; else new_key > "$new_key"; fi
  recipient="$(public_part "$new_key")"
fi
fits "$recipient" '^age1[a-z0-9]+$' 'That is not a public backup key. It starts with age1.'

mkdir -p "$(dirname "$OFFSITE_CONF")"
{
  echo '# Written by offsite-setup.sh. Secret: whoever has this may be able to delete the backups, but not read them.'
  echo "OFFSITE_TO='$to'"
  echo "OFFSITE_PLACE='$place'"
  echo "OFFSITE_SIGNED_IN=$signed_in"
  echo "AGE_RECIPIENT=$recipient"
  echo "KEEP=${KEEP:-30}"
  if [ -n "$provider" ]; then
    echo 'export RCLONE_CONFIG=/dev/null'
    echo 'export RCLONE_CONFIG_COACTOS_TYPE=s3'
    echo "export RCLONE_CONFIG_COACTOS_PROVIDER=$provider"
    [ -z "$endpoint" ] || echo "export RCLONE_CONFIG_COACTOS_ENDPOINT=${endpoint%/}"
    [ -z "$region" ] || echo "export RCLONE_CONFIG_COACTOS_REGION=$region"
    echo "export RCLONE_CONFIG_COACTOS_ACCESS_KEY_ID=$key"
    echo "export RCLONE_CONFIG_COACTOS_SECRET_ACCESS_KEY=$secret"
    echo 'export RCLONE_CONFIG_COACTOS_NO_CHECK_BUCKET=true'
  fi
} > "$OFFSITE_CONF"

echo "Making the first backup"
OFFSITE_DONE="$(mktemp)" && export OFFSITE_DONE
./offsite-backup.sh
if [ -n "$new_key" ]; then
  echo "Reading it back"
  while IFS= read -r project; do AGE_IDENTITY="$new_key" ./offsite-restore.sh "$project" latest --check </dev/null; done < "$OFFSITE_DONE"
fi
rm -f "$OFFSITE_DONE"; unset OFFSITE_DONE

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
  case "$to" in /*)
    # macOS asks once whether a program in the background may use a disk or a cloud folder. Now someone is there to answer.
    echo "Trying it the way it runs at night. If this Mac asks whether it may use the folder, allow it."
    safe() { grep 'is safe' "$log" 2>/dev/null | wc -l; }
    before="$(safe)"
    launchctl kickstart "gui/$(id -u)/com.coactos.offsite-backup"
    n=0
    while [ "$(safe)" = "$before" ]; do
      n=$((n + 1)); [ "$n" -le "${OFFSITE_WAIT:-60}" ] || { echo "It did not work in the background. BACKUPS.md says what to do (A folder). The log is $log" >&2; exit 1; }
      sleep 2
    done ;;
  esac
  echo "It runs every night at 3:15, or when this Mac wakes up after that. Docker has to be running. The log is $log"
elif command -v cygpath >/dev/null 2>&1; then
  # Windows, in Git Bash. The task runs a file, because its own command line may not be long.
  night="$(dirname "$OFFSITE_CONF")/offsite-backup.cmd"
  printf '@echo off\r\n"%s" -lc "OFFSITE_CONF='"'%s' '%s' >> '%s'"' 2>&1"\r\n' \
    "$(cygpath -w "$(command -v bash)")" "$OFFSITE_CONF" "$here/offsite-backup.sh" "$log" > "$night"
  schtasks /Create /F /SC DAILY /ST 03:15 /TN 'CoActOS backup' /TR "\"$(cygpath -w "$night")\"" >/dev/null
  echo "It runs every night at 3:15, while you are signed in to Windows. Docker has to be running. The log is $log"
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
