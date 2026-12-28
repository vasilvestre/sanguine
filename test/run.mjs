// End-to-end checks: starts a real server on a throwaway workspace and talks to it like a browser and like an agent.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import WebSocket from "ws"
import http from "node:http"
import { which } from "../server/apps.mjs"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const here = path.resolve(import.meta.dirname, ".."), dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-"))), port = 20000 + process.pid % 20000, url = `http://127.0.0.1:${port}`
let srv, info, ws, state, claude, opencode
const msgs = []
const api = (method, route, body, headers = {}) => fetch(`${url}/api/${route}`, { method, body: body && JSON.stringify(body), headers: { Cookie: `sanguine=${info.token}`, ...headers } }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))
const until = async f => { for (let i = 0; i < 300; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 50)) } throw new Error("timed out: " + f) }
const mcp = async agent => { const c = new Client({ name: "t", version: "1" }); await c.connect(new StdioClientTransport({ command: process.env.SANGUINE_CORE || process.execPath, args: process.env.SANGUINE_CORE ? ["--mcp"] : [path.join(here, "server/mcp.mjs")], env: { ...process.env, SANGUINE_WORKSPACE: dir, SANGUINE_AGENT: agent } })); return async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return Object.assign(r, { text: r.content[0].text, close: () => c.close() }) } }
const live = () => new Promise((ok, no) => { const s = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: url, headers: { Cookie: `sanguine=${info.token}` } }); s.on("message", d => { const m = JSON.parse(d); msgs.push(m); if (m.type === "state") state = m }); s.on("open", () => ok(s)); s.on("error", no) })

before(async () => {
  fs.writeFileSync(path.join(dir, "a.txt"), "un"); fs.symlinkSync("/etc", path.join(dir, "dehors"))
  const db = new DatabaseSync(path.join(dir, "x.db")); db.exec("create table t(a, b); insert into t values (1, 'x'), (9007199254740993, null)"); db.close()
  // SANGUINE_CORE=/path/to/sanguine-core runs these same checks on the Blood server.
  const core = process.env.SANGUINE_CORE
  srv = spawn(core || process.execPath, core ? [dir] : ["--no-warnings", path.join(here, "server/main.mjs"), dir], { env: { ...process.env, SANGUINE_HOME: here, PORT: port, SHELL: "/bin/bash", HOME: path.join(dir, "sans-home") }, stdio: "inherit" })
  info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(dir, ".sanguine/server.json"))) } catch {} })
  ws = await live(); claude = await mcp("claude"); opencode = await mcp("opencode"); await until(() => state)
})
after(async () => { ws.close(); await (await claude("desk_state")).close(); await (await opencode("desk_state")).close(); srv.kill(); fs.rmSync(dir, { recursive: true }) })

test("refuses without a token, from another site or another host", async () => {
  assert.equal((await fetch(url)).status, 401)
  assert.equal((await api("GET", "files?path=", null, { Origin: "https://evil.test" })).status, 403)
  const code = await new Promise(r => http.get({ port, host: "127.0.0.1", headers: { Host: "evil.test" } }, x => r(x.statusCode)))
  assert.equal(code, 421)
  await assert.rejects(new Promise((ok, no) => { const s = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: "https://evil.test", headers: { Cookie: `sanguine=${info.token}` } }); s.on("open", ok); s.on("error", no) }))
})
test("files stay inside the workspace", async () => {
  for (const p of ["../../etc/passwd", "dehors/passwd", ".sanguine/server.json"]) assert.equal((await api("GET", "file?path=" + encodeURIComponent(p))).status, 403, p)
  assert.equal((await api("POST", "trash", { path: "dehors" })).status, 200); assert.ok(fs.existsSync("/etc/passwd"))
  assert.equal((await api("POST", "trash", { path: "" })).status, 400)
  assert.equal((await api("POST", "trash", { path: ".sanguine" })).status, 403)
})
test("the editor does not overwrite a change made elsewhere", async () => {
  const f = (await api("GET", "file?path=a.txt")).body
  await new Promise(r => setTimeout(r, 15)); fs.writeFileSync(path.join(dir, "a.txt"), "agent")
  assert.equal((await api("PUT", "file", { path: "a.txt", text: "moi", mtime: f.mtime })).status, 409)
  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "agent")
  const g = (await api("GET", "file?path=a.txt")).body
  assert.equal((await api("PUT", "file", { path: "a.txt", text: "moi", mtime: g.mtime })).status, 200)
})
test("SQLite: read only, exact large integers, runaway query stopped", async () => {
  const r = await api("POST", "sql", { path: "x.db", sql: "select * from t" })
  assert.deepEqual(r.body.rows, [["1", "x"], ["9007199254740993", null]])
  assert.equal((await api("POST", "sql", { path: "x.db", sql: "delete from t" })).status, 400)
  assert.equal((await api("POST", "sql", { path: "x.db", sql: "with recursive r(n) as (select 1 union all select n+1 from r) select count(*) from r" })).status, 408)
})
test("an agent works in a visible terminal, not in mine", async () => {
  const r = await claude("term_run", { command: "echo $((6*7)) && sleep 1 && echo fini" })
  assert.match(r.text, /42\nfini/); const id = r.text.match(/\[(t\d+)/)[1]
  const again = await claude("term_run", { command: "sleep 30", wait: 1 }); assert.match(again.text, /still running/)
  assert.ok(state.windows.some(w => w.term === id && w.by === "claude"))
  assert.match((await opencode("term_read", { terminal: id })).text, /fini/)
  const mine = state.windows.find(w => w.app === "terminal" && w.by === "toi")
  assert.ok((await opencode("term_read", { terminal: mine.term })).isError)
  assert.ok((await opencode("term_run", { terminal: mine.term, command: "id" })).isError)
  ws.send(JSON.stringify({ type: "share", id: mine.id, on: true })); await until(() => state.windows.find(w => w.id === mine.id).shared)
  assert.ok(!(await opencode("term_read", { terminal: mine.term })).isError)
})
test("Claude and OpenCode talk to each other, and I see everything", async () => {
  await opencode("desk_inbox")
  const wait = opencode("desk_inbox", { wait: 10 })
  await claude("desk_say", { text: "schéma prêt" })
  const got = JSON.parse((await wait).text); assert.equal(got.at(-1).text, "schéma prêt"); assert.equal(got.at(-1).by, "claude")
  assert.deepEqual(JSON.parse((await opencode("desk_inbox")).text), [])
  await until(() => msgs.some(m => m.type === "message" && m.message.text === "schéma prêt"))
  await claude("desk_open", { app: "sqlite", path: "x.db" }); await until(() => state.windows.some(w => w.path === "x.db" && w.by === "claude"))
  assert.ok((await claude("desk_open", { app: "editor", path: "../x" })).isError)
})
test("workspaces, tiles and theme: an agent's terminal stays in its workspace", async () => {
  ws.send(JSON.stringify({ type: "open", app: "terminal", ws: 2 })); await until(() => state.windows.some(w => w.app === "terminal" && w.by === "toi" && w.ws === 2))
  assert.ok(state.windows.filter(w => w.term && w.by === "claude").every(w => w.ws === 5))
  const [a, b] = state.windows; ws.send(JSON.stringify({ type: "swap", id: a.id, with: b.id })); await until(() => state.windows[0].id === b.id)
  ws.send(JSON.stringify({ type: "send", id: a.id, to: 3 })); await until(() => state.windows.find(w => w.id === a.id).ws === 3)
  ws.send(JSON.stringify({ type: "theme", theme: "../x" })); ws.send(JSON.stringify({ type: "theme", theme: "ardoise" })); await until(() => state.theme === "ardoise")
  ws.send(JSON.stringify({ type: "layout", layout: "float", ws: 2 })); await until(() => state.layouts[2] === "float")
  assert.deepEqual((await api("GET", "find?q=x.db")).body, ["x.db"])
})
test("notes: links, conflict, search by an agent", { skip: !which("hemalith-cli") && "Hemalith engine not in PATH" }, async () => {
  await api("GET", "notes"); await until(() => state.notes.state === "ready")
  assert.match((await claude("notes_add", { path: "Plan.md", text: "# Plan\nVoir [[Idée]] #projet" })).text, /created/)
  assert.match((await claude("notes_add", { path: "Idée.md", text: "Retour au [[Plan]] <script>x</script>" })).text, /created/)
  assert.match((await claude("notes_add", { path: "Idée.md", text: "suite" })).text, /Added/)
  assert.match((await opencode("notes_search", { query: "tag:#projet" })).text, /Plan\.md/)
  assert.match((await opencode("notes_read", { path: "Plan.md" })).text, /Idée\.md/)
  const n = m => api("POST", "notes", m), old = (await n({ op: "read", path: "Plan.md" })).body.file.revision
  assert.equal((await n({ op: "save", path: "Plan.md", revision: old, text: "neuf" })).status, 200)
  assert.equal((await n({ op: "save", path: "Plan.md", revision: old, text: "vieux" })).status, 409)
  assert.equal((await n({ op: "read", path: "../a.txt" })).status, 400)
  assert.equal((await n({ op: "convert", path: "" })).status, 400)
  assert.doesNotMatch((await n({ op: "render", path: "Idée.md", text: "<script>x</script>" })).body, /<script/)
})
