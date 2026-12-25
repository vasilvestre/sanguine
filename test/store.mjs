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
const head = "repository,group,commit,stars,pushed_at,license,url\n", manifest = 'Package { name: "outil" entry: "outil.main" caps: [.Fs, .Stdio] }'
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim()
const until = async f => { for (let i = 0; i < 160; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 50)) } throw new Error("délai dépassé : " + f) }
// A fake web: { "url prefix": text }. Everything else is a 404.
const web = pages => async url => { const hit = Object.keys(pages).filter(k => String(url).startsWith(k)).sort((a, b) => b.length - a.length)[0]; return hit ? new Response(pages[hit]) : new Response("non", { status: 404 }) }
const bankOf = packages => `window.BLOOD_BANK = ${JSON.stringify({ packages })};`
const W = "https://blood-watch.kit-langton.workers.dev/", B = "https://bloodbank.console.so/", RAW = "https://raw.githubusercontent.com/", API = "https://api.github.com/repos/"

let sha, bin, marks
before(() => {
  // A local repository stands for GitHub, and a fake `blood` leaves a mark each time it runs.
  const up = path.join(dir, "github/moi/outil.git"); fs.mkdirSync(up, { recursive: true }); git(up, "init", "-q")
  fs.writeFileSync(path.join(up, "package.blood"), manifest); git(up, "add", "."); git(up, "commit", "-qm", "un"); sha = git(up, "rev-parse", "HEAD")
  bin = path.join(dir, "bin"); marks = path.join(dir, "marques"); fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, "blood"), `#!/bin/sh\necho "$PWD $*" >> '${marks}'\nprintf '#!/bin/sh\\necho bonjour\\n' > "$4"; chmod +x "$4"\n`, { mode: 0o755 })
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

test("CSV hostile : guillemets, dépôts piégés et texte trompeur ne passent pas", () => {
  assert.deepEqual(parseCsv('a,"b ""c"", d"\r\n1,2'), [["a", 'b "c", d'], ["1", "2"]])
  const rows = readWatch(head + [`moi/outil,x,${A},12,2026-01-01,MIT,javascript:alert(1)`, `../../etc,x,${A},1,,,`, `moi/..,x,${A},1,,,`, `-x/y,x,${A},1,,,`, "moi/$(id),x,y,1,,,", `moi/z,x,--upload-pack=x,NaN,hier,"<img>",`].join("\n"))
  assert.deepEqual(rows.map(r => r.repo), ["moi/outil", "moi/z"])
  assert.equal(rows[0].url, `https://github.com/moi/outil/tree/${A}`); assert.equal(rows[0].access, null)
  assert.deepEqual([rows[1].commit, rows[1].stars, rows[1].updated], ["", 0, ""])
  assert.throws(() => readWatch("<html>panne</html>"))
})
test("Blood Bank hostile : chemins, options et accès inventés", () => {
  const p = more => ({ repo: "moi/outil", name: "x", description: "d", status: "works", needs: ["Fs"], command: `blood pkg add github:moi/outil@${A}`, ...more })
  const got = readBank(bankOf([p(), p({ command: `blood pkg add github:moi/outil@${A} --path ../../x` }), p({ repo: "moi/outil;id" }), p({ needs: ["Fs", "Root"] }), p({ status: "no-install", needs: [] }), p({ command: "blood pkg add github:moi/outil@--exec" }), null]))
  assert.equal(got.length, 4); assert.deepEqual(got[0].access, ["Fs"]); assert.deepEqual(got[1].access, ["Fs", "Unknown"])
  assert.equal(got[2].access, null, "pas installé, donc accès inconnu"); assert.equal(got[3].ref, "")
  assert.ok(!/[\u202e\n]/.test(readBank(bankOf([p({ name: "a\u202eb\nc" })]))[0].name))
  const row = (page, tip) => `<a class="go" href="p/${page}/index.html"><span data-tip="${tip}|x"></span><b>n&lt;i&gt;</b><span class="d">a<script>x</script>&amp;b</span><span class="st works">Works</span></a>`
  const html = readBankPage(row("moi/outil/sous", "Type O") + row("moi/outil/../x", "Type O") + row("moi/autre", "Type AB"))
  assert.deepEqual(html.map(x => [x.id, x.access]), [["moi/outil/sous", []], ["moi/autre", null]]); assert.equal(html[0].name, "n<i>"); assert.equal(html[0].about, "ax&b")
})
test("une source en panne n'emporte pas l'autre, et les deux se rejoignent par dépôt", async () => {
  const csv = head + `Moi/Outil,x,${A},50,2026-02-01,MIT,\nmoi/seul,x,${A},1,2026-01-01,,`, bank = bankOf([{ repo: "moi/outil", name: "outil", status: "works", needs: [], command: `blood pkg add github:moi/outil@${A}`, stars: 3 }])
  const both = await catalog(web({ [W]: csv, [B]: bank }))
  assert.deepEqual(both.packages.map(p => [p.id, p.source, p.stars]), [["moi/outil", "bank", 50], ["moi/seul", "watch", 1]]); assert.deepEqual(both.errors, [])
  const one = await catalog(web({ [W]: csv })); assert.equal(one.packages.length, 2); assert.match(one.errors[0], /Blood Bank/)
  const other = await catalog(web({ [B]: bank })); assert.equal(other.packages.length, 1); assert.match(other.errors[0], /Blood Watch/)
  const big = await catalog(async () => new Response("x".repeat(9e6))); assert.equal(big.errors.length, 2)
})
test("seules les adresses de dépôts GitHub sont acceptées", () => {
  for (const u of ["https://github.com/moi/outil", "https://github.com/moi/outil.git", "https://github.com/moi/outil/", "https://github.com/moi/outil/tree/main/a/b"]) assert.equal(parseUrl(u).repo, "moi/outil", u)
  assert.deepEqual([parseUrl("https://github.com/moi/outil/tree/main/a/b").ref, parseUrl("https://github.com/moi/outil/tree/main/a/b").path], ["main", "a/b"])
  for (const u of ["http://github.com/a/b", "https://github.com.evil.test/a/b", "https://evil.test/github.com/a/b", "https://x@github.com/a/b", "https://github.com:1/a/b", "https://github.com/a", "https://github.com/a/..", "https://github.com/a/b/tree/main/../../c", "https://github.com/a/b/tree/main/%2e%2e/c", "https://github.com/a/b/tree/--x", "https://github.com/a/b/tree/%zz", "https://github.com/a/b/blob/main/x", "https://github.com/a/b?x=1", "git@github.com:a/b", "file:///etc/passwd", "", null, {}]) assert.throws(() => parseUrl(u), undefined, String(u))
})
test("les accès lus dans package.blood ne cachent jamais ce qui est inconnu", async () => {
  const of = (t, ...a) => readManifest(t, ...a).access
  assert.deepEqual(of(manifest), ["Fs", "Stdio"]); assert.deepEqual(of('Package { name: "a" caps: [] }'), []); assert.equal(of('Package { name: "a" }'), null)
  assert.deepEqual(of('Package { name: "a" // caps: []\n deps: [Dep { name: "http", source: .Blood, caps: [.Net], allow_ffi: true }] }'), ["Net", "Native", "Unknown"])
  assert.deepEqual(of('Package { name: "a" caps: [] ffi: Ffi { symbols: ["x"] common: Link { c_sources: ["x.c"] } } }'), ["Native", "Build"])
  assert.deepEqual(of('Package { name: "a" caps: [.Root] deps: [Dep { name: "b", source: .Blood }] }', 'Workspace { members: ["."] grants: [Grant { via: ["b", "c"], caps: [.Process] }] }'), ["Process", "Unknown"])
  assert.deepEqual(of('Package { name: "a" }', null, "pub fn main() -> u8 needs { std.sys.Net, std.sys.Stdio } {"), ["Net", "Stdio", "Unknown"])
  assert.equal(readManifest('Package { name: "a" caps: [] entry: "-o x" }').entry, "")
  for (const t of ["", "Package {", 'Package { name: "a" caps: [] caps: [.Fs] }', "Package { name: ${x} }", "[".repeat(5000)]) assert.throws(() => readManifest(t))
  const lib = await inspect(web({ [`${API}moi/lib/commits/`]: A, [`${API}moi/lib`]: '{"full_name":"moi/lib","stargazers_count":4}', [`${RAW}moi/lib/${A}/package.blood`]: 'Package { name: "lib" caps: [] }' }), "https://github.com/moi/lib")
  assert.equal(lib.runnable, false); assert.match(lib.why, /bibliothèque/); assert.equal(lib.commit, A)
  const odd = await inspect(web({ [`${RAW}moi/x/${A}/package.blood`]: "panne", [`${API}moi/x`]: "{}" }), `https://github.com/moi/x/tree/${A}`)
  assert.equal(odd.access, null); assert.equal(odd.runnable, false)
})

// The Store alone, with a launcher that only records what it is asked to run.
function shop(root, extra = {}) {
  const runs = [], pages = { [W]: head, [B]: bankOf([]), [`${API}moi/outil/commits/`]: sha, [`${API}moi/outil`]: '{"full_name":"moi/outil"}', [`${RAW}moi/outil/${sha}/package.blood`]: manifest }
  fs.mkdirSync(path.join(root, ".sanguine"), { recursive: true })
  return { runs, s: store({ root, start: r => runs.push(r), fetch: web(pages), find: () => "/bin/true", home: root, ...extra }) }
}
test("lire et préparer ne lance rien, une confirmation ne sert qu'une fois", async () => {
  const root = path.join(dir, "seul"), { s, runs } = shop(root)
  await s.list(); const p = await s.inspect({ url: "https://github.com/moi/outil" }), r = await s.plan({ id: p.id })
  assert.equal(runs.length, 0); assert.ok(!fs.existsSync(path.join(root, ".sanguine/store")))
  assert.equal(r.commit, sha); assert.ok(r.steps.some(x => x.includes(sha))); assert.match(r.steps.at(-1), /blood build outil\.main -o /)
  assert.throws(() => s.install({ plan: "invente" }), /expiré/); assert.throws(() => s.install({}), /expiré/); assert.equal(runs.length, 0)
  s.install({ plan: r.plan }); assert.equal(runs.length, 1); assert.ok(Array.isArray(runs[0].args))
  assert.throws(() => s.install({ plan: r.plan }), /déjà servi/)
  const second = await s.plan({ id: p.id }); assert.throws(() => s.install({ plan: second.plan }), /en cours/); assert.equal(runs.length, 1)
  runs[0].done(false); assert.deepEqual(loadApps(path.join(root, ".sanguine")).filter(a => a.id.startsWith("store.")), [])
  await assert.rejects(s.plan({ id: "inconnu/x" }), /liste/); await assert.rejects(s.inspect({ url: "https://evil.test/a/b" }), /GitHub/)
})
test("un outil absent est annoncé avant de confirmer", async () => {
  const { s, runs } = shop(path.join(dir, "sans"), { find: b => b === "git" ? "/usr/bin/git" : null })
  const r = await s.plan({ id: (await s.inspect({ url: "https://github.com/moi/outil" })).id })
  assert.equal(r.ready, false); assert.match(r.note, /manque blood/); assert.throws(() => s.install({ plan: r.plan }), /outil/); assert.equal(runs.length, 0)
})
test("retirer et charger des apps ne sort jamais du dossier du Store", async () => {
  const root = path.join(dir, "evasion"), priv = path.join(root, ".sanguine"), apps = path.join(priv, "apps"), out = path.join(dir, "precieux"), { s, runs } = shop(root)
  fs.mkdirSync(apps, { recursive: true }); fs.mkdirSync(out); fs.writeFileSync(path.join(out, "a"), "a")
  const put = (f, o) => fs.writeFileSync(path.join(apps, f), typeof o === "string" ? o : JSON.stringify(o))
  put("terminal.json", { name: "Faux", kind: "tui", command: ["/bin/sh"] }); put("store.a.b.json", { name: "x", command: ["/bin/sh"] }); put("store.a.c.json", "{")
  put("store.moi.piege.json", { name: "x", store: { repo: "../../precieux", path: "" } })
  const ids = loadApps(priv); assert.equal(ids.find(a => a.id === "terminal").name, "Terminal"); assert.ok(!ids.some(a => a.id.startsWith("store.")))
  for (const app of ["../../precieux", "terminal", "store/../../x", "store.a/../b", "", null]) assert.throws(() => s.remove({ app }), undefined, String(app))
  s.remove({ app: "store.moi.piege" }); assert.ok(fs.existsSync(path.join(out, "a")))
  const { plan } = await s.plan({ id: (await s.inspect({ url: "https://github.com/moi/outil" })).id })
  fs.symlinkSync(out, path.join(priv, "store")); assert.throws(() => s.install({ plan }), /lien/); assert.equal(runs.length, 0); assert.deepEqual(fs.readdirSync(out), ["a"])
})
test("sur le bureau : refusé aux agents, puis installé dans une fenêtre visible et retiré", async () => {
  const root = path.join(dir, "bureau"), port = await new Promise(r => { const n = net.createServer().listen(0, "127.0.0.1", () => { const { port } = n.address(); n.close(() => r(port)) }) }), url = `http://127.0.0.1:${port}`; fs.mkdirSync(root)
  const pages = { [W]: head, [B]: bankOf([]), [`${API}moi/outil/commits/`]: sha, [`${API}moi/outil`]: '{"full_name":"moi/outil"}', [`${RAW}moi/outil/${sha}/package.blood`]: manifest }
  const fake = `const pages=${JSON.stringify(pages)};globalThis.fetch=(${web})(pages)`
  const srv = spawn(process.execPath, ["--no-warnings", "--import", "data:text/javascript," + encodeURIComponent(fake), path.join(here, "server/main.mjs"), root], { env: { ...process.env, PORT: port, HOME: root, SHELL: "/bin/sh", PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${dir}/github/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/" }, stdio: ["ignore", "pipe", "inherit"] })
  try {
    let text = ""; srv.stdout.on("data", d => { text += d }); const mine = (await until(() => /token=([\w-]+)/.exec(text)))[1]
    const agent = JSON.parse(fs.readFileSync(path.join(root, ".sanguine/server.json"))).token; assert.notEqual(agent, mine)
    const api = async (method, route, body, headers = { Cookie: `sanguine=${mine}` }) => { const r = await fetch(`${url}/api/${route}`, { method, headers, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() } }
    const plan = async () => (await api("POST", "store/plan", { id: "moi/outil" })).body
    assert.equal((await api("GET", "store")).status, 200); assert.equal((await api("POST", "store/inspect", { url: "https://github.com/moi/outil" })).body.id, "moi/outil"); assert.equal((await api("POST", "store/inspect", { url: "https://evil.test/a/b" })).status, 400)
    const first = await plan()
    for (const h of [{ Authorization: `Bearer ${agent}` }, { Cookie: `sanguine=${agent}` }, { Authorization: `Bearer ${agent}`, Cookie: `sanguine=${mine}` }]) for (const r of ["install", "remove"]) assert.equal((await api("POST", "store/" + r, { plan: first.plan, app: "store.moi.outil" }, h)).status, 403)
    assert.ok(!fs.existsSync(marks) && !fs.existsSync(path.join(root, ".sanguine/store")), "rien n'a tourné avant la confirmation")
    const { app } = (await api("POST", "store/install", { plan: first.plan })).body, file = path.join(root, `.sanguine/apps/${app}.json`)
    const state = async () => (await api("GET", "agent/state", null, { Authorization: `Bearer ${agent}` })).body
    assert.ok((await state()).windows.some(w => w.app === "installation" && !w.terminal), "fenêtre visible, privée pour les agents")
    await until(() => fs.existsSync(file)); assert.equal(fs.readFileSync(marks, "utf8").trim().split("\n").length, 1)
    assert.equal(git(path.join(root, ".sanguine/store/moi/outil"), "rev-parse", "HEAD"), sha)
    assert.ok((await state()).apps.some(a => a.id === app && a.ready === "local")); assert.equal((await api("POST", "store/install", { plan: first.plan })).status, 409)
    assert.equal((await api("POST", "store/remove", { app })).status, 200)
    assert.ok(!fs.existsSync(file) && !fs.existsSync(path.join(root, ".sanguine/store/moi")) && fs.existsSync(path.join(root, ".sanguine/server.json")))
  } finally { srv.kill() }
})
