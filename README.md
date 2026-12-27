# CONNECT.

Identité et connexion unique (SSO) des apps inferi.fr : un compte, une connexion, et un fournisseur **OpenID Connect**
pour DISTRACT et les apps à venir. Service à part de DISTRACT (sa propre machine, sa propre base, ses propres secrets).

- Machine : conteneur `connect` sur le **CT 212 `connect`** (pve4, 192.168.1.212, `ssh root@192.168.1.212`, clé), depuis le
  2026-12-18 (VM apps du 2026-12-12 au 2026-12-18). Stack Docker décrite dans le dépôt `infra-inferi`
  (`stacks/connect/connect`), pilotée par Komodo.
- En production : **https://connect.inferi.fr** (Zoraxy, CT 210). Le port 3100 est publié sur 192.168.1.212, ouvert au seul
  Zoraxy (192.168.1.210) par le pare-feu Proxmox du CT.
- Émetteur OIDC : `<CONNECT_URL>/api/auth` ; découverte aussi à la racine (`/.well-known/openid-configuration`).

## Ce que fait CONNECT.

**Connexion** : mot de passe (hCaptcha si configuré, refus des mots de passe connus des fuites), passkeys (remplissage
automatique compris), double authentification (application TOTP, code par e-mail, codes de secours), Discord et Google
(liaison d'un compte existant, jamais de création), connexion par **QR code** (un appareil déjà connecté prête l'accès
pour 1 h à 30 j ; session restreinte : pas d'administration, de mot de passe, d'invitation…).

**Inscription libre** (`SIGNUP=open`, captcha, mots de passe fuités refusés) : un compte ne donne accès à rien de fermé.
`SIGNUP=invite` remet l'inscription sur invitation.

**Accès aux apps** (le cœur du modèle) :

- **règle par app** : ouverte (tout compte valide, accès noté à la première venue), sur invitation, sur demande (bouton
  « Demander l'accès », un admin accepte ou refuse, e-mail à l'acceptation), admins seulement, fermée ; exigences
  (adresse vérifiée, 2FA) ; qui invite (membres dans un quota par semaine, ou admins de l'app) ; durée d'un accès donné
  par invitation ; conservation de l'activité ;
- **accès accordés** (`app_grants`) : un compte, une app, un **rôle dans l'app** (`user` / `admin`, distinct du rôle de
  CONNECT.), une origine (invitation, admin, demande, reprise, app ouverte), une fin éventuelle ; les admins de CONNECT.
  entrent partout (sauf app fermée) avec le rôle que l'app leur donne ;
- **groupes** (Famille, Amis…) : accès en bloc à des apps (avec un rôle) ; liste transmise aux apps (`groups`) ;
- **invitations** = clés qui ouvrent une ou plusieurs apps (rôle, groupe, 1 à 100 utilisations, durée d'accès réservés
  aux admins de l'app), page publique `/invite/<clé>` (créer un compte ou l'ajouter à un compte existant) ; clés
  `d1.…` de DISTRACT reprises ;
- l'accès est contrôlé à l'autorisation, à l'appairage, **à la délivrance de chaque jeton** et à chaque renouvellement ;
  un accès retiré ou expiré coupe les jetons de l'app et prévient les apps maison ;
- revendications du jeton d'identité : `role` (CONNECT.), `app_role` (app qui demande), `groups`.

**Apps maison** (`SERVICE_APPS`, ex. DISTRACT) : API de service par app (`/api/service/*`, jeton `SERVICE_TOKEN_<ID>`) :
copie des comptes avec leur accès, administration de l'accès à l'app au nom d'un de ses admins, invitations au nom d'un
compte, QR validés depuis l'app, lecture d'une session (`sid` : fin d'un accès prêté, date de connexion), **activité**
des utilisateurs ; **événements signés** vers l'app (`EVENT_HOOK_<ID>`, HMAC du jeton, file SQLite `rp_events`, ordre
gardé, nouvel essai jusqu'à 7 jours) : compte créé / modifié (avec son accès), supprimé, accès à couper.

**Activité** : chaque app envoie ce que font ses utilisateurs ; « Activité » du compte, fiche d'un compte et
« Activité des apps » pour les admins.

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
de navigateur et apps), Apps (mes apps et rôle, apps à rejoindre ou à demander, autorisations), Activité (journal du
compte et activité dans les apps), Invitations (utiliser une clé, inviter à des apps).

**Administration** (`/admin`, rôle admin) : tableau de bord, comptes (rôle, mot de passe, sessions, suspension,
suppression, 2FA, passkeys, appareils, accès aux apps, groupes, activité), apps clientes (création, adresses de retour,
secret renouvelé, règle d'accès, comptes et groupes admis, demandes, consentement, suppression), groupes, demandes
d'accès, invitations, activité des apps, journal complet (connexions, échecs, actions sensibles ; gardé un an).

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
| `Dockerfile` | Image de production (node 22.23 bookworm-slim, données dans `/data`, santé sur `/api/health`) |
| `deploy/` | `deploy.sh` (construction de l'image sur le CT 212 et mise en service), `connect.env.example` |

Données : `/srv/connect/data/connect.db` sur le CT 212 (SQLite WAL, monté en `/data`), copie chaque nuit à 04:20 dans
`/srv/connect/backups` (14 gardées, conteneur `connect-backup`), puis restic vers la Storage Box et PBS de la VM.
Configuration : `/srv/stacks/connect/connect.env` (secrets ; chiffrée avec SOPS dans `infra-inferi`, jamais ici ;
toutes les variables sont documentées dans `deploy/connect.env.example`). Images : `connect:<révision>`, 3 gardées.

## Commandes

```bash
npm ci
npm run check            # TypeScript serveur et web
npm run build            # web/dist + server/dist
npm run brand            # régénère le logo et les icônes

# Développement : serveur sur 3100, Vite sur 5174 (proxy /api)
npm run dev:server
npm run dev:web

# Mise en service : image construite sur le CT 212 depuis le commit courant, retour arrière si la santé échoue.
# Reporter ensuite le tag affiché dans infra-inferi/stacks/connect/connect/compose.yaml.
./deploy/deploy.sh                    # cible par défaut root@192.168.1.212

# Journaux (ou Komodo › Stacks › connect)
ssh root@192.168.1.212 docker logs -f connect
```

Administration en ligne de commande, sur le CT 212 (`connect-cli` = `docker exec -it connect node server/dist/index.js`) :

```bash
connect-cli create-user <email> <nom> [--admin]      # mot de passe demandé au clavier
connect-cli set-password <email>
connect-cli set-role <email> <user|admin>
connect-cli invite [--email x] [--note y]
connect-cli create-client <nom> <web|public|device> <adresse de retour>… [--id identifiant] [--uri adresse] [--icon adresse] [--skip-consent] [--logout adresse]… [--mode invite]
connect-cli create-user <email> <nom> --no-password [--google <identifiant>] [--unverified]   # reprise d'une autre app, sans e-mail
connect-cli rename-client <client_id> <id-lisible>          # avant tout jeton (ex. distract)
connect-cli attach-client <client_id> <app>                 # même app : une règle, un accès, une ligne (ex. organize-desktop organize)
connect-cli list-clients
connect-cli policy <app> <open|invite|request|admins|closed>
connect-cli grant <email> <app> [user|admin]   ·   connect-cli revoke <email> <app>
connect-cli invite [--app id]… [--admin] [--uses n] [--email x] [--note y]
connect-cli import-distract <distract.db> [--secret-file fichier] [--client distract]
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

- **https://connect.inferi.fr** : Cloudflare → Freebox → Zoraxy (CT 210) → `192.168.1.212:3100` (conteneur `connect`).
- Env : `CONNECT_URL=https://connect.inferi.fr` (cookies `Secure`), `TRUST_PROXY=192.168.1.210`
  (Zoraxy ; fixé par la stack),
  `ALLOW_HTTP_REDIRECT_HOSTS` vide. hCaptcha, Discord, Google et SMTP reprennent les identifiants de DISTRACT
  (expéditeur affiché « CONNECT. ») ; état avant la mise en prod gardé dans `/etc/connect/connect.env.avant-prod`.
- Événements vers les apps : ils partent de 192.168.1.212 (le CT 212). DISTRACT les accepte via
  `CONNECT_EVENTS_FROM=192.168.1.212` ; toute nouvelle app à webhook doit accepter cette adresse.
- Ancienne machine (CT 107, 192.168.1.25, service systemd) arrêtée le 2026-12-12, gardée une semaine pour retour arrière.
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
passe changé dans DISTRACT ne suit pas. Copie de la base : `better-sqlite3 .backup()` sur le serveur de DISTRACT
(`ssh root@192.168.1.4`, `/usr/local/bin/node`), envoyée avec `/var/lib/distract/auth.secret` (pour la 2FA) dans
`/srv/connect/data/import/` sur le CT 212 (0700, uid 1000 : c'est le `/data` du conteneur), puis
`connect-cli import-distract /data/import/distract.db --secret-file /data/import/auth.secret` ; supprimer le dossier
après l'import. (Avant le 2026-12-12 : `/var/lib/connect/import` sur l'ancien CT 107.)

## DISTRACT client de CONNECT. (2026-11-27)

- App `distract` (web, de confiance, sur invitation) : retour `https://distract.inferi.fr/api/auth/connect/callback`,
  retour après déconnexion `https://distract.inferi.fr/login?out=1`. `SERVICE_APPS=distract`,
  `EVENT_HOOK_DISTRACT=http://192.168.1.4:3000/internal/connect/events` (réseau local, sans proxy), `QR_CLIENTS=distract`,
  App Links des QR (`ANDROID_APP_PACKAGES`, `ANDROID_CERT_SHA256`).
- Les 66 comptes de DISTRACT ont un accès « reprise » (admins de DISTRACT = admins de l'app), ses invitations en cours
  restent valables. DISTRACT garde une copie des comptes (événements + rattrapage) et envoie l'activité.
