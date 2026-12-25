// Runs the Store beside the Blood server, which owns the windows and the terminals.
// In:  {id, op, body} for a request, {done: key, ok} when an installation's terminal ends.
// Out: {id, status, body}, {start: {key, title, command, args}} to open that terminal, {changed: true}.
import readline from "node:readline"
import { store } from "./store.mjs"
import { Oops } from "./files.mjs"

const out = m => process.stdout.write(JSON.stringify(m) + "\n")
const running = new Map()
let key = 0
const shop = store({
  root: process.argv[2],
  start: ({ title, command, args, done }) => { const k = String(++key); running.set(k, done); out({ start: { key: k, title, command, args } }) },
  changed: () => out({ changed: true }),
})
const ops = new Set(["list", "inspect", "plan", "install", "remove"])
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.done) { const done = running.get(m.done); running.delete(m.done); done?.(m.ok); continue }
  // Not awaited: a slow download must not hold up the other requests.
  ;(async () => {
    try { if (!ops.has(m.op)) throw new Oops("Unknown route", 404); out({ id: m.id, status: 200, body: await shop[m.op](m.body) }) }
    catch (e) { if (!(e instanceof Oops)) console.error(e); out({ id: m.id, status: e instanceof Oops ? e.status : 500, body: { error: e instanceof Oops ? e.message : "Internal error" } }) }
  })()
}
