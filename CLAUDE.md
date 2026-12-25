# CLAUDE.md — CONNECT.

Mémo de travail pour Claude : règles, procédures et pièges. **À tenir à jour** dans la même session dès qu'une
procédure, une adresse ou un piège change. Fonctionnement et commandes : `README.md`.

## Règles de travail

- **Toujours répondre en français.** Commentaires de code et messages de commit en français aussi (titre, corps en liste).
- Dépôt **séparé de DISTRACT** (`they-x/DISTRACT`) : CONNECT. a sa machine, sa base et ses secrets. DISTRACT en sera
  un client OIDC comme les autres ; rien de DISTRACT n'est importé ici (copies assumées : `clientIp.ts`, `HCaptcha.tsx`).
- **Une demande va jusqu'à la production** (consigne du propriétaire, 2026-12-24, tous les dépôts they-x) : une branche par sujet,
  PR vers `master`, puis Claude **fusionne lui-même** dès que la CI passe, met en service, vérifie et prévient quand c'est en
  ligne. Pas d'arrêt à la PR, pas de confirmation à chaque étape. Il ne s'arrête que pour un vrai blocage ou une perte de
  données sans retour possible.
- **Déployer** : fin normale de chaque demande, avec `./deploy/deploy.sh` (image construite
  sur le CT 212, retour arrière si `/api/health` échoue) ; vérifier les journaux après et reporter le tag d'image dans
  `infra-inferi/stacks/connect/connect/compose.yaml`.
- **Secrets** : jamais dans le dépôt, le front ou le chat. Ils vivent dans `/srv/stacks/connect/connect.env` sur le CT 212
  (chiffrés avec SOPS dans `infra-inferi`) ; Claude
  peut le lire pour vérifier une configuration sans afficher les valeurs.
- Ne jamais se connecter ni créer de compte avec des mots de passe fournis par l'utilisateur. Le premier admin est créé
  par le propriétaire (`connect-cli create-user … --admin`).
- En production sur **https://connect.inferi.fr** depuis le 2026-11-26 (Zoraxy, CT 210, depuis le 2026-12-18) avec
  les comptes repris de DISTRACT : toute mise en service touche de vrais comptes. Domaine, Freebox et Cloudflare = le
  propriétaire.
- Identité visuelle = celle de DISTRACT (noir `#0A0A0A`, blanc, rouge `#E52222`, Doto / Space Mono / Inter, trame de
  points, surfaces plates à trait fin, pilule blanche active). Logo : `brand/make.py` (`npm run brand`).

- **Socle de la suite** (`socle/`) : tronc commun de toutes les apps branchées sur CONNECT. (jetons, polices, thème,
  composants, lanceur, messagerie, Slint). Il se modifie **ici seulement**, puis se recopie dans chaque app
  (`node socle/sync.mjs ../<APP> [--slint]`) ; une app ne touche jamais sa copie (`check.mjs`). Guide : `socle/GUIDE.md`.
  Le site de CONNECT. l'importe aussi (`web/src/index.css`). Vérifier : `npx tsc -p socle/tsconfig.json`.
- Lanceur des apps (`suiteApps`, `server/src/social.ts`) : `GET /api/federation/<app>/apps` (ORGANIZE.), `GET /api/service/users/<id>/suite`
  (apps maison à jeton, DISTRACT) et `GET /api/me/suite` (CONNECT.).

## Infra

- Conteneur `connect` sur le **CT 212 `connect`** (pve4, 192.168.1.212, `ssh root@192.168.1.212`), stack
  `infra-inferi/stacks/connect/connect` (Komodo), depuis le 2026-12-18 (avant : VM apps). Image `connect:<révision>`
  (Dockerfile), utilisateur node (uid 1000), port 3100 publié sur 192.168.1.212, ouvert au seul Zoraxy (192.168.1.210). Base `/srv/connect/data/connect.db` (SQLite WAL, `/data` dans le conteneur), copie 04:20 dans
  `/srv/connect/backups` (conteneur `connect-backup`, 14 gardées).
- **Une app = une ligne** : un site (avec secret) et son app native (sans secret) sont deux inscriptions OIDC d'une même app ;
  `connect-cli attach-client <client_id> <app>` rattache la seconde (`app_parts`), l'app porte seule règle, accès et nom.
- CLI : `connect-cli …` sur le CT 212 (= `docker exec -it connect node server/dist/index.js …`).
- Lire la base : `sudo docker exec connect node -e 'const D=require("better-sqlite3"); …'` (`{readonly:true}`).

## Vérifier

```bash
npm run check && npm run build && node --test server/*.test.mjs
```

La CI (`.github/workflows/build.yml`, runner `connect-1` du CT 209, étiquette `connect-linux`) fait les mêmes contrôles
sur chaque PR. Elle ne met rien en service. Suite installable chez n'importe qui : `deploy/compose/`.

Tests de bout en bout (scripts de session, hors dépôt) : conteneur jetable sur le CT 212, même image
(`docker run --rm --name connect-test -p 127.0.0.1:3101:3100 -v <dossier vide>:/data`, `CONNECT_URL=http://localhost:3101`,
`AUTH_SECRET` jetable, `ALLOW_HTTP_REDIRECT_HOSTS=127.0.0.1`), admin de test créé par le CLI dans cette base, tunnel
`ssh -N -L 3101:127.0.0.1:3101 root@192.168.1.212`. Interface : puppeteer-core +
chrome-headless-shell, authentificateur WebAuthn virtuel par CDP. Tout arrêter et supprimer à la fin. Ne jamais lancer ces tests sur la base de prod.

Tests croisés avec DISTRACT (instances :3101 / :3198, copies des bases) : voir le `CLAUDE.md` de DISTRACT
(« CONNECT. »).

Contrôle de la prod sans compte : `/api/health`, découverte, widget hCaptcha, URL d'autorisation Google / Discord
(Google refuse d'emblée une adresse de retour non déclarée ; Discord seulement après connexion).

## Pièges

- Émetteur = `<CONNECT_URL>/api/auth` : changer `CONNECT_URL` invalide les jetons émis et les passkeys.
- `TRUST_PROXY` (fixé par la stack) = Zoraxy (`192.168.1.210`) ; sans le bon proxy, les IP clientes deviennent fausses (limites de débit).
- Événements vers les apps : source 192.168.1.212 (`CONNECT_EVENTS_FROM` côté DISTRACT).
- Env : écrire les valeurs sans les afficher (fusion par script, sauvegarde `.avant-…`) ; le fichier reste `root:connect` 640.
- Client OIDC *web* : retour https obligatoire ; http seulement pour les hôtes de `ALLOW_HTTP_REDIRECT_HOSTS` (essais).
- Une app à secret s'identifie dans `Authorization`, pas dans le corps : dans un hook de `/oauth2/token`, lire l'app sur
  la ligne du jeton, jamais `body.client_id`.
- Appairage par code : la page `/device` doit appeler `GET /api/auth/device?user_code=` avec la session avant
  `/device/approve` (« Device code has not been claimed ») ; interrogation toutes les 5 s au moins (`slow_down`).
- `/oauth2/authorize` appelé par `fetch` répond `{redirect, url}` en JSON, pas en 302.
- `twoFactor.enable` : passer `method: 'totp'` ; `unlinkAccount` prend `accountId` (id de la ligne `account`).
- `adminCreateOAuthClient` / `adminUpdateOAuthClient` sont réservés au serveur et exigent en plus la session d'un admin (1.7.28).
- Connexion et déconnexion rechargent la page entière (`location.replace`) : sinon l'ancienne session survit dans le cache.
- Tests d'interface : `innerText` renvoie les étiquettes `mono-label` en capitales (comparer sans la casse).
- npm 11 : scripts d'installation autorisés dans `allowScripts` de `package.json` (better-sqlite3, esbuild).
- Service : `RestrictAddressFamilies` doit garder `AF_NETLINK` (sinon `uv_interface_addresses` plante au démarrage).
- Fichiers écrits par Python sous Windows = CRLF : un script shell envoyé à la VM casse. Normaliser en LF.
- **Reprise d'une autorisation après connexion** : le fournisseur OIDC rappelle l'autorisation en interne, sans repasser
  par les hooks de `/oauth2/authorize` (droits, QR). D'où le contrôle d'accès à la délivrance des jetons (hook « after »
  de `/oauth2/token`), `accessAfterLogin` (page « Accès refusé » au lieu du retour à l'app) et le contrôle de
  `oauth_query` dans `/connect/qr-claim`. Toute nouvelle règle d'accès doit vivre dans `accessOf` (access.ts).
- Better Auth 1.7.28 : `adminCreateOAuthClient` exige la session d'un admin ; le CLI en ouvre une éphémère (cookie signé
  par `serializeSignedCookie` de better-call) et la ferme ensuite.
- `/oauth2/authorize` répond en JSON si la requête n'a pas l'air d'une navigation : `fetch` de Node impose
  `sec-fetch-mode: cors` (tests : passer par `node:http`).
- Événements vers les apps : émis dans la transaction en cours (`rp_events`), envoyés par le serveur ; ceux du CLI
  partent au tour suivant du serveur (≤ 15 s). `accessChanged` / `policyChanged` (effects.ts) après tout changement
  d'accès (jetons coupés, apps prévenues) : ne jamais modifier `app_grants`, groupes ou règles sans eux.
- Ids des comptes : SQLite réattribue l'id du dernier compte supprimé. DISTRACT supprime sa copie à l'événement
  `user.deleted` (et au rattrapage) : un nouvel inscrit ne peut pas hériter de données.
- Limite de débit en base (`rateLimit`) : 10 connexions / 5 min par adresse ; en test, vider la table entre deux passes.

## Canaux sociaux et invitations
Voir CANAUX.md pour les routes de service, les droits et la migration. Compiler le moteur de server/channel avec npm run build:server et lancer node --test server/social.test.mjs. Le retour après une invitation DISTRACT seule exige le client actif et son adresse de retour enregistrée. Identité visuelle de référence Horizon dans Canva, tracé Canva de référence dans brand/wordmark.svg. Régénérer les copies et aperçus avec uv run --with pillow --with resvg-py brand/make.py.
