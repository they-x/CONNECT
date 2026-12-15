# Canaux sociaux

CONNECT héberge les amitiés, demandes, blocages, préférences sociales, notifications, conversations privées et de groupe, messages, réponses, réactions, fichiers et événements temps réel. Le moteur dans server/channel reprend le code de DISTRACT. server/build-channel.mjs le transforme en fabrique isolée par canal. Relancer npm run build:server avant de démarrer en développement. Chaque espace a son propre dossier DATA_DIR/channels/<clé> avec social.db et chat-files. Le serveur lit les appartenances dans la base principale à chaque requête.

## Affectation

Dans Administration › Canaux sociaux, créer par exemple cle1. Choisir distract comme application principale et cocher les autres services autorisés. Le rôle principal est fixe. Une application n’appartient qu’à un canal à la fois. Les profils peuvent être membres de plusieurs espaces distincts. Un nouvel accès donne accès à l’historique de ce profil dans le canal. Une révocation est effective à la requête suivante et sous une minute pour une connexion ouverte.

Seuls les clients OIDC actifs et déclarés dans SERVICE_APPS avec un jeton distinct apparaissent. La clé de canal n’est pas une preuve d’identité. Les services liés sont de confiance et peuvent agir pour leurs utilisateurs. Ne jamais transmettre un jeton de service au navigateur. Après authentification, le serveur de l’application déduit le sujet CONNECT du compte et vérifie le profil sélectionné. CONNECT vérifie à nouveau les droits de l’application, le canal et le propriétaire du profil.

## Intégration serveur

- Utiliser /api/service/social avec Authorization Bearer, X-Social-Channel et X-Connect-User. GET /profiles liste les profils du compte. Sélection explicite si plusieurs profils existent.
- Ajouter X-Connect-Profile pour les requêtes de profil. Seule l’application principale transmet aussi X-Connect-Person, l’objet JSON name, color, created encodé en base64url. Un identifiant réutilisé avec une autre date de création est rejeté.
- Garder les chemins et méthodes du contrat DISTRACT sous ce préfixe. GET /me, /friends, /chats, /notifications et /chats/<id>/messages. POST /friends avec handle, /friends/<id>/accept, /chats avec members et éventuellement title, /chats/<id>/messages avec body, fichiers ou replyTo. WebSocket /ws avec les mêmes en-têtes. Charger les fichiers par POST binaire sur /chats/<id>/files, 80 Mio au maximum.
- Le serveur principal peut lire /graph pour calculer les suggestions locales et /inventory pour l’accès aux données personnelles. Le site CONNECT passe par la session personnelle sous /api/me/social et exige une connexion complète.
- Test avec node --test server/social.test.mjs. Le test utilise des comptes fictifs, un contrôle d’accès simulé et les vraies routes du moteur. Il vérifie deux applications dans un canal, un second canal, les profils, les demandes, les groupes, les réactions, les événements WebSocket, le blocage et le retrait d’une application.

## Première migration

Préparer les sauvegardes des deux services. Suspendre les écritures sociales avant l’export final. Exécuter le script deploy/export-social.py de DISTRACT sur son dossier de données, sans option pour une simulation. Avec --destination vers un dossier neuf, vérifier READY, les décomptes et les empreintes des fichiers. Contrôler que les identifiants de comptes correspondent aux sujets CONNECT. Copier le répertoire validé dans un canal encore absent avant toute ouverture du canal. Ne jamais écraser un espace actif.

Associer les applications dans CONNECT puis activer CONNECT_SOCIAL_CHANNEL sur DISTRACT. Tester deux profils, messages privés, fichiers, notifications et lecture depuis chaque application avant de rouvrir les écritures. En cas d’échec avant réouverture, retirer la variable et restaurer le service local. Après toute écriture dans CONNECT, figer les deux côtés et réconcilier les nouveaux messages avant un retour en arrière. Les conversations de support et de visionnage collectif restent liées à leurs objets DISTRACT.

La suppression et le changement de propriétaire d’un profil, la distribution des notifications push hors ligne et la reprise de l’historique en conditions réelles restent à valider avant production. Les fichiers sont traités en mémoire par le relais HTTP de CONNECT. Vérifier la concurrence et les limites de mémoire avant ouverture à grande échelle.
