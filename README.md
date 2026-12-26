# Sanguine

A desktop in the browser, sitting on a project folder and shared between you, Claude and OpenCode. Everyone sees the same files, the same terminals, the same notes and the same database. Windows tile themselves and everything can be driven from the keyboard, in the spirit of Omarchy.

[![A Sanguine desktop with a terminal, files, the journal and a SQLite table](site/shots/desk.png)](https://vasilvestre.dev/sanguine/)

**[Try the demo in your browser](https://vasilvestre.dev/sanguine/demo/)**: nothing to install, and nothing you do there leaves your tab. [Watch the tour](https://vasilvestre.dev/sanguine/).

## Run it

You need Linux or macOS, and Node 22.13 or later.

```sh
npm install
npm start -- ~/my-project
```

Open the link it prints. It contains a token, which changes every time Sanguine starts. Use `PORT=7374` to change the port.

### The Blood server

Sanguine has two servers that do the same thing. If [`sanguine-core`](https://github.com/vasilvestre/sanguine-core), the one written in Blood, is in your `PATH` or in `bin/`, `npm start` uses it: it starts in about 6 ms and takes about 5 MB of memory, against 107 ms and 54 MB for the Node one. Otherwise the Node server starts. `SANGUINE_SERVER=node` or `SANGUINE_SERVER=blood` forces the choice. The Blood one is Linux only, and the Store still needs Node.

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

Your terminals stay private until you press "Private" to share them.

## Add an app

A terminal app is a JSON file in `apps/`:

```json
{ "name": "bdu", "kind": "tui", "command": ["bdu", "--read-only", "."], "thorn": "recipes/bdu.js", "lang": "Blood", "about": "Disk space" }
```

Sanguine runs the command if it is installed. Otherwise it goes through `thorn run`, with a package from the registry (`"thorn": "btop"`) or a local recipe. The first launch compiles, so it is slow. To install Thorn: `npm i -g @anomaly/thorn` (Linux x86-64).

`recipes/bdu.js` is a template for a Blood app. Keep the compiler and the sources on the same version: Blood breaks compatibility from one release to the next.

## Store

The Store lists Blood packages from [Blood Bank](https://bloodbank.console.so) and [Blood Watch](https://blood-watch.kit-langton.workers.dev), and reads any GitHub repository from its URL. If one source is down, the other still shows.

Nothing runs before you confirm. The confirmation screen shows the access the package asks for, the exact commit and the exact commands. Once you accept, they run in a terminal window: `git` fetches that commit into `.sanguine/store/`, then `blood build` compiles it. The app then appears in the menu. "Remove" deletes it. You need `git` and [Blood](https://github.com/anomalyco/blood).

- The access shown is what the package declares, not a guarantee. An installed app runs with your account's rights.
- "Rest unknown" means the package sets no limit on itself, so it may use more than what is listed.
- Libraries have nothing to launch, so they cannot be installed as apps. Blood Bank only lists libraries: apps come from Blood Watch or from a URL.
- If a package needs another Blood version, the Store tells you which one and does not download it for you.
- Agents cannot install or remove apps through the Store. An agent with a shell can still run the same commands itself.

## Look before you build

[`skills/already-exists`](skills/already-exists) is a skill for coding agents. Before they write a new tool or add a dependency, they search what already exists, in Blood and on the web, show you what fits with its cautions (no licence, created two days ago, fails its check), and ask. You can run the Blood search yourself:

```sh
node skills/already-exists/search.mjs search grep files
```

- It downloads whole catalogues (the README of Blood's own apps, [awesome-blood](https://github.com/TechDev009/awesome-blood), [Blood Bank](https://bloodbank.console.so)) and keeps them 12 hours in `~/.cache/already-exists`. The words you give this command never leave your machine. The agent's web searches do.
- It matches words, not meaning, so give it synonyms.
- It is one folder with no dependency. Copy it where your agent reads its skills, such as `~/.claude/skills`.

## Browser demo

The demo is a static folder with no server. Each visitor gets a temporary file system that lives in their tab, and a Reset button. The programs are real: 13 apps from the [Blood](https://github.com/anomalyco/blood) repository, compiled to WebAssembly, plus the web build of [Work OS](https://github.com/vasilvestre/bloodwork).

```sh
npm run demo                 # builds demo/dist
scripts/build-wasm.sh bjq    # rebuilds one program (Blood 0.0.22, clang, wasm-ld)
npm run site                 # the page, the film and the demo, in site/dist
node scripts/film.mjs        # films the demo and retakes the screenshots (Chrome, ffmpeg)
```

- The terminal is a small shell written for the demo, not bash. Pipes and redirections work, but there are no scripts, background jobs or full-screen programs.
- Notes, Claude Code, OpenCode and the other programs of a real machine are left out. The agent messages are labelled samples.
- These are not unmodified builds. Blood does not support files on WebAssembly yet, so `demo/wasi.js` provides the missing system calls and `scripts/build-wasm.patch` lifts a few limits in its standard library.
- Programs cannot start other programs (`bfd -x`) or wait for you to type.

## Security

- The server only listens on `127.0.0.1`. To reach it from elsewhere, use an SSH tunnel or a VPN. Behind an HTTPS proxy, declare the host: `SANGUINE_HOSTS=desk.example.com`.
- The token gives a shell on the machine. Treat it like a password.
- "Private" is a rule of the desktop, not a cage. An agent started under your account keeps your account's rights. To really isolate it, put Sanguine and the agent in a container or a VM.
- Thorn's sandbox does not protect you from a hostile recipe. Read a community recipe before adding it.

The journal, the token and the trash are in `.sanguine/`, which git ignores.

## Tests

```sh
npm test
```

## Licence

[MIT](LICENSE). The demo also ships other people's work: see `demo/bin/LICENSE`, `demo/work-os/LICENSE` and `demo/work-os/LICENSE-blood`.
