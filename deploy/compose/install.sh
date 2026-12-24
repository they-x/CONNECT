#!/usr/bin/env bash
# Installe ou met à jour la suite They X. : CONNECT. (comptes), DISTRACT et ORGANIZE., reliés entre eux.
#   ./install.sh            questions, démarrage, compte administrateur
#   ./install.sh --build    construit les images depuis les dépôts clonés côte à côte au lieu de les télécharger
# Sans question : DOMAIN, ADMIN_EMAIL, APPS (« distract organize »), TMDB_API_KEY et ADMIN_PASSWORD dans l'environnement.
# Relançable : les réglages, les secrets et les apps déjà enregistrées sont gardés.
set -euo pipefail
cd "$(dirname "$0")"
umask 077

command -v docker >/dev/null && docker compose version >/dev/null 2>&1 ||
  { echo "Docker et son module Compose sont nécessaires : https://docs.docker.com/engine/install/" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl est nécessaire." >&2; exit 1; }

ask() { # variable, question, valeur par défaut
  local value="${!1:-}"
  if [ -z "$value" ] && [ -t 0 ]; then read -r -p "$2${3:+ [$3]} : " value; fi
  printf '%s' "${value:-${3:-}}"
}
secret() { openssl rand -hex 32; }
# connect-cli : commande d'administration de CONNECT.
connect() { docker compose exec -T connect node server/dist/index.js "$@"; }

mkdir -p secrets
if [ ! -s .env ]; then
  domain=$(ask DOMAIN "Domaine (ex. exemple.com : les apps seront connect.exemple.com, distract.exemple.com…)")
  [[ "$domain" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || { echo "Domaine invalide." >&2; exit 1; }
  apps=$(ask APPS "Apps à installer avec CONNECT." "distract organize")
  for app in $apps; do [[ "$app" =~ ^(distract|organize)$ ]] || { echo "App inconnue : $app" >&2; exit 1; }; done
  sed -e "s|exemple\.com|$domain|" -e "s|^COMPOSE_PROFILES=.*|COMPOSE_PROFILES=$(echo $apps | tr ' ' ,)|" .env.example > .env
fi
unset COMPOSE_PROFILES
value() { sed -n "s/^$1=//p" .env; }
has() { [[ ",$(value COMPOSE_PROFILES)," == *",$1,"* ]]; }

if [ ! -s secrets/connect.env ]; then
  email=$(ask ADMIN_EMAIL "E-mail de l’administrateur")
  [[ "$email" == *@*.* ]] || { echo "E-mail invalide." >&2; exit 1; }
  token=$(secret)
  cat > secrets/connect.env <<EOF
AUTH_SECRET=$(secret)
ADMIN_EMAIL=$email
SERVICE_APPS=distract,organize
SERVICE_TOKEN_DISTRACT=$token
SERVICE_TOKEN_ORGANIZE=$(secret)
EVENT_HOOK_DISTRACT=http://172.30.77.20:3000/internal/connect/events
QR_CLIENTS=distract
SIGNUP=invite
EOF
fi
admin=$(sed -n 's/^ADMIN_EMAIL=//p' secrets/connect.env)
service_token() { sed -n "s/^SERVICE_TOKEN_$1=//p" secrets/connect.env; }

{
  printf '%s {\n\tencode zstd gzip\n\treverse_proxy connect:3100\n}\n' "$(value CONNECT_DOMAIN)"
  has distract && printf '%s {\n\tencode zstd gzip\n\treverse_proxy distract:3000\n}\n' "$(value DISTRACT_DOMAIN)"
  has organize && printf '%s {\n\tencode zstd gzip\n\treverse_proxy organize:3000\n}\n' "$(value ORGANIZE_DOMAIN)"
  true
} > secrets/Caddyfile
chmod 644 secrets/Caddyfile

# Les fichiers d'env doivent exister pour que Compose lise la pile ; les vrais secrets d'app arrivent plus bas
touch secrets/distract.env secrets/organize.env
if [ "${1:-}" = --build ]; then docker compose build
else docker compose pull || { echo "Images introuvables : ./install.sh --build les construit depuis les dépôts clonés côte à côte." >&2; exit 1; }
fi

wait_for() { # service, adresse de santé
  for _ in $(seq 60); do
    if docker compose exec -T "$1" node -e "fetch('$2').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then return; fi
    sleep 2
  done
  docker compose logs --tail 40 "$1" >&2; echo "$1 ne répond pas." >&2; exit 1
}

echo "→ CONNECT."
docker compose up -d connect caddy
wait_for connect http://127.0.0.1:3100/api/health
if ! docker compose exec -T connect test -f /data/.admin-cree; then
  password="${ADMIN_PASSWORD:-}"
  if [ -z "$password" ]; then
    read -r -s -p "Mot de passe du compte $admin : " password; echo
  fi
  # Par l'entrée standard, jamais dans la ligne de commande
  printf '%s' "$password" | docker compose exec -T connect sh -c \
    'CONNECT_PASSWORD=$(cat) exec node server/dist/index.js create-user "$1" Admin --admin' sh "$admin"
  docker compose exec -T connect touch /data/.admin-cree
fi

# Enregistre une app web dans CONNECT. et garde son secret (affiché une seule fois)
register() { # id, nom, adresse, retour, fichier
  grep -q '^CONNECT_CLIENT_SECRET=' "$5" && return
  local out
  out=$(connect create-client "$2" web "$3$4" --skip-consent --logout "$3/login?out=1" --id "$1" --uri "$3")
  printf 'CONNECT_CLIENT_SECRET=%s\n' "$(sed -n 's/^client_secret.* : //p' <<<"$out")" >> "$5"
  grep -q '^CONNECT_CLIENT_SECRET=.' "$5" || { echo "Enregistrement de $2 impossible." >&2; exit 1; }
}
if has distract; then
  echo "→ DISTRACT"
  if ! grep -q '^ADMIN_EMAIL=' secrets/distract.env; then
    printf 'ADMIN_EMAIL=%s\nTMDB_API_KEY=%s\nCONNECT_SERVICE_TOKEN=%s\n' "$admin" \
      "$(ask TMDB_API_KEY "Clé TMDB de DISTRACT (vide : catalogue du Cinéma coupé)")" "$(service_token DISTRACT)" >> secrets/distract.env
  fi
  register distract DISTRACT "https://$(value DISTRACT_DOMAIN)" /api/auth/connect/callback secrets/distract.env
  connect grant "$admin" distract admin >/dev/null
fi
if has organize; then
  echo "→ ORGANIZE."
  if ! grep -q '^SESSION_SECRET=' secrets/organize.env; then
    printf 'SESSION_SECRET=%s\nCONNECT_SERVICE_TOKEN=%s\n' "$(secret)" "$(service_token ORGANIZE)" >> secrets/organize.env
  fi
  register organize ORGANIZE. "https://$(value ORGANIZE_DOMAIN)" /api/auth/callback secrets/organize.env
  connect create-client "ORGANIZE. (ordinateur)" device "https://$(value ORGANIZE_DOMAIN)/login" --skip-consent --id organize-desktop --if-missing >/dev/null
  # Le site et l'app de bureau sont une seule app : mêmes accès, une seule ligne
  connect attach-client organize-desktop organize >/dev/null
  connect grant "$admin" organize admin >/dev/null
  connect grant "$admin" organize-desktop admin >/dev/null
fi

docker compose up -d
if has distract; then wait_for distract http://127.0.0.1:3000/api/health; fi
if has organize; then wait_for organize http://127.0.0.1:3000/api/health; fi
echo "✓ Suite en service :"
echo "  https://$(value CONNECT_DOMAIN)"
if has distract; then echo "  https://$(value DISTRACT_DOMAIN)"; fi
if has organize; then echo "  https://$(value ORGANIZE_DOMAIN)"; fi
