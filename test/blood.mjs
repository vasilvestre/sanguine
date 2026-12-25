// Checks aimed at the Blood server's own code: SANGUINE_CORE=/path/to/sanguine-core node --test test/blood.mjs
// test/run.mjs and test/store.mjs also run on it, unchanged, with the same variable.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import net from "node:net"
import path from "node:path"
import { spawn, execFileSync } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import WebSocket from "ws"

const core = process.env.SANGUINE_CORE, skip = !core && "SANGUINE_CORE is not set"
const here = path.resolve(import.meta.dirname, ".."), sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, what = f) => { for (let i = 0; i < 300; i++) { const v = await f(); if (v) return v; await sleep(40) } throw new Error("timed out: " + what) }
const free = () => new Promise(r => { const n = net.createServer().listen(0, "127.0.0.1", () => { const { port } = n.address(); n.close(() => r(port)) }) })

async function start(dir, env = {}) {
  const port = await free(), url = `http://127.0.0.1:${port}`
  const srv = spawn(core, [dir], { env: { ...process.env, SANGUINE_HOME: here, PORT: port, SHELL: "/bin/bash", HOME: path.join(dir, "home"), ...env }, stdio: ["ignore", "ignore", "inherit"] })
  const info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(dir, ".sanguine/server.json"))) } catch {} }, "server start")
  const me = { srv, port, url, info, state: null, seen: "", snap: null }
  me.api = async (method, route, body, agent = "claude") => { const r = await fetch(`${url}/api/${route}`, { method, body: body && JSON.stringify(body), headers: { Authorization: `Bearer ${info.token}`, "X-Agent": agent } }); return { status: r.status, body: await r.json() } }
  me.ws = await new Promise((ok, no) => { const s = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: url, headers: { Cookie: `sanguine=${info.token}` } }); s.on("open", () => ok(s)); s.on("error", no)
    s.on("message", d => { const m = JSON.parse(d); if (m.type === "state") me.state = m; if (m.type === "term") me.seen += m.data; if (m.type === "snapshot") me.snap = m }) })
  me.send = m => me.ws.send(JSON.stringify(m)); await until(() => me.state, "first state")
  me.stop = async () => { me.ws.terminate(); const over = new Promise(r => srv.once("exit", r)); srv.kill(); return over }
  return me
}
const temp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-blood-"))); fs.mkdirSync(path.join(d, "home")); return d }
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
let dir, s
before(async () => { if (skip) return; dir = temp(); s = await start(dir) })
after(async () => { if (skip) return; await s.stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })

test("SQL that Blood's SQLite does not know still gets an answer", { skip }, async () => {
  const db = new DatabaseSync(path.join(dir, "x.db")); db.exec("create table t(a real, b blob); insert into t values (1.5, x'00ff')"); db.close()
  const q = async (sql, limit) => (await s.api("POST", "sql", { path: "x.db", sql, limit })).body
  assert.deepEqual(await q("select a, b from t"), { columns: ["a", "b"], rows: [[1.5, "<blob 2 octets>"]], more: false })
  const many = "with recursive r(n) as (select 1 union all select n+1 from r where n < 50) select n from r"
  assert.equal((await q(many)).rows.length, 50); const some = await q(many, 7); assert.equal(some.rows.length, 7); assert.equal(some.more, true)
  assert.match((await q("select nope from t")).error, /no such column/)
})
test("a terminal: accents, colours, resizing, a large paste, and its screen for a newcomer", { skip }, async () => {
  const w = s.state.windows.find(w => w.app === "terminal"); s.send({ type: "attach", id: w.id }); await until(() => s.snap, "snapshot")
  s.send({ type: "resize", id: w.id, cols: 101, rows: 31 })
  s.send({ type: "input", id: w.id, data: "stty size; printf '\\033[31mété 🩸\\033[0m\\n'\r" }); await until(() => s.seen.includes("31 101") && s.seen.includes("été 🩸"), "output")
  // Larger than the terminal's own buffer: nothing may be lost, and the server must not stall.
  const line = "0123456789".repeat(100) + "\n"
  s.send({ type: "input", id: w.id, data: "stty -echo; head -c 300300 | wc -c; stty echo\r" }); await sleep(400); s.send({ type: "input", id: w.id, data: line.repeat(300) })
  assert.equal((await s.api("GET", "agent/state")).status, 200); await until(() => s.seen.includes("300300\r\n"), "paste")
  s.snap = null; s.send({ type: "attach", id: w.id }); await until(() => s.snap, "second snapshot"); assert.match(s.snap.data, /été 🩸/); assert.equal(s.snap.cols, 101)
})
test("a browser that falls behind slows the program down, and loses nothing", { skip }, async () => {
  const w = s.state.windows.find(w => w.app === "terminal"), rss = () => +/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${s.srv.pid}/status`, "utf8"))[1] / 1024
  s.seen = ""; s.ws._socket.pause(); await sleep(50); s.ws.send(JSON.stringify({ type: "input", id: w.id, data: "yes 0123456789 | head -c 66000000; echo; echo end-$((40+2))\r" })); await sleep(2000)
  assert.ok(rss() < 60, `${rss()} MB held for a browser that is not reading`); assert.equal((await s.api("GET", "agent/state")).status, 200)
  s.ws._socket.resume(); await until(() => s.seen.slice(-300).includes("end-42"), "the rest of the output"); assert.ok(s.seen.length > 66e6, "output lost"); s.seen = ""
})
test("two commands sent at once each get their own terminal", { skip }, async () => {
  const [a, b] = await Promise.all(["a", "b"].map(x => s.api("POST", "agent/run", { command: `echo un-${x}$((1+1))`, wait: 10 })))
  assert.notEqual(a.body.terminal, b.body.terminal); assert.match(a.body.output, /\nun-a2/); assert.match(b.body.output, /\nun-b2/)
})
test("closing a window ends a program that ignores the hang-up", { skip }, async () => {
  const r = await s.api("POST", "agent/run", { command: "trap '' HUP; echo pid=$$; while :; do sleep 0.2; done", wait: 1 }, "closer"), pid = +/pid=(\d+)/.exec(r.body.output)[1]
  assert.equal(r.body.running, true); assert.ok(alive(pid)); s.send({ type: "close", id: s.state.windows.find(w => w.term === r.body.terminal).id })
  await until(() => !alive(pid), "still running after being closed")
})
test("the end of a command is seen even when the shell is wrapped", { skip }, async () => {
  const d = temp(); fs.writeFileSync(path.join(d, "home/.bashrc"), `[ -n "$DEDANS" ] || DEDANS=1 exec script -q -c "exec bash" /dev/null\nPS1='ready> '; unset HISTFILE\n`)
  const x = await start(d); try {
    const t = Date.now(), r = await x.api("POST", "agent/run", { command: "sleep 1 && echo $((6*7))", wait: 10 }); assert.match(r.body.output, /\n42\n/); assert.equal(r.body.running, false); assert.ok(Date.now() - t < 6000)
    assert.equal((await x.api("POST", "agent/run", { command: "sleep 30", wait: 1 })).body.running, true)
  } finally { await x.stop(); fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }) }
})
test("odd requests are refused and the server stays up", { skip }, async () => {
  const raw = text => new Promise(r => { let got = ""; const c = net.connect(s.port, "127.0.0.1", () => c.write(text)); c.on("data", d => { got += d }); c.on("close", () => r(got)); c.on("error", () => r(got)); setTimeout(() => c.destroy(), 700) })
  const auth = `Host: 127.0.0.1:${s.port}\r\nAuthorization: Bearer ${s.info.token}\r\n`
  const [bad, big, body, two, up] = await Promise.all([raw("nonsense\r\n\r\n"), raw(`GET / HTTP/1.1\r\nX: ${"a".repeat(40000)}`), raw(`POST /api/mkdir HTTP/1.1\r\n${auth}Content-Length: 9000000\r\n\r\n`),
    raw(`GET /api/journal HTTP/1.1\r\n${auth}\r\nGET /api/find?q=x HTTP/1.1\r\n${auth}\r\n`), raw(`GET /ws HTTP/1.1\r\n${auth}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\n\r\n`)])
  assert.match(bad, /^HTTP\/1.1 400/); assert.match(big, /^HTTP\/1.1 431/); assert.match(body, /^HTTP\/1.1 413/); assert.equal(two.match(/HTTP\/1.1 200/g).length, 2); assert.match(up, /^HTTP\/1.1 403/)
  assert.equal((await s.api("POST", "mkdir", { path: "../x" })).status, 403); assert.equal((await fetch(s.url + "/..%2fpackage.json", { headers: { Cookie: `sanguine=${s.info.token}` } })).status, 404)
  assert.equal((await s.api("GET", "agent/state")).status, 200)
})
test("stopping leaves nothing behind, and settings and journal come back", { skip }, async () => {
  const d = temp(); let x = await start(d); x.send({ type: "theme", theme: "lichen", ws: 1 }); await until(() => x.state.theme === "lichen"); await x.api("POST", "agent/say", { text: "à demain" })
  assert.equal(fs.statSync(path.join(d, ".sanguine/server.json")).mode & 0o777, 0o600)
  const r = await x.api("POST", "agent/run", { command: "echo pid=$$; sleep 60", wait: 1 }), pid = +/pid=(\d+)/.exec(r.body.output)[1]
  assert.equal(await x.stop(), 0); assert.ok(!fs.existsSync(path.join(d, ".sanguine/server.json"))); await until(() => !alive(pid), "shell left behind")
  x = await start(d); assert.equal(x.state.theme, "lichen"); assert.equal((await x.api("GET", "journal")).body.at(-1).text, "à demain"); await x.stop(); fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})
