// The public demo: answers app.js like server/main.mjs does, but inside the browser and with temporary files.
// Nothing a visitor types leaves the page, except the GitHub address they ask the Store to read.
import { Vfs, resolve } from "./vfs.js"
import { Shell, HOME, room, snapshot } from "./shell.js"
import { catalog, inspect, parseUrl } from "../public/catalog.js"

class Oops extends Error { constructor(message, status = 400) { super(message); this.status = status } }
const KNOWN = { ENOENT: [404, "Not found"], EEXIST: [409, "Already exists"], ENOTDIR: [400, "Not a folder"], EISDIR: [400, "This is a folder"], ENOTEMPTY: [400, "The folder is not empty"], EINVAL: [400, "Not possible"] }
const IMAGES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif" }
const AGENTS = 5, THEMES = ["sanguine", "braise", "ardoise", "lichen"], MAX_TEXT = 1048576, MAX_LOG = 200000
const SLOTS = { files: [.02, .03, .36, .6], terminal: [.4, .03, .58, .56], journal: [.02, .66, .36, .31], sqlite: [.4, .42, .58, .55], editor: [.3, .1, .5, .74], store: [.2, .06, .6, .82] }
const HELLO = "\x1b[1mSanguine demo\x1b[0m: these files are temporary and nothing here touches your computer.\nType \x1b[1mhelp\x1b[0m for help, or \x1b[1minstall\x1b[0m to see the programs you can install.\n\n"
const EXAMPLES = [
  ["claude", "Sample agent message, written for the demo: “I'm reading logs/server.log, I'll tell you what broke.”"],
  ["opencode", "Sample agent message, written for the demo: “I'm working on src/total.js, I'll be done with it by 3 pm.”"],
]
const NOT_HERE = {
  notes: "Notes is not in the demo: its engine is not compiled for the browser.",
  sqlite: "To read a database, install bsqlite first: in the Store, or with “install bsqlite”.",
}
const later = fn => setTimeout(fn, 0)
const get = async (fetch, url, signal) => { const r = await fetch(url, { signal }).catch(e => { if (signal?.aborted) throw e; throw new Oops("Download failed. Check your connection.", 502) }); if (!r.ok) throw new Oops(`Download failed (${r.status})`, 502); return r }

// info: demo.json from the build. store: { load(), save(desk, files), wipe() }. startWorker() -> Worker-like.
export function createBackend({ info, seed, store, startWorker, fetch, base, onReset = () => {} }) {
  let fs, desk, frozen = false, filesDirty = false, saveTimer, warned = false
  const clients = new Set(), terms = new Map()
  const programs = [...info.programs, ...info.frames]
  const has = name => fs.stat("/bin/" + name)?.type === "file"
  const push = (type, body = {}) => { const data = JSON.stringify({ type, ...body }); for (const c of clients) later(() => c.onmessage?.({ data })) }
  let queued = false
  const emit = () => { save(); if (queued) return; queued = true; later(() => { queued = false; push("state", state()) }) }

  // ---- keeping it across a reload -------------------------------------------
  // Programs are kept as bytes: they are large, and turning them into text would freeze the page.
  const pack = () => ({ json: snapshot(fs, fs.readdir("/").filter(n => n !== "bin").map(n => "/" + n)), bin: fs.stat("/bin")?.type === "dir" ? fs.readdir("/bin").filter(n => fs.stat("/bin/" + n).type === "file").map(n => [n, fs.stat("/bin/" + n).mtime, fs.read("/bin/" + n)]) : [] })
  const unpack = ({ json, bin }) => { const v = Vfs.from(json); v.mkdir("/bin"); for (const [n, mtime, bytes] of bin) { v.write("/bin/" + n, bytes); v.open("/bin/" + n).mtime = mtime } return v }
  async function flush() {
    clearTimeout(saveTimer); saveTimer = 0
    if (frozen) return
    const files = filesDirty; filesDirty = false
    desk.terms = Object.fromEntries([...terms].map(([id, t]) => [id, { cwd: t.shell.cwd, history: t.shell.history, log: t.log.slice(-20000).replace(/^[^\n]*\n/, t.log.length > 20000 ? "" : "$&"), done: t.done }]))
    try { await store.save(desk, files ? pack() : null) } catch (e) {
      filesDirty ||= files; console.warn("could not save", e?.name)
      if (!warned) { warned = true; push("error", { error: "The browser refuses to save. Your files stay until the next reload." }) }
    }
  }
  const save = files => { filesDirty ||= !!files; saveTimer ||= setTimeout(flush, 400) }
  const touched = () => save(true)

  // ---- apps and windows -------------------------------------------------------
  const apps = () => [
    ...info.apps.filter(a => a.id !== "sqlite" || has("bsqlite")),
    ...info.programs.filter(p => has(p.name)).map(p => ({ id: p.name, name: p.name, kind: "tui", order: 20, lang: "Blood", ready: "local", about: p.about })),
    ...info.frames.filter(f => has(f.name)).map(f => ({ id: f.name, name: f.title, kind: "frame", src: f.src, order: 20, about: f.about })),
  ].sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
  let current = 1
  const space = v => Math.min(AGENTS, Math.max(1, v | 0)), frac = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0))
  const state = () => ({ root: "project", apps: apps(), ...desk.prefs, notes: { state: "off", detail: "" }, windows: desk.windows.map(w => w.term ? { ...w, shared: false, done: !!terms.get(w.term)?.done } : w) })
  function open(id, path) {
    const app = apps().find(a => a.id === id), { windows } = desk
    if (!app) throw new Oops(NOT_HERE[id] || `Unknown app: ${id}`, 404)
    const again = windows.find(w => w.app === id && (app.single || app.src || (path && w.path === path)))
    if (again) { again.ws = current; again.z = ++desk.top; again.min = false; emit(); return again }
    if (windows.length >= 30) throw new Oops("Too many open windows")
    const n = windows.filter(w => w.app === id).length, [x, y, w, h] = SLOTS[id] || (app.src ? SLOTS.store : SLOTS.terminal)
    const win = { id: "w" + desk.next++, app: id, title: app.name, by: "toi", path, src: app.src, x: Math.max(0, Math.min(x + n * .03, .99 - w)), y: Math.min(y + n * .05, .98 - h), w, h, z: ++desk.top, min: false, ws: current }
    if (id === "terminal" || app.kind === "tui") {
      const p = info.programs.find(p => p.name === id)
      win.term = "t" + win.id.slice(1)
      // The example is typed but not run: the visitor presses Enter.
      terminal(win.term, { log: p ? `\x1b[1m${p.name}\x1b[0m: ${p.about}\r\nPress Enter to run the example, or change it.\r\n\r\n` : HELLO.replace(/\n/g, "\r\n"), line: p?.example })
    }
    windows.push(win); emit(); return win
  }
  function close(id) {
    const i = desk.windows.findIndex(w => w.id === id); if (i < 0) return
    const [w] = desk.windows.splice(i, 1), t = terms.get(w.term)
    if (t) { t.shell.job?.abort(); t.shell.done = true; terms.delete(w.term) }
    emit()
  }

  // ---- terminals and programs ---------------------------------------------------
  function terminal(id, { cwd, history = [], log = "", line = "", done = false }) {
    const t = { log, cols: 90, rows: 26, done }
    const show = data => { for (const c of clients) if (c.terms.has(id)) later(() => c.onmessage?.({ data: JSON.stringify({ type: "term", id, data }) })) }
    const keep = text => { t.log += text; if (t.log.length > MAX_LOG * 1.5) t.log = t.log.slice(-MAX_LOG).replace(/^[^\n]*\n/, "") }
    t.shell = new Shell({
      fs, history, cwd: fs.stat(cwd || HOME)?.type === "dir" ? cwd : HOME, cols: t.cols, catalog: programs, exec, install, open,
      uninstall: remove, changed: files => save(files),
      io: { out: text => { if (text.includes("\x1b[2J")) t.log = ""; keep(text); show(text) }, live: show, log: keep },
      exit: code => { t.done = true; const end = `\x1b[2m[ended, code ${code}]\x1b[0m\r\n`; keep(end); show(end); emit() },
    })
    t.shell.done = done; t.shell.set(line); terms.set(id, t)
  }
  // One worker waits ready; a run takes it, gives it back when it ends well, and an interrupted one is thrown away.
  let spare
  const modules = new Map()
  async function exec({ bytes, key, name, args, env, cwd, stdin, cols, fs: files, out, err, signal }) {
    let module = modules.get(key)
    if (!module) { try { module = await WebAssembly.compile(bytes) } catch { throw new Oops("unreadable WebAssembly program") } modules.set(key, module) }
    if (signal.aborted) return
    const worker = spare || startWorker(); spare = null
    return new Promise((ok, no) => {
      const stop = () => { worker.terminate(); ok() }
      signal.addEventListener("abort", stop, { once: true })
      const over = (keep, then) => { signal.removeEventListener("abort", stop); if (keep && !spare) spare = worker; else worker.terminate(); then() }
      worker.onmessage = ({ data: m }) => {
        if (signal.aborted) return
        if (m.out) out(m.out); else if (m.err) err(m.err)
        else if (m.done) over(true, () => ok(m.done))
        else over(false, () => no(new Oops(`the program crashed (${m.crash})`, 134)))
      }
      worker.onerror = e => { e.preventDefault?.(); over(false, () => no(new Oops("the program could not start", 126))) }
      worker.postMessage({ module, name, args, env, cwd, stdin, cols, fs: files })
    })
  }
  // Fetches, compiles, then writes. The command exists only after the last step.
  async function install(name, signal) {
    const p = programs.find(p => p.name === name); if (!p) throw new Oops("Unknown program", 404)
    if (p.src) { fs.mkdir("/bin", { recursive: true }); fs.write("/bin/" + name, `Work OS opens in a window: ${p.src}\n`); touched(); emit(); return p.bytes }
    const bytes = new Uint8Array(await (await get(fetch, new URL("bin/" + p.file, base), signal)).arrayBuffer())
    try { await WebAssembly.compile(bytes) } catch { throw new Oops("The file received is not a valid WebAssembly program", 502) }
    if (signal?.aborted) throw new Oops("Installation stopped")
    room(fs, bytes.length); fs.mkdir("/bin", { recursive: true }); fs.write("/bin/" + name, bytes); touched(); emit()
    return bytes.length
  }
  function remove(name) {
    if (!programs.some(p => p.name === name) || !has(name)) throw new Oops("This app is not installed", 404)
    fs.rm("/bin/" + name); touched()
    for (const w of desk.windows.filter(w => w.app === name && w.src || name === "bsqlite" && w.app === "sqlite")) close(w.id)
    emit(); return {}
  }

  // ---- files ----------------------------------------------------------------------
  const TRASH = HOME + "/.sanguine"
  function inside(rel = "") {
    // Checked step by step, because resolve() stops at "/" and would hide "../../project".
    let depth = 0
    for (const s of String(rel).split("/")) { depth += s === ".." ? -1 : s && s !== "." ? 1 : 0; if (depth < 0) throw new Oops("This path leaves the workspace", 403) }
    const p = resolve("./" + rel, HOME)
    if (p === TRASH || p.startsWith(TRASH + "/")) throw new Oops("Sanguine's internal folder", 403)
    return p
  }
  const entry = rel => { const p = inside(rel); if (p === HOME) throw new Oops("Not possible on the root folder"); return p }
  const must = p => fs.stat(p) || (() => { throw new Oops("Not found", 404) })()
  const SKIP = new Set(["node_modules", ".git", ".sanguine", ".hemalith", "target", "dist", ".blood"])
  function walk(dir = HOME, out = []) { for (const n of fs.readdir(dir)) { const p = `${dir}/${n}`; if (fs.stat(p).type === "file") out.push(p.slice(HOME.length + 1)); else if (!SKIP.has(n)) walk(p, out) } return out }
  const nameOf = p => p.slice(p.lastIndexOf("/") + 1).toLowerCase()

  // ---- SQLite, through the compiled bsqlite ------------------------------------------
  async function sql(rel, query, limit = 200) {
    if (!has("bsqlite")) throw new Oops(NOT_HERE.sqlite, 424)
    const p = inside(rel); if (fs.stat(p)?.type !== "file") throw new Oops("Database not found", 404)
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 8000), stat = fs.stat("/bin/bsqlite"), before = snapshot(fs), max = Math.min(1000, Math.max(1, limit | 0))
    const run = async text => {
      let out = "", err = ""; const dec = new TextDecoder()
      const r = await exec({ bytes: fs.read("/bin/bsqlite"), key: `/bin/bsqlite:${stat.ino}:${stat.mtime}:${stat.size}`, name: "bsqlite", args: ["--header", p, text], env: {}, cwd: HOME, fs: before, out: b => { out += dec.decode(b, { stream: true }); if (out.length > 16e6) stop.abort() }, err: b => { err += new TextDecoder().decode(b) }, signal: stop.signal })
      if (!r) throw new Oops("Query stopped: too long or too many rows", 408)
      // It works on a copy that is dropped, so nothing can be written. Better to say it than to look like it worked.
      if (Object.keys(r.changes.added).some(f => f.startsWith(p)) || r.changes.removed.includes(p)) throw new Oops("Read only: nothing was changed. To write, use bsqlite in the terminal.")
      return { code: r.code, out, err: err.replace(/^bsqlite: /, "").trim() }
    }
    try {
      const plain = await run(query)
      if (plain.code) throw new Oops(plain.err || `bsqlite answered ${plain.code}`)
      if (!plain.out) return { columns: [], rows: [], more: false }
      const lines = plain.out.replace(/\n$/, "").split("\n"), columns = lines[0].split("\t"), c = columns.map((_, i) => "c" + i)
      // Its plain output mixes up tabs, line breaks and NULL. Asked again with quote(), every value is exact.
      const exact = await run(`WITH sanguine(${c}) AS (${query.trim().replace(/;$/, "")}\n) SELECT ${c.map(x => `quote(${x})`).join("||char(31)||")}||char(30) FROM sanguine LIMIT ${max + 1}`)
      const value = v => v === "NULL" ? null : v[0] === "'" ? v.slice(1, -1).replaceAll("''", "'") : /^X'/i.test(v) ? `<blob ${(v.length - 3) / 2} bytes>` : v
      const rows = exact.code ? lines.slice(1).map(l => l.split("\t")) : exact.out.slice(exact.out.indexOf("\n") + 1).split("\x1e\n").slice(0, -1).map(r => r.split("\x1f").map(value))
      return { columns, rows: rows.slice(0, max), more: rows.length > max }
    } finally { clearTimeout(timer) }
  }

  // ---- store --------------------------------------------------------------------------
  let shelf, plans = new Map()
  const match = pkg => programs.find(p => p.id === pkg.id)
  function dress(pkg) {
    const p = match(pkg)
    if (!p) return { ...pkg, runnable: false, why: pkg.why || "Not compiled for the browser yet", installed: undefined }
    return { ...pkg, name: p.title || pkg.name, about: pkg.about || p.about, status: "works", access: p.access ?? pkg.access, runnable: true, why: undefined, installed: has(p.name) ? p.name : undefined }
  }
  async function shop() {
    if (!shelf || Date.now() - shelf.at > 6e5) {
      const live = await catalog(fetch).catch(e => ({ packages: [], errors: [e.message] }))
      let { packages, errors = [] } = live
      if (errors.length && info.shelf) {
        const saved = await get(fetch, new URL(info.shelf, base)).then(r => r.json()).catch(() => null), have = new Set(packages.map(p => p.id))
        const more = saved?.packages.filter(p => !have.has(p.id)) || []
        if (more.length) { packages = [...packages, ...more]; errors = [...errors, `List completed with a copy from ${new Date(saved.at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.`] }
      }
      // What the demo can install is always listed, even if no source knows it.
      const own = programs.filter(p => !packages.some(k => match(k) === p)).map(p => ({ id: p.id, name: p.title || p.name, repo: p.repo, path: p.path, url: p.url, about: p.about, source: "demo", stars: Math.max(0, ...packages.filter(k => k.repo === p.repo).map(k => k.stars || 0)), license: p.license, updated: "", status: "works", access: p.access ?? null }))
      shelf = { at: live.at || Date.now(), packages: [...own, ...packages].sort((a, b) => !!match(b) - !!match(a)), errors }
      if (errors.length) shelf.at -= 54e4 // tries again in a minute
    }
    return { packages: shelf.packages.map(dress), at: shelf.at, errors: shelf.errors }
  }
  async function plan(id) {
    await shop()
    const pkg = shelf.packages.find(p => p.id === id); if (!pkg) throw new Oops("Unknown package", 404)
    const p = match(pkg); if (!p) throw new Oops("Not compiled for the browser yet", 424)
    const key = crypto.randomUUID?.() || String(Math.random()); plans.set(key, p.name)
    return { plan: key, pkg: dress(pkg), steps: [`install ${p.name}`], commit: p.commit || p.version || "", ready: true, note: p.src ? `WebAssembly version served by this site. Its files (${size(p.bytes)}) load when you open it.` : `Program already compiled to WebAssembly and served by this site: ${size(p.bytes)} to download. It is written to /bin in your temporary files and only runs in this tab.` }
  }
  const size = n => `${(n / 1048576).toFixed(1)} MB`

  // ---- the same routes as the server ------------------------------------------------------
  const say = (by, text) => {
    text = String(text ?? "").trim().slice(0, 8000); if (!text) throw new Oops("Empty message")
    const m = { n: ++desk.seq, by, text, at: Date.now() }
    desk.journal = [...desk.journal, m].slice(-200); save(); push("message", { message: m })
  }
  const routes = {
    "GET files": q => { const dir = inside(q.path); return fs.readdir(dir).filter(n => dir !== HOME || n !== ".sanguine").map(name => { const s = fs.stat(`${dir}/${name}`); return { name, dir: s.type === "dir", size: s.size, mtime: s.mtime } }).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, "fr", { numeric: true })) },
    "GET find": q => { const words = String(q.q || "").toLowerCase().split(/\s+/).filter(Boolean); return !words.length ? [] : walk().filter(p => words.every(w => p.toLowerCase().includes(w))).sort((a, b) => nameOf(b).includes(words[0]) - nameOf(a).includes(words[0]) || a.length - b.length).slice(0, 12) },
    "GET file": q => {
      const p = inside(q.path), s = must(p)
      if (s.type !== "file") throw new Oops("Not a file")
      if (s.size > MAX_TEXT) throw new Oops("File too large for the editor (1 MB max)", 413)
      const data = fs.read(p); if (data.includes(0)) throw new Oops("Binary file", 415)
      return { text: new TextDecoder().decode(data), mtime: s.mtime }
    },
    "PUT file": b => {
      const p = entry(b.path), s = fs.stat(p), data = new TextEncoder().encode(String(b.text))
      if (s && b.mtime !== s.mtime) throw new Oops("The file changed in the meantime", 409)
      if (data.length > 4e6) throw new Oops("Too large", 413)
      room(fs, data.length); fs.write(p, data)
      // Two saves in the same millisecond must still look different.
      if (s && fs.stat(p).mtime <= s.mtime) fs.open(p).mtime = s.mtime + 1
      touched(); return { mtime: fs.stat(p).mtime }
    },
    "POST mkdir": b => { fs.mkdir(entry(b.path)); touched(); return {} },
    "POST rename": b => { const a = entry(b.path), to = entry(b.to); must(a); if (fs.stat(to)) throw new Oops("This name is already taken", 409); fs.rename(a, to); touched(); return {} },
    "POST trash": b => { const a = entry(b.path), bin = TRASH + "/corbeille"; must(a); fs.mkdir(bin, { recursive: true }); fs.rename(a, `${bin}/${Date.now()}-${a.slice(a.lastIndexOf("/") + 1)}`); touched(); return {} },
    "POST sql": b => sql(b.path, String(b.sql), b.limit),
    "GET journal": () => desk.journal,
    "GET notes": () => ({ state: "absent", detail: "" }),
    "POST notes": () => { throw new Oops(NOT_HERE.notes, 424) },
    "GET store": shop,
    "POST store/inspect": async b => {
      const { id } = parseUrl(b.url); await shop()
      const known = shelf.packages.find(p => p.id === id)
      if (known && match(known)) return dress(known)
      const pkg = await inspect(fetch, b.url, known); shelf.packages = [pkg, ...shelf.packages.filter(p => p.id !== pkg.id)]; return dress(pkg)
    },
    "POST store/plan": b => plan(b.id),
    "POST store/install": async b => { const name = plans.get(b.plan); if (!name) throw new Oops("This plan no longer exists. Start again from the Store.", 409); plans.delete(b.plan); await install(name); return { app: name } },
    "POST store/remove": b => remove(b.app),
  }
  function handle(client, m) {
    const w = desk.windows.find(w => w.id === m.id), t = terms.get(w?.term), { prefs, windows } = desk
    if (m.ws) current = space(m.ws)
    if (m.type === "open") open(m.app, m.path)
    else if (m.type === "theme") { if (THEMES.includes(m.theme)) { prefs.theme = m.theme; emit() } }
    else if (m.type === "layout") { prefs.layouts[current] = m.layout === "float" ? "float" : "tile"; emit() }
    else if (m.type === "ratio") { prefs.ratios[current] = frac(m.ratio, .2, .8); emit() }
    else if (m.type === "say") { say("toi", m.text); if (!desk.told) { desk.told = true; say("demo", "No agent is connected here, so nobody will answer. In the real version, Claude and OpenCode read this thread.") } }
    else if (!w) return
    else if (m.type === "close") close(w.id)
    else if (m.type === "focus") { w.z = ++desk.top; w.min = false; emit() }
    else if (m.type === "send") { w.ws = space(m.to); w.z = ++desk.top; emit() }
    else if (m.type === "swap") { const a = windows.indexOf(w), b = windows.findIndex(x => x.id === m.with); if (b >= 0) { [windows[a], windows[b]] = [windows[b], windows[a]]; emit() } }
    else if (m.type === "min") { w.min = true; emit() }
    else if (m.type === "move") { Object.assign(w, { x: frac(m.x, -.5, .97), y: frac(m.y, 0, .95), w: frac(m.w, .12, 1), h: frac(m.h, .12, 1) }); emit() }
    else if (t && m.type === "attach") { client.terms.add(w.term); push("snapshot", { id: w.term, data: t.log + t.shell.view(), cols: t.cols, rows: t.rows }) }
    else if (t && m.type === "input") { if (!t.done) t.shell.input(String(m.data)) }
    else if (t && m.type === "resize") { t.cols = Math.min(400, Math.max(20, m.cols | 0)); t.rows = Math.min(200, Math.max(5, m.rows | 0)); t.shell.resize(t.cols) }
  }

  // ---- start ------------------------------------------------------------------------------
  function first() {
    fs = Vfs.from(seed)
    const now = Date.now()
    desk = { windows: [], next: 1, top: 1, prefs: { theme: "sanguine", layouts: {}, ratios: {} }, journal: EXAMPLES.map(([by, text], i) => ({ n: i + 1, by, text, at: now })), seq: EXAMPLES.length, terms: {} }
    for (const id of ["terminal", "files", "journal"]) if (apps().some(a => a.id === id)) open(id)
    if (desk.windows[0]) desk.windows[0].z = ++desk.top // the terminal first: that is where the visitor starts
    filesDirty = true
  }
  const ready = (async () => {
    const saved = await store.load().catch(() => null)
    try {
      if (!saved?.desk || !saved.files) throw 0
      fs = unpack(saved.files); desk = saved.desk
      if (fs.stat(HOME)?.type !== "dir") throw 0
      for (const w of desk.windows) if (w.term) terminal(w.term, desk.terms[w.term] || {})
    } catch { terms.clear(); first() }
    save(true)
  })()
  const say500 = e => { const k = KNOWN[e.code]; if (!(e.status || k)) console.error(e); return Object.assign(new Error(e.status ? e.message : k?.[1] || "Internal error"), { status: e.status || k?.[0] || 500 }) }
  const urls = new Map()
  return {
    ready, flush,
    get fs() { return fs }, get desk() { return desk },
    local: {
      async api(method, route, data) {
        await ready
        const fn = Object.hasOwn(routes, `${method} ${route}`) && routes[`${method} ${route}`]
        if (!fn) throw Object.assign(new Error("Unknown route"), { status: 404 })
        try { return structuredClone(await fn(data || {})) } catch (e) { throw say500(e) }
      },
      socket() {
        const client = { readyState: 0, terms: new Set(), send(text) { try { handle(client, JSON.parse(text)) } catch (e) { const data = JSON.stringify({ type: "error", error: say500(e).message }); later(() => client.onmessage?.({ data })) } }, close() { clients.delete(client); client.readyState = 3 } }
        ready.then(() => { clients.add(client); client.readyState = 1; client.onopen?.(); emit() })
        return client
      },
      raw(path) {
        try {
          const p = inside(path), s = must(p), type = IMAGES[p.split(".").pop().toLowerCase()], old = urls.get(p)
          if (!type) return ""
          if (old?.mtime === s.mtime) return old.url
          if (old) URL.revokeObjectURL(old.url)
          const url = URL.createObjectURL(new Blob([fs.read(p)], { type })); urls.set(p, { url, mtime: s.mtime }); return url
        } catch { return "" }
      },
    },
    async reset() {
      await ready; clearTimeout(saveTimer); frozen = true
      for (const t of terms.values()) t.shell.job?.abort()
      await store.wipe().catch(() => {}); onReset()
    },
  }
}

// ---- storage: one entry per tab ---------------------------------------------------------------
// IndexedDB holds the data, sessionStorage only the tab's name: it follows a reload and disappears with the tab.
const wait = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
const settled = tx => new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = tx.onerror = () => no(tx.error) })
async function tabStore() {
  const slot = "sanguine-demo:" + location.pathname, fresh = () => crypto.randomUUID?.() || Date.now() + "-" + Math.random()
  let id = null; try { id = sessionStorage.getItem(slot) } catch {}
  // A duplicated tab copies sessionStorage. The lock tells it apart from a reload: it then goes on with its own copy.
  const hold = name => !navigator.locks ? true : new Promise(ok => { navigator.locks.request("sanguine-demo:" + name, { ifAvailable: true }, lock => { ok(!!lock); return lock ? new Promise(() => {}) : undefined }).catch(() => ok(true)) })
  const from = id
  if (id) { let mine = false; for (let i = 0; i < 6 && !(mine = await hold(id)); i++) await new Promise(r => setTimeout(r, 60)); if (!mine) id = null }
  if (!id) { id = fresh(); await hold(id) }
  try { sessionStorage.setItem(slot, id) } catch {}
  const open = indexedDB.open("sanguine-demo", 1)
  open.onupgradeneeded = () => open.result.createObjectStore("tabs")
  const db = await wait(open), tabs = mode => db.transaction("tabs", mode).objectStore("tabs")
  // Tabs closed more than a day ago leave nothing behind.
  try {
    const s = tabs("readwrite")
    for (const key of await wait(s.getAllKeys())) if (key.endsWith("/desk") && Date.now() - ((await wait(s.get(key)))?.at || 0) > 864e5 && !key.startsWith(id) && !key.startsWith(from)) { s.delete(key); s.delete(key.replace(/desk$/, "files")) }
  } catch {}
  return {
    async load() { if (!from) return null; const s = tabs("readonly"), [desk, files] = await Promise.all([wait(s.get(from + "/desk")), wait(s.get(from + "/files"))]); return { desk: desk?.desk, files } },
    async save(desk, files) { const s = tabs("readwrite"), done = settled(s.transaction); s.put({ at: Date.now(), desk }, id + "/desk"); if (files) s.put(files, id + "/files"); await done },
    async wipe() { const s = tabs("readwrite"), done = settled(s.transaction); s.delete(id + "/desk"); s.delete(id + "/files"); await done },
  }
}
const memory = { load: async () => null, save: async () => { throw new Error("no storage") }, wipe: async () => {} }

// ---- the page ------------------------------------------------------------------------------------
function ask(title, text, yes, run) {
  const d = document.createElement("dialog"), make = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e }
  d.className = "demo-ask"
  d.append(make("h2", {}, title), ...text.map(t => make("p", {}, t)), make("div", {}, make("button", { className: "plain", onclick: () => d.close() }, yes ? "Cancel" : "Close"), ...(yes ? [make("button", { className: "plain main", onclick: () => { d.close(); run() } }, yes)] : [])))
  d.onclose = () => d.remove(); document.body.append(d); d.showModal()
}
function start() {
  const base = new URL("./", import.meta.url), json = name => fetch(new URL(name, base)).then(r => { if (!r.ok) throw new Error(`${name}: ${r.status}`); return r.json() })
  // app.js runs right after this module, so the seam is set now and answers once everything is loaded.
  const backend = Promise.all([json("demo.json"), json("seed.json"), tabStore().catch(() => memory)]).then(([info, seed, store]) => createBackend({
    info, seed, store, base, fetch: globalThis.fetch.bind(globalThis),
    startWorker: () => new Worker(new URL("worker.js", base), { type: "module" }),
    onReset: () => { try { localStorage.removeItem("space") } catch {} location.reload() },
  }))
  let live
  backend.then(b => { live = b }, e => { console.error(e); const p = document.querySelector("#empty"); p.hidden = false; p.textContent = "The demo could not load. Reload the page to try again." })
  globalThis.sanguineLocal = {
    api: async (...a) => (await backend).local.api(...a),
    raw: path => live?.local.raw(path) ?? "",
    socket() {
      const s = { readyState: 0, send: text => real?.send(text) }; let real
      backend.then(b => { real = b.local.socket(); real.onopen = () => { s.readyState = 1; s.onopen?.() }; real.onmessage = m => s.onmessage?.(m) }, () => {})
      return s
    },
  }
  const flush = () => live?.flush()
  addEventListener("pagehide", flush); document.addEventListener("visibilitychange", () => document.hidden && flush())
  document.querySelector("#demo-why").onclick = () => ask("What is real in this demo", ["The programs you install are real WebAssembly and run in your browser, but the files are temporary, the terminal is a small shell written for the demo, and no agent is connected.", "What you type stays in this tab. The Store reads its lists from Blood Watch and Blood Bank, and package details from GitHub. It only sends the address of a repository you ask it to read."])
  document.querySelector("#demo-reset").onclick = () => ask("Reset the demo?", ["Your files, windows and installed apps go back to how they started. This cannot be undone."], "Reset", async () => (await backend).reset())
}
if (typeof document !== "undefined") start()
