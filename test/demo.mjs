// The browser-only demo, checked in Node: its shell, its temporary files, and real programs once they are built.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { Vfs } from "../demo/vfs.js"
import { Shell, parse, glob, snapshot, diff, merge } from "../demo/shell.js"
import { createBackend } from "../demo/backend.js"
import { job } from "../demo/worker.js"

const bin = path.resolve(import.meta.dirname, "../demo/bin"), real = fs.existsSync(path.join(bin, "manifest.json")) ? JSON.parse(fs.readFileSync(path.join(bin, "manifest.json"))) : []
const EMPTY = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]) // the smallest valid module
const seed = () => { const v = new Vfs(); for (const d of ["/project", "/project/src", "/bin", "/tmp"]) v.mkdir(d); v.write("/project/a.txt", "one\ntwo\nthree\n"); v.write("/project/b.md", "bé\n"); v.write("/project/my text.md", "x"); v.write("/project/src/c.js", "1"); return v }
const text = b => new TextDecoder().decode(b)
const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 5)) } throw new Error("timed out: " + f) }
function shell(v = seed(), more = {}) {
  let out = ""
  const s = new Shell({ fs: v, io: { out: t => { out += t }, live() {}, log() {} }, catalog: [{ name: "bjq", bytes: 1, about: "" }], ...more })
  return Object.assign(async line => { out = ""; await s.run(line); return out.replaceAll("\r\n", "\n") }, { s, v })
}
// What the page's Worker does, in this process. `act` stands for the program.
const fakeWorker = act => () => { const w = { terminate() { w.dead = true }, async postMessage(m) { const post = data => w.dead || w.onmessage({ data }); try { post({ done: await act(m, post) }) } catch (e) { post({ crash: e.message }) } } }; return w }
const program = (name, more) => ({ name, file: name + ".wasm", bytes: EMPTY.length, about: "test", access: [], id: "anomalyco/blood/apps/" + name, repo: "anomalyco/blood", path: "apps/" + name, url: "https://github.com/anomalyco/blood/tree/HEAD/apps/" + name, ...more })
async function desktop({ act, store, programs = [program("bjq"), program("bmd")], files = async () => new Response(EMPTY) } = {}) {
  let saved = null, resets = 0; const asked = [], messages = []
  const kept = store || { load: async () => saved, save: async (desk, f) => { saved = structuredClone({ desk, files: f || saved.files }) }, wipe: async () => { saved = null } }
  const info = { apps: [{ id: "terminal", name: "Terminal" }, { id: "files", name: "Files" }, { id: "journal", name: "Journal", single: true }, { id: "sqlite", name: "SQLite" }, { id: "editor", name: "Editor" }], programs, frames: [{ name: "work-os", title: "Work OS", id: "vasilvestre/bloodwork", repo: "vasilvestre/bloodwork", path: "", src: "work-os/demo.html", bytes: 10, about: "", access: null }] }
  const make = async () => {
    const b = createBackend({ info, seed: seed().toJSON(), store: kept, base: "https://demo.test/x/y/", startWorker: fakeWorker(act || (async () => ({ code: 0, changes: { removed: [], added: {} } }))), onReset: () => { resets++ }, fetch: async url => { asked.push(String(url)); if (!String(url).startsWith("https://demo.test/")) throw new Error("offline"); return files(String(url)) } })
    await b.ready
    const s = b.local.socket(); s.onmessage = ({ data }) => messages.push(JSON.parse(data)); await until(() => s.readyState === 1)
    const send = m => s.send(JSON.stringify(m)), term = () => b.desk.windows.find(w => w.term)
    const type = async line => { messages.length = 0; send({ type: "input", id: term().id, data: line + "\r" }) }
    const said = () => messages.filter(m => m.type === "term").map(m => m.data).join("")
    send({ type: "attach", id: term().id })
    return { b, api: b.local.api, send, type, said, messages, term, asked, resets: () => resets, saved: () => saved }
  }
  return Object.assign(await make(), { again: make })
}

test("parsing: words, quotes, pipes and redirections", async () => {
  const words = l => { const { s } = shell(); return parse(l).map(c => c.pipe.map(p => p.words.flatMap(w => s.expand(w)))) }
  assert.deepEqual(words(`echo 'a  b' "c \\"d\\"" e\\ f ''`), [[["echo", "a  b", 'c "d"', "e f", ""]]])
  assert.deepEqual(words("a|b && c;d"), [[["a"], ["b"]], [["c"]], [["d"]]])
  assert.deepEqual(words("echo $HOME '$HOME' ~/x a~ $nothing"), [[["echo", "/project", "$HOME", "/project/x", "a~"]]])
  assert.deepEqual(parse("a > b 2>> c 2>&1 < d")[0].pipe[0].redirs.map(r => r.op), [">", "2>>", "2>&1", "<"])
  for (const l of ["a |", "| a", "a && ", "echo 'x", 'echo "x', "a >", "a &", "echo $(ls)", "echo `ls`", "a ;; b"]) assert.throws(() => parse(l), /syntax/, l)
  assert.deepEqual(parse("  # nothing"), []); assert.equal(parse("a;").length, 1)
})
test("globs", () => {
  const v = seed(); v.write("/project/.cache", ""); v.write("/project/[x].md", "")
  assert.deepEqual(glob(v, "/project", "*.md"), ["[x].md", "b.md", "my text.md"])
  assert.deepEqual(glob(v, "/project", "*/*.js"), ["src/c.js"]); assert.deepEqual(glob(v, "/project", "[ab].*"), ["a.txt", "b.md"])
  assert.deepEqual(glob(v, "/project/src", "../?.txt"), ["../a.txt"]); assert.deepEqual(glob(v, "/", "/pro*/a.txt"), ["/project/a.txt"])
  assert.deepEqual(glob(v, "/project", ".c*"), [".cache"]); assert.deepEqual(glob(v, "/project", "\\[x\\].*"), ["[x].md"])
})
test("commands, exit codes and redirections", async () => {
  const run = shell(), read = p => text(run.v.read(p))
  assert.equal(await run("cat a.txt | head -n 2 > d.txt; cat d.txt"), "one\ntwo\n")
  await run("echo three >> d.txt"); assert.equal(read("/project/d.txt"), "one\ntwo\nthree\n")
  await run("cat d.txt > d.txt"); assert.equal(read("/project/d.txt"), "one\ntwo\nthree\n")
  assert.equal(await run("head -1 < a.txt"), "one\n"); assert.equal(await run("echo '*' \"*.txt\" *.txt"), "* *.txt a.txt d.txt\n")
  assert.match(await run("cat nothing; echo $?"), /nothing: not found\n1\n$/); assert.equal(await run("cat nothing 2> e.txt || echo backup"), "backup\n"); assert.match(read("/project/e.txt"), /not found/)
  assert.equal(await run("cat nothing && echo no; echo yes"), "cat: nothing: not found\nyes\n")
  assert.match(await run("truc"), /command not found/); assert.equal(run.s.status, 127); assert.match(await run("bjq"), /install bjq/)
  await run("mkdir -p x/y && cp a.txt x/y && mv x/y/a.txt x/z.txt && cp -r x w"); assert.equal(read("/project/w/z.txt"), "one\ntwo\nthree\n")
  await run("rm -r x"); assert.equal(run.v.stat("/project/x"), null)
  assert.match(await run("mv w w/inside"), /inside itself/); assert.match(await run("echo a > missing/b"), /folder not found/)
})
test("staying inside the visitor's files", async () => {
  const run = shell()
  assert.equal(await run("cd ../../../..; pwd"), "/\n"); await run("cd")
  for (const l of ["rm -r /project", "rm -r /", "rm -rf ../project", "mv /bin /tmp/b", "cd src; rm -r ../src"]) { assert.match(await run(l), /belongs to the demo|you are inside it|not found/, l); await run("cd") }
  assert.ok(run.v.stat("/project/src")); assert.ok(run.v.stat("/bin"))
  const { api, b } = await desktop()
  for (const p of ["../bin", "../../etc/passwd", "src/../../bin", "/../bin"]) await assert.rejects(api("GET", "file", { path: p }), e => e.status === 403, p)
  await assert.rejects(api("GET", "files", { path: ".sanguine" }), e => e.status === 403)
  await assert.rejects(api("POST", "rename", { path: "a.txt", to: "../bin/bjq" }), e => e.status === 403)
  await assert.rejects(api("PUT", "file", { path: "", text: "" }), /root folder/); assert.equal(b.local.raw("../bin/x.png"), "")
})
test("desktop files: same answers as the server", async () => {
  const { api } = await desktop()
  assert.deepEqual((await api("GET", "files", { path: "" })).map(f => f.name), ["src", "a.txt", "b.md", "my text.md"])
  const f = await api("GET", "file", { path: "a.txt" }), { mtime } = await api("PUT", "file", { path: "a.txt", text: "new", mtime: f.mtime })
  assert.ok(mtime > f.mtime); await assert.rejects(api("PUT", "file", { path: "a.txt", text: "old", mtime: f.mtime }), e => e.status === 409)
  await assert.rejects(api("GET", "file", { path: "nothing" }), e => e.status === 404 && e.message === "Not found"); await assert.rejects(api("GET", "nope"), e => e.status === 404)
  await api("POST", "trash", { path: "a.txt" }); assert.deepEqual(await api("GET", "find", { q: "a.txt" }), []); assert.deepEqual(await api("GET", "find", { q: "C JS" }), ["src/c.js"])
})
test("merging a program's changes", () => {
  const v = seed(), before = snapshot(v), w = Vfs.from(before)
  assert.ok(!Object.keys(before).some(p => p.startsWith("/bin")))
  w.write("/project/a.txt", "program"); w.write("/project/b.md", "program"); w.mkdir("/project/new"); w.write("/project/new/n.txt", "n"); w.rm("/project/src"); w.rm("/project/my text.md"); w.write("/out", "x")
  const changes = diff(before, w.toJSON())
  // Meanwhile, on the page:
  v.write("/project/b.md", "visitor"); v.write("/project/src/d.js", "2"); v.write("/project/my text.md", "visitor"); v.write("/project/elsewhere.txt", "kept")
  const notes = merge(v, before, changes, "bjq").join("\n"), read = p => text(v.read(p))
  assert.equal(read("/project/a.txt"), "program"); assert.equal(read("/project/new/n.txt"), "n"); assert.equal(read("/project/elsewhere.txt"), "kept")
  assert.equal(read("/project/b.md"), "visitor"); assert.equal(read("/project/b.conflict-bjq.md"), "program"); assert.equal(read("/project/my text.md"), "visitor")
  assert.equal(v.stat("/project/src/c.js"), null); assert.equal(read("/project/src/d.js"), "2"); assert.equal(v.stat("/out"), null)
  for (const re of [/b\.md changed/, /my text\.md changed/, /src has new files/, /out is outside/]) assert.match(notes, re)
})
test("install, run, reload, reset", async () => {
  const act = async (m, post) => { const f = Vfs.from(m.fs); post({ out: new TextEncoder().encode(`got ${m.args} ${m.stdin?.length}\n`) }); f.write("/project/output.txt", "ok"); return { code: 3, changes: diff(m.fs, f.toJSON()) } }
  const d = await desktop({ act }), done = re => until(() => re.test(d.said()))
  await d.type("bjq . a.txt"); await done(/not installed/)
  await d.type("install bjq"); await done(/is installed/); assert.deepEqual(d.asked, ["https://demo.test/x/y/bin/bjq.wasm"]); assert.deepEqual(d.b.fs.read("/bin/bjq"), EMPTY)
  await until(() => d.messages.some(m => m.type === "state" && m.apps.some(a => a.id === "bjq")))
  await d.type("cat a.txt | bjq . ; echo code $?"); await done(/got \. 14\r\ncode 3/); assert.equal(text(d.b.fs.read("/project/output.txt")), "ok")
  await d.b.flush(); const e = await d.again(); assert.ok(e.b.fs.stat("/bin/bjq")); assert.equal(e.b.desk.windows.length, 3)
  await e.type("uninstall bjq"); await until(() => !e.b.fs.stat("/bin/bjq")); await e.type("bjq"); await until(() => /not installed/.test(e.said()))
  await e.b.reset(); assert.equal(e.resets(), 1); await e.b.flush(); assert.equal(e.saved(), null)
  const f = await d.again(); assert.equal(f.b.fs.stat("/project/output.txt"), null); assert.equal(f.b.fs.stat("/bin/bjq"), null)
})
test("Ctrl+C stops a program without changing anything, and typing works again", async () => {
  const d = await desktop({ act: () => new Promise(() => {}) })
  await d.type("install bjq"); await until(() => /is installed/.test(d.said()))
  await d.type("bjq . a.txt > z.txt; echo never"); await new Promise(r => setTimeout(r, 30)); d.send({ type: "input", id: d.term().id, data: "\x03" })
  await until(() => /\^C/.test(d.said())); await d.type("echo code $?"); await until(() => /code 130/.test(d.said()))
  assert.equal(d.b.fs.stat("/project/z.txt"), null); assert.doesNotMatch(d.said(), /never\r\n/)
})
test("line editing, history and completion", async () => {
  const { s } = shell(), type = t => s.input(t)
  type("ech x"); type("\x1b[D\x1b[D"); type("o"); assert.equal(s.line, "echo x"); type("\x01\x0b"); assert.equal(s.line, "")
  type("cat my\t"); assert.equal(s.line, "cat my\\ text.md "); type("\x15install b\t"); assert.equal(s.line, "install bjq "); type("\x15cat s\t"); assert.equal(s.line, "cat src/")
  type("\x15echo é😀\x7f"); assert.equal(s.line, "echo é"); type("\r"); await until(() => !s.busy); type("\x1b[A"); assert.equal(s.line, "echo é"); type("\x1b[B"); assert.equal(s.line, "")
})
test("Store: nothing without confirmation, a plan works once, honest reasons", async () => {
  const { api, b, asked } = await desktop(), { packages, errors } = await api("GET", "store")
  assert.ok(errors.length); const bjq = packages.find(p => p.name === "bjq"); assert.ok(bjq.runnable && !bjq.installed)
  const { plan, steps } = await api("POST", "store/plan", { id: bjq.id }); assert.deepEqual(steps, ["install bjq"]); assert.equal(b.fs.stat("/bin/bjq"), null)
  const before = asked.length; await api("POST", "store/inspect", { url: bjq.url }); assert.equal(asked.length, before)
  assert.deepEqual(await api("POST", "store/install", { plan }), { app: "bjq" }); await assert.rejects(api("POST", "store/install", { plan }), e => e.status === 409)
  assert.equal((await api("GET", "store")).packages.find(p => p.id === bjq.id).installed, "bjq"); await api("POST", "store/remove", { app: "bjq" }); assert.equal(b.fs.stat("/bin/bjq"), null)
  await assert.rejects(api("POST", "store/remove", { app: "../project" }), e => e.status === 404)
})
test("Store sources down: the copy takes over, with its date", async () => {
  const saved = { at: Date.UTC(2026, 11, 25), packages: [{ id: "a/b", name: "b", repo: "a/b", path: "", access: null }] }
  const b = createBackend({ info: { apps: [], programs: [], frames: [], shelf: "store.json" }, seed: seed().toJSON(), store: { load: async () => null, save: async () => {}, wipe: async () => {} }, base: "https://demo.test/", fetch: async u => { if (String(u) !== "https://demo.test/store.json") throw new Error("down"); return Response.json(saved) } })
  const r = await b.local.api("GET", "store"); assert.equal(r.packages[0].why, "Not compiled for the browser yet"); assert.match(r.errors.join(), /copy from 2\d December 2026/)
  await assert.rejects(b.local.api("POST", "store/plan", { id: "a/b" }), /Not compiled/)
})
test("real programs: installed, run, read", { skip: !real.length && "demo/bin is empty" }, async () => {
  for (const p of real) assert.equal(fs.statSync(path.join(bin, p.file)).size, p.bytes, p.name)
  const d = await desktop({ act: job, programs: real.map(p => program(p.name, p)), files: async u => new Response(fs.readFileSync(path.join(bin, path.basename(u)))) }), done = re => until(() => re.test(d.said()))
  if (real.some(p => p.name === "bjq")) {
    d.b.fs.write("/project/n.json", '{"a":[1,2,3]}'); await d.type("install bjq"); await done(/is installed/)
    await d.type("bjq '.a | length' n.json"); await done(/\n3\r?\n|\x1b\[[\d;]*m3/); await d.type("cat n.json | bjq '.a[2]' > r.txt; cat r.txt; echo end"); await done(/3\r\nend/)
  }
  if (real.some(p => p.name === "bsqlite")) {
    const db = path.resolve(import.meta.dirname, "../demo/project/data/workshop.db"); d.b.fs.write("/project/x.db", fs.readFileSync(db)); await d.type("install bsqlite"); await done(/is installed/)
    const r = await d.api("POST", "sql", { path: "x.db", sql: "SELECT name FROM sqlite_schema WHERE type='table'", limit: 5 }); assert.deepEqual(r.columns, ["name"]); assert.deepEqual(r.rows.map(r => r[0]).sort(), ["customers", "lines", "orders"])
    await assert.rejects(d.api("POST", "sql", { path: "x.db", sql: "DELETE FROM customers" }))
    await assert.rejects(d.api("POST", "sql", { path: "x.db", sql: "SELECT nope" }))
  }
})
