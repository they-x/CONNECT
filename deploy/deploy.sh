#!/bin/sh
# For an existing remote Compose stack with a connect-backup service.
# Use the standalone Docker guide for new installations.
set -eu

cd "$(dirname "$0")/.."
[ -f deploy/local.env ] && . deploy/local.env
HOST="${1:-${CONNECT_HOST:?set CONNECT_HOST in deploy/local.env or pass a remote host}}"
[ -z "$(git status --porcelain)" ] || { echo "Commit your changes before deploying." >&2; exit 1; }
rev=$(git rev-parse --short=12 HEAD)

echo "Building connect:$rev on $HOST"
git archive --format=tar HEAD | ssh "$HOST" "export REV=$rev;" '
  set -eu; d=$(mktemp -d); tar -C "$d" -xf -
  sudo docker build -q --build-arg BUILD_REVISION="$REV" -t "connect:$REV" "$d" >/dev/null; rm -rf "$d"'

ssh "$HOST" REV="$rev" sh -s <<'EOF2'
set -eu
cd /srv/stacks/connect
prev=$(sed -n 's/^ *image: connect:\(.*\)$/\1/p' compose.yaml | head -1)
# Back up the database before deploying.
sudo docker exec connect-backup sh /backup.sh now
sed -i "s/image: connect:$prev/image: connect:$REV/" compose.yaml
sudo docker compose up -d
ok=
for i in $(seq 1 40); do
  [ "$(sudo docker inspect -f '{{.State.Health.Status}}' connect 2>/dev/null)" = healthy ] && { ok=1; break; }
  sleep 2
done
if [ -z "$ok" ]; then
  echo "Health check failed. Restoring connect:$prev" >&2
  sudo docker logs --tail 30 connect >&2 || true
  sed -i "s/image: connect:$REV/image: connect:$prev/" compose.yaml
  sudo docker compose up -d
  exit 1
fi
sudo docker exec connect node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>r.text()).then(console.log)"
# Keep the three most recent images.
sudo docker images connect --format '{{.Tag}}' | grep -v -x -e "$REV" -e "$prev" | tail -n +2 | sed 's/^/connect:/' | xargs -r sudo docker rmi >/dev/null 2>&1 || true
EOF2
echo "CONNECT $rev is running on $HOST. Record the image tag in your stack configuration."
