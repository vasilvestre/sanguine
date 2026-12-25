// The Store, without network: hostile directories, and nothing runs before a confirmation by the user.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { spawn, execFileSync } from "node:child_process"
import { parseCsv, readWatch, readBank, readBankPage, parseUrl, readManifest, catalog, inspect } from "../public/catalog.js"
import { store } from "../server/store.mjs"
import { loadApps } from "../server/apps.mjs"

const here = path.resolve(import.meta.dirname, ".."), dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-store-"))), A = "a".repeat(40)
const head = "repository,group,commit,stars,pushed_at,license,url\n", manifest = 'Package { name: "tool" entry: "tool.main" caps: [.Fs, .Stdio] }'
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim()
const until = async f => { for (let i = 0; i < 160; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 50)) } throw new Error("timed out: " + f) }
// A fake web: { "url prefix": text }. Everything else is a 404.
const web = pages => async url => { const hit = Object.keys(pages).filter(k => String(url).startsWith(k)).sort((a, b) => b.length - a.length)[0]; return hit ? new Response(pages[hit]) : new Response("no", { status: 404 }) }
const bankOf = packages => `window.BLOOD_BANK = ${JSON.stringify({ packages })};`
const W = "https://blood-watch.kit-langton.workers.dev/", B = "https://bloodbank.console.so/", RAW = "https://raw.githubusercontent.com/", API = "https://api.github.com/repos/"

let sha, bin, marks
before(() => {
  // A local repository stands for GitHub, and a fake `blood` leaves a mark each time it runs.
  const up = path.join(dir, "github/me/tool.git"); fs.mkdirSync(up, { recursive: true }); git(up, "init", "-q")
  fs.writeFileSync(path.join(up, "package.blood"), manifest); git(up, "add", "."); git(up, "commit", "-qm", "one"); sha = git(up, "rev-parse", "HEAD")
  bin = path.join(dir, "bin"); marks = path.join(dir, "marks"); fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, "blood"), `#!/bin/sh\necho "$PWD $*" >> '${marks}'\nprintf '#!/bin/sh\\necho hello\\n' > "$4"; chmod +x "$4"\n`, { mode: 0o755 })
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

test("hostile CSV: quotes, booby-trapped repositories and misleading text don't get through", () => {
  assert.deepEqual(parseCsv('a,"b ""c"", d"\r\n1,2'), [["a", 'b "c", d'], ["1", "2"]])
  const rows = readWatch(head + [`me/tool,x,${A},12,2026-01-01,MIT,javascript:alert(1)`, `../../etc,x,${A},1,,,`, `me/..,x,${A},1,,,`, `-x/y,x,${A},1,,,`, "me/$(id),x,y,1,,,", `me/z,x,--upload-pack=x,NaN,yesterday,"<img>",`].join("\n"))
  assert.deepEqual(rows.map(r => r.repo), ["me/tool", "me/z"])
  assert.equal(rows[0].url, `https://github.com/me/tool/tree/${A}`); assert.equal(rows[0].access, null)
  assert.deepEqual([rows[1].commit, rows[1].stars, rows[1].updated], ["", 0, ""])
  assert.throws(() => readWatch("<html>down</html>"))
})
test("hostile Blood Bank: made-up paths, options and access", () => {
  const p = more => ({ repo: "me/tool", name: "x", description: "d", status: "works", needs: ["Fs"], command: `blood pkg add github:me/tool@${A}`, ...more })
  const got = readBank(bankOf([p(), p({ command: `blood pkg add github:me/tool@${A} --path ../../x` }), p({ repo: "me/tool;id" }), p({ needs: ["Fs", "Root"] }), p({ status: "no-install", needs: [] }), p({ command: "blood pkg add github:me/tool@--exec" }), null]))
  assert.equal(got.length, 4); assert.ok(got.every(p => p.library && !p.runnable && p.why)); assert.deepEqual(got[0].access, ["Fs"]); assert.deepEqual(got[1].access, ["Fs", "Unknown"])
  assert.equal(got[2].access, null, "not installed, so access unknown"); assert.equal(got[3].ref, "")
  assert.ok(!/[\u202e\n]/.test(readBank(bankOf([p({ name: "a\u202eb\nc" })]))[0].name))
  const row = (page, tip) => `<a class="go" href="p/${page}/index.html"><span data-tip="${tip}|x"></span><b>n&lt;i&gt;</b><span class="d">a<script>x</script>&amp;b</span><span class="st works">Works</span></a>`
  const html = readBankPage(row("me/tool/sub", "Type O") + row("me/tool/../x", "Type O") + row("me/other", "Type AB"))
  assert.deepEqual(html.map(x => [x.id, x.access]), [["me/tool/sub", []], ["me/other", null]]); assert.equal(html[0].name, "n<i>"); assert.equal(html[0].about, "ax&b")
})
test("one source being down doesn't take the other with it, and both merge by repository", async () => {
  const csv = head + `Me/Tool,x,${A},50,2026-02-01,MIT,\nme/alone,x,${A},1,2026-01-01,,`, bank = bankOf([{ repo: "me/tool", name: "tool", status: "works", needs: [], command: `blood pkg add github:me/tool@${A}`, stars: 3 }])
  const both = await catalog(web({ [W]: csv, [B]: bank }))
  assert.deepEqual(both.packages.map(p => [p.id, p.source, p.stars]), [["me/tool", "bank", 50], ["me/alone", "watch", 1]]); assert.deepEqual(both.errors, [])
  const one = await catalog(web({ [W]: csv })); assert.equal(one.packages.length, 2); assert.match(one.errors[0], /Blood Bank/)
  const other = await catalog(web({ [B]: bank })); assert.equal(other.packages.length, 1); assert.match(other.errors[0], /Blood Watch/)
  const big = await catalog(async () => new Response("x".repeat(9e6))); assert.equal(big.errors.length, 2)
})
test("only GitHub repository addresses are accepted", () => {
  for (const u of ["https://github.com/me/tool", "https://github.com/me/tool.git", "https://github.com/me/tool/", "https://github.com/me/tool/tree/main/a/b"]) assert.equal(parseUrl(u).repo, "me/tool", u)
  assert.deepEqual([parseUrl("https://github.com/me/tool/tree/main/a/b").ref, parseUrl("https://github.com/me/tool/tree/main/a/b").path], ["main", "a/b"])
  for (const u of ["http://github.com/a/b", "https://github.com.evil.test/a/b", "https://evil.test/github.com/a/b", "https://x@github.com/a/b", "https://github.com:1/a/b", "https://github.com/a", "https://github.com/a/..", "https://github.com/a/b/tree/main/../../c", "https://github.com/a/b/tree/main/%2e%2e/c", "https://github.com/a/b/tree/--x", "https://github.com/a/b/tree/%zz", "https://github.com/a/b/blob/main/x", "https://github.com/a/b?x=1", "git@github.com:a/b", "file:///etc/passwd", "", null, {}]) assert.throws(() => parseUrl(u), undefined, String(u))
})
test("access read from package.blood never hides what is unknown", async () => {
  const of = (t, ...a) => readManifest(t, ...a).access
  assert.deepEqual(of(manifest), ["Fs", "Stdio"]); assert.deepEqual(of('Package { name: "a" caps: [] }'), []); assert.equal(of('Package { name: "a" }'), null)
  assert.deepEqual(of('Package { name: "a" // caps: []\n deps: [Dep { name: "http", source: .Blood, caps: [.Net], allow_ffi: true }] }'), ["Net", "Native", "Unknown"])
  assert.deepEqual(of('Package { name: "a" caps: [] ffi: Ffi { symbols: ["x"] common: Link { c_sources: ["x.c"] } } }'), ["Native", "Build"])
  assert.deepEqual(of('Package { name: "a" caps: [.Root] deps: [Dep { name: "b", source: .Blood }] }', 'Workspace { members: ["."] grants: [Grant { via: ["b", "c"], caps: [.Process] }] }'), ["Process", "Unknown"])
  assert.deepEqual(of('Package { name: "a" }', null, "pub fn main() -> u8 needs { std.sys.Net, std.sys.Stdio } {"), ["Net", "Stdio", "Unknown"])
  assert.equal(readManifest('Package { name: "a" caps: [] entry: "-o x" }').entry, "")
  for (const t of ["", "Package {", 'Package { name: "a" caps: [] caps: [.Fs] }', "Package { name: ${x} }", "[".repeat(5000)]) assert.throws(() => readManifest(t))
  const lib = await inspect(web({ [`${API}me/lib/commits/`]: A, [`${API}me/lib`]: '{"full_name":"me/lib","stargazers_count":4}', [`${RAW}me/lib/${A}/package.blood`]: 'Package { name: "lib" caps: [] }' }), "https://github.com/me/lib")
  assert.equal(lib.runnable, false); assert.equal(lib.library, true); assert.match(lib.why, /library/); assert.equal(lib.commit, A)
  const odd = await inspect(web({ [`${RAW}me/x/${A}/package.blood`]: "down", [`${API}me/x`]: "{}" }), `https://github.com/me/x/tree/${A}`)
  assert.equal(odd.access, null); assert.equal(odd.runnable, false)
})

// The Store alone, with a launcher that only records what it is asked to run.
function shop(root, extra = {}) {
  const runs = [], pages = { [W]: head, [B]: bankOf([]), [`${API}me/tool/commits/`]: sha, [`${API}me/tool`]: '{"full_name":"me/tool"}', [`${RAW}me/tool/${sha}/package.blood`]: manifest }
  fs.mkdirSync(path.join(root, ".sanguine"), { recursive: true })
  return { runs, s: store({ root, start: r => runs.push(r), fetch: web(pages), find: () => "/bin/true", home: root, ...extra }) }
}
test("reading and planning run nothing, and a confirmation works only once", async () => {
  const root = path.join(dir, "alone"), { s, runs } = shop(root)
  await s.list(); const p = await s.inspect({ url: "https://github.com/me/tool" }), r = await s.plan({ id: p.id })
  assert.equal(runs.length, 0); assert.ok(!fs.existsSync(path.join(root, ".sanguine/store")))
  assert.equal(r.commit, sha); assert.ok(r.steps.some(x => x.includes(sha))); assert.match(r.steps.at(-1), /blood build tool\.main -o /)
  assert.throws(() => s.install({ plan: "made-up" }), /expired/); assert.throws(() => s.install({}), /expired/); assert.equal(runs.length, 0)
  s.install({ plan: r.plan }); assert.equal(runs.length, 1); assert.ok(Array.isArray(runs[0].args))
  assert.throws(() => s.install({ plan: r.plan }), /already used/)
  const second = await s.plan({ id: p.id }); assert.throws(() => s.install({ plan: second.plan }), /already being/); assert.equal(runs.length, 1)
  runs[0].done(false); assert.deepEqual(loadApps(path.join(root, ".sanguine")).filter(a => a.id.startsWith("store.")), [])
  await assert.rejects(s.plan({ id: "unknown/x" }), /list/); await assert.rejects(s.inspect({ url: "https://evil.test/a/b" }), /GitHub/)
})
test("a missing tool is announced before confirming", async () => {
  const { s, runs } = shop(path.join(dir, "without"), { find: b => b === "git" ? "/usr/bin/git" : null })
  const r = await s.plan({ id: (await s.inspect({ url: "https://github.com/me/tool" })).id })
  assert.equal(r.ready, false); assert.match(r.note, /blood is missing/); assert.throws(() => s.install({ plan: r.plan }), /tool/); assert.equal(runs.length, 0)
})
test("removing and loading apps never leaves the Store's folder", async () => {
  const root = path.join(dir, "escape"), priv = path.join(root, ".sanguine"), apps = path.join(priv, "apps"), out = path.join(dir, "precious"), { s, runs } = shop(root)
  fs.mkdirSync(apps, { recursive: true }); fs.mkdirSync(out); fs.writeFileSync(path.join(out, "a"), "a")
  const put = (f, o) => fs.writeFileSync(path.join(apps, f), typeof o === "string" ? o : JSON.stringify(o))
  put("terminal.json", { name: "Fake", kind: "tui", command: ["/bin/sh"] }); put("store.a.b.json", { name: "x", command: ["/bin/sh"] }); put("store.a.c.json", "{")
  put("store.me.trap.json", { name: "x", store: { repo: "../../precious", path: "" } })
  const ids = loadApps(priv); assert.equal(ids.find(a => a.id === "terminal").name, "Terminal"); assert.ok(!ids.some(a => a.id.startsWith("store.")))
  for (const app of ["../../precious", "terminal", "store/../../x", "store.a/../b", "", null]) assert.throws(() => s.remove({ app }), undefined, String(app))
  s.remove({ app: "store.me.trap" }); assert.ok(fs.existsSync(path.join(out, "a")))
  const { plan } = await s.plan({ id: (await s.inspect({ url: "https://github.com/me/tool" })).id })
  fs.symlinkSync(out, path.join(priv, "store")); assert.throws(() => s.install({ plan }), /link/); assert.equal(runs.length, 0); assert.deepEqual(fs.readdirSync(out), ["a"])
})
test("on the desktop: refused to agents, then installed in a visible window and removed", async () => {
  const root = path.join(dir, "desktop"), port = await new Promise(r => { const n = net.createServer().listen(0, "127.0.0.1", () => { const { port } = n.address(); n.close(() => r(port)) }) }), url = `http://127.0.0.1:${port}`; fs.mkdirSync(root)
  const pages = { [W]: head, [B]: bankOf([]), [`${API}me/tool/commits/`]: sha, [`${API}me/tool`]: '{"full_name":"me/tool"}', [`${RAW}me/tool/${sha}/package.blood`]: manifest }
  const fake = `const pages=${JSON.stringify(pages)};globalThis.fetch=(${web})(pages)`
  const core = process.env.SANGUINE_CORE, load = "--import=data:text/javascript," + encodeURIComponent(fake)
  const srv = spawn(core || process.execPath, core ? [root] : ["--no-warnings", load, path.join(here, "server/main.mjs"), root], { env: { ...process.env, ...(core && { SANGUINE_HOME: here, NODE_OPTIONS: load }), PORT: port, HOME: root, SHELL: "/bin/sh", PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${dir}/github/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/" }, stdio: ["ignore", "pipe", "inherit"] })
  try {
    let text = ""; srv.stdout.on("data", d => { text += d }); const mine = (await until(() => /token=([\w-]+)/.exec(text)))[1]
    const agent = JSON.parse(fs.readFileSync(path.join(root, ".sanguine/server.json"))).token; assert.notEqual(agent, mine)
    const api = async (method, route, body, headers = { Cookie: `sanguine=${mine}` }) => { const r = await fetch(`${url}/api/${route}`, { method, headers, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() } }
    const plan = async () => (await api("POST", "store/plan", { id: "me/tool" })).body
    assert.equal((await api("GET", "store")).status, 200); assert.equal((await api("POST", "store/inspect", { url: "https://github.com/me/tool" })).body.id, "me/tool"); assert.equal((await api("POST", "store/inspect", { url: "https://evil.test/a/b" })).status, 400)
    const first = await plan()
    for (const h of [{ Authorization: `Bearer ${agent}` }, { Cookie: `sanguine=${agent}` }, { Authorization: `Bearer ${agent}`, Cookie: `sanguine=${mine}` }]) for (const r of ["install", "remove"]) assert.equal((await api("POST", "store/" + r, { plan: first.plan, app: "store.me.tool" }, h)).status, 403)
    assert.ok(!fs.existsSync(marks) && !fs.existsSync(path.join(root, ".sanguine/store")), "nothing ran before the confirmation")
    const { app } = (await api("POST", "store/install", { plan: first.plan })).body, file = path.join(root, `.sanguine/apps/${app}.json`)
    const state = async () => (await api("GET", "agent/state", null, { Authorization: `Bearer ${agent}` })).body
    assert.ok((await state()).windows.some(w => w.app === "installation" && !w.terminal), "visible window, private to agents")
    await until(() => fs.existsSync(file)); assert.equal(fs.readFileSync(marks, "utf8").trim().split("\n").length, 1)
    assert.equal(git(path.join(root, ".sanguine/store/me/tool"), "rev-parse", "HEAD"), sha)
    assert.ok((await state()).apps.some(a => a.id === app && a.ready === "local")); assert.equal((await api("POST", "store/install", { plan: first.plan })).status, 409)
    assert.equal((await api("POST", "store/remove", { app })).status, 200)
    assert.ok(!fs.existsSync(file) && !fs.existsSync(path.join(root, ".sanguine/store/moi")) && fs.existsSync(path.join(root, ".sanguine/server.json")))
  } finally { srv.kill() }
})
