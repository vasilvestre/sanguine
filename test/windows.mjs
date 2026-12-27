// What agents show: starts a server that opens the journal alone and spreads the agents' windows over the workspaces.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import WebSocket from "ws"

const here = path.resolve(import.meta.dirname, ".."), dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-"))), port = 20000 + process.pid % 20000
let srv, info
const agent = async (route, body, who = "npc") => {
  const r = await fetch(`${info.url}/api/agent/${route}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${info.token}`, "X-Agent": who, "Content-Type": "application/json" }, body: body && JSON.stringify(body) })
  return { status: r.status, body: await r.json() }
}
// The page's own link says where each window is.
const seen = () => new Promise((ok, no) => {
  const s = new WebSocket(`${info.url.replace("http", "ws")}/ws`, { headers: { Cookie: `sanguine=${info.token}`, Origin: info.url } })
  s.onerror = no; s.onmessage = e => { const m = JSON.parse(e.data); if (m.type === "state") { s.close(); ok(m.windows.map(w => `${w.ws} ${w.path || w.app}${w.min ? " min" : ""}`).sort()) } }
})
before(async () => {
  for (const f of ["a.md", "b.md"]) fs.writeFileSync(path.join(dir, f), f)
  fs.writeFileSync(path.join(dir, "raw.bin"), Buffer.from([0, 1]))
  const core = process.env.SANGUINE_CORE
  srv = spawn(core || process.execPath, core ? [dir] : ["--no-warnings", path.join(here, "server/main.mjs"), dir], { env: { ...process.env, SANGUINE_HOME: here, SANGUINE_OPEN: "journal", SANGUINE_SPREAD: "1", PORT: port, SHELL: "/bin/bash", HOME: path.join(dir, "home") }, stdio: "ignore" })
  for (let i = 0; !info; i++) { try { info = JSON.parse(fs.readFileSync(path.join(dir, ".sanguine/server.json"))) } catch (e) { if (i > 200) throw e; await new Promise(r => setTimeout(r, 50)) } }
})
after(() => { srv.kill(); fs.rmSync(dir, { recursive: true }) })

test("opens only what SANGUINE_OPEN names", async () => assert.deepEqual(await seen(), ["1 journal"]))
test("a full path is the same file, and nothing opens empty", async () => {
  const open = path => agent("open", { app: "editor", path })
  const { window } = (await open(path.join(dir, "a.md"))).body
  assert.equal((await open("a.md")).body.window, window)
  assert.equal((await open("missing.md")).status, 404)
  assert.equal((await open("raw.bin")).status, 415)
  assert.equal((await open()).status, 400)
  assert.equal((await open("../x")).status, 403)
  assert.deepEqual(await seen(), ["1 journal", "2 a.md"])
})
test("files one at a time in the second workspace, terminals in the third", async () => {
  await agent("open", { app: "editor", path: "b.md" }); await agent("open", { app: "terminal" }); await agent("open", { app: "terminal", space: 1 })
  assert.deepEqual(await seen(), ["1 journal", "1 terminal", "2 a.md min", "2 b.md", "3 terminal"])
  await agent("open", { app: "editor", path: "a.md" })
  assert.deepEqual(await seen(), ["1 journal", "1 terminal", "2 a.md", "2 b.md min", "3 terminal"])
})
test("tidy puts away the windows of one agent only", async () => {
  await agent("open", { app: "sqlite", path: "b.md" }, "other")
  await agent("tidy", {})
  assert.deepEqual(await seen(), ["1 journal", "2 b.md", "5 a.md", "5 b.md min"])
  await agent("tidy", {})
  assert.deepEqual(await seen(), ["1 journal", "2 b.md"])
})
