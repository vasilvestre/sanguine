// The Store on the machine. Listing, reading and planning start no process. Only `install` does, with a plan the user
// has confirmed, and it runs exactly the commands that plan showed. Run directly, this file is the runner of those commands.
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import crypto from "node:crypto"
import { spawnSync } from "node:child_process"
import { catalog, inspect, detail, parseUrl } from "../public/catalog.js"
import { Oops } from "./files.mjs"
import { which } from "./apps.mjs"

const SHA = /^[0-9a-f]{40}$/, APP = /^store\.[\w-]+\.[\w.@+-]+$/
const quote = s => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`
export const show = s => (s.cwd ? `cd ${quote(s.cwd)} && ` : "") + [...Object.entries(s.env ?? {}).map(([k, v]) => `${k}=${quote(v)}`), ...s.argv.map(quote)].join(" ")

// start({ title, command, args, done }) opens a terminal window the user sees; done(ok) is called when it ends.
export function store({ root, start, changed = () => {}, fetch = globalThis.fetch, find = which, home = os.homedir() }) {
  const priv = path.join(root, ".sanguine"), base = path.join(priv, "store"), bins = path.join(base, ".bin"), apps = path.join(priv, "apps")
  const seen = new Map(), plans = new Map(), busy = new Set()
  let cache, loading
  const appId = pkg => { const [owner, name] = pkg.repo.split("/"); return `store.${owner}.${[name, ...pkg.path.split("/").filter(Boolean)].join("+")}`.toLowerCase() }
  const installed = () => { try { return new Map(fs.readdirSync(apps).filter(f => f.endsWith(".json") && APP.test(f.slice(0, -5))).map(f => [f.slice(0, -5), f])) } catch { return new Map() } }
  const mark = (pkg, have = installed()) => ({ ...pkg, installed: have.has(appId(pkg)) ? appId(pkg) : undefined })
  // The folder's real location must be the expected one: a link must not lead the Store elsewhere.
  function real(dir, make) {
    if (make) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (fs.realpathSync(dir) !== dir) throw new Oops("The Store's folder is a link to somewhere else. Nothing was touched.", 403)
    return dir
  }
  async function load() {
    if (cache && Date.now() - cache.at < (cache.errors.length ? 30e3 : 600e3)) return cache
    return loading ??= catalog(fetch).then(c => cache = c).finally(() => { loading = null })
  }
  const remember = pkg => { seen.delete(pkg.id); seen.set(pkg.id, pkg); if (seen.size > 300) seen.delete(seen.keys().next().value); return pkg }
  // The shared reader throws plain errors: give the known ones back as messages for the user.
  const clear = p => p.catch(e => { throw e.status && !(e instanceof Oops) ? new Oops(e.message, e.status) : e })
  const parse = url => { try { return parseUrl(url) } catch (e) { throw new Oops(e.message) } }
  const read = app => { try { const s = JSON.parse(fs.readFileSync(path.join(apps, app + ".json"), "utf8")), r = s.store; return typeof r?.repo === "string" && typeof r.path === "string" && /^[\w-]+\/[\w.-]+$/.test(r.repo) && appId(r) === app ? { ...r, name: String(s.name), about: String(s.about ?? "") } : null } catch { return null } }
  // Installed from a URL in an earlier run: still listed, so it can be opened or removed.
  const orphan = r => ({ id: (r.path ? `${r.repo}/${r.path}` : r.repo).toLowerCase(), name: r.name, repo: r.repo, path: r.path, commit: r.commit, url: `https://github.com/${r.repo}/tree/${r.commit}${r.path ? "/" + r.path : ""}`, about: r.about, source: "url", stars: 0, license: "", updated: "", status: "", access: null, runnable: false })
  const known = id => cache?.packages.find(p => p.id === id)

  return {
    async list() {
      const c = await load(), have = installed(), ids = new Set(c.packages.map(p => p.id))
      const more = new Map([...[...have.keys()].map(read).filter(Boolean).map(orphan), ...seen.values()].filter(p => !ids.has(p.id)).map(p => [p.id, p]))
      return { ...c, packages: [...more.values(), ...c.packages].map(p => mark(p, have)) }
    },
    async inspect({ url }) { return mark(remember(await clear(inspect(fetch, url, known(parse(url).id))))) },
    async plan({ id }) {
      id = String(id)
      let pkg = seen.get(id) ?? known(id)
      if (!pkg) throw new Oops("This package is no longer in the list. Reload the Store.", 404)
      if (!pkg.read) pkg = remember(await clear(detail(fetch, pkg)))
      if (!pkg.runnable) throw new Oops(pkg.why || "This package can't be installed as an app.")
      // Checked again here, whatever the reader above let through.
      if (!SHA.test(pkg.commit) || parse(pkg.url).id !== pkg.id || !/^[A-Za-z_][\w.-]*$/.test(pkg.entry)) throw new Oops("This package has no exact version to install.")
      const app = appId(pkg), dir = path.join(base, ...pkg.repo.toLowerCase().split("/")), rel = path.relative(root, dir), git = { GIT_TERMINAL_PROMPT: "0" }
      if (!APP.test(app)) throw new Oops("Package name refused")
      const steps = [
        { argv: ["git", "init", "--quiet", rel] },
        { env: git, argv: ["git", "-C", rel, "fetch", "--depth", "1", `https://github.com/${pkg.repo}.git`, pkg.commit] },
        { argv: ["git", "-C", rel, "checkout", "--quiet", "--force", "--detach", pkg.commit] },
        // Without this, blood silently downloads whichever compiler version the repository asks for.
        { cwd: path.join(rel, pkg.path), env: { BLOOD_TOOLCHAIN_AUTO: "0" }, argv: ["blood", "build", pkg.entry, "-o", path.join(bins, app)] },
      ]
      const missing = ["git", "blood"].filter(b => !find(b)), notes = [], chains = path.join(home, ".blood/toolchains")
      if (missing.length) notes.push(`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} missing on this machine. Install ${missing.length > 1 ? "them" : "it"} before you continue.`)
      const wrong = !missing.length && pkg.toolchain && fs.existsSync(chains) && !fs.existsSync(path.join(chains, "v" + pkg.toolchain))
      if (wrong) notes.push(`This package needs Blood ${pkg.toolchain}, which is not installed. First run: blood toolchain install ${pkg.toolchain}`)
      if (pkg.csources) notes.push(`Also compiles ${pkg.csources} C file${pkg.csources > 1 ? "s" : ""}.`)
      if (pkg.flags) notes.push(`Options passed to the C compiler: ${pkg.flags.join(" ")}`)
      if (pkg.deps?.length) notes.push(`blood also downloads its dependencies: ${pkg.deps.join(", ")}.${pkg.unlocked ? " Their versions are not pinned (no package.lock)." : ""}`)
      const plan = crypto.randomBytes(18).toString("base64url")
      plans.set(plan, { app, dir, steps, pkg, at: Date.now(), ready: !missing.length && !wrong })
      if (plans.size > 50) plans.delete(plans.keys().next().value)
      return { plan, pkg: mark(pkg), steps: steps.map(show), commit: pkg.commit, note: notes.join("\n") || undefined, ready: !missing.length && !wrong }
    },
    install({ plan }) {
      const p = plans.get(String(plan)); plans.delete(String(plan))
      if (!p || Date.now() - p.at > 900e3) throw new Oops("This confirmation has expired or was already used. Start again from the package page.", 409)
      if (!p.ready) throw new Oops("A tool needed to install this package is missing.", 424)
      const { app, dir, pkg } = p, bin = path.join(bins, app)
      if (busy.has(dir)) throw new Oops("This repository is already being installed.", 409)
      real(base, true); real(bins, true); real(apps, true); real(path.dirname(dir), true); real(dir, true)
      busy.add(dir)
      const done = ok => {
        busy.delete(dir)
        if (ok && fs.lstatSync(bin, { throwIfNoEntry: false })?.isFile()) {
          const record = { name: pkg.name, kind: "tui", command: [bin], lang: "Blood", about: pkg.about || pkg.repo, store: { repo: pkg.repo, path: pkg.path, commit: pkg.commit } }
          fs.writeFileSync(path.join(apps, app + ".json"), JSON.stringify(record, null, 1))
        }
        changed()
      }
      try { start({ title: `Installing ${pkg.name}`, command: process.execPath, args: [import.meta.filename, JSON.stringify(p.steps)], done }) } catch (e) { busy.delete(dir); throw e }
      return { app }
    },
    remove({ app }) {
      app = String(app)
      if (!APP.test(app) || !installed().has(app)) throw new Oops("This app does not come from the Store.", 404)
      real(apps); const file = path.join(apps, app + ".json")
      if (!fs.lstatSync(file).isFile()) throw new Oops("Unexpected file", 403)
      // `read` only accepts a record that agrees with the app's name.
      const s = read(app), dir = s && path.join(base, ...s.repo.toLowerCase().split("/"))
      if (dir && busy.has(dir)) throw new Oops("This repository is being installed.", 409)
      if (dir && path.dirname(path.dirname(dir)) !== base) throw new Oops("Path refused", 403)
      if (fs.existsSync(bins)) { real(bins); fs.rmSync(path.join(bins, app), { force: true }) }
      fs.rmSync(file)
      const shared = s && [...installed().keys()].some(a => read(a)?.repo.toLowerCase() === s.repo.toLowerCase())
      if (dir && !shared && fs.existsSync(dir)) {
        real(path.dirname(dir)); fs.rmSync(dir, { recursive: true, force: true })
        try { fs.rmdirSync(path.dirname(dir)) } catch {}
      }
      changed()
      return {}
    },
  }
}

// ---- runner, inside the visible terminal -------------------------------------
if (process.argv[1] === import.meta.filename) {
  const root = process.cwd()
  for (const s of JSON.parse(process.argv[2])) {
    console.log(`\x1b[1m$ ${show(s)}\x1b[0m`)
    const cwd = fs.realpathSync(path.join(root, s.cwd ?? ""))
    // A link inside the repository must not make blood build another folder.
    if (cwd !== path.join(root, s.cwd ?? "")) { console.error("This folder is a link to somewhere else. Stopping."); process.exit(1) }
    const r = spawnSync(s.argv[0], s.argv.slice(1), { cwd, env: { ...process.env, ...s.env }, stdio: "inherit" })
    if (r.status !== 0) { console.error(`\nFailed${r.error ? ": " + r.error.message : ""}. The app is not installed.`); process.exit(1) }
    console.log("")
  }
  console.log("Installed. The app is in the menu.")
}
