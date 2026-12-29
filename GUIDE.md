# Guide du launcher Astralite

## 1. Mettre les fichiers sur GitHub

1. Crée un compte sur https://github.com, puis un dépôt **public**, par exemple `astralite-launcher`.
2. Envoie-y ce dossier, avec GitHub Desktop par exemple. `node_modules`, `dist`, `serveur` et `.cache` sont exclus automatiquement.
3. Dans `src/config.json`, écris `"githubRepo": "ton-pseudo/astralite-launcher"`.

Le launcher lira alors le dossier `pack/` de la branche `main`. Le dépôt étant public, tout le monde peut télécharger ton mod Astralite.

## 2. Autoriser la connexion Microsoft

1. Va sur https://entra.microsoft.com, puis **Inscriptions d'applications** > **Nouvelle inscription**.
2. Nom : `Astralite Launcher`. Type de comptes : **comptes Microsoft personnels uniquement**.
3. Dans **Authentification**, active **Autoriser les flux clients publics**. Ne crée aucun secret.
4. Copie l'**ID d'application (client)** dans `src/config.json`, champ `microsoftClientId`.
5. Demande l'accès à l'API Minecraft avec le formulaire https://aka.ms/mce-reviewappid. Il demande aussi l'**ID de l'annuaire (locataire)** et un lien vers ton projet : fais donc l'étape 1 avant. Les demandes sont examinées chaque semaine, et en envoyer plusieurs n'accélère rien.

Tant que Microsoft n'a pas accepté la demande, la connexion échoue avec un message qui le signale.

## 3. Ouvrir le serveur

Le dossier `serveur/` contient Java 17, Forge et les mods communs aux deux versions.

1. Lis le contrat de Minecraft (https://aka.ms/MinecraftEULA). Si tu l'acceptes, écris `eula=true` dans `serveur/eula.txt`.
2. Lance `Demarrer le serveur.bat`. Chez un hébergeur, choisis Forge 1.20.1-47.4.32 et envoie les dossiers `mods` et `config`, ainsi que `server.properties`.
3. La liste blanche est activée. Pour autoriser un joueur, tape dans la console : `whitelist add Pseudo`.
4. Ports à ouvrir : **25565 en TCP** pour le jeu, **24454 en UDP** pour le chat vocal.
5. Écris l'adresse du serveur dans `tools/pack.config.json` (`server.address`), puis lance `npm run pack`.

## 4. Changer les mods

1. Modifie l'instance `ta mere` dans CurseForge.
2. Un mod purement visuel doit être ajouté à `detailOnly` dans `tools/pack.config.json`. Un mod client utile aux deux versions va dans `clientOnly`. Tous les autres vont partout, serveur compris.
3. Lance `npm run pack`, puis `npm run server` pour mettre à jour le serveur.
4. Envoie le dossier `pack/` sur GitHub. Les joueurs reçoivent le changement au prochain clic sur Jouer.

Les actualités se modifient dans `pack/news.json`.

## 5. Publier le launcher

1. Augmente `version` dans `package.json`.
2. Lance `npm run dist`.
3. Crée une *release* GitHub nommée `v` suivi de la version, avec le `.exe`, le `.blockmap` et `latest.yml` du dossier `dist/`.

Les launchers déjà installés se mettront à jour seuls. L'installateur n'étant pas signé, Windows affiche un avertissement au premier lancement.

## Commandes

| Commande | Effet |
| --- | --- |
| `npm start` | Ouvre le launcher |
| `npm test` | Lance les tests |
| `npm run pack` | Régénère la liste des fichiers du pack |
| `npm run server` | Met à jour le dossier du serveur |
| `npm run dist` | Crée l'installateur |

Chez les joueurs, tout est rangé dans `%APPDATA%\.astralite`.
