# Configuration

[English](../configuration.md)

Presque tout se règle dans l'application (Réglages). Les variables d'environnement ne servent qu'au
déploiement. Avec Docker, mets-les dans `.env` à la racine (modèle : `.env.example`).

## Variables d'environnement

| Variable | Rôle | Défaut |
|---|---|---|
| `POKKO_BIND` | Adresse de l'hôte où publier le port (Docker) | `127.0.0.1` |
| `POKKO_PORT` | Port de l'hôte (Docker) | `3000` |
| `POKKO_SECRET` | Clé de chiffrement des tokens de bots et des clés API | générée dans `secret.key` |
| `POKKO_DATA_DIR` | Dossier de la base SQLite et de la clé | `/data` (Docker), `./data` sinon |
| `POKKO_PUBLIC_URL` | Adresse publique, pour l'aperçu des liens partagés (Discord, Telegram, X…) | adresse de la requête (`Host`, `X-Forwarded-Host/Proto`) |
| `POKKO_SHARE_URL` | Adresse publique de ton instance, pour les [liens de partage des mini-apps](mini-apps.md#la-partager-par-lien), si elle est déjà sur Internet | Tailscale Funnel, port 8443 |
| `COMPOSE_PROFILES` | `tailscale` : lance le conteneur [Tailscale](connectors.md#tailscale). `burrows` : permet d'installer en un clic les [bureaux](computer.md), la voix et les notes. Plusieurs : séparés par des virgules (Docker) | vide |
| `POKKO_TAILSCALE_SOCKET` | Socket de Tailscale | `/var/run/tailscale/tailscaled.sock` ; sous Windows, la commande `tailscale` |
| `POKKO_TAILSCALE_PROXY` | Proxy HTTP de Tailscale ; s'il est donné, l'app peut aussi s'y connecter et le quitter | réglé par Docker |
| `POKKO_APPS_URL` | Adresse d’un autre [catalogue de mini-apps](mini-apps.md#un-autre-catalogue) (son `catalog.json`) | celui d’Open-Pokko |
| `POKKO_APPS_KEY` | Clé publique de ce catalogue | aucune |
| `POKKO_TELEGRAM_API` | Ton propre serveur d'API Telegram | `https://api.telegram.org` |
| `TZ` | Fuseau horaire des dates données aux agents | `Europe/Paris` |
| `POKKO_COMMIT` | Version affichée dans Réglages (argument de build Docker) | commit git, ou `docker` |

### `POKKO_SECRET`

- Vide : une clé aléatoire est créée au premier lancement dans le dossier de données (`secret.key`).
- Renseignée : elle est utilisée telle quelle (génère-la avec `openssl rand -hex 32`).
- **Ne la change pas** sur une instance existante : les secrets déjà enregistrés deviendraient
  illisibles et il faudrait ressaisir tokens et clés API.

## Réglages dans l'application

| Réglage | Où | Qui |
|---|---|---|
| Nom de l'instance, inscriptions ouvertes ou non | Réglages → Instance | admin |
| Fournisseurs IA (URL, clé, modèle par défaut, ordre des secours, limites de débit) | Réglages → Fournisseurs IA | admin |
| Thème (clair, sombre, système), langue | Réglages → Apparence | chacun |
| Agents, bots Telegram et Discord | Réglages → Poks | chacun |
| Consommation de tokens | Réglages → Activité | chacun |
| Export des données, effacement de l’historique | Réglages → Données | chacun |

## Données

Tout est dans le dossier de données :

| Fichier | Contenu |
|---|---|
| `pokko.db` | comptes, sessions, agents, activité, validations, fournisseurs (SQLite) |
| `pokko.db-wal`, `pokko.db-shm` | les dernières écritures, pendant qu'Open-Pokko tourne. Ils disparaissent à l'arrêt : ne copie jamais `pokko.db` sans eux |
| `secret.key` | clé de chiffrement, si `POKKO_SECRET` n'est pas définie |

Les mots de passe sont hachés (scrypt). Les tokens de bots et les clés API sont chiffrés en
AES-256-GCM avec la clé ci-dessus. Les sessions sont des cookies `httpOnly`, `SameSite=Strict`.

## Utilisateurs, admins et badges

Le premier compte créé est admin. Dans **Réglages → Utilisateurs**, un admin voit tous les comptes
(Poks, dernière activité) ; un clic droit sur un compte (ou le bouton ⋯, ou la touche Menu) ouvre :

- **Nommer admin / Retirer l'admin** : on ne peut pas retirer son propre rôle, ni le dernier admin ;
- **Changer le mot de passe** : écris-en un ou génère-le, puis donne-le à la personne ; son compte
  est déconnecté partout. Le tien se change dans **Réglages → Profil**, comme pour tout membre ;
- **Badges décernés** : VIP, Bêta-testeur, Chasseur de bugs, Soutien, OG, Artiste, Légende, Sage ;
- **Copier l'e-mail**.

Les badges s'affichent à côté du nom (réglages, Mon compte). Mon compte montre la
collection complète, badges manquants grisés. En plus du badge **Admin**, certains se gagnent seuls :

| Badge | Condition |
|---|---|
| Fondateur | premier compte de l'instance |
| Pionnier | parmi les dix premiers comptes |
| Bâtisseur / Escouade | 3 Poks ou plus / 5 Poks ou plus |
| Chef d'orchestre | un Pok Leader dans l'équipe |
| Discordien / Messager | un Pok sur Discord / sur Telegram |
| Bavard | plus de 100 messages envoyés |
| Oiseau de nuit | un message entre minuit et 5 h |
| Centrale | plus d'un million de tokens consommés |
| Vétéran | compte de plus de 90 jours |

Les définitions sont dans `web/lib/badges.ts` (glyphes SVG 24×24) ; l'image Admin est
`web/public/badges/staff.png`.

## Langue

Open-Pokko parle français et anglais : l'interface, les notifications, les bots, le Shop et ce que répond le serveur. Il prend la langue du navigateur au premier lancement, puis se change dans Réglages → Apparence. Les Poks répondent dans la langue de ton message.

Pour ajouter une langue : copie `web/lib/i18n/en.ts` (l'interface) et `web/lib/i18n/en-server.ts` (les phrases du serveur) : la clé est le texte français, la valeur sa traduction. Traduis les valeurs, puis déclare la langue dans `LANGUAGES` et `LOADERS` de `web/lib/i18n.ts`, et dans `BOOKS` de `web/lib/server/lang.ts`. Un texte sans traduction reste en français.
