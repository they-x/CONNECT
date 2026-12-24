# Installer la suite They X. chez soi

CONNECT. (comptes et accès), DISTRACT (films, musique, vidéos, direct) et ORGANIZE. (notes, documents, bases), reliés entre
eux. Il faut une machine Linux avec [Docker](https://docs.docker.com/engine/install/), un nom de domaine et les ports 80 et
443 ouverts. Créer trois entrées DNS vers la machine : `connect.`, `distract.` et `organize.` suivies du domaine.

```bash
git clone https://github.com/Lunaris-AC/CONNECT.git && cd CONNECT/deploy/compose
./install.sh
```

Le script demande le domaine, l'e-mail et le mot de passe de l'administrateur, les apps voulues et une clé
[TMDB](https://www.themoviedb.org/settings/api) (gratuite, pour le Cinéma de DISTRACT). Il tire les secrets au hasard,
obtient les certificats, enregistre les apps dans CONNECT. et attend que tout réponde. Il se relance sans risque.

`./install.sh --build` construit les images au lieu de les télécharger : cloner alors `CONNECT`, `DISTRACT` et `ORGANIZE`
côte à côte.

## Fichiers

| Où | Quoi |
|---|---|
| `.env` | domaines et apps installées (`COMPOSE_PROFILES`) |
| `secrets/` | secrets et réglages de chaque app, à sauvegarder |
| volumes `they-x_connect`, `they-x_distract`, `they-x_organize` | données de chaque app, à sauvegarder |

Réglages facultatifs, à ajouter dans `secrets/<app>.env` : [CONNECT.](../connect.env.example), `deploy/ENV.md` de DISTRACT et
d'ORGANIZE.

## Tous les jours

```bash
./install.sh                                      # mettre à jour
docker compose logs -f connect                    # journaux d'une app
docker compose exec connect node server/dist/index.js invite --app distract --app organize   # inviter quelqu'un
```

Messages communs aux apps : Administration › Canaux sociaux de CONNECT., puis `CONNECT_SOCIAL_CHANNEL` dans
`secrets/distract.env` ([CANAUX.md](../../CANAUX.md)).

Applications de bureau et mobiles : « Autre serveur » à l'écran de connexion, puis l'adresse de DISTRACT ou d'ORGANIZE.

DISTRACT seul, sans CONNECT. : dépôt DISTRACT, `deploy/compose`.
