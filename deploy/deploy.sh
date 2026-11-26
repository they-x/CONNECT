#!/bin/sh
# Compile CONNECT. ici, l'envoie sur la machine et l'active, avec retour arrière si la santé échoue.
#   ./connect/deploy/deploy.sh [root@192.168.1.25]
# La machine doit avoir été préparée par install.sh.
set -eu

HOST="${1:-${CONNECT_HOST:-root@192.168.1.25}}"
cd "$(dirname "$0")/.."

npm run build
rev=$(git rev-parse --short=12 HEAD 2>/dev/null || echo local)
rel="$(date +%Y%m%d-%H%M%S)-$rev"
tmp=$(mktemp -d)
mkdir -p "$tmp/$rel/server" "$tmp/$rel/web"
cp -r server/dist "$tmp/$rel/server/dist"
cp -r web/dist "$tmp/$rel/web/dist"
cp package.json package-lock.json "$tmp/$rel/"
cp deploy/connect.service "$tmp/$rel/"
tar -C "$tmp" --owner=0 --group=0 -czf "$tmp/connect.tgz" "$rel"

echo "envoi de $rel vers $HOST"
scp -q "$tmp/connect.tgz" "$HOST:/tmp/connect.tgz"
rm -rf "$tmp"

ssh "$HOST" REL="$rel" sh -s <<'EOF'
set -eu
cd /opt/connect/releases
tar --no-same-owner -xzf /tmp/connect.tgz
rm -f /tmp/connect.tgz
cd "$REL"
# Dépendances d'exécution seulement (better-sqlite3 compilé pour cette machine)
PATH=/usr/local/bin:$PATH npm ci --omit=dev --no-audit --no-fund --loglevel=error
chown -R root:root /opt/connect/releases/"$REL"
install -m 644 connect.service /etc/systemd/system/connect.service
systemctl daemon-reload
prev=$(readlink /opt/connect/current 2>/dev/null || true)
# Copie de la base avant chaque mise en service
[ -f /var/lib/connect/connect.db ] && runuser -u connect -- /usr/local/sbin/connect-backup || true
ln -sfn "/opt/connect/releases/$REL" /opt/connect/current.new && mv -T /opt/connect/current.new /opt/connect/current
systemctl enable connect >/dev/null 2>&1
systemctl restart connect
port=$(grep -E '^PORT=' /etc/connect/connect.env | cut -d= -f2)
ok=
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${port:-3100}/api/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
if [ -z "$ok" ]; then
  echo "CONNECT. ne répond pas : retour à la version précédente" >&2
  journalctl -u connect -n 30 --no-pager -o cat >&2 || true
  if [ -n "$prev" ]; then ln -sfn "$prev" /opt/connect/current; systemctl restart connect; fi
  exit 1
fi
curl -fsS "http://127.0.0.1:${port:-3100}/api/health"; echo
# On garde les 5 dernières versions
ls -1dt /opt/connect/releases/*/ | tail -n +6 | xargs -r rm -rf
EOF
echo "CONNECT. $rel en service sur $HOST"
