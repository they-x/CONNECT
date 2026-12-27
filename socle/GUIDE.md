# Guide de la suite inferi.fr

Ce guide décrit la façon de faire de DISTRACT, qui sert de référence, et l'impose à toutes les apps de la suite. Il
s'applique aujourd'hui à CONNECT., DISTRACT et ORGANIZE., et demain à toute nouvelle app. Il fixe l'apparence, la
place des éléments, les mots, et la façon dont les apps se branchent sur CONNECT. et se parlent. Le code qui le met en
œuvre vit à côté, dans `socle/web` (sites) et `socle/slint` (apps de bureau).

## 1. La suite : CONNECT. d'abord, les apps branchées dessus

CONNECT. est la base. Il porte tout ce qui concerne la personne plutôt qu'une app :

| CONNECT. fournit | Comment une app s'en sert |
| --- | --- |
| Le compte et la connexion unique | Client OpenID Connect web (`client_secret_basic`, secret dans `Authorization`) et client appareil pour le bureau. Aucun mot de passe local. |
| Les accès aux apps | Les règles d'accès vivent dans CONNECT. (`accessOf`). L'app accepte ou refuse à la connexion et reçoit `accessChanged` / `user.deleted`. |
| Les invitations | Créées dans CONNECT. pour une ou plusieurs apps ; l'app n'en crée pas elle-même. |
| Les canaux sociaux | Amis, conversations, fichiers et notifications communs aux apps d'un même canal (voir `CANAUX.md`). |
| La liste des apps activées | `GET /api/federation/<app>/apps` : les apps que ce compte peut ouvrir, et celles qui partagent son canal. |
| L'activité | Les apps envoient ce que la personne y fait ; CONNECT. l'affiche dans le compte. |

Une app de la suite apporte son métier (films et musique, documents et bases…) et se branche sur ces services. Elle n'en
refait aucun : pas de liste d'amis à elle, pas de messagerie séparée, pas de compte local.

### Ce que l'utilisateur doit sentir

- **Un seul compte** : on se connecte une fois, chaque app reconnaît la personne et ses profils.
- **Les mêmes amis et les mêmes conversations** dans toutes les apps du canal. Un message envoyé depuis ORGANIZE. arrive
  dans DISTRACT, et inversement.
- **Les apps se répondent** : un film ou un titre de DISTRACT, ou une page d'ORGANIZE., partagé dans une
  conversation, s'affiche comme une carte avec son image et s'ouvre dans l'app qui le possède.
- **Le lanceur** : depuis n'importe quelle app, le bouton en grille à côté du logo ouvre les autres apps activées pour ce
  compte, et seulement celles-là.
- **Rien d'inutile** : une fonction qui dépend d'une autre app n'apparaît que si cette app est activée.

### Brancher une nouvelle app

1. Déclarer l'app dans CONNECT. : client web, et client appareil s'il y a une app de bureau. Ajouter l'adresse de retour
   et l'adresse de déconnexion, et choisir la règle d'accès.
2. Ajouter l'app dans `socle/web/apps.ts` : identifiant, nom, ce qu'elle fait en quelques mots, adresse et symbole.
   Ajouter ensuite ses genres de contenus dans `types.ts` et `chat/media.ts`, puis côté serveur dans
   `server/channel/social/chat.ts` (`PAGE`, `cleanMedia`).
3. Copier le socle dans l'app : `node socle/sync.mjs ../<app> [--slint]`.
4. Côté serveur, relayer le canal social du profil choisi. Le navigateur ne voit jamais un secret de l'app.
5. Poser la coquille commune (section 3), le lanceur, la page Messages et la recherche unique.

## 2. Identité visuelle

- **Couleurs** : noir `#000000` pour le fond, blanc pour le texte, rouge de la flamme `#E52222` pour l'accent et l'action
  principale, avec du texte blanc dessus. Les gris viennent de l'opacité du blanc : 62 % pour le texte secondaire, 42 %
  pour le texte discret, 12 % et 24 % pour les traits. Les valeurs vivent seulement dans `socle/web/tokens.css` et
  `socle/slint/suite.slint`. Une app n'écrit aucune couleur en dur.
- **Polices** :
  - Doto, en matrice de points, pour les titres de page en capitales et les titres de section.
  - Space Mono en capitales espacées pour les étiquettes (`.mono-label`).
  - Inter pour le texte.
  - Elles sont servies avec l'app (`socle/web/fonts`), jamais par un service tiers.
- **Fond** : la trame de points (`--dot`, pas de 22 px) sur le noir.
- **Surfaces** : plates, avec un trait fin (`.glass`, `.glass-float`). Ni ombre, ni dégradé, ni verre dépoli, sauf pour un
  voile posé sur du contenu (`.glass-overlay`).
- **Rayons** : 10 px pour une surface, 8 px pour un bouton, une pastille ou un champ, 6 px pour un petit élément. Le
  rond est réservé aux avatars et aux boutons à icône.
- **État actif** : pilule blanche avec le texte noir (`Chip active`). Un lien du menu actif prend un point rouge.
- **Mouvement** : `--ease-smooth` pour les ouvertures, 150 ms pour les survols, et rien si l'appareil demande moins
  d'animations.
- **Marques** :
  - Le nom est en capitales larges très grasses. CONNECT. et ORGANIZE. finissent par un point rouge.
  - Chaque app a un symbole en trame de points : la flamme de 141 points pour DISTRACT, deux anneaux pour CONNECT., une
    page à puces pour ORGANIZE., une fusée pour LAUNCH.
  - Chaque dépôt garde ses sources dans `brand/`, et le socle garde une copie des symboles pour le lanceur.

## 3. Disposition : chaque chose à la même place, dans chaque app

### Coquille

- **Menu latéral flottant à gauche** (`SuiteNav`, à partir de 768 px) :
  - Décollé de 12 px des bords (`--nav-gap`), rayon 10 px, trait fin, fond `#0b0b0b`.
  - Ouvert (268 px) ou replié en rail d'icônes (76 px) ; le bouton à chevrons et la touche M font de même. Le choix est gardé.
  - `SuiteNav` pose `--nav-w` : sa largeur, marge gauche comprise, et 0 sur téléphone. Le contenu se décale de cette valeur.
- **En haut du menu** :
  - Le symbole et le nom de l'app, qui ramènent à l'accueil.
  - Le lanceur de la suite (`SuiteMenu`) juste à côté.
  - Dessous, le champ de recherche unique : ⌘K ou « / ».
- **Au milieu du menu** : les sections de l'app, avec leur titre en étiquette mono. Les onglets d'un module vivent ici,
  jamais dans une rangée de boutons en haut de page qui répéterait le menu.
- **En bas du menu** : la personne (avatar, nom, une ligne, pastille rouge). Elle ouvre le **volet du compte**
  (`AccountSheet`, 400 px, contre le menu) : onglets « Moi », « Amis » et « Messages », puis dans « Moi » le statut, le
  partage d'activité, les raccourcis (réglages, installer l'app, aide…) et **« Se déconnecter »**, toujours tout en bas.
  CONNECT. n'a pas de messagerie à lui : son volet n'a que « Compte ».
- **Téléphone** (sous 768 px) :
  - Une barre de 60 px en haut, avec dans l'ordre : le bouton du menu, le logo, la recherche et la personne.
  - Le même menu s'ouvre en tiroir à gauche, et il se ferme à chaque changement de page.

### Page

- **Marges** : 56 px sur les côtés, 40 px sous 1280 px et 18 px sous 768 px (`--page-x`). En haut, 36 px, ou 18 px sur
  téléphone (`--page-top`).
- **En-tête** (`PageTitle`), d'une hauteur minimale de 60 px (`--orb`) :
  - Le titre en Doto capitales, 34 px (26 px sur téléphone).
  - Une étiquette mono facultative au-dessus.
  - Les actions transverses à droite : reprendre ailleurs, choix de profil, nouveau.
  - Un bouton retour (fiche, lecteur) se place à gauche du titre.
- **Ordre** : le contenu d'abord, puis les actions, puis les informations secondaires. Une seule action principale
  rouge par écran.
- **Sections** : un titre Doto de 21 px, avec « Tout voir » à droite. Les rangées défilent horizontalement, avec un
  fondu du côté où il reste du contenu.
- **Cartes larges** : le titre et le contexte sont posés sur un voile sombre dans l'image. Les angles sont réservés aux
  badges.

### Messages (toutes les apps du canal)

- La page occupe toute la hauteur : la page elle-même ne défile pas, seules la liste et la conversation défilent.
- **À gauche**, une colonne de 260 à 340 px avec, en tête, « Conversations | Amis » en pilules et « Nouveau message ».
- **À droite**, la conversation :
  - L'en-tête (avatar, nom, @pseudo ou membres, options du groupe).
  - Les messages, avec les jours en séparateur et les bulles regroupées sur 5 minutes.
  - « Vu » sous le dernier message.
- **Bulles** : rouges pour soi, grises pour les autres. Les actions (réagir, répondre, modifier, supprimer) s'ouvrent
  au survol, ou d'un toucher sur téléphone.
- **Saisie** :
  - En bas : trombone, GIF, contenu de l'app, champ de texte, émojis, et le bouton envoyer rouge et rond.
  - On peut glisser-déposer et coller des fichiers ; Entrée envoie, Maj+Entrée va à la ligne.
- Sur téléphone, on voit soit la liste, soit la conversation, avec un retour en haut à gauche.
- **Contenus partagés** :
  - La carte montre l'image, le genre et l'app (si ce n'est pas celle qu'on utilise), le titre et le sous-titre.
  - Elle s'ouvre dans l'app qui possède le contenu, dans un nouvel onglet s'il s'agit d'une autre app.
  - Un titre de musique se lit sur place dans DISTRACT ; ailleurs, le bouton de lecture ouvre DISTRACT.

### Recherche, clic droit et raccourcis

- **Une seule recherche** (`SearchFrame`) : même fenêtre, mêmes touches (⌘K, « / », flèches, Entrée, Échap). Elle couvre les
  pages et tous les contenus de l'app.
- **Clic droit** (`menu/menu.ts`, `ContextMenuHost`) : un objet ouvre ses actions (`contextMenu`), le reste de la page le menu
  général (`generalMenu` : précédent, suivant, actualiser, accueil, rechercher, réglages). Sur un texte sélectionné, une image
  ou un lien, les actions qui vont avec. Un champ de saisie garde ses actions couper, copier, coller. Sur téléphone, le même
  menu s'ouvre en feuille, par un appui long.
- **Raccourcis** (`useSuiteKeys`) : ⌘K et « / » recherchent, M replie le menu. Jamais pendant la saisie.

### Fenêtres et menus

- Tout volet, tiroir ou fenêtre passe par `useOverlay` : le bouton Retour d'Android le ferme au lieu de quitter la page.
- Pas de bouton texte dans une barre ou un contrôle : une icône et son infobulle. Le texte reste dans les menus déroulants et
  sur l'action principale d'une fenêtre.

- Les volets flottants (`.glass-float`) s'ouvrent près de leur bouton.
- Ils se ferment par Échap ou par un clic à côté.
- Une boîte de dialogue est centrée sur un fond assombri (`bg-bg/60`) et porte un nom accessible.
- La croix de fermeture est en haut à droite.

## 4. Composants

Ils sont dans `socle/web/ui.tsx`. Chaque app pose ses propres liens, et le socle ne dépend d'aucun routeur.

| Composant | Usage |
| --- | --- |
| `PillButton` (`primary`) | Action. Rouge pour l'action principale, trait fin pour les autres. Hauteur 48 px, ou 44 px pour `GhostButton`. |
| `IconButton` | Bouton rond à icône, avec un nom accessible obligatoire (`label`). |
| `Chip` | Filtre ou onglet ; pilule blanche quand il est actif. |
| `Badge` | Étiquette : trait fin, rouge, ou plein (`solid`). |
| `Surface` | Surface plate à trait fin. |
| `PageTitle`, `SectionTitle` | En-têtes de page et de section. |
| `Skeleton`, `EmptyState`, `LoadFailed` | États de chargement, liste vide, et erreur avec « Réessayer ». |
| `Avatar` | Photo, ou à défaut l'initiale en Doto sur la couleur du profil (`PROFILE_COLORS`, les mêmes partout). |
| `SuiteMenu` | Lanceur des apps activées. |
| `SuiteNav`, `NavGroup`, `NavItem` | Menu latéral, barre et tiroir du téléphone. `NavItem` prend `to` (page) ou `onClick` (action : ouvrir la boîte de réception…). |
| `AccountSheet`, `SheetIdentity`, `SheetBlock`, `SheetToggle`, `SheetPresence`, `SheetShortcuts`, `SheetActions` | Volet du compte. |
| `SearchFrame` | Fenêtre de recherche. |
| `contextMenu`, `buttonMenu`, `ContextMenuHost`, `PopMenu`, `generalMenu` | Menus : clic droit, bouton « … », page. |
| `useOverlay`, `useSuiteKeys` | Fermeture par Retour, raccourcis communs. |
| `Inbox`, `SheetMessages`, `FriendsList`, `ChatView`, `MediaCard`… | Messagerie commune (`socle/web/chat`), page entière ou dans le volet. `SheetMessages` demande `onExpand` (passer du volet à la page entière). L'app la branche avec `ChatHostProvider`. |

Un composant entre dans le socle dès qu'au moins deux apps en ont besoin, ou dès qu'il porte un contrat entre apps
(messages, contenus, lanceur). Sinon il reste dans son app.

## 5. États : ne jamais laisser l'utilisateur sans réponse

Tout écran prévoit les cas suivants :

- **Le chargement** : un squelette à la forme du contenu. Jamais un « Chargement… » sans fin.
- **L'erreur** : on distingue la panne passagère (« Réessayer »), l'absence de contenu et le refus d'accès.
- **Le hors-ligne et la reprise** : l'app de bureau et le site ORGANIZE. travaillent hors ligne et se resynchronisent.
- **La liste vide** : elle dit quoi faire et propose l'action qui débloque.
- **Les textes longs** : ils sont tronqués avec des points de suspension, et aucun débordement horizontal n'est
  toléré, à aucune largeur.
- **Le changement de profil** : les caches sont isolés par profil (clé de requête qui contient le profil) et la vue est
  recréée.
- **La révocation et la suppression** : un accès retiré se voit à la requête suivante.

## 6. Les mêmes mots partout

- **Le français**, avec tutoiement, phrases courtes et apostrophe typographique (’).
- **Le vocabulaire commun** :
  - Pour la messagerie : « Messages », « Conversations », « Amis », « Nouveau message », « Écrire », « Toi : ».
  - Pour les états : « Réessayer », « Tout voir ».
  - Ailleurs : « S'abonner / Abonné », « Reprendre », « Partager », « Réglages ».
- Un même réglage porte le même libellé sur le site et sur les apps natives.
- **Partager, c'est envoyer l'objet** (carte, image, fichier). Le texte n'est qu'un repli.

## 7. Parité

- Chaque fonction existe sur chaque version où elle a un sens : site large et téléphone, app de bureau, et, pour
  DISTRACT, Android et la TV.
- Elle est faite dans la même tâche, ou notée comme reste à faire (`ROADMAP.md` ou `docs/ARCHITECTURE.md`) et signalée
  dans le compte rendu.
- Une version écartée est citée avec la raison.
- Une fonction n'est finie que partout.
- **Recette de parité** :
  - Mêmes profils et mêmes scénarios.
  - Captures à 390, 1024 et 1440 px, plus le bureau en grande et en petite fenêtre.
  - On vérifie la densité, la hiérarchie, la taille des images, les alignements, les débordements, le contraste et l'ordre des actions.
  - Une compilation seule ne valide rien.

## 8. Façon de travailler (toutes les apps)

- **Réponses, commentaires et commits en français.** Le titre de commit suit la forme « Domaine : description »,
  suivie d'une ligne vide et d'un corps en liste.
- **Une branche par sujet**, avec une PR vers `master`. **Une demande va jusqu'à la production** : l'agent fusionne lui-même
  quand la CI passe, met en service, vérifie, puis prévient (consigne du propriétaire, 2026-12-24).
- **Les versions** sont tenues par chaque dépôt (`versions.json`, `releases/<version>.md`) et indiquées dans `/api/health`.
- **Le déploiement** est autorisé quand il est la suite logique du travail demandé. On vérifie toujours après :
  `/api/health`, les journaux et une page réelle. On déploie depuis une copie propre du commit, jamais depuis un dossier
  qui contient du travail en cours.
- **Les secrets** ne vont jamais dans un dépôt, un client ni la conversation. Ils vivent dans le fichier d'environnement du
  serveur, avec une copie dans `~/inferi-secrets`. Le navigateur ne voit jamais un secret d'app : c'est le serveur de
  l'app qui relaie vers CONNECT.
- **Les tests** :
  - Serveur : `node --test`, sur des bases temporaires et des comptes fictifs.
  - Typage : `tsc` sans erreur.
  - Interface : captures et contrôle des débordements.
  - On ne teste jamais sur la base de production.
- **Mémo du dépôt** (`CLAUDE.md`) : il tient les règles, les procédures et les pièges, et on le met à jour dans la
  même session.

## 9. Le socle lui-même

- **Source unique** : `CONNECT/socle`. On ne modifie jamais la copie d'une app : elle est écrasée à chaque synchro, et
  `node src/socle/check.mjs` refuse une copie modifiée.
- **Copier** : `node socle/sync.mjs ../ORGANIZE --slint`. La commande écrit `src/socle/` (avec les polices),
  `desktop/ui/socle/` (avec `brand/`, les symboles des apps), puis `src/socle/socle.lock.json` (version, révision, empreintes).
- **Importer** (site) :
  `@import 'tailwindcss'; @import './socle/fonts.css'; @import './socle/tokens.css'; @import './socle/theme.css';`
  Si le socle est hors de la racine de Vite (CONNECT.), ajouter `@source '…/socle/web'`, sinon ses classes manquent.
  Les composants s'importent depuis `@/socle`. L'app n'ajoute que ses propres jetons, comme des couleurs
  propres à son métier.
- **Version** : `socle/VERSION`, en version sémantique. Une modification qui casse quelque chose demande une version
  majeure et la mise à jour de toutes les apps dans la foulée.
