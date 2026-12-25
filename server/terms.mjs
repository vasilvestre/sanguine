import pty from "@lydell/node-pty"
import headless from "@xterm/headless"
import serialize from "@xterm/addon-serialize"
import path from "node:path"

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function terminals(root, emit) {
  const all = new Map()
  let next = 1
  const shell = process.env.SHELL || "/bin/bash"

  function create({ by, shared, title, command, args = [] }) {
    const id = "t" + next++
    const screen = new headless.Terminal({ cols: 90, rows: 26, scrollback: 4000, allowProposedApi: true })
    const ser = new serialize.SerializeAddon()
    screen.loadAddon(ser)
    const proc = pty.spawn(command || shell, args, { name: "xterm-256color", cols: 90, rows: 26, cwd: root, env: { ...process.env, COLORTERM: "truecolor" } })
    const t = { id, by, shared, title: title || path.basename(command || shell), proc, screen, ser, app: !!command, born: 0, last: 0, done: false }
    all.set(id, t)
    proc.onData(d => { t.last = Date.now(); screen.write(d); emit("term", { id, data: d }) })
    proc.onExit(({ exitCode }) => {
      t.done = true
      const d = `\r\n\x1b[2m[terminé, code ${exitCode}]\x1b[0m\r\n`
      screen.write(d); emit("term", { id, data: d }); emit("state")
    })
    return t
  }
  const flush = t => new Promise(r => t.screen.write("", r))
  async function text(t, lines = 60) {
    await flush(t)
    const b = t.screen.buffer.active, out = []
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i), s = l.translateToString(true)
      if (l.isWrapped && out.length) out[out.length - 1] += s; else out.push(s)
    }
    while (out.length && !out.at(-1)) out.pop()
    return out.slice(-lines).join("\n")
  }
  const idle = t => t.done || (!t.app && path.basename(t.proc.process) === path.basename(shell))
  return {
    all, create, text, idle,
    async snapshot(t) { await flush(t); return { data: t.ser.serialize(), cols: t.screen.cols, rows: t.screen.rows } },
    resize(t, cols, rows) {
      cols = Math.min(400, Math.max(20, cols | 0)); rows = Math.min(200, Math.max(5, rows | 0))
      if (t.done || (cols === t.screen.cols && rows === t.screen.rows)) return
      t.proc.resize(cols, rows); t.screen.resize(cols, rows)
    },
    // Types a command and waits until the shell has the hand again, or until the time is up.
    async run(t, command, seconds = 20) {
      // A fresh shell must show its prompt first, or the command is echoed twice.
      for (let i = 0; i < 30 && t.last === t.born; i++) await sleep(100)
      while (Date.now() - t.last < 200 && idle(t)) await sleep(50)
      const end = Date.now() + seconds * 1000
      t.proc.write(command + "\r")
      await sleep(250)
      while (Date.now() < end && !(idle(t) && Date.now() - t.last > 300)) await sleep(100)
      return { terminal: t.id, running: !idle(t), output: await text(t, 80) }
    },
    kill(id) { const t = all.get(id); if (t) { all.delete(id); if (!t.done) t.proc.kill(); t.screen.dispose() } },
  }
}
