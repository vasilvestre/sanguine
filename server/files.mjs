import fs from "node:fs/promises"
import path from "node:path"

export class Oops extends Error { constructor(message, status = 400) { super(message); this.status = status } }
const MAX_TEXT = 1024 * 1024

export function files(root) {
  // Resolves symlinks first: a link inside the workspace must not lead out of it.
  async function inside(rel = "") {
    const full = path.resolve(root, "./" + rel)
    let probe = full
    const tail = []
    for (;;) {
      try { probe = await fs.realpath(probe); break } catch (e) {
        if (e.code !== "ENOENT") throw e
        if (await fs.lstat(probe).catch(() => null)) throw new Oops("Lien symbolique cassé")
        tail.unshift(path.basename(probe)); probe = path.dirname(probe)
      }
    }
    const real = path.join(probe, ...tail)
    if (real !== root && !real.startsWith(root + path.sep)) throw new Oops("Ce chemin sort de l'espace de travail", 403)
    const r = path.relative(root, real)
    if (r === ".sanguine" || r.startsWith(".sanguine" + path.sep)) throw new Oops("Dossier interne de Sanguine", 403)
    return real
  }
  const notRoot = p => { if (p === root) throw new Oops("Impossible sur la racine"); return p }
  // Renames and deletions act on the entry itself, not on what a link points to.
  const entry = async rel => {
    const full = path.resolve(root, "./" + rel)
    if (full === root) throw new Oops("Impossible sur la racine")
    return notRoot(path.join(await inside(path.relative(root, path.dirname(full))), path.basename(full)))
  }
  const guard = p => { if (p === path.join(root, ".sanguine")) throw new Oops("Dossier interne de Sanguine", 403); return p }

  let index = { at: 0, list: [] }
  const skip = new Set(["node_modules", ".git", ".sanguine", ".hemalith", "target", "dist", ".blood"])
  // Breadth first and capped, so a huge workspace still answers quickly.
  async function walk() {
    if (Date.now() - index.at < 5000) return index.list
    const list = [], dirs = [""]
    for (let i = 0; i < dirs.length && list.length < 20000; i++)
      for (const d of await fs.readdir(path.join(root, dirs[i]), { withFileTypes: true }).catch(() => [])) {
        const rel = path.join(dirs[i], d.name)
        if (d.isDirectory()) { if (!skip.has(d.name)) dirs.push(rel) } else if (d.isFile()) list.push(rel)
      }
    index = { at: Date.now(), list }
    return list
  }
  return {
    inside,
    async find(q = "") {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean)
      if (!words.length) return []
      return (await walk()).filter(p => { const l = p.toLowerCase(); return words.every(w => l.includes(w)) })
        .sort((a, b) => path.basename(b).toLowerCase().includes(words[0]) - path.basename(a).toLowerCase().includes(words[0]) || a.length - b.length).slice(0, 12)
    },
    async list(rel) {
      const dir = await inside(rel)
      const out = []
      for (const d of await fs.readdir(dir, { withFileTypes: true })) {
        if (dir === root && d.name === ".sanguine") continue
        const st = await fs.stat(path.join(dir, d.name)).catch(() => null)
        out.push({ name: d.name, dir: !!st?.isDirectory(), size: st?.size ?? 0, mtime: st?.mtimeMs ?? 0 })
      }
      return out.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, "fr", { numeric: true }))
    },
    async read(rel) {
      const p = await inside(rel), st = await fs.stat(p)
      if (!st.isFile()) throw new Oops("Ce n'est pas un fichier")
      if (st.size > MAX_TEXT) throw new Oops("Fichier trop gros pour l'éditeur (1 Mo max)", 413)
      const buf = await fs.readFile(p)
      if (buf.includes(0)) throw new Oops("Fichier binaire", 415)
      return { text: buf.toString("utf8"), mtime: st.mtimeMs }
    },
    async write(rel, text, mtime) {
      const p = notRoot(await inside(rel)), st = await fs.stat(p).catch(() => null)
      if (st && mtime !== st.mtimeMs) throw new Oops("Le fichier a changé entre-temps", 409)
      await fs.writeFile(p, text, st ? undefined : { flag: "wx" })
      return { mtime: (await fs.stat(p)).mtimeMs }
    },
    async mkdir(rel) { await fs.mkdir(notRoot(await inside(rel))); return {} },
    async rename(rel, to) {
      const a = guard(await entry(rel)), b = guard(await entry(to))
      if (await fs.lstat(b).catch(() => null)) throw new Oops("Ce nom est déjà pris", 409)
      await fs.rename(a, b); return {}
    },
    async trash(rel) {
      const a = guard(await entry(rel)), bin = path.join(root, ".sanguine", "corbeille")
      await fs.mkdir(bin, { recursive: true })
      await fs.rename(a, path.join(bin, `${Date.now()}-${path.basename(a)}`)); return {}
    },
  }
}
