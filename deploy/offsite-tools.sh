# Used by the offsite-*.sh scripts: encrypting (age) and sending (rclone).
#
# Where these two are installed they are used as they are. Anywhere else they run in a small Docker
# image that is made here on first use, because Docker is there already, also on a computer that is too
# old for today's packages. Everything goes through pipes: some Docker setups can't see every folder.
TOOLS_IMAGE=coactos-backup-tools:1

if command -v age >/dev/null 2>&1 && command -v age-keygen >/dev/null 2>&1 && command -v rclone >/dev/null 2>&1; then
  make_tools() { :; }
  new_key() { age-keygen 2>/dev/null; }
  public_part() { age-keygen -y "$1"; }
  seal() { age -r "$1" -o "$3" "$2"; }
  unseal() { age -d -i "$1" -o "$3" "$2"; }
  put() { rclone copyto "$1" "$2"; }
  get() { rclone copyto "$1" "$2"; }
else
  make_tools() {
    docker image inspect "$TOOLS_IMAGE" >/dev/null 2>&1 && return 0
    docker info >/dev/null 2>&1 || { echo "Docker is not running. Start it, then run this again." >&2; return 1; }
    echo "Getting the tools that encrypt and send (once)" >&2
    printf 'FROM alpine:3.22\nRUN apk add --no-cache age rclone ca-certificates\n' | docker build -q -t "$TOOLS_IMAGE" - >/dev/null
  }
  tool() { docker run --rm -i --network none "$TOOLS_IMAGE" "$@"; }
  # Only names on the command line: the values are secret.
  rclone() {
    docker run --rm -i -e RCLONE_CONFIG -e RCLONE_CONFIG_COACTOS_TYPE -e RCLONE_CONFIG_COACTOS_PROVIDER -e RCLONE_CONFIG_COACTOS_ENDPOINT \
      -e RCLONE_CONFIG_COACTOS_ACCESS_KEY_ID -e RCLONE_CONFIG_COACTOS_SECRET_ACCESS_KEY -e RCLONE_CONFIG_COACTOS_NO_CHECK_BUCKET \
      "$TOOLS_IMAGE" rclone "$@"
  }
  new_key() { tool age-keygen </dev/null 2>/dev/null; }
  public_part() { tool age-keygen -y < "$1"; }
  seal() { tool age -r "$1" < "$2" > "$3"; }
  unseal() { { grep '^AGE-SECRET-KEY-' "$1" | head -n 1; cat "$2"; } | tool sh -c 'IFS= read -r k && printf "%s\n" "$k" > /tmp/k && age -d -i /tmp/k' > "$3"; }
  # What arrived has to be as long as what was sent: a pipe that was cut looks like the end.
  put() { rclone rcat "$2" < "$1" && [ "$(rclone lsf --format s "$2" </dev/null)" = "$(wc -c < "$1" | tr -d ' ')" ]; }
  get() { rclone cat "$1" </dev/null > "$2"; }
fi
