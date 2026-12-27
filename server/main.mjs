#!/usr/bin/env node
import http from "node:http"
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { spawn } from "node:child_process"
import { WebSocketServer } from "ws"
import { files, Oops } from "./files.mjs"
import { terminals } from "./terms.mjs"
import { loadApps, launch } from "./apps.mjs"
import { store } from "./store.mjs"
import { notes } from "./notes.mjs"

const here = path.resolve(import.meta.dirname, "..")
const root = fs.realpathSync(path.resolve(process.argv[2] || "."))
const port = Number(process.env.PORT || 7373)
const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, ...(process.env.SANGUINE_HOSTS || "").split(",").filter(Boolean)])
const priv = path.join(root, ".sanguine")
fs.mkdirSync(priv, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(priv, ".gitignore"), "*\n")
const token = crypto.randomBytes(24).toString("base64url")
// Agents read `token` from server.json. The link given to the user carries another one, so the Store can tell them apart.
const session = crypto.randomBytes(24).toString("base64url")

const same = (a = "", b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y) }
const fsx = files(root)
const clients = new Set()
const send = (ws, type, body = {}) => ws.readyState === 1 && ws.send(JSON.stringify({ type, ...body }))
let queued = false
function emit(type, body) {
  if (type !== "state") { for (const c of clients) if (type !== "term" || c.terms.has(body.id)) send(c, type, body); return }
  if (queued) return
  queued = true
  setImmediate(() => { queued = false; const s = state(); for (const c of clients) send(c, "state", s) })
}
const terms = terminals(root, emit)
const vault = path.resolve(process.env.SANGUINE_NOTES || path.join(root, "notes"))
const book = notes(vault, loadApps().find(a => a.id === "notes"), () => emit("state"))

// ---- windows -------------------------------------------------------------
// Geometry is stored as fractions of the desktop, so a phone and a wide screen share one layout.
const windows = []
let nextWin = 1, top = 1
// Workspaces 1 to 4 are the user's. Terminals that agents open for themselves go to the last one.
const AGENTS = 5, themes = ["sanguine", "braise", "ardoise", "lichen"]
const prefsFile = path.join(priv, "bureau.json")
const prefs = { theme: "sanguine", layouts: {}, ratios: {} }
try { Object.assign(prefs, JSON.parse(fs.readFileSync(prefsFile, "utf8"))) } catch {}
const keep = () => { fs.writeFileSync(prefsFile, JSON.stringify(prefs)); emit("state") }
const space = v => Math.min(AGENTS, Math.max(1, v | 0))
let current = 1
const slots = { files: [.02, .03, .36, .6], terminal: [.4, .03, .58, .56], journal: [.02, .66, .36, .31], sqlite: [.4, .42, .58, .55], editor: [.3, .1, .5, .74] }
const state = () => ({
  root: path.basename(root), apps: loadApps(priv), ...prefs, notes: book.status(),
  windows: windows.map(w => {
    const t = w.term && terms.all.get(w.term)
    return t ? { ...w, shared: t.shared, done: t.done } : w
  }),
})
function open(appId, by, params = {}, quiet = false) {
  const app = loadApps(priv).find(a => a.id === appId)
  if (!app) throw new Oops(`Unknown app: ${appId}`, 404)
  const again = windows.find(w => w.app === appId && (app.single || (params.path && w.path === params.path)))
  if (again) { if (by === "toi") again.ws = current; again.z = ++top; again.min = false; emit("state"); return again }
  if (windows.length >= 30) throw new Oops("Too many open windows")
  const n = windows.filter(w => w.app === appId).length
  const [x, y, w, h] = slots[appId] || slots.terminal
  const win = { id: "w" + nextWin++, app: appId, title: app.name, by, path: params.path, x: Math.max(0, Math.min(x + n * .03, .99 - w)), y: Math.min(y + n * .05, .98 - h), w, h, z: quiet ? top - .5 : ++top, min: false, ws: quiet ? AGENTS : current }
  if (appId === "terminal" || app.kind === "tui") {
    const cmd = app.kind === "tui" ? launch(app) : {}
    if (!cmd) throw new Oops(`${app.name} is not installed, and neither is Thorn. Install Thorn: npm i -g @anomaly/thorn`, 424)
    win.term = terms.create({ by, shared: by !== "toi", title: app.name, ...cmd }).id
  }
  windows.push(win); emit("state")
  return win
}
// A window for one command the user has just confirmed, such as an installation.
function start({ title, command, args, done }) {
  if (windows.length >= 30) throw new Oops("Too many open windows")
  const t = terms.create({ by: "toi", shared: false, title, command, args }), [x, y, w, h] = slots.terminal
  t.proc.onExit(({ exitCode, signal }) => done(exitCode === 0 && !signal))
  windows.push({ id: "w" + nextWin++, app: "installation", title, by: "toi", x, y, w, h, z: ++top, min: false, ws: current, term: t.id }); emit("state")
}
const shop = store({ root, start, changed: () => emit("state") })
function close(id) {
  const i = windows.findIndex(w => w.id === id)
  if (i < 0) return
  const [w] = windows.splice(i, 1)
  if (w.term) terms.kill(w.term)
  emit("state")
}

// Refuses what the window could only show empty. An agent often gives the full path of a file of the workspace.
async function shown(app, p) {
  if (!p) { if (app === "editor") throw new Oops("Which file? Give its path"); return }
  if (p.startsWith(root + path.sep)) p = path.relative(root, p)
  if (app === "editor" && !images[path.extname(p).toLowerCase()]) await fsx.read(p)
  else await fs.promises.stat(await fsx.inside(p))
  return p
}
// With SANGUINE_SPREAD, what agents show leaves the workspace you are in: files in the second, one at a time, terminals in the third.
function seat(w, asked) {
  if (asked) w.ws = space(asked)
  else if (process.env.SANGUINE_SPREAD) {
    w.ws = w.term ? 3 : 2
    if (!w.term) for (const o of windows) if (o !== w && o.by === w.by && o.ws === 2) o.min = true
  }
  emit("state")
}
// For an agent that starts something new: its terminals close, its other windows go to the agents' workspace, then close the next time.
function tidy(who) {
  for (const w of windows.filter(w => w.by === who)) if (w.term || w.ws === AGENTS) close(w.id); else w.ws = AGENTS
  emit("state")
}

// ---- journal -------------------------------------------------------------
const journalFile = path.join(priv, "journal.jsonl")
const journal = fs.existsSync(journalFile) ? fs.readFileSync(journalFile, "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } }) : []
let seq = journal.at(-1)?.n ?? 0
const waiting = new Set()
function say(by, text) {
  text = String(text ?? "").trim().slice(0, 8000)
  if (!text) throw new Oops("Empty message")
  const m = { n: ++seq, by, text, at: Date.now() }
  journal.push(m); fs.appendFileSync(journalFile, JSON.stringify(m) + "\n")
  emit("message", { message: m }); for (const f of waiting) f()
  return m
}
const cursors = new Map()
async function inbox(agent, seconds) {
  const unread = () => journal.filter(m => m.n > (cursors.get(agent) ?? 0) && m.by !== agent)
  if (!cursors.has(agent)) cursors.set(agent, Math.max(0, seq - 20))
  if (!unread().length && seconds > 0) await new Promise(done => {
    const stop = () => { clearTimeout(timer); waiting.delete(check); done() }
    const check = () => unread().length && stop()
    const timer = setTimeout(stop, Math.min(50, seconds) * 1000)
    waiting.add(check)
  })
  const got = unread(); cursors.set(agent, seq)
  return got
}

// ---- SQLite --------------------------------------------------------------
async function sql(rel, query, limit) {
  const file = await fsx.inside(rel)
  if (!fs.existsSync(file)) throw new Oops("Database not found", 404)
  const child = spawn(process.execPath, ["--no-warnings", path.join(here, "server/db.mjs")], { stdio: ["pipe", "pipe", "ignore"] })
  let out = "", late = false
  const timer = setTimeout(() => { late = true; child.kill("SIGKILL") }, 8000)
  child.stdout.on("data", d => { out += d })
  child.stdin.on("error", () => {})
  child.stdin.end(JSON.stringify({ file, sql: query, limit: Math.min(1000, limit || 200) }))
  await new Promise(r => child.on("close", r)); clearTimeout(timer)
  if (late) throw new Oops("Query stopped after 8 seconds", 408)
  const r = JSON.parse(out || '{"error":"The SQLite reader stopped"}')
  if (r.error) throw new Oops(r.error)
  return r
}

// ---- HTTP ----------------------------------------------------------------
const agentTerm = id => {
  const t = terms.all.get(id)
  if (!t) throw new Oops("Terminal not found", 404)
  if (!t.shared) throw new Oops("This terminal is private. Ask the user to share it.", 403)
  return t
}
const api = {
  "GET files": q => fsx.list(q.path),
  "GET find": q => fsx.find(q.q),
  "GET notes": () => book.start(),
  "POST notes": (q, b) => book.call(b),
  "GET file": q => fsx.read(q.path),
  "PUT file": (q, b) => fsx.write(b.path, String(b.text), b.mtime),
  "POST mkdir": (q, b) => fsx.mkdir(b.path),
  "POST rename": (q, b) => fsx.rename(b.path, b.to),
  "POST trash": (q, b) => fsx.trash(b.path),
  "POST sql": (q, b) => sql(b.path, String(b.sql), b.limit),
  "GET journal": () => journal.slice(-200),
  "GET store": () => shop.list(),
  "POST store/inspect": (q, b) => shop.inspect(b),
  "POST store/plan": (q, b) => shop.plan(b),
  "POST store/install": (q, b) => shop.install(b),
  "POST store/remove": (q, b) => shop.remove(b),
  // Agents
  "GET agent/state": () => ({
    workspace: root,
    apps: loadApps(priv).map(a => ({ id: a.id, name: a.name, about: a.about, ready: a.ready })),
    windows: windows.map(w => ({ id: w.id, app: w.app, path: w.path, openedBy: w.by, terminal: w.term && terms.all.get(w.term)?.shared ? w.term : undefined })),
  }),
  "POST agent/open": async (q, b, who) => { const w = open(b.app, who, { path: await shown(b.app, b.path) }); seat(w, b.space); return { window: w.id, terminal: w.term } },
  "POST agent/tidy": (q, b, who) => { tidy(who); return {} },
  "POST agent/say": (q, b, who) => say(who, b.text),
  "POST agent/inbox": (q, b, who) => inbox(who, Number(b.wait) || 0),
  "POST agent/run": async (q, b, who) => {
    const t = b.terminal ? agentTerm(b.terminal)
      : [...terms.all.values()].find(t => t.by === who && !t.app && terms.idle(t) && !t.done) || terms.all.get(open("terminal", who, {}, true).term)
    if (t.done) throw new Oops("This terminal has ended")
    return terms.run(t, String(b.command), Math.min(120, Number(b.wait) || 20))
  },
  "GET agent/read": async q => { const t = agentTerm(q.terminal); return { running: !terms.idle(t), output: await terms.text(t, Math.min(500, Number(q.lines) || 60)) } },
}
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" }
const images = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif" }
const nm = p => path.join(here, "node_modules", p)
const vendor = {
  "/vendor/xterm.mjs": nm("@xterm/xterm/lib/xterm.mjs"), "/vendor/fit.mjs": nm("@xterm/addon-fit/lib/addon-fit.mjs"), "/vendor/xterm.css": nm("@xterm/xterm/css/xterm.css"),
  "/vendor/ui.woff2": nm("@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2"),
  "/vendor/mono.woff2": nm("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2"),
}
const cookie = req => /(?:^|; )sanguine=([^;]+)/.exec(req.headers.cookie || "")?.[1]
const logged = req => same(cookie(req), token) || same(cookie(req), session)
const hostOk = req => hosts.has(req.headers.host)
// Host stops DNS rebinding; Origin stops other sites from driving the desktop.
const originOk = req => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host } catch { return false } }

const server = http.createServer(async (req, res) => {
  const reply = (code, body, headers = {}) => { res.writeHead(code, { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", ...headers }); res.end(body) }
  const json = (code, body) => reply(code, JSON.stringify(body), { "Content-Type": "application/json" })
  try {
    if (!hostOk(req)) return reply(421, "Host not allowed (see SANGUINE_HOSTS)")
    const url = new URL(req.url, "http://x"), q = Object.fromEntries(url.searchParams)
    if (url.pathname === "/" && (same(q.token, token) || same(q.token, session))) return reply(302, "", { Location: "/", "Set-Cookie": `sanguine=${q.token}; HttpOnly; SameSite=Strict; Path=/` })
    const bearer = same((req.headers.authorization || "").replace(/^Bearer /, ""), token)
    if (!bearer && !logged(req)) return reply(401, "Open the link shown in the terminal where Sanguine is running.", { "Content-Type": "text/plain; charset=utf-8" })
    if (url.pathname.startsWith("/api/")) {
      if (!originOk(req)) return json(403, { error: "Origin refused" })
      if (url.pathname === "/api/raw") {
        const p = await fsx.inside(q.path), type = images[path.extname(p).toLowerCase()]
        if (!type) throw new Oops("Only images can be previewed", 415)
        const data = await fs.promises.readFile(p)
        return reply(200, data, { "Content-Type": type, "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" })
      }
      const name = `${req.method} ${url.pathname.slice(5)}`, fn = Object.hasOwn(api, name) && api[name]
      if (!fn) return json(404, { error: "Unknown route" })
      if (name.includes(" agent/") && !bearer) return json(403, { error: "For agents only" })
      if (/ store\/(install|remove)$/.test(name) && (bearer || !same(cookie(req), session))) return json(403, { error: "Only the user can install or remove an app, from the link shown when Sanguine starts" })
      const parts = []; let size = 0
      for await (const c of req) { size += c.length; if (size > 4e6) throw new Oops("Too large", 413); parts.push(c) }
      let body = {}
      if (size) try { body = JSON.parse(Buffer.concat(parts)) } catch { throw new Oops("Invalid JSON") }
      const who = String(req.headers["x-agent"] || "agent").replace(/[^\w .-]/g, "").slice(0, 24) || "agent"
      return json(200, await fn(q, body, who === "toi" ? "agent" : who))
    }
    const file = vendor[url.pathname] || path.join(here, "public", url.pathname === "/" ? "index.html" : path.basename(url.pathname))
    if (!fs.existsSync(file)) return reply(404, "Not found")
    reply(200, fs.readFileSync(file), { "Content-Type": `${mime[path.extname(file)] || "application/octet-stream"}; charset=utf-8`, "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" })
  } catch (e) {
    const known = { ENOENT: [404, "Not found"], EEXIST: [409, "Already exists"], EACCES: [403, "Access denied"], ENOTDIR: [400, "Not a folder"], EISDIR: [400, "This is a folder"] }[e.code]
    if (!(e instanceof Oops) && !known) console.error(e)
    if (!res.headersSent) json(e.status || known?.[0] || 500, { error: e instanceof Oops ? e.message : known?.[1] || "Internal error" })
  }
})

// ---- live link with the browser --------------------------------------------
const wss = new WebSocketServer({ noServer: true, maxPayload: 1e6 })
server.on("upgrade", (req, sock, head) => {
  if (req.url !== "/ws" || !hostOk(req) || !req.headers.origin || !originOk(req) || !logged(req)) return sock.end("HTTP/1.1 403 Forbidden\r\n\r\n")
  wss.handleUpgrade(req, sock, head, ws => {
    ws.terms = new Set(); clients.add(ws); send(ws, "state", state())
    ws.on("close", () => clients.delete(ws)); ws.on("error", () => {})
    ws.on("message", async raw => {
      try {
        const m = JSON.parse(raw), w = windows.find(w => w.id === m.id), t = w?.term && terms.all.get(w.term)
        const frac = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0))
        if (m.ws) current = space(m.ws)
        if (m.type === "open") open(m.app, "toi", { path: m.path })
        else if (m.type === "space") {}
        else if (m.type === "theme") { if (themes.includes(m.theme)) { prefs.theme = m.theme; keep() } }
        else if (m.type === "layout") { prefs.layouts[current] = m.layout === "float" ? "float" : "tile"; keep() }
        else if (m.type === "ratio") { prefs.ratios[current] = frac(m.ratio, .2, .8); keep() }
        else if (m.type === "say") say("toi", m.text)
        else if (!w) return
        else if (m.type === "close") close(w.id)
        else if (m.type === "focus") { w.z = ++top; w.min = false; emit("state") }
        else if (m.type === "send") { w.ws = space(m.to); w.z = ++top; emit("state") }
        else if (m.type === "swap") { const a = windows.indexOf(w), b = windows.findIndex(x => x.id === m.with); if (b >= 0) { [windows[a], windows[b]] = [windows[b], windows[a]]; emit("state") } }
        else if (m.type === "min") { w.min = true; emit("state") }
        else if (m.type === "move") { Object.assign(w, { x: frac(m.x, -.5, .97), y: frac(m.y, 0, .95), w: frac(m.w, .12, 1), h: frac(m.h, .12, 1) }); emit("state") }
        else if (t && m.type === "attach") { const s = await terms.snapshot(t); ws.terms.add(t.id); send(ws, "snapshot", { id: t.id, ...s }) }
        else if (t && m.type === "input") { if (!t.done) t.proc.write(String(m.data)) }
        else if (t && m.type === "resize") terms.resize(t, m.cols, m.rows)
        else if (t && m.type === "share") { t.shared = !!m.on; emit("state") }
      } catch (e) { send(ws, "error", { error: e instanceof Oops ? e.message : "Internal error" }); if (!(e instanceof Oops)) console.error(e) }
    })
  })
})

const info = path.join(priv, "server.json")
server.on("error", e => { console.error(e.code === "EADDRINUSE" ? `Port ${port} is taken. Try PORT=7374.` : e.message); process.exit(1) })
server.listen(port, "127.0.0.1", () => {
  fs.rmSync(info, { force: true })
  fs.writeFileSync(info, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), { mode: 0o600 })
  for (const a of (process.env.SANGUINE_OPEN || "terminal,files,journal").split(",")) open(a, "toi")
  console.log(`\n  Sanguine · ${root}\n  http://localhost:${port}/?token=${session}\n`)
})
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { fs.rmSync(info, { force: true }); book.stop(); for (const id of [...terms.all.keys()]) terms.kill(id); process.exit(0) })
