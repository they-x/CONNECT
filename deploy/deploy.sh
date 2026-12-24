#!/bin/sh
# Construit l'image de CONNECT. sur son serveur, la met en service et revient en arrière si /api/health échoue.
#   ./deploy/deploy.sh [root@serveur]      (sans argument : CONNECT_HOST, ou deploy/local.env ignoré par git)
# La stack (compose.yaml, connect.env, sauvegarde) vit dans le dépôt infra-inferi : stacks/connect/connect,
# copiée sur le CT dans /srv/stacks/connect. Penser à reporter le nouveau tag d'image dans ce dépôt.
set -eu

cd "$(dirname "$0")/.."
[ -f deploy/local.env ] && . deploy/local.env
HOST="${1:-${CONNECT_HOST:?adresse du serveur : ./deploy/deploy.sh root@serveur, ou CONNECT_HOST dans deploy/local.env}}"
[ -z "$(git status --porcelain)" ] || { echo "arbre de travail modifié : committer d'abord" >&2; exit 1; }
rev=$(git rev-parse --short=12 HEAD)

echo "construction de connect:$rev sur $HOST"
git archive --format=tar HEAD | ssh "$HOST" "export REV=$rev;" '
  set -eu; d=$(mktemp -d); tar -C "$d" -xf -
  sudo docker build -q --build-arg BUILD_REVISION="$REV" -t "connect:$REV" "$d" >/dev/null; rm -rf "$d"'

ssh "$HOST" REV="$rev" sh -s <<'EOF2'
set -eu
cd /srv/stacks/connect
prev=$(sed -n 's/^ *image: connect:\(.*\)$/\1/p' compose.yaml | head -1)
# Copie de la base avant chaque mise en service
sudo docker exec connect-backup sh /backup.sh now
sed -i "s/image: connect:$prev/image: connect:$REV/" compose.yaml
sudo docker compose up -d
ok=
for i in $(seq 1 40); do
  [ "$(sudo docker inspect -f '{{.State.Health.Status}}' connect 2>/dev/null)" = healthy ] && { ok=1; break; }
  sleep 2
done
if [ -z "$ok" ]; then
  echo "CONNECT. ne répond pas : retour à connect:$prev" >&2
  sudo docker logs --tail 30 connect >&2 || true
  sed -i "s/image: connect:$REV/image: connect:$prev/" compose.yaml
  sudo docker compose up -d
  exit 1
fi
sudo docker exec connect node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>r.text()).then(console.log)"
# On garde les 3 dernières images
sudo docker images connect --format '{{.Tag}}' | grep -v -x -e "$REV" -e "$prev" | tail -n +2 | sed 's/^/connect:/' | xargs -r sudo docker rmi >/dev/null 2>&1 || true
EOF2
echo "CONNECT. $rev en service sur $HOST : reporter « image: connect:$rev » dans infra-inferi/stacks/connect/connect/compose.yaml"
