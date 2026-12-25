# Sanguine

Un bureau dans le navigateur, posé sur un dossier de projet et partagé entre toi, Claude et OpenCode. Tout le monde voit les mêmes fichiers, les mêmes terminaux, les mêmes notes et la même base. Les fenêtres se rangent en mosaïque et tout se pilote au clavier, dans l'esprit d'Omarchy.

## Lancer

Il faut Linux ou macOS et Node 22.13 ou plus récent.

```sh
npm install
npm start -- ~/mon-projet
```

Ouvre le lien affiché. Il contient un jeton, qui change à chaque démarrage. Le port se change avec `PORT=7374`.

## Clavier

| Touches | Effet |
| --- | --- |
| `Alt K` | Menu : apps, notes, fichiers, commandes |
| `Alt Entrée`, `Alt N` | Terminal, notes |
| `Alt 1` à `Alt 5` | Changer d'espace, avec `Maj` pour y envoyer la fenêtre |
| `Alt` + flèches | Fenêtre voisine, avec `Maj` pour échanger |
| `Alt L` | Mosaïque ou fenêtres libres |
| `Alt -`, `Alt =` | Largeur de la première fenêtre |
| `Alt Z`, `Alt W` | Zoomer, fermer |
| `Alt T`, `Alt P`, `Alt H` | Thèmes, plein écran, aide |

L'espace 5 est celui des agents : leurs terminaux s'y ouvrent sans déranger les tiens. Si ton navigateur garde certaines touches pour lui, installe Sanguine comme application depuis son menu. En plein écran, Chromium laisse aussi utiliser `Super` à la place de `Alt`.

## Notes

L'app Notes utilise le moteur de [Hemalith](https://github.com/pb3975/Hemalith) (MIT), écrit en Blood et compatible avec les coffres Obsidian. Les notes sont dans `notes/`. Pour un autre dossier :

```sh
SANGUINE_NOTES=~/MonCoffre npm start -- ~/mon-projet
```

Hemalith est jeune et modifie tes vrais fichiers : commence avec une copie de ton coffre. Il garde son historique et sa corbeille dans un dossier `.hemalith`. Sanguine utilise `hemalith-cli` s'il est installé, sinon il compile `recipes/hemalith.js` avec Thorn au premier lancement.

## Brancher les agents

À faire depuis le dossier du projet, avec le vrai chemin de Sanguine.

Claude Code :

```sh
claude mcp add sanguine -e SANGUINE_AGENT=claude -- node /chemin/sanguine/server/mcp.mjs
```

OpenCode, dans `opencode.jsonc` :

```jsonc
{
  "mcp": {
    "servers": {
      "sanguine": {
        "type": "local",
        "command": ["node", "/chemin/sanguine/server/mcp.mjs"],
        "environment": { "SANGUINE_AGENT": "opencode" }
      }
    }
  }
}
```

Le pont cherche Sanguine dans le dossier courant de l'agent. Sinon, donne-lui `SANGUINE_WORKSPACE`.

| Outil | Effet |
| --- | --- |
| `desk_say`, `desk_inbox` | Écrire dans le journal, lire ou attendre les messages des autres |
| `desk_state`, `desk_open` | Voir ce qui est ouvert, ouvrir une app ou un fichier sous tes yeux |
| `term_run`, `term_read` | Lancer une commande dans un terminal visible, relire un terminal partagé |
| `sql_query` | Une requête SQLite en lecture seule |
| `notes_search`, `notes_read`, `notes_add` | Chercher, lire et compléter les notes |

Tes terminaux sont privés tant que tu n'appuies pas sur « Privé » pour les partager.

## Ajouter une app

Une app de terminal est un fichier JSON dans `apps/` :

```json
{ "name": "bdu", "kind": "tui", "command": ["bdu", "--read-only", "."], "thorn": "recipes/bdu.js", "lang": "Blood", "about": "Espace disque" }
```

Sanguine lance la commande si elle est installée. Sinon il passe par `thorn run`, avec un paquet du registre (`"thorn": "btop"`) ou une recette locale. Le premier lancement compile, donc il est long. Pour installer Thorn : `npm i -g @anomaly/thorn` (Linux x86-64).

`recipes/bdu.js` sert de modèle pour une app Blood. Garde le compilateur et les sources sur la même version : Blood casse la compatibilité d'une version à l'autre.

## Sécurité

- Le serveur n'écoute que sur `127.0.0.1`. Pour y accéder de loin, passe par un tunnel SSH ou un VPN. Derrière un proxy HTTPS, déclare l'hôte : `SANGUINE_HOSTS=bureau.exemple.fr`.
- Le jeton donne un shell sur la machine. Traite-le comme un mot de passe.
- « Privé » est une règle du bureau, pas une cage. Un agent lancé sous ton compte garde les droits de ton compte. Pour l'isoler vraiment, mets Sanguine et l'agent dans un conteneur ou une VM.
- Le sandbox de Thorn ne protège pas d'une recette hostile. Lis une recette communautaire avant de l'ajouter.

Le journal, le jeton et la corbeille sont dans `.sanguine/`, que git ignore.

## Tests

```sh
npm test
```
