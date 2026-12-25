// A tool such as Atuin replaces the shell with a proxy that runs the real one in a second terminal.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { terminals } from "../server/terms.mjs"
import { which } from "../server/apps.mjs"

test("la fin d'une commande est vue même si le shell est enveloppé", { skip: (process.platform !== "linux" || !which("script")) && "commande script de Linux absente" }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-terms-"))
  fs.writeFileSync(path.join(home, ".bashrc"), `[ -n "$DEDANS" ] || DEDANS=1 exec script -q -c "exec bash" /dev/null\nPS1='pret> '; unset HISTFILE\n`)
  Object.assign(process.env, { SHELL: "/bin/bash", HOME: home })
  const all = terminals(home, () => {}), term = all.create({ by: "claude" })
  t.after(() => { all.kill(term.id); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const start = Date.now(), r = await all.run(term, "sleep 1 && echo $((6*7))", 10)
  assert.equal(term.proc.process, "script", "le shell doit être enveloppé pour que ce test serve")
  assert.match(r.output, /\n42\n/); assert.equal(r.running, false); assert.ok(Date.now() - start < 6000)
  assert.equal((await all.run(term, "sleep 30", 1)).running, true)
})
