#!/bin/sh
# Bootstrap a fresh Ubuntu 24.04 host for CoActOS-Sovereign hosting.
#
# Run as root (from a clone of this repo):
#   sudo sh deploy/bootstrap-host.sh
# or on a bare server, paste the repo first, or:
#   curl -fsSL https://github.com/coactos/CoActOS-Sovereign/raw/main/deploy/bootstrap-host.sh | sudo sh
#
# Installs Docker + Compose, age, rclone, Node 24, clones the repo, installs the
# control-plane deps (the directory + instances build inside Docker), and creates
# the directories the operator needs. Idempotent.
set -eu

REPO_DIR="${COACTOS_HOME:-/opt/coactos}"
REPO_URL="${COACTOS_REPO:-https://github.com/coactos/CoActOS-Sovereign.git}"

echo "→ base tools (curl first, needed by the Docker installer)"
apt-get update -y
apt-get install -y ca-certificates curl git age rclone

echo "→ Docker Engine + Compose v2 (official repo, deterministic)"
rm -f /etc/apt/sources.list.d/docker*.list
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

echo "→ Node 24 (control plane only; directory/instances build inside Docker)"
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

echo "→ clone $REPO_DIR"
if [ ! -d "$REPO_DIR/.git" ]; then
  git clone "$REPO_URL" "$REPO_DIR"
else
  (cd "$REPO_DIR" && git pull --ff-only)
fi

echo "→ control-plane deps (fastify only)"
(cd "$REPO_DIR" && npm ci --workspace=@coactos/control --include-workspace-root)

echo "→ directories"
mkdir -p "$REPO_DIR/instances" "$REPO_DIR/deploy/certs" "$REPO_DIR/directory/certs"

echo ""
echo "Host ready. Next steps (docs/DEPLOYMENT-RUNBOOK.md §3–§5):"
echo "  1. Copy the Cloudflare origin cert to $REPO_DIR/deploy/certs/*.coactos.com.pem/.key"
echo "  2. Start the edge:       cd $REPO_DIR/deploy/edge && docker compose up -d"
echo "  3. Directory:             cd $REPO_DIR/directory && cp .env.example .env && docker compose up -d --build"
echo "  4. Control plane:         cp $REPO_DIR/control/.env.example $REPO_DIR/control/.env   (fill it, then run)"
echo "  5. docker login ghcr.io   (read-only token) if you want instances to pull released images"
exit 0