import pty from "@lydell/node-pty"
import headless from "@xterm/headless"
import serialize from "@xterm/addon-serialize"
import path from "node:path"
import { execFileSync } from "node:child_process"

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
    const t = { id, by, shared, title: title || path.basename(command || shell), proc, screen, ser, app: !!command, last: 0, done: false }
    all.set(id, t)
    proc.onData(d => { t.last = Date.now(); screen.write(d); emit("term", { id, data: d }) })
    proc.onExit(({ exitCode }) => {
      t.done = true
      const d = `\r\n\x1b[2m[ended, code ${exitCode}]\x1b[0m\r\n`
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
  const named = comm => path.basename(comm).replace(/^-/, "") === path.basename(shell)
  // Some tools (Atuin) replace the shell with a proxy that runs the real one in a second terminal.
  // The shell has the hand again when its own group is in the foreground there.
  const ps = (...args) => { try { return execFileSync("ps", args, { encoding: "utf8" }).trim().split("\n").map(l => l.trim().split(/\s+/)) } catch { return [] } }
  function wrapped(t) {
    // Listing every process is slow, so the inner shell is remembered and a miss is retried once a second.
    if (!t.inner && Date.now() - (t.looked || 0) > 1000) {
      const all = ps("-A", "-o", "pid=,ppid=,tty=,comm="), root = String(t.proc.pid), tty = all.find(p => p[0] === root)?.[2]
      t.inner = all.find(([, parent, own, ...comm]) => parent === root && own !== tty && named(comm.join(" ")))?.[0]
      t.looked = Date.now()
    }
    if (!t.inner) return false
    const [group, front] = ps("-o", "pgid=,tpgid=", "-p", t.inner)[0] || []
    return !!group && group === front
  }
  const idle = t => t.done || (!t.app && (named(t.proc.process) || wrapped(t)))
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
      // A fresh shell must show its prompt first, or the command is echoed twice or lost. A proxy
      // sends invisible sequences well before that, so only visible text counts.
      for (let i = 0; i < 150 && !t.done && !await text(t, 1); i++) await sleep(100)
      while (Date.now() - t.last < 200 && idle(t)) await sleep(50)
      const end = Date.now() + seconds * 1000
      t.proc.write(command + "\r")
      await sleep(250)
      while (Date.now() < end && !(Date.now() - t.last > 300 && idle(t))) await sleep(100)
      return { terminal: t.id, running: !idle(t), output: await text(t, 80) }
    },
    kill(id) {
      const t = all.get(id)
      if (!t) return
      all.delete(id); t.screen.dispose()
      if (t.done) return
      t.proc.kill()
      // Some wrappers ignore the hang-up, and the closed terminal would live on unseen.
      setTimeout(() => { if (!t.done) t.proc.kill("SIGKILL") }, 3000).unref()
    },
  }
}
