# Sanguine

A desktop in the browser, sitting on a project folder and shared between you, Claude and OpenCode. Everyone sees the same files, the same terminals, the same notes and the same database. Windows tile themselves and everything can be driven from the keyboard, in the spirit of Omarchy.

The interface is in French.

## Run it

You need Linux or macOS, and Node 22.13 or later.

```sh
npm install
npm start -- ~/my-project
```

Open the link it prints. It contains a token, which changes every time Sanguine starts. Use `PORT=7374` to change the port.

## Keyboard

| Keys | Effect |
| --- | --- |
| `Alt K` | Menu: apps, notes, files, commands |
| `Alt Enter`, `Alt N` | Terminal, notes |
| `Alt 1` to `Alt 5` | Switch workspace, with `Shift` to send the window there |
| `Alt` + arrows | Neighbouring window, with `Shift` to swap |
| `Alt L` | Tiled or floating windows |
| `Alt -`, `Alt =` | Width of the first window |
| `Alt Z`, `Alt W` | Zoom, close |
| `Alt T`, `Alt P`, `Alt H` | Themes, full screen, help |

Workspace 5 belongs to the agents: their terminals open there without getting in the way of yours. If your browser keeps some keys for itself, install Sanguine as an app from the browser menu. In full screen, Chromium also lets you use `Super` instead of `Alt`.

## Notes

The Notes app uses the engine of [Hemalith](https://github.com/pb3975/Hemalith) (MIT), written in Blood and compatible with Obsidian vaults. Notes live in `notes/`. To use another folder:

```sh
SANGUINE_NOTES=~/MyVault npm start -- ~/my-project
```

Hemalith is young and edits your real files: start with a copy of your vault. It keeps its history and its trash in a `.hemalith` folder. Sanguine uses `hemalith-cli` if it is installed. Otherwise it builds `recipes/hemalith.js` with Thorn on first launch.

## Connect the agents

Do this from the project folder, with the real path to Sanguine.

Claude Code:

```sh
claude mcp add sanguine -e SANGUINE_AGENT=claude -- node /path/to/sanguine/server/mcp.mjs
```

OpenCode, in `opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "sanguine": {
        "type": "local",
        "command": ["node", "/path/to/sanguine/server/mcp.mjs"],
        "environment": { "SANGUINE_AGENT": "opencode" }
      }
    }
  }
}
```

The bridge looks for Sanguine in the agent's current folder. If it is elsewhere, set `SANGUINE_WORKSPACE`.

| Tool | Effect |
| --- | --- |
| `desk_say`, `desk_inbox` | Write in the journal, read messages from the others or wait for them |
| `desk_state`, `desk_open` | See what is open, open an app or a file in front of you |
| `term_run`, `term_read` | Run a command in a visible terminal, read a shared terminal again |
| `sql_query` | One read-only SQLite query |
| `notes_search`, `notes_read`, `notes_add` | Search, read and add to the notes |

Your terminals stay private until you press "Privé" (private) to share them.

## Add an app

A terminal app is a JSON file in `apps/`:

```json
{ "name": "bdu", "kind": "tui", "command": ["bdu", "--read-only", "."], "thorn": "recipes/bdu.js", "lang": "Blood", "about": "Espace disque" }
```

Sanguine runs the command if it is installed. Otherwise it goes through `thorn run`, with a package from the registry (`"thorn": "btop"`) or a local recipe. The first launch compiles, so it is slow. To install Thorn: `npm i -g @anomaly/thorn` (Linux x86-64).

`recipes/bdu.js` is a template for a Blood app. Keep the compiler and the sources on the same version: Blood breaks compatibility from one release to the next.

## Store

The Store lists Blood packages from [Blood Bank](https://bloodbank.console.so) and [Blood Watch](https://blood-watch.kit-langton.workers.dev), and reads any GitHub repository from its URL. If one source is down, the other still shows.

Nothing runs before you confirm. The confirmation screen shows the access the package asks for, the exact commit and the exact commands. Once you accept, they run in a terminal window: `git` fetches that commit into `.sanguine/store/`, then `blood build` compiles it. The app then appears in the menu. "Retirer" (remove) deletes it. You need `git` and [Blood](https://github.com/anomalyco/blood).

- The access shown is what the package declares, not a guarantee. An installed app runs with your account's rights.
- "Reste inconnu" (rest unknown) means the package sets no limit on itself, so it may use more than what is listed.
- Libraries have nothing to launch, so they cannot be installed as apps.
- If a package needs another Blood version, the Store tells you which one and does not download it for you.
- Agents cannot install or remove apps through the Store. An agent with a shell can still run the same commands itself.

## Security

- The server only listens on `127.0.0.1`. To reach it from elsewhere, use an SSH tunnel or a VPN. Behind an HTTPS proxy, declare the host: `SANGUINE_HOSTS=desk.example.com`.
- The token gives a shell on the machine. Treat it like a password.
- "Privé" is a rule of the desktop, not a cage. An agent started under your account keeps your account's rights. To really isolate it, put Sanguine and the agent in a container or a VM.
- Thorn's sandbox does not protect you from a hostile recipe. Read a community recipe before adding it.

The journal, the token and the trash are in `.sanguine/`, which git ignores.

## Tests

```sh
npm test
```
