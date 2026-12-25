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
export function loadApps() {
  const dir = path.join(here, "apps"), thorn = which("thorn"), out = []
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort()) {
    const app = { id: f.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) }
    if (app.command) app.ready = which(app.command[0]) ? "local" : app.thorn && thorn ? "thorn" : "absent"
    out.push(app)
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
