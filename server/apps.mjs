import fs from "node:fs"
import path from "node:path"

const here = path.resolve(import.meta.dirname, "..")
export function which(bin) {
  if (bin.includes("/")) return fs.existsSync(bin) ? bin : null
  for (const d of (process.env.PATH || "").split(":")) {
    const p = path.join(d, bin)
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p } catch {}
  }
  return null
}
// `extra` is the .sanguine folder: apps installed by the Store. They can only start a program the Store built.
export function loadApps(extra) {
  const dir = path.join(here, "apps"), thorn = which("thorn"), out = []
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort()) {
    const app = { id: f.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) }
    if (app.command) app.ready = which(app.command[0]) ? "local" : app.thorn && thorn ? "thorn" : "absent"
    out.push(app)
  }
  const added = extra && path.join(extra, "apps"), bins = extra && path.join(extra, "store/.bin")
  for (const f of added && fs.existsSync(added) ? fs.readdirSync(added).sort() : []) {
    const id = f.slice(0, -5)
    if (!/^store\.[\w.@+-]+\.json$/.test(f) || out.some(a => a.id === id)) continue
    try {
      const { name, command, about } = JSON.parse(fs.readFileSync(path.join(added, f), "utf8")), bin = path.join(bins, id)
      if (typeof name !== "string" || command?.length !== 1 || command[0] !== bin || !fs.lstatSync(bin).isFile()) continue
      out.push({ id, name: name.slice(0, 80), kind: "tui", order: 50, command: [bin], ready: "local", lang: "Blood", about: String(about ?? "").slice(0, 300) })
    } catch {}
  }
  return out.sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
}
// Uses the installed command if there is one, otherwise lets Thorn fetch or build it.
export function launch(app) {
  const [bin, ...args] = app.command, local = which(bin)
  if (local) return { command: local, args }
  const thorn = which("thorn")
  if (!app.thorn || !thorn) return null
  const pkg = app.thorn.endsWith(".js") ? path.join(here, app.thorn) : app.thorn
  return { command: thorn, args: ["run", pkg, "--", bin, ...args] }
}
