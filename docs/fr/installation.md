# Installation

[English](../installation.md)

## Avec Docker (recommandé)

Prérequis : Docker avec Compose v2.

```bash
git clone https://github.com/open-pokko/open-pokko.git && cd open-pokko
cp .env.example .env      # facultatif
docker compose up -d
```

Au premier lancement, le conteneur copie le code, installe les dépendances et compile (quelques
minutes, suis avec `docker compose logs -f`), puis Open-Pokko écoute sur http://localhost:3000.

- Les données (base SQLite, clé de chiffrement) vivent dans le volume `pokko-data`, monté sur `/data`.
- Le code et les builds vivent dans le volume `pokko-app`.
- Le conteneur redémarre tout seul (`restart: unless-stopped`) et expose un healthcheck.
- Le serveur tourne avec l'utilisateur non privilégié `node`.
- Seul le code **commité** est déployé : le conteneur clone le dossier `.git`.

Commandes utiles :

```bash
docker compose logs -f pokko     # journaux (compilation, bots, erreurs)
docker compose ps                 # état et healthcheck
docker compose down               # arrêter (les données restent dans les volumes)
```

### Recherche web

Compose lance aussi [SearXNG](https://docs.searxng.org/), un moteur de recherche libre qui sert à
l'outil `web_search` des Poks. Pas de clé d'API, aucun port publié. Ses réglages sont dans
`searxng/settings.yml`.

Sur une installation existante : `git pull && docker compose up -d --build`.

### La maison des Poks

**La maison** (dans le menu, pour l'administrateur) montre tout ce qui tourne autour d'Open-Pokko, dit si ça marche, et quoi faire sinon : l'app, la voix, les notes, les terriers, tes ordinateurs et les messageries.

Elle installe aussi la voix ([Pokko Chirp](voice.md)) et les notes ([Pokko Den](connectors.md#mémoire--pokko-den)) en un clic. Pour l'autoriser, mets `COMPOSE_PROFILES=burrows` dans `.env`, puis `docker compose up -d`. Sans ça, elle donne les commandes à copier.

- Seul un administrateur peut installer, arrêter ou désinstaller. Les Poks ne le peuvent pas.
- Aucun port n'est ouvert, et les terriers ne voient ni la voix ni les notes : chacune a son réseau (`voice`, `notes`), créé par Compose. Celui des notes n'a pas accès à Internet.
- Désinstaller n'efface pas tes notes : elles restent dans leur volume (`pokko-den-notes`). Réinstalle, et tes Poks les retrouvent.
- Un Chirp ou un Den que tu as lancé toi-même est reconnu, et jamais modifié.
- Qui contrôle Docker contrôle la machine : protège bien ton compte administrateur.

Sur une installation existante, une seule fois, pour créer les deux réseaux : `git pull && docker compose up -d`.

### Mettre à jour

**Automatiquement** : mets `POKKO_AUTO_UPDATE=1` dans `.env` puis `docker compose up -d`. Toutes les 6 heures, s'il y a du nouveau, il se met à jour sans coupure (une mise à jour qui échoue laisse la version en ligne tranquille).

**Depuis l'app, sans coupure** : Réglages → Instance → Mises à jour → **Mettre à jour**. Le conteneur fait le
`git pull`, compile à côté de la version en ligne, puis bascule (détail dans
[la section suivante](#héberger-avec-mises-à-jour-à-chaud)).

Si le dépôt est privé, le conteneur a besoin d'un token GitHub en lecture seule
(Settings → Developer settings → Fine-grained tokens, permission « Contents: Read ») :

```bash
echo "POKKO_GIT_TOKEN=github_pat_..." >> .env
docker compose up -d
```

**Depuis l'hôte** (avec une courte coupure) : `git pull && docker compose restart`.

`docker compose up -d --build` n'est utile que si `web/Dockerfile`, `web/docker-entrypoint.sh` ou
`docker-compose.yml` ont changé.

### Sauvegarder

Sauvegarde tout le volume : sans `secret.key` (ou sans ta variable `POKKO_SECRET`), les tokens et
clés API enregistrés sont illisibles.

```bash
docker run --rm -v open-pokko_pokko-data:/data -v "$PWD":/backup busybox \
  tar czf /backup/pokko-data.tgz -C /data .
```

Le nom du volume est préfixé par celui du projet Compose (le dossier) : vérifie-le avec
`docker volume ls`.

Restaurer :

```bash
docker compose down
docker run --rm -v open-pokko_pokko-data:/data -v "$PWD":/backup busybox \
  sh -c "rm -rf /data/* && tar xzf /backup/pokko-data.tgz -C /data"
docker compose up -d
```

## Exposer sur un réseau

Par défaut, le port n'est publié que sur `127.0.0.1` de la machine hôte.

1. **Crée le compte administrateur d'abord** : le premier compte créé devient admin.
2. Place Open-Pokko derrière un reverse proxy HTTPS. Exemple avec Caddy :

   ```
   pokko.example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

3. Ou publie directement sur le réseau avec `POKKO_BIND=0.0.0.0` dans `.env` (déconseillé sans HTTPS).

Les inscriptions peuvent être fermées dans Réglages → Instance.

## Héberger avec mises à jour à chaud

Pour un serveur qui se met à jour depuis l'app sans coupure, lance Open-Pokko avec son superviseur,
depuis un clone git du dépôt :

```bash
cd web
npm ci
PORT=3000 npm run serve       # POKKO_HOST=0.0.0.0 pour écouter sur le réseau
# Windows, dans PowerShell : $env:PORT=3000; npm run serve
```

Le superviseur garde le port ouvert et relaie les requêtes vers le serveur Next en cours. Dans
**Réglages → Instance → Mises à jour**, un admin voit les nouveautés du dépôt et clique sur **Mettre à jour** :

1. `git pull --ff-only` sur la branche suivie ;
2. `npm ci`, seulement si `package.json` ou `package-lock.json` ont changé ;
3. `next build`, copié dans `web/.releases/<commit>` : la version en ligne n'est pas touchée ;
4. la nouvelle version démarre à côté, bots Discord en veille ;
5. l'ancienne coupe ses bots, la nouvelle les reprend et reçoit toutes les nouvelles requêtes ;
6. l'ancienne s'arrête quand ses réponses en cours (flux d'IA) sont terminées.

Si une étape échoue, la version en ligne continue de tourner et le journal s'affiche dans l'app.
Les deux dernières releases sont gardées dans `web/.releases/`. Les données restent dans
`web/data/` (ou `POKKO_DATA_DIR`). Pour démarrer avec le système, fais lancer `npm run serve`
par systemd, pm2 ou équivalent.

Sous Docker, c'est ce même superviseur qui tourne : rien à lancer à la main.

## Sans Docker

Prérequis : Node.js 22.19 ou plus récent (SQLite intégré à Node).

```bash
cd web
npm ci
npm run build
npm start            # http://127.0.0.1:3000
```

Pour développer : `npm run dev`. Les données vont dans `web/data/` (modifiable avec
`POKKO_DATA_DIR`).

Pour un serveur en production sans Docker, le build produit aussi un serveur autonome :

```bash
cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/
HOSTNAME=127.0.0.1 PORT=3000 node .next/standalone/server.js
```

## Sauvegardes

Chaque jour, Open-Pokko copie sa base dans `backups/`, à côté d'elle, et garde les 7 dernières copies. L'administrateur peut aussi en faire une et la télécharger dans **Réglages → Données**. Une conversation effacée reste donc dans ces copies pendant une semaine.

Ces copies sont sur le même disque. Pour en garder ailleurs, branche un serveur (Connecteurs → Serveurs), puis choisis-le dans **Réglages → Données → Copier aussi sur un serveur** : chaque copie y part par SSH, dans `~/open-pokko-backups/`, et les 14 dernières y restent. Si le serveur est éteint, Open-Pokko réessaie toutes les heures. « Avec la clé de chiffrement » envoie aussi `secret.key` : pratique pour tout retrouver, mais qui lit ce dossier peut alors tout lire.

Sans serveur, télécharge une copie de temps en temps, avec le fichier `secret.key` (ou la valeur de `POKKO_SECRET`). Sans cette clé, les clés API et les tokens des bots sont illisibles.

Pour revenir à une copie : arrête Open-Pokko, efface `pokko.db-wal` et `pokko.db-shm` s'ils sont là, remplace `pokko.db` par la copie, vérifie que `secret.key` est toujours à côté, puis relance.
