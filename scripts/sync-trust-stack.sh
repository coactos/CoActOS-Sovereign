#!/usr/bin/env bash
# Replace the vendored P2P Trust Stack (src/) from an upstream checkout and
# re-verify. Usage: scripts/sync-trust-stack.sh <path-to-upstream-repo>
# See UPSTREAM.md for the full procedure (divergence review, 0020 decision).
set -euo pipefail

UPSTREAM="${1:?usage: $0 <path-to-upstream-repo (e.g. ~/FPTS/lp2ptoip)>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

[ -d "$UPSTREAM/src" ] || { echo "no src/ in $UPSTREAM" >&2; exit 1; }
if [ -n "$(git -C "$UPSTREAM" status --porcelain -- src 2>/dev/null)" ]; then
  echo "upstream src/ has uncommitted changes; commit or stash them first" >&2
  exit 1
fi

echo "upstream: $(git -C "$UPSTREAM" log -1 --format='%H %cd' 2>/dev/null || echo 'not a git repo')"
echo "schema:   $(cat "$UPSTREAM/src/db/SCHEMA_VERSION") (current: $(cat "$ROOT/src/db/SCHEMA_VERSION"))"

rm -rf "$ROOT/src"
cp -R "$UPSTREAM/src" "$ROOT/src"
if grep -rq "agent-app/src/identity-resolver" "$ROOT/src"; then
  cp "$UPSTREAM/agent-app/src/identity-resolver.ts" "$ROOT/agent-app/src/identity-resolver.ts"
else
  echo "src/ no longer imports agent-app/src/identity-resolver: remove the shim and retire D9"
fi

cd "$ROOT"
npm run gen:migrations -w @coactos/vta-core
npm test

echo
echo "Automated checks passed. Remaining manual steps (UPSTREAM.md):"
echo "  - re-run the device probe (cd mobile && npx expo start --ios)"
echo "  - review docs/lp2ptoip-divergences.md and update UPSTREAM.md"
