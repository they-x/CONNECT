# CONNECT.

Identité et connexion unique (SSO) des apps inferi.fr : un compte, une connexion, et un fournisseur **OpenID Connect**
pour DISTRACT et les apps à venir. Service à part de DISTRACT (sa propre machine, sa propre base, ses propres secrets).

- Machine : VM Debian 13 **192.168.1.25** (`ssh root@192.168.1.25`, clé), service `connect`, port **3100**.
- En production : **https://connect.inferi.fr** (Cloudflare → Zoraxy → VM). Port 3100 fermé au reste du réseau.
- Émetteur OIDC : `<CONNECT_URL>/api/auth` ; découverte aussi à la racine (`/.well-known/openid-configuration`).

## Ce que fait CONNECT.

**Connexion** : mot de passe (hCaptcha si configuré, refus des mots de passe connus des fuites), passkeys (remplissage
automatique compris), double authentification (application TOTP, code par e-mail, codes de secours), Discord et Google
(liaison d'un compte existant, jamais de création), connexion par **QR code** (un appareil déjà connecté prête l'accès
pour 1 h à 30 j ; session restreinte : pas d'administration, de mot de passe, d'invitation…).

**Inscription sur invitation** seulement (clés `cx_…` à usage unique, 7 jours, 3 par semaine et par compte ; les admins
sans limite).

**Fournisseur OIDC** (Better Auth + `@better-auth/oauth-provider`) :

- trois sortes d'apps : *web* (secret, retour en https), *publique* (app native, PKCE, retour `http://127.0.0.1:<port>`
  ou schéma propre), *appareil* (TV, bureau : appairage par code RFC 8628, page `/device`) ;
- PKCE obligatoire, jetons d'accès de 15 min, rafraîchissement de 180 j avec rotation (rejeu toléré une heure si une
  réponse s'est perdue), jeton d'identité signé (JWKS), `userinfo`, fin de session (`end_session`) ;
- consentement (page `/consent`) sauf pour les apps maison marquées « sans consentement » ;
- **qui peut utiliser chaque app** : tout le monde, admins seulement, ou une liste de comptes (`/acces-refuse` sinon) ;
- revendication `role` (user / admin) dans le jeton d'identité.

**Appareils** : une app qui garde l'accès est notée comme appareil (nom envoyé par l'en-tête `X-Device-Name`, durée
d'accès pour les appareils appairés : 1, 7 ou 30 jours). Ses jetons sont détachés de la session du navigateur qui l'a
autorisée et se coupent par appareil, au changement de mot de passe, au retrait du droit ou à la suspension du compte.

**Compte** (`/`) : vue d'ensemble, Sécurité (profil, mot de passe, 2FA, passkeys, comptes reliés), Appareils (sessions
de navigateur et apps), Apps autorisées, Activité (journal du compte), Invitations.

**Administration** (`/admin`, rôle admin) : tableau de bord, comptes (rôle, mot de passe, sessions, suspension,
suppression, 2FA, passkeys, appareils), apps clientes (création, adresses de retour, secret renouvelé, accès,
consentement, suppression), invitations, journal complet (connexions, échecs, actions sensibles ; gardé un an).

## Architecture

| Dossier | Contenu |
|---|---|
| `server/src/` | Fastify 5 + Better Auth 1.7 + better-sqlite3, bundle esbuild → `server/dist/index.js` |
| `server/src/auth.ts` | Configuration Better Auth et plugins maison (QR, inscription sur invitation, garde des apps, journal, appareils) |
| `server/src/api.ts` | Routes `/api/*` du compte et de l'administration (`requireUser`, `requireFull` = pas de session QR, `requireAdmin`) |
| `server/src/{devices,qr,invites,access,audit,mail}.ts` | Appareils, QR, invitations, droits par app, journal, e-mails |
| `server/src/cli.ts` | Commandes d'administration (voir plus bas) |
| `server/src/importDistract.ts` | Reprise des comptes de DISTRACT |
| `web/` | React 19 + Vite 8 + Tailwind 4 + TanStack Query, identité visuelle de DISTRACT (Doto, Space Mono, Inter, trame de points, `#E52222`) |
| `brand/make.py` | Génère le logo (deux anneaux de points, 13 points rouges sur 50) et les icônes de `web/public` |
| `deploy/` | `install.sh` (machine neuve), `deploy.sh` (mise en service), `connect.service`, `connect.env.example` |

Données : `/var/lib/connect/connect.db` (SQLite WAL), sauvegarde chaque nuit à 04:10 dans `/var/lib/connect/backups`
(14 jours, `connect-backup.timer`). Configuration : `/etc/connect/connect.env` (secrets, jamais dans le dépôt ;
toutes les variables sont documentées dans `deploy/connect.env.example`). Versions installées :
`/opt/connect/releases/<date>-<révision>`, lien `/opt/connect/current`, 5 versions gardées.

## Commandes

```bash
npm ci
npm run check            # TypeScript serveur et web
npm run build            # web/dist + server/dist
npm run brand            # régénère le logo et les icônes

# Développement : serveur sur 3100, Vite sur 5174 (proxy /api)
npm run dev:server
npm run dev:web

# Machine neuve (une fois), puis mise en service (build local, envoi, retour arrière si la santé échoue)
ssh root@192.168.1.25 'bash -s' < deploy/install.sh
./deploy/deploy.sh                    # cible par défaut root@192.168.1.25

# Journaux
ssh root@192.168.1.25 journalctl -u connect -f -o cat
```

Administration en ligne de commande, sur la VM (`connect-cli` charge l'env et tourne sous l'utilisateur `connect`) :

```bash
connect-cli create-user <email> <nom> [--admin]      # mot de passe demandé au clavier
connect-cli set-password <email>
connect-cli set-role <email> <user|admin>
connect-cli invite [--email x] [--note y]
connect-cli create-client <nom> <web|public|device> <adresse de retour>… [--skip-consent]
connect-cli list-clients
connect-cli import-distract <distract.db> [--secret-file fichier]
```

**Premier compte admin** : c'est le propriétaire qui le crée lui-même (`connect-cli create-user … --admin`), ou
`ADMIN_EMAIL` dans l'env donne le rôle admin à ce compte dès sa création.

**Reprise des comptes de DISTRACT** : copier la base (`better-sqlite3 .backup()`) sur la VM, puis
`connect-cli import-distract /chemin/distract.db --secret-file secret.txt` (secret Better Auth de DISTRACT, pour
rechiffrer la 2FA ; sans lui, la 2FA n'est pas reprise). Comptes (mêmes ids), mots de passe (scrypt et bcrypt hérités
d'Oculus), liaisons Discord / Google. Les passkeys ne se reprennent pas (liées au domaine) : chacun les recrée.

## Brancher une app (OIDC)

1. Administration › Apps clientes › Nouvelle app (ou `connect-cli create-client`) ; garder le `client_secret` affiché.
2. Côté app : découverte `<CONNECT_URL>/api/auth/.well-known/openid-configuration`, code d'autorisation + PKCE,
   portées `openid profile email` (+ `offline_access` pour garder l'accès).
3. Appareils (TV, bureau) : `POST /api/auth/device/code`, afficher `verification_uri_complete` (QR), interroger
   `/api/auth/oauth2/token` toutes les 5 s au moins, envoyer `X-Device-Name`.

## Tests

Deux suites, lancées sur une instance jetable de la VM (port 3101, base vide, `ALLOW_HTTP_REDIRECT_HOSTS=127.0.0.1`)
jointe par un tunnel SSH ; elles ne sont pas dans le dépôt (scripts de session) :

- API, 72 vérifications : découverte, connexion, CSRF, apps web et appareil, code d'autorisation → jetons → userinfo →
  rotation → rejeu, appairage par code avec durée, déconnexion d'un appareil, invitations, droits par app, QR (session
  restreinte, fin fixe), suspension, fin de session OIDC, journal, en-têtes ;
- interface (Chromium sans écran), 25 vérifications : mot de passe, passkey (authentificateur virtuel), 2FA TOTP,
  pages du compte et de l'administration, création d'une app, consentement, page `/device`, QR entre deux navigateurs,
  inscription sur téléphone, accès refusé, aucune erreur JavaScript ni CSP.

## Production (depuis le 2026-11-26)

- **https://connect.inferi.fr** : Cloudflare (proxy) → Zoraxy 192.168.1.173 → VM `192.168.1.25:3100`.
- Env : `CONNECT_URL=https://connect.inferi.fr` (cookies `Secure`), `TRUST_PROXY=192.168.1.173`,
  `ALLOW_HTTP_REDIRECT_HOSTS` vide. hCaptcha, Discord, Google et SMTP reprennent les identifiants de DISTRACT
  (expéditeur affiché « CONNECT. ») ; état avant la mise en prod gardé dans `/etc/connect/connect.env.avant-prod`.
- Pare-feu (`/etc/nftables.conf`) : port 3100 ouvert à Zoraxy et à la machine seulement (`http://192.168.1.25:3100`
  ne répond plus depuis le réseau local). SSH non filtré.
- Adresses de retour à déclarer chez les fournisseurs : `https://connect.inferi.fr/api/auth/callback/google` et
  `…/callback/discord` ; domaine `connect.inferi.fr` autorisé dans hCaptcha.
- **Changer `CONNECT_URL` change l'émetteur** : jetons émis invalides, passkeys inutilisables. Ne plus y toucher.

## Reprise des comptes de DISTRACT (2026-11-26)

66 comptes repris avec leurs numéros (le `sub` OIDC = numéro du compte DISTRACT), rôles (4 admins), mots de passe
(empreintes copiées : Better Auth, bcrypt d'Oculus, ancien `scrypt$` — les trois formats vérifiés par une connexion
réelle avant la reprise), 49 liaisons Google et 1 Discord. Pas de 2FA dans DISTRACT. Passkeys non reprises (2 comptes :
liées à `distract.inferi.fr`). Le compte 1 avait déjà été créé dans CONNECT. : il garde ce mot de passe et a reçu ses
liaisons.

L'import se relance sans risque (`connect-cli import-distract`) : il ajoute les comptes créés depuis dans DISTRACT et les
liaisons manquantes, sans toucher aux comptes déjà là. Tant que DISTRACT gère encore ses propres connexions, un mot de
passe changé dans DISTRACT ne suit pas. Copie de la base : `better-sqlite3 .backup()` sur le serveur de DISTRACT,
envoyée par `tar | ssh` vers `/var/lib/connect/import` (0700, utilisateur `connect`), avec `/var/lib/distract/auth.secret`
pour la 2FA ; tout supprimer après l'import.
