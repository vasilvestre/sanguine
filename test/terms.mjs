// A tool such as Atuin replaces the shell with a proxy that runs the real one in a second terminal.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { terminals } from "../server/terms.mjs"
import { which } from "../server/apps.mjs"

test("the end of a command is seen even when the shell is wrapped", { skip: (process.platform !== "linux" || !which("script")) && "Linux's script command is missing" }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-terms-"))
  fs.writeFileSync(path.join(home, ".bashrc"), `[ -n "$DEDANS" ] || DEDANS=1 exec script -q -c "exec bash" /dev/null\nPS1='ready> '; unset HISTFILE\n`)
  Object.assign(process.env, { SHELL: "/bin/bash", HOME: home })
  const all = terminals(home, () => {}), term = all.create({ by: "claude" })
  t.after(() => { all.kill(term.id); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const start = Date.now(), r = await all.run(term, "sleep 1 && echo $((6*7))", 10)
  assert.equal(term.proc.process, "script", "the shell must be wrapped for this test to mean anything")
  assert.match(r.output, /\n42\n/); assert.equal(r.running, false); assert.ok(Date.now() - start < 6000)
  assert.equal((await all.run(term, "sleep 30", 1)).running, true)
})

test("closing a terminal ends a program that ignores the hang-up", { skip: process.platform === "win32" }, async () => {
  const all = terminals(os.tmpdir(), () => {}), term = all.create({ by: "claude", command: "/bin/sh", args: ["-c", "trap '' HUP; echo ready; while :; do sleep 0.2; done"] })
  const until = async (test, what) => { for (let i = 0; i < 100; i++) { if (test()) return; await new Promise(r => setTimeout(r, 100)) } assert.fail(what) }
  let seen = ""; term.proc.onData(d => { seen += d }); await until(() => seen.includes("ready"), "never started")
  all.kill(term.id); await until(() => term.done, "still running after being closed")
})
