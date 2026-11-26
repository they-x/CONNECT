#!/bin/sh
# Prépare une machine Debian neuve pour CONNECT. (à lancer en root, une seule fois ; sans effet si c'est déjà fait).
#   ssh root@machine 'sh -s' < connect/deploy/install.sh
# Variables : CONNECT_URL (défaut http://<ip>:3100), NODE_VERSION (défaut 22.23.4)
set -eu

NODE_VERSION="${NODE_VERSION:-22.23.4}"

apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl xz-utils sqlite3 >/dev/null

# Node.js officiel (même version majeure que DISTRACT), empreinte vérifiée
if ! /usr/local/bin/node --version 2>/dev/null | grep -q "^v${NODE_VERSION}$"; then
  arch=$(dpkg --print-architecture)
  case "$arch" in amd64) na=x64 ;; arm64) na=arm64 ;; *) echo "architecture $arch non prise en charge" >&2; exit 1 ;; esac
  tmp=$(mktemp -d)
  base="https://nodejs.org/dist/v${NODE_VERSION}"
  curl -fsSL "$base/node-v${NODE_VERSION}-linux-${na}.tar.xz" -o "$tmp/node.tar.xz"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " node-v${NODE_VERSION}-linux-${na}.tar.xz\$" SHASUMS256.txt | sed "s#node-v${NODE_VERSION}-linux-${na}.tar.xz#node.tar.xz#" | sha256sum -c -)
  tar -xJf "$tmp/node.tar.xz" -C /usr/local --strip-components=1 --exclude='*/CHANGELOG.md' --exclude='*/README.md' --exclude='*/LICENSE'
  rm -rf "$tmp"
fi
echo "node $(/usr/local/bin/node --version), npm $(/usr/local/bin/npm --version)"

# Utilisateur de service, dossiers
id connect >/dev/null 2>&1 || useradd --system --home-dir /var/lib/connect --shell /usr/sbin/nologin connect
install -d -o root -g root -m 755 /opt/connect /opt/connect/releases
install -d -o connect -g connect -m 700 /var/lib/connect /var/lib/connect/backups
install -d -o root -g connect -m 750 /etc/connect

# Configuration : créée une fois, secret généré sur place (jamais transmis)
if [ ! -f /etc/connect/connect.env ]; then
  ip=$(hostname -I | awk '{print $1}')
  url="${CONNECT_URL:-http://$ip:3100}"
  secret=$(head -c 48 /dev/urandom | base64 | tr -d '\n')
  cat > /etc/connect/connect.env <<EOF
CONNECT_URL=$url
HOST=0.0.0.0
PORT=3100
DATA_DIR=/var/lib/connect
AUTH_SECRET=$secret
ADMIN_EMAIL=
SECURE_COOKIES=
TRUST_PROXY=
SESSION_DAYS=30
PASSKEY_RP_ID=
EXTRA_ORIGINS=
ALLOW_HTTP_REDIRECT_HOSTS=
HCAPTCHA_SITE_KEY=
HCAPTCHA_SECRET=
DISCORD_CLIENT_ID=
DISCORD_CLIENT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
MAIL_FROM=
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=
SMTP_USER=
SMTP_PASS=
RESEND_API_KEY=
INVITES_PER_WEEK=3
EOF
  chown root:connect /etc/connect/connect.env
  chmod 640 /etc/connect/connect.env
  echo "configuration créée : /etc/connect/connect.env (CONNECT_URL=$url)"
fi

# Commandes d'administration (create-user, set-password, invite, create-client…) avec la configuration du service
cat > /usr/local/bin/connect-cli <<'EOF'
#!/bin/sh
set -eu
set -a
. /etc/connect/connect.env
set +a
cd /opt/connect/current
exec runuser -u connect -- /usr/local/bin/node server/dist/index.js "$@"
EOF
chmod 750 /usr/local/bin/connect-cli

# Sauvegarde quotidienne de la base (copie cohérente SQLite), 14 jours gardés
cat > /usr/local/sbin/connect-backup <<'EOF'
#!/bin/sh
set -eu
d=/var/lib/connect/backups
f="$d/connect-$(date +%Y%m%d-%H%M).db"
sqlite3 /var/lib/connect/connect.db ".backup '$f'"
chmod 600 "$f"
find "$d" -name 'connect-*.db' -mtime +14 -delete
EOF
chmod 755 /usr/local/sbin/connect-backup
cat > /etc/systemd/system/connect-backup.service <<'EOF'
[Unit]
Description=Sauvegarde de la base de CONNECT.

[Service]
Type=oneshot
User=connect
ExecStart=/usr/local/sbin/connect-backup
EOF
cat > /etc/systemd/system/connect-backup.timer <<'EOF'
[Unit]
Description=Sauvegarde quotidienne de CONNECT.

[Timer]
OnCalendar=*-*-* 04:10
RandomizedDelaySec=20min
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now connect-backup.timer >/dev/null 2>&1
echo "machine prête"
