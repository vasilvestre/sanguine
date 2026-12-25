// Talks to Hemalith's engine: one JSON request per line in, one ordered reply per line out.
import { spawn } from "node:child_process"
import fs from "node:fs"
import readline from "node:readline"
import { Oops } from "./files.mjs"
import { launch } from "./apps.mjs"

const fields = {
  refresh: [], catalog: [], "graph-layout": [], trash: ["path"], read: ["path"], render: ["path", "text"], context: ["path"],
  create: ["path", "text"], save: ["path", "revision", "text"], append: ["path", "text"],
  search: ["query", "limit"], switcher: ["query", "limit"], resolve: ["path", "to"],
}
export function notes(dir, app, changed) {
  let child, waiting = [], state = "off", detail = ""
  function start() {
    const cmd = launch(app)
    if (!cmd) { state = "absent"; return }
    fs.mkdirSync(dir, { recursive: true })
    state = "starting"; detail = ""
    const me = child = spawn(cmd.command, [...cmd.args, dir, "serve"], { stdio: ["pipe", "pipe", "pipe"] })
    const over = why => {
      if (child !== me) return
      child = null; state = "failed"; detail = why || detail
      for (const w of waiting) w.no(new Oops("Le moteur de notes s'est arrêté : " + detail, 503))
      waiting = []; changed()
    }
    me.on("error", e => over(e.message)); me.stdin.on("error", () => {})
    me.on("close", code => over(detail || `code ${code}`))
    // Thorn reports downloads and builds here on the first launch.
    readline.createInterface({ input: me.stderr }).on("line", l => { if (l.trim()) { detail = l.trim().slice(0, 200); if (state === "starting") changed() } })
    readline.createInterface({ input: me.stdout }).on("line", l => {
      if (state === "starting") { state = "ready"; detail = ""; changed() }
      const w = waiting.shift(); if (!w) return
      let r; try { r = JSON.parse(l) } catch { return w.no(new Oops("Réponse illisible du moteur", 502)) }
      r.ok ? w.ok(r.value) : w.no(new Oops(r.error, /^Conflict/.test(r.error) ? 409 : 400))
    })
    send({ op: "refresh" }).catch(() => {})
  }
  const send = m => new Promise((ok, no) => { waiting.push({ ok, no }); child.stdin.write(JSON.stringify(m) + "\n") })
  return {
    status: () => ({ state, detail, dir }),
    start: () => { if (!child) start(); return { state, detail, dir } },
    stop: () => { const c = child; child = null; c?.kill() },
    async call(body) {
      if (!Object.hasOwn(fields, body.op)) throw new Oops("Opération inconnue")
      if (!child) start()
      if (state === "absent") throw new Oops("Le moteur de notes n'est pas installé, et Thorn non plus. Installe Thorn : npm i -g @anomaly/thorn", 424)
      if (state === "starting") throw new Oops("Le moteur de notes se prépare" + (detail ? ` : ${detail}` : ""), 425)
      const m = { op: body.op }
      for (const f of fields[body.op]) if (body[f] !== undefined) m[f] = f === "limit" ? Math.min(500, Math.max(1, body[f] | 0)) : String(body[f])
      if (m.op === "search") m.details = true
      return send(m)
    },
  }
}
