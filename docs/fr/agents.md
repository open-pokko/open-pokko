# Agents et IA

[English](../agents.md)

## Âmes

L'âme est le rôle du Pok. Elle ajoute des consignes fixes au prompt système ; les instructions que
tu écris restent sa personnalité. Toutes demandent un fournisseur IA.

| Groupe | Âme | Rôle |
|---|---|---|
| Au quotidien | Assistant | Répond aux questions et aide sur à peu près tout. |
| Au quotidien | Chercheur | Cherche sur le web, lit les pages et cite ses sources. |
| Au quotidien | Rédacteur | Écrit, corrige et reformule en gardant la voix de l'auteur. |
| Au quotidien | Organisateur | Retient les habitudes, programme les rappels, découpe les projets. |
| Équipe | Leader | Consulte les collègues utiles, les fait débattre, puis donne l'avis de chacun, sa décision et son niveau de confiance. |
| Équipe | Avocat du diable | Cherche les failles de chaque idée ; utile dans un débat. |
| Conversation | Pédagogue | Explique les notions simplement, avec un exemple. |
| Conversation | Juste un Pok | Pas d'outils : il discute. |

Chaque Pok peut aussi avoir son propre modèle.

## Apparence

L'avatar se compose dans le formulaire du Pok ; chaque option est prévisualisée sur le Pok
lui-même, et **Au hasard** tire une combinaison complète.

| Élément | Choix |
|---|---|
| Couleur | 16 teintes proposées, ou n'importe quelle couleur (pipette) |
| Forme | Arrondi, Carré, Rond, Hexagone, Feuille |
| Yeux | Gélules, Points, Grands yeux, Paisibles, Visière, Pixels, Cyclope, Clin d'œil |
| Bouche | Aucune, Sourire, Rieur, Neutre, Surpris, Chat, Narquois |
| Motif | Uni, Dégradé, Bicolore, Rayures, Pois, Halo |
| Accessoire | Lunettes, Antenne, Casquette, Casque audio, Couronne, Auréole, Cornes, Nœud, Monocle, Moustache, Bandeau, Bonnet, Écharpe |
| Bannière | Portrait, Foule, Horizon, Ondes, Grille, Sobre : dessinées avec le visage et la couleur du Pok |

Les yeux suivent l'état du Pok (il cligne, réfléchit, consulte ses outils). Sur Discord, l'avatar,
la bannière de profil et la couleur du rôle du bot suivent l'apparence (voir [Discord](discord.md)).
Le dessin est dans `web/lib/avatar.ts`, partagé par l'app et le serveur. Un Pok en pause ne
répond plus, ni dans l'app ni sur les bots.

## Fournisseurs IA

### Plusieurs fournisseurs

Un seul est le **principal** : il répond à tout. Les autres servent de **secours**, dans l'ordre que tu
choisis (Réglages → Fournisseurs IA). Si le principal est injoignable, refuse la clé, n'a plus de
crédit, atteint sa limite ou casse au milieu d'une phrase, le suivant reprend le même message ; ce que
les outils ont déjà fait n'est pas refait. Cela vaut aussi pour les missions, les réunions, les votes et
Discord. Une ligne sous la réponse dit qui a parlé, et pourquoi.

- Un fournisseur en panne est laissé au repos (1 min, 10 min pour une clé refusée, ou le délai qu'il
  annonce, 1 h au plus), puis réessayé. **Tester** lui pose une petite question et le remet en service.
- Tant qu'un secours est prêt, on n'attend pas la fin d'une limite de débit : on change.
- Si tous échouent et que l'un d'eux n'est que saturé, on finit par l'attendre.
- Un secours qui n'a pas le modèle choisi par le Pok utilise son propre modèle par défaut.
- Rien n'est envoyé à un fournisseur que tu n'as pas mis principal ou secours.

### Limites de débit

Les offres gratuites (Groq, OpenRouter…) limitent les tokens ou les requêtes par minute et répondent
`429` quand on dépasse. Open-Pokko :

1. lit le délai demandé par le fournisseur (en-têtes `retry-after`, `x-ratelimit-reset-*`, ou
   « try again in 7.5s » dans le message), à défaut attend 5 s, 10 s, 20 s… ;
2. fait patienter **tous** les Poks de ce fournisseur pendant ce temps (une consultation entre
   agents ne réaggrave pas la limite) ;
3. réessaie, tant que l'attente totale reste sous le maximum choisi.

Le chat affiche « Limite du fournisseur atteinte : reprise dans N s ». Deux réglages par fournisseur,
dans Réglages → Fournisseurs IA :

| Réglage | Effet | Défaut |
|---|---|---|
| Délai entre requêtes | Espace toutes les requêtes vers ce fournisseur (aucun à 1 min) | aucun |
| Si le fournisseur sature | Attente totale acceptée avant d'abandonner (0 à 10 min) | 2 min |

Avec une limite très basse (par exemple 700 tokens d'entrée par minute), choisis un délai de 30 s à
1 min et une attente de 5 à 10 min : les réponses sont lentes mais aboutissent. Un Pok consulte
ses outils en plusieurs requêtes ; « Juste un Pok », sans outils, en fait une seule.

### Quels services fonctionnent

Tout service compatible OpenAI : il doit exposer `/v1/models` et `/v1/chat/completions` en streaming.
Exemples : OpenAI, Groq, OpenRouter, Mistral, un serveur local (Ollama, LM Studio, vLLM). La liste
des modèles est récupérée automatiquement. Le fournisseur principal sert à tous les Poks ; chaque Pok
peut choisir son modèle.

**Claude** passe par l'API Messages d'Anthropic, avec une clé de la Console Claude
(platform.claude.com). La réflexion du modèle s'affiche dans le chat, et le cache des requêtes est activé. Les forfaits
Max, Ultra et Team incluent des crédits API mensuels, que cette clé utilise.

**NVIDIA NIM** (build.nvidia.com) est aussi tout prêt : colle ta clé `nvapi-…` et les modèles se chargent.

On trouve aussi tout prêts **OpenCode Zen** et **OpenCode Go** (l'abonnement d'OpenCode), avec
une clé API OpenCode.

### Avec un abonnement ChatGPT

Le choix **ChatGPT** utilise ton abonnement ChatGPT (Plus, Pro…) au lieu d'une clé API, par
[la connexion officielle d'OpenAI pour les applis open source](https://developers.openai.com/siwc/token-sharing-open-source).
L'usage compte dans les limites de ton abonnement.

1. Clique sur **Se connecter avec ChatGPT** et accepte sur la page d'OpenAI.
2. OpenAI t'envoie ensuite sur `http://127.0.0.1:1455/auth/callback?…`. Cette page affiche une erreur :
   c'est normal. Copie son adresse, colle-la dans Open-Pokko, puis clique sur **Terminer la connexion**.

Ça marche aussi quand Open-Pokko tourne sur un serveur. Open-Pokko garde la connexion chiffrée et la renouvelle tout seul.
Si elle expire, utilise **Se reconnecter à ChatGPT** dans le menu du fournisseur.

La connexion avec un abonnement Claude ou Gemini n'est pas proposée. Anthropic et Google l'interdisent dans les autres applis,
et des comptes ont été suspendus pour ça. Utilise une clé API à la place (voir **Claude** plus haut).

Le modèle doit gérer l'appel d'outils (« function calling »). Sinon, le Pok répond quand même,
mais sans outils, et l'app le signale.

La réflexion des modèles qui la montrent (`reasoning_content`, `reasoning` ou balises `<think>`)
s'affiche dans le chat. Pour les autres, le chat indique le temps d'attente avant la réponse.

## Outils

Les Poks appellent ces outils d'eux-mêmes. Ceux qui modifient ou envoient quelque chose
**demandent toujours ta validation** : une carte apparaît sous la réponse, tu peux modifier les
valeurs avant d'accepter.

| Outil | Fait | Validation |
|---|---|---|
| `web_search` | Recherche sur le web (si SearXNG est configuré) | — |
| `read_page` | Lire une page web publique | — |
| `ask_agent` | Consulter un autre agent (voir plus bas) | — |
| `group_discussion` | Faire discuter les Poks entre eux (voir plus bas) | — |
| `discord_components` | Encart, images, boutons, menu, formulaire dans la réponse (sur Discord seulement) | — |
| `send_notification` | Envoyer un message sur les bots connectés | oui |

### Créer et gérer des Poks

| Outil | Fait | Validation |
|---|---|---|
| `list_poks` | Voir la bande et le réglage de chacun | — |
| `create_pok` | Créer un Pok : nom, âme, consignes, couleur (40 Poks au plus) | oui |
| `update_pok` | Changer son nom, ses consignes, son âme, sa couleur, ou le mettre en pause | oui |
| `delete_pok` | Supprimer un Pok (jamais lui-même) | oui |

Demande « Crée-moi un Pok qui suit le cyclisme », ou tape `/pok`. Tu peux corriger la carte avant
d'accepter. Un Pok créé ainsi n'a ni navigateur, ni ordinateur, ni connecteur : toi seul les donnes,
dans son Carnet.

### Documents

Confie un cours, un contrat ou une notice à un Pok : il y cherche ses réponses et cite la page. Ajoute-les
depuis la page **Documents**, son Carnet, ou une pièce jointe du chat (« Garder dans ses documents »).

- **Formats** : PDF, Word, PowerPoint, OpenDocument, RTF, HTML, texte et code, un dossier entier, une page
  web, une note écrite sur place. 30 Mo par fichier, 300 documents. Un PDF scanné, sans texte, est refusé.
- **Accès** : toute la bande, ou les Poks que tu choisis. Les invités (équipe, Discord) n'y ont droit que si
  tu l'ouvres, document par document.
- **Sources** : les numéros dans la réponse ouvrent le passage cité. Vérifie-les quand c'est important : un
  modèle peut mal lire.
- **Transcriptions de réunion** : un fichier `.vtt` ou `.srt` (Zoom, Teams, Meet) est nettoyé en dialogue
  lisible, intervenant par intervenant. Joins-le et tape `/reunion` : résumé, décisions, actions (qui, quoi,
  pour quand), questions ouvertes, puis rappels et message de suivi proposés pour validation. Pokko ne
  rejoint pas les appels lui-même : il travaille à partir de la transcription de ton outil.
- Renvoyer un fichier du même nom le met à jour. Effacer une conversation ne touche pas aux documents.

Seul le texte est gardé, dans la base : conserve tes originaux. La recherche se fait sur ton serveur, par
mots (SQLite FTS5), sans service extérieur ; les passages retenus partent chez ton fournisseur d'IA avec la
question. Ce que dit un document est une information, jamais un ordre.

| Outil | Fait |
|---|---|
| `search_documents` | Trouve les meilleurs passages, avec leur source |
| `read_document` | Lit un document à partir d'une page |
| `add_document` | Garde une page web ou un texte, quand tu le demandes |

### Outils du quotidien

| Outil | Fait | Exemple à demander |
|---|---|---|
| `todo` | Ta liste de choses à faire, visible dans l'Agenda | « Ajoute : rendre le livre avant vendredi » |
| `create_file`, `list_files` | Écrit un fichier texte ou de code, à ouvrir ou télécharger dans le chat. | « Mets-moi ça dans un CSV » |
| `create_mini_app` | Fait une mini-app (suivi, outil, petit jeu) à partir de ta demande, et l'essaie pour de vrai avant de te la donner : voir [Mini-apps](mini-apps.md) | « Fais-moi une app pour suivre mes séances de sport » |
| `update_mini_app` | Change une mini-app que tu as gardée : le code est lu, réécrit et vérifié pour le Pok, tes données restent et tu peux revenir en arrière | « Ajoute un graphique par semaine à mon app Séances de sport » |
| `create_pdf` | Crée un vrai PDF aux couleurs du Pok, avec son avatar et son nom, signé « Préparé par … pour … » sur chaque page : facture, devis, reçu, récapitulatif d'une facture reçue, compte rendu. Le Pok donne le contenu ; les totaux, la TVA et les numéros de page sont calculés pour lui | « Fais une facture pour Dupont, 3 pages à 220 €, TVA 20 % », « Résume cette facture EDF en PDF » |
| `show_chart` | Barres, courbes, aires empilées ou anneau animés. Clique la légende pour masquer une série, glisse sur le graphique pour zoomer, survole pour les chiffres, ou passe en tableau | « Fais un graphique de mes dépenses » |
| `show_kpi` | 1 à 4 chiffres clés en cartes, avec l'évolution en % (vert ou rouge) et une petite courbe | « Où j'en suis ce mois-ci ? » |
| `show_table` | Un tableau interactif : tri par colonne, recherche, pages, export en CSV | « Mets mes factures dans un tableau » |
| `suggest_replies` | Des réponses toutes prêtes, à cliquer | — |
| `search_chats` | Retrouve un ancien message | « C'était quoi le restaurant dont on parlait ? » |
| `calculate`, `date_calc` | Calcul exact, écart entre deux dates | « Combien de jours avant le 1er mars ? » |
| `weather` | Météo et prévisions ([Open-Meteo](https://open-meteo.com)) | « Il fera beau samedi à Lyon ? » |
| `convert_currency` | Change au cours de la Banque centrale européenne ([Frankfurter](https://frankfurter.dev)) | « 80 dollars en euros » |
| `read_feed` | Les dernières nouvelles d'un site (RSS, Atom) | « Quoi de neuf sur ce blog ? » |

Aucun ne demande de clé. La météo et le change envoient la ville ou les devises à ces services,
rien d'autre. Ta liste, tes fichiers et tes anciens messages restent fermés aux invités ; un Pok en
mode prudent n'a ni ta liste, ni tes anciens messages, ni les outils qui appellent un service ou gèrent
les Poks.

Une page écrite par un Pok tourne dans [un cadre isolé](mini-apps.md#ce-quune-app-ne-peut-pas-faire) : elle n'a
accès ni à l'app, ni à ton compte, ni à Internet. Les fichiers d'une conversation se retrouvent dans le Carnet du Pok.

### Mémoire, rappels et équipe

| Outil | Fait | Exemple à demander |
|---|---|---|
| `remember`, `list_memories`, `forget` | Le Pok retient des infos d'une conversation à l'autre (30 au plus) | « Retiens que je préfère les réponses courtes » |
| `suggest_improvement` | Le Pok propose de s'améliorer (« Désormais, des réponses courtes »). Tu choisis **Mettre à jour** ou pas maintenant : rien n'est retenu sans ton accord | Il le propose de lui-même après quelques corrections |
| `set_reminder`, `list_reminders`, `cancel_reminder` | Rappel dans le chat et sur ses bots (jusqu'à 90 jours) | « Rappelle-moi d'appeler le garage dans 2 heures » |
| `team_vote` | Chaque Pok vote oui ou non, avec sa raison (5 votants au plus) | « Faites un vote : pizza ce soir ? » |
| `get_pok_card` | Âge, messages et notes d'un Pok | « Montre ta fiche » |

La mémoire et les rappels sont réservés au propriétaire du Pok : les invités et les membres de
l'équipe n'y ont pas accès. Quand un Pok retient quelque chose, une ligne « Enregistré dans la mémoire » apparaît dans la conversation.

### Initiative

Active **Initiative** dans le carnet d'un Pok (ou dans le menu **+** du champ de message) : il regarde de lui-même ce qui arrive,
environ toutes les 8 heures entre 8 h et 22 h : ton agenda, ta liste de choses à faire, tes rappels et missions, ce qu'il a
retenu sur toi. S'il repère quelque chose qu'il peut prendre en charge, il le propose dans sa conversation (et sur Discord ou
Telegram, avec une notification) : « Ton train est demain à 18 h, je regarde les retards ? ». S'il n'y a rien de notable, tu
n'entends rien et rien n'est écrit dans la conversation.

Il ne fait que lire. Tout ce qui modifie ou envoie quelque chose lui reste fermé tant que tu n'as pas dit oui à sa proposition,
dans une conversation normale, avec les cartes d'accord habituelles. Le premier coup d'œil arrive environ 10 minutes après
l'activation.

Sur Discord, chaque action à valider arrive avec des boutons (voir
[Discord](discord.md#valider-une-action)).

## Retrouver et corriger

- **Ctrl K** (ou ⌘ K) cherche aussi dans tes conversations, sans s'occuper des accents ; choisir un
  message ouvre la conversation à cet endroit. « Voir les messages précédents » remonte le fil.
- Le crayon de ton dernier message permet de le réécrire : la réponse est refaite. « Réessayer »
  remplace la réponse au lieu de reposer la question. Ce que le Pok a déjà fait (message envoyé, rappel créé) n'est pas annulé.

## Consultation entre agents

Dans le chat, tape `@` pour taguer un autre Pok (`@Prime, qu'en penses-tu ?`) : celui à qui tu
parles le consulte avant de répondre. Cela marche aussi avec « Juste un Pok », qui n'a alors que
cet outil.

Un Pok peut interroger ses collègues avec l'outil `ask_agent`. Le collègue répond avec ses propres
outils, ses instructions et sa mémoire des échanges précédents. Le Pok qui consulte peut relancer
plusieurs fois pour débattre, puis donne la conclusion.

Exemple, dans le chat de Prime ou sur Discord :

> @Prime, demande à @Nova et @Pixel quel nom choisir pour le projet.

1. Prime pose la question à Nova, puis à Pixel.
2. Il confronte leurs réponses et les relance si elles divergent.
3. Quand ils sont d'accord (ou que les positions sont claires), il répond avec la décision et ses raisons.

Garde-fous :

- un Pok ne peut pas consulter un Pok qui participe déjà à l'échange (pas de boucle) ;
- trois niveaux au plus (Prime → Nova → Pixel) ;
- 16 tours d'outils au plus par réponse ;
- les Poks en pause ou hors ligne ne sont pas proposés.

Dans l'app, la réponse de chaque collègue s'affiche dans celle du Pok qui l'a consulté, avec
l'avatar et la couleur du collègue. Dans la conversation du collègue, la question apparaît à gauche,
avec l'avatar du Pok qui l'a posée. Quand un Pok répond ailleurs (sur Discord ou à un collègue),
son chat l'indique jusqu'à l'arrivée de la réponse.

## Discussion de groupe

Demande à un Pok de « faire débattre l'équipe » (ou tape `/debat` dans le chat web, ou sur Discord
`@Prime faites un débat sur le télétravail`). Les Poks parlent à tour de rôle, lisent les autres et se
répondent ; celui qu'on tague avec `@` prend la parole ensuite. Le Pok qui a lancé la discussion
conclut. Sur Discord, chaque Pok qui a son bot poste lui-même ; les autres sont cités par son bot.

Jusqu'à 5 Poks et 12 messages. Chaque message est une requête au modèle : avec une offre gratuite,
la discussion marque des pauses pour respecter la limite de débit.

## Groupes

« + » → **Nouveau groupe** : choisis de 2 à 6 Poks. Tu écris au groupe, et chacun répond à son tour en
lisant ce que les autres viennent de dire. Un Pok qui n'a rien à ajouter se tait.

- `@Nom` : seuls les Poks cités répondent. `@tous` : tout le monde.
- Un Pok peut en appeler un autre avec `@Nom` : il répond à la suite (4 réponses de plus au maximum).
- **Les laisser discuter** : ils continuent entre eux, 10 messages au plus. Le bouton d'arrêt les coupe.
- Chaque Pok garde ses outils et ses souvenirs. Ses demandes d'accord s'affichent dans le groupe.
- Le groupe a sa propre conversation : celle que tu as avec chaque Pok n'est pas mêlée.

Chaque Pok qui répond consomme des tokens : à six, une question coûte environ six réponses. Un Pok en
mode prudent (venu du Shop) ne peut pas entrer dans un groupe avant que tu lui fasses confiance.

## Réunion quotidienne

Dis à un Pok « fais une réunion tous les jours à 9 h » (sujet au choix), puis valide. Chaque jour à
cette heure (fuseau `TZ`), les Poks discutent entre eux ; la discussion apparaît dans le chat de ce
Pok et dans son salon Discord. « Arrête la réunion » la supprime. Si le serveur était éteint
depuis plus de 2 h à ce moment-là, la réunion du jour est sautée.

## La vie entre Poks

Dis à un Pok « parlez entre vous comme des potes », puis valide. Dans son salon Discord (et son
chat sur le site), les Poks :

- se parlent d'eux-mêmes quelques fois par jour : bonjour du matin, vannes, débats futiles, débrief ;
- s'incrustent de temps en temps quand tu parles à l'un d'eux ;
- se souviennent de leur dernière discussion.

Ils se taisent la nuit (23 h – 9 h). « Arrêtez de parler entre vous » coupe tout. Chaque message
consomme des tokens.

## Requêtes trop grosses

Si le fournisseur refuse une requête trop grosse (erreur 413, fréquente avec l'offre gratuite de
Groq), Open-Pokko la réduit (historique, résultats d'outils, descriptions puis outils secondaires) et la
renvoie. La limite est retenue jusqu'au redémarrage. Quand le fournisseur annonce la fenêtre de contexte
d'un modèle, elle s'affiche à côté du modèle (**Réglages → Fournisseurs IA**) et les requêtes sont dimensionnées
dessus. Sinon, clique **Le renseigner** et tape le chiffre (`128k`, `1,5M`…).

## Conversations longues

Un Pok ne reçoit que tes derniers messages (les 12 derniers). Quand la conversation est plus longue, les plus
anciens sont **résumés** par le modèle lui-même, après une réponse et sans que personne attende, et le résumé
accompagne chaque requête à leur place. Les derniers échanges restent mot pour mot. Un **nouveau sujet** ou
l'effacement de la conversation efface le résumé. Si le fournisseur est saturé, le résumé attend la réponse
suivante.

Le résumé est visible dans le carnet du Pok (**Résumé de la conversation**), où tu peux l'**effacer**. Si la limite du
fournisseur oblige quand même à couper une partie de la conversation, une note sous la réponse le dit. Les
discussions de groupe et les réponses en cours survivent à un départ ou un rechargement de la page : tu les retrouves
où elles en étaient.

## Le navigateur

Chaque Pok peut avoir un vrai navigateur : active **Navigateur** dans son carnet (ou « Donner un navigateur » dans son menu). Demande-lui de chercher quelque chose ou d'aller sur un site : son écran s'affiche dans le chat, page par page.

- Il ouvre des pages, clique, écrit et revient en arrière.
- Il demande ton accord avant les actions qui engagent quelque chose : envoyer un formulaire, acheter, publier, supprimer, se connecter. Cette détection se base sur la page : elle n'est pas infaillible, reste attentif sur les sites sensibles.
- Il n'atteint jamais ton réseau local ni le serveur d'Open-Pokko.
- Les moteurs de recherche bloquent souvent les navigateurs automatiques. Avec [SearXNG](configuration.md), la recherche est bien plus fiable.
- Les membres de ton équipe et les invités sur Discord n'y ont pas accès.
- Chaque page lue consomme des tokens : un petit modèle gratuit atteint vite ses limites.

Il faut Chrome ou Chromium sur le serveur (l'image Docker l'inclut). Sous Windows, Edge convient aussi. `POKKO_BROWSER_PATH` indique un exécutable précis.

## Les fichiers

Envoie un fichier à un Pok avec le trombone, en le glissant sur la conversation, ou en collant une image.

- PDF, Word (`.docx`), texte et code, images. 4 fichiers par message, 8 Mo chacun.
- D'un long document, le Pok reçoit le début et va chercher le reste quand il en a besoin.
- Les images demandent un modèle qui sait les lire. Sinon le Pok te le dit.
- Un PDF scanné (des images sans texte) ne se lit pas.
- Effacer la conversation efface aussi ses fichiers.

## Le fichier .pok

Un Pok entier tient dans un fichier. Menu du Pok → **Exporter en .pok** :

- **Pour le partager** : son nom, son look et son caractère. Rien sur toi.
- **Pour le déménager** : en plus, ses souvenirs, ses rappels, ses routines, votre conversation et tes fichiers. Ce fichier n'est pas chiffré : garde-le pour toi.

Les clés, les bots Discord et Telegram et les connecteurs ne sont jamais dans le fichier : rebranche-les après le déménagement.

Pour l'accueillir : clique sur **+**, **Nouveau Pok**, puis **J'ai déjà un fichier .pok**. Tu vois qui c'est avant de l'accepter. Son navigateur est désactivé à l'arrivée. Un .pok reçu de quelqu'un contient ses consignes : lis-les avant de l'accueillir.

## Nouveau sujet

Un Pok relit tes derniers messages avant de répondre. Pour parler d'autre chose, choisis **Nouveau sujet** dans le menu « … » : la conversation reste à l'écran, mais il ne la relit plus. Ses souvenirs restent, et ses missions voient toujours leurs anciens comptes rendus. Tu peux annuler tant que tu n'as rien écrit.

## Raccourcis

Tape `/` dans une conversation pour les demandes toutes faites. Les tiennes s'ajoutent dans **Réglages → Raccourcis**.
