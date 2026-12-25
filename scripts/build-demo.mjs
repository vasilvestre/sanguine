#!/usr/bin/env node
// Assembles demo/dist, a static folder that runs Sanguine without any server.
//   node scripts/build-demo.mjs [--offline]     --offline keeps the last Store copy instead of asking the sources
import fs from "node:fs"
import path from "node:path"
import { Vfs } from "../demo/vfs.js"
import { catalog } from "../public/catalog.js"

const root = path.resolve(import.meta.dirname, ".."), at = (...p) => path.join(root, ...p), out = at("demo/dist")
const stop = why => { console.error(`Demo not built: ${why}`); process.exit(1) }
const read = p => { try { return fs.readFileSync(at(p), "utf8") } catch { stop(`${p} is missing`) } }
const json = p => { try { return JSON.parse(read(p)) } catch (e) { stop(`${p} is unreadable (${e.message})`) } }
const files = dir => fs.readdirSync(at(dir), { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => path.relative(at(dir), path.join(d.parentPath, d.name))).sort()
const swap = (text, from, to, where) => { if (!text.includes(from)) stop(`${where} changed: “${from}” is no longer there`); return text.replaceAll(from, to) }

// Everything is read and checked first, so a failure leaves the previous build alone.
const result = new Map(), put = (name, data) => result.set(name, data)

// ---- page, with relative addresses only
put("app.js", swap(swap(read("public/app.js"), 'from "/vendor/', 'from "./vendor/', "app.js"), 'from "/store.js"', 'from "./store.js"', "app.js"))
for (const f of ["store.js", "catalog.js"]) put(f, read("public/" + f).replaceAll('from "/', 'from "./'))
put("style.css", swap(read("public/style.css"), "url(/vendor/", "url(vendor/", "style.css"))
put("store.js", swap(result.get("store.js"), "const FROM = { ", 'const FROM = { demo: "Compiled for the demo", ', "store.js"))
const rights = "Once installed, the app runs with your account's rights."
if (result.get("store.js").includes(rights)) put("store.js", result.get("store.js").replace(rights, "In the demo, it only sees this tab's temporary files."))
else console.warn("Warning: the Store's sentence about account rights changed, check it for the demo.")
put("backend.js", swap(read("demo/backend.js"), 'from "../public/', 'from "./', "backend.js"))
for (const f of ["shell.js", "worker.js", "vfs.js", "wasi.js", "demo.css"]) put(f, read("demo/" + f))
put("icon.svg", read("public/icon.svg"))
const manifest = json("public/app.webmanifest")
put("app.webmanifest", JSON.stringify({ ...manifest, name: "Sanguine demo", start_url: "./", icons: manifest.icons.map(i => ({ ...i, src: i.src.replace(/^\//, "") })) }))
// The browser itself refuses any other address, so nothing a visitor types can leave by accident.
const policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://blood-watch.kit-langton.workers.dev https://bloodbank.console.so https://api.github.com https://raw.githubusercontent.com; object-src 'none'; base-uri 'none'; form-action 'none'"
let html = read("public/index.html")
html = swap(html, 'href="/', 'href="./', "index.html").replace(' crossorigin="use-credentials"', "")
html = swap(html, '<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">`, "index.html")
html = swap(html, "</head>", '<link rel="stylesheet" href="./demo.css">\n</head>', "index.html")
html = swap(html, "<title>Sanguine</title>", "<title>Sanguine demo</title>", "index.html")
html = swap(html, '<span id="place">', '<div id="demo"><button id="demo-why" title="What is real and what is not">Demo</button><button id="demo-reset">Reset</button></div>\n  <span id="place">', "index.html")
html = swap(html, '<script type="module" src="/app.js">', '<script type="module" src="./backend.js"></script>\n<script type="module" src="./app.js">', "index.html")
put("index.html", html)

// ---- the vendor files the server serves
const list = [...read("server/main.mjs").matchAll(/"\/(vendor\/[\w.]+)": nm\("([^"]+)"\)/g)]
if (list.length < 5) stop("the list of vendor files in server/main.mjs can no longer be read")
for (const [, name, from] of list) { if (!fs.existsSync(at("node_modules", from))) stop(`node_modules/${from} is missing. Run npm install.`); put(name, fs.readFileSync(at("node_modules", from))) }

// ---- the licences of everything shipped here that is not Sanguine
const notices = { "Blood programs (bin/) and Work OS host files": "demo/bin/LICENSE", "Work OS": "demo/work-os/LICENSE", "xterm.js": "node_modules/@xterm/xterm/LICENSE", "xterm.js fit addon": "node_modules/@xterm/addon-fit/LICENSE", "Schibsted Grotesk": "node_modules/@fontsource-variable/schibsted-grotesk/LICENSE", "JetBrains Mono": "node_modules/@fontsource-variable/jetbrains-mono/LICENSE" }
put("licenses.txt", Object.entries(notices).map(([name, file]) => `==== ${name} ====\n\n${read(file).trim()}\n`).join("\n\n"))

// ---- programs
const programs = json("demo/bin/manifest.json").map(p => {
  for (const k of ["name", "file", "bytes", "about", "access"]) if (p[k] === undefined) stop(`demo/bin/manifest.json: “${k}” is missing for ${p.name || "a program"}`)
  if (!/^[\w-]+$/.test(p.name) || !/^[\w-]+\.wasm$/.test(p.file)) stop(`demo/bin/manifest.json: name refused (${p.name}, ${p.file})`)
  if (!fs.existsSync(at("demo/bin", p.file))) stop(`demo/bin/${p.file} is missing`)
  const data = fs.readFileSync(at("demo/bin", p.file))
  if (data.length !== p.bytes) stop(`demo/bin/${p.file} is ${data.length} bytes, the manifest says ${p.bytes}`)
  if (!WebAssembly.validate(data)) stop(`demo/bin/${p.file} is not valid WebAssembly`)
  put("bin/" + p.file, data)
  const commit = /[0-9a-f]{40}/.exec(p.commit || p.version || "")?.[0] || ""
  return { ...p, id: `anomalyco/blood/apps/${p.name}`, repo: "anomalyco/blood", path: "apps/" + p.name, commit, url: `https://github.com/anomalyco/blood/tree/${commit || "HEAD"}/apps/${p.name}` }
})
if (!programs.length) stop("demo/bin/manifest.json is empty")
const frames = []
if (fs.existsSync(at("demo/work-os/demo.html"))) {
  let bytes = 0
  for (const f of files("demo/work-os")) { const data = fs.readFileSync(at("demo/work-os", f)); bytes += data.length; put("work-os/" + f, data) }
  const commit = /bloodwork at ([0-9a-f]{7,40})/.exec(read("demo/work-os/demo.html"))?.[1] || ""
  frames.push({ name: "work-os", title: "Work OS", id: "vasilvestre/bloodwork", repo: "vasilvestre/bloodwork", path: "", commit, url: "https://github.com/vasilvestre/bloodwork", src: "work-os/demo.html", bytes, about: "A desk for agents written in Blood, with sample agents and data", license: "MIT", access: null })
}

// ---- apps and first files
const apps = files("apps").filter(f => f.endsWith(".json")).map(f => ({ id: f.slice(0, -5), ...json("apps/" + f) }))
  // Programs of the real machine, and notes whose engine does not exist here, are left out.
  .filter(a => a.kind === "web" && a.id !== "notes" && (a.id !== "sqlite" || programs.some(p => p.name === "bsqlite")))
  .map(a => a.id === "terminal" ? { ...a, about: "A small shell written for the demo" } : a.id === "journal" ? { ...a, about: "The desktop's thread, with no agent in the demo" } : a)
const seed = new Vfs()
for (const d of ["/project", "/bin", "/tmp"]) seed.mkdir(d)
if (!fs.existsSync(at("demo/project"))) stop("demo/project is missing")
for (const f of files("demo/project")) { const to = "/project/" + f.split(path.sep).join("/"); seed.mkdir(path.posix.dirname(to), { recursive: true }); seed.write(to, fs.readFileSync(at("demo/project", f))) }
put("seed.json", JSON.stringify(seed))

// ---- a copy of the Store's sources, for the days they are down
let shelf = null
const saved = path.join(out, "store.json"), old = () => { try { return JSON.parse(fs.readFileSync(saved, "utf8")) } catch { return null } }
if (!process.argv.includes("--offline")) {
  const live = await catalog(fetch)
  if (!live.errors.length && live.packages.length) shelf = { at: live.at, packages: live.packages }
  else console.warn(`Store: ${live.errors.join(" ")}`)
}
if (!shelf) { shelf = old(); if (!shelf) stop("the Store's sources do not answer and there is no older copy"); console.warn(`Store: keeping the copy from ${new Date(shelf.at).toLocaleString("en-GB")}`) }
put("store.json", JSON.stringify(shelf))
put("demo.json", JSON.stringify({ apps, programs, frames, shelf: "store.json" }))

// ---- last check: an absolute address would break in a subfolder
for (const [name, data] of result) if (typeof data === "string" && /\.(js|css|html|webmanifest)$/.test(name)) {
  const bad = /(?:from\s*|import\s*\(?\s*|new URL\()["']\/[^"']*|url\(["']?\/[^)]*|(?:src|href)="\/[^"]*/.exec(data)
  if (bad) stop(`absolute address in ${name}: ${bad[0]}`)
  for (const [, to] of data.matchAll(/^import .*? from "\.\/([^"]+)"/gm)) if (!result.has(to)) stop(`${name} needs ${to}, which is missing`)
}
fs.rmSync(out, { recursive: true, force: true })
let total = 0
for (const [name, data] of result) { const p = path.join(out, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); total += Buffer.byteLength(data) }
console.log(`demo/dist: ${result.size} files, ${(total / 1048576).toFixed(1)} MB, ${programs.length} program${programs.length > 1 ? "s" : ""}${frames.length ? " and Work OS" : ""}`)
