# Used by the offsite-*.sh scripts: encrypting (age), and one way to reach every kind of place.
#
# A place is OFFSITE_TO: "coactos:<bucket or folder>" through rclone, or "/a/folder" on this computer.
# Where age and rclone are installed they are used as they are. Anywhere else they run in a small Docker
# image that is made here on first use, because Docker is there already, also on a computer that is too
# old for today's packages. Everything goes through pipes: some Docker setups can't see every folder.
# Places one signs in to (OFFSITE_SIGNED_IN) always use that image: they change often, and an rclone that
# came with an older system falls behind. What signing in gave is in a Docker volume, renewed as it is used.
# Git Bash on Windows would turn paths inside a container, such as /data, into Windows ones.
export MSYS_NO_PATHCONV=1
TOOLS_IMAGE=coactos-backup-tools:2
TOOLS_VOLUME=coactos-backup-signin

# Set-ups from before there was a choice.
OFFSITE_TO="${OFFSITE_TO:-${OFFSITE_BUCKET:+coactos:$OFFSITE_BUCKET}}"
OFFSITE_PLACE="${OFFSITE_PLACE:-Cloudflare R2}"

# age says with every file that the short kind of key may one day be broken by quantum computers (see BACKUPS.md).
quiet_age() { said="$(mktemp)"; ok=0; "$@" 2>"$said" || ok=$?; grep -v 'pq-warning' "$said" >&2 || true; rm -f "$said"; return "$ok"; }

use_tools() { # once OFFSITE_SIGNED_IN is known
  # On Windows (cygpath) always the image: programs there don't understand the paths used here.
  if [ -z "${OFFSITE_SIGNED_IN:-}" ] && ! command -v cygpath >/dev/null 2>&1 && command -v age >/dev/null 2>&1 && command -v age-keygen >/dev/null 2>&1 && command -v rclone >/dev/null 2>&1; then
    make_tools() { :; }
    new_key() { age-keygen -pq=false 2>/dev/null || age-keygen 2>/dev/null; }
    public_part() { age-keygen -y "$1"; }
    seal() { quiet_age age -r "$1" -o "$3" "$2"; }
    unseal() { quiet_age age -d -i "$1" -o "$3" "$2"; }
    far() { rclone "$@"; }
    far_put() { rclone copyto "$1" "$2"; }
    far_get() { rclone copyto "$1" "$2"; }
  else
    make_tools() {
      docker image inspect "$TOOLS_IMAGE" >/dev/null 2>&1 && return 0
      docker info >/dev/null 2>&1 || { echo "Docker is not running. Start it, then run this again." >&2; return 1; }
      echo "Getting the tools that encrypt and send (once)" >&2
      printf 'FROM alpine:3.25\nRUN apk add --no-cache age rclone socat ca-certificates\n' | docker build -q -t "$TOOLS_IMAGE" - >/dev/null
    }
    tool() { docker run --rm -i --network none "$TOOLS_IMAGE" "$@"; }
    # Only names on the command line: the values are secret.
    far() {
      if [ -n "${OFFSITE_SIGNED_IN:-}" ]; then
        docker run --rm -i -v "$TOOLS_VOLUME:/signin" -e RCLONE_CONFIG=/signin/rclone.conf "$TOOLS_IMAGE" rclone "$@"
      else
        docker run --rm -i -e RCLONE_CONFIG -e RCLONE_CONFIG_COACTOS_TYPE -e RCLONE_CONFIG_COACTOS_PROVIDER -e RCLONE_CONFIG_COACTOS_ENDPOINT \
          -e RCLONE_CONFIG_COACTOS_REGION -e RCLONE_CONFIG_COACTOS_ACCESS_KEY_ID -e RCLONE_CONFIG_COACTOS_SECRET_ACCESS_KEY \
          -e RCLONE_CONFIG_COACTOS_NO_CHECK_BUCKET "$TOOLS_IMAGE" rclone "$@"
      fi
    }
    # The short kind of key: every version of age reads it, and its public part can be pasted into a terminal.
    new_key() { tool age-keygen -pq=false </dev/null 2>/dev/null; }
    public_part() { tool age-keygen -y < "$1"; }
    seal() { quiet_age tool age -r "$1" < "$2" > "$3"; }
    unseal() { { grep '^AGE-SECRET-KEY-' "$1" | head -n 1; cat "$2"; } | quiet_age tool sh -c 'IFS= read -r k && printf "%s\n" "$k" > /tmp/k && age -d -i /tmp/k' > "$3"; }
    # What arrived has to be as long as what was sent: a pipe that was cut looks like the end.
    far_put() { far rcat "$2" < "$1" && [ "$(far lsf --format s "$2" </dev/null)" = "$(wc -c < "$1" | tr -d ' ')" ]; }
    far_get() { far cat "$1" </dev/null > "$2"; }
  fi
}
use_tools

# A disk that is not plugged in leaves an empty spot, or none. Without this file it is not the place.
MARK=.coactos-backups
there() { [ -f "$OFFSITE_TO/$MARK" ] || { echo "The folder for backups is not there: $OFFSITE_TO. Is its disk connected?" >&2; return 1; }; }
put() {
  case "$2" in
    /*) there && mkdir -p "$(dirname "$2")" && cp "$1" "$2.part" && cmp "$1" "$2.part" && mv "$2.part" "$2" ;;
    *) far_put "$1" "$2" ;;
  esac
}
get() { case "$1" in /*) there && cp "$1" "$2" ;; *) far_get "$1" "$2" ;; esac; }
files() { case "$1" in /*) there && ls "$1" ;; *) far lsf --files-only "$1/" </dev/null ;; esac; }
remove() { case "$1" in /*) rm -f "$1" ;; *) far deletefile "$1" </dev/null ;; esac; }
