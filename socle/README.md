# Socle de la suite inferi.fr

Tronc commun des apps branchées sur CONNECT. (DISTRACT, ORGANIZE., et les suivantes). Règles et disposition :
**[GUIDE.md](GUIDE.md)**. Le socle se modifie ici seulement ; chaque app en garde une copie vérifiée.

| Dossier | Contenu |
| --- | --- |
| `web/tokens.css`, `web/theme.css`, `web/fonts.css`, `web/fonts/` | Couleurs, marges, mouvements, correspondance Tailwind 4, surfaces, polices (OFL) |
| `web/ui.tsx` | Composants communs (boutons, pastilles, en-têtes, états, avatar) |
| `web/apps.ts`, `web/SuiteMenu.tsx`, `web/brand/` | Les apps de la suite, leurs adresses et symboles, le lanceur des apps activées |
| `web/nav/`, `web/menu/`, `web/SearchFrame.tsx`, `web/keys.ts`, `web/overlay.ts` | Menu latéral, volet du compte, clic droit, recherche, raccourcis, fermeture par Retour |
| `web/types.ts`, `web/chat/` | Contrat des canaux sociaux et messagerie commune (conversations, amis, fichiers, GIF, contenus des apps) |
| `slint/suite.slint` | Les mêmes couleurs, polices, rayons, couleurs de profil, symboles et accroches des apps pour le bureau Slint (les symboles sont copiés de `web/brand` à la synchro) |
| `sync.mjs`, `check.mjs` | Copie dans une app, et contrôle de la copie |

```bash
node socle/sync.mjs ../ORGANIZE --slint
```

Dans l'app : `node src/socle/check.mjs` (CI, avant un commit) ; `npx tsc -p socle/tsconfig.json` ici pour vérifier le
socle seul. Version : `VERSION`.
