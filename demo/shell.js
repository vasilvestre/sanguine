// A small shell for the demo's terminal. It is not bash, and says so in "help".
// It knows nothing of the page: the backend gives it files, a way to run programs and somewhere to write.
import { resolve } from "./vfs.js"

export const HOME = "/project"
export const MAX_DISK = 64 * 1048576
const enc = new TextEncoder(), dec = new TextDecoder()
const bytesOf = x => typeof x === "string" ? enc.encode(x) : x
const join = list => { const all = new Uint8Array(list.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of list) { all.set(b, at); at += b.length } return all }
const base = p => p.slice(p.lastIndexOf("/") + 1)
const dirname = p => p.slice(0, p.lastIndexOf("/")) || "/"
const under = (p, dir) => p === dir || p.startsWith(dir === "/" ? "/" : dir + "/")
export const human = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`
const why = { ENOENT: "not found", EEXIST: "already exists", ENOTDIR: "not a folder", EISDIR: "is a folder", ENOTEMPTY: "the folder is not empty", EINVAL: "not possible" }
class Oops extends Error { constructor(message, code = 1) { super(message); this.status = code } }
const at = (path, fn) => { try { return fn() } catch (e) { throw why[e.code] ? new Oops(`${path}: ${why[e.code]}`) : e } }

// ---- files shared with a running program -----------------------------------
// A program gets a copy of the work folder and /tmp. /bin stays out: it is large and none of its business.
const SEEN = [HOME, "/tmp"]
const seen = p => SEEN.some(d => under(p, d))
// Same shape as Vfs.toJSON(), for some folders only: encoding the programs of /bin each time would take seconds.
export function snapshot(fs, dirs = SEEN) {
  const out = {}, walk = p => { const s = fs.stat(p); if (!s) return; if (s.type === "file") { out[p] = { mtime: s.mtime, data: b64(fs.read(p)) }; return } out[p] = { mtime: s.mtime }; for (const n of fs.readdir(p)) walk(resolve(n, p)) }
  dirs.forEach(walk); return out
}
export function diff(before, after) {
  const kind = e => e && (e.data === undefined ? "dir" : "file")
  const removed = Object.keys(before).filter(p => kind(before[p]) !== kind(after[p]))
  const added = Object.fromEntries(Object.entries(after).filter(([p, e]) => kind(before[p]) !== kind(e) || e.data !== before[p].data))
  return { removed, added }
}
const b64 = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s) }
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
export function usage(fs, dir = "/") { let n = 0; for (const f of fs.readdir(dir)) { const p = resolve(f, dir), s = fs.stat(p); n += s.type === "dir" ? usage(fs, p) : s.size } return n }
export const room = (fs, extra) => { if (usage(fs) + extra > MAX_DISK) throw new Oops(`No room left: the demo keeps ${human(MAX_DISK)} at most`) }

// Brings a program's changes back. A file edited meanwhile keeps the visitor's version, and the program's goes beside it.
export function merge(fs, before, { removed, added }, who) {
  const notes = []
  const now = p => { const s = fs.stat(p); return !s ? undefined : s.type === "dir" ? "dir" : b64(fs.read(p)) }
  const was = p => !Object.hasOwn(before, p) ? undefined : before[p].data === undefined ? "dir" : before[p].data
  room(fs, Object.values(added).reduce((n, e) => n + (e.data?.length || 0) * .75, 0))
  for (const p of removed.toReversed()) {
    const have = now(p)
    if (!seen(p) || SEEN.includes(p) || have === undefined) continue
    if (have !== was(p)) { if (!Object.hasOwn(added, p)) notes.push(`${p} changed while ${who} was running: kept, although ${who} deleted it.`) }
    else if (have !== "dir" || !fs.readdir(p).length) fs.rm(p)
    else notes.push(`${p} has new files in it: kept, although ${who} deleted it.`)
  }
  for (const [p, e] of Object.entries(added)) {
    if (!seen(p)) { notes.push(`${p} is outside ${HOME} and /tmp: not kept.`); continue }
    const have = now(p), want = e.data ?? "dir"
    if (have === want) continue
    try {
      if (want === "dir") { if (have === undefined) fs.mkdir(p, { recursive: true }); else notes.push(`${p} became a file in the meantime: ${who}'s folder was not created.`); continue }
      let to = p
      // Already removed above when only the program touched it, hence the second test.
      if (have !== was(p) && !(have === undefined && removed.includes(p))) {
        const name = base(p), dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length
        for (let i = 1; fs.stat(to); i++) to = resolve(`${name.slice(0, dot)}.conflict-${who}${i > 1 ? "-" + i : ""}${name.slice(dot)}`, dirname(p))
        if (to !== p) notes.push(`${p} changed while ${who} was running: your version is kept, ${who}'s is in ${base(to)}.`)
        else notes.push(`${p} was deleted while ${who} was running, and ${who} wrote it again.`)
      }
      fs.mkdir(dirname(to), { recursive: true }); fs.write(to, unb64(e.data)); fs.open(to).mtime = e.mtime
    } catch (err) { if (!why[err.code]) throw err; notes.push(`${p}: ${why[err.code]}, ${who}'s change is lost.`) }
  }
  return notes
}

// ---- parsing ---------------------------------------------------------------
const no = what => { throw new Oops(`syntax: ${what}`, 2) }
// Words keep their quoted and unquoted parts apart, because only the latter expand. "loose" is for completion.
export function lex(line, loose = false) {
  const out = []; let i = 0, word = null
  const put = (s, q) => { const l = word.parts.at(-1); if (l && l.s !== undefined && l.q === q) l.s += s; else word.parts.push({ s, q }) }
  const end = () => { if (word) { word.end = i; out.push(word); word = null } }
  const variable = q => {
    if (line[i + 1] === "(" && !loose) no("this small shell has no $(…)")
    const m = /^\$(?:(\?|[A-Za-z_]\w*)|\{(\?|[A-Za-z_]\w*)\})/.exec(line.slice(i))
    if (m) { word.parts.push({ v: m[1] || m[2], q }); i += m[0].length } else { put("$", q); i++ }
  }
  while (i < line.length) {
    const c = line[i]
    if (/\s/.test(c)) { end(); i++; continue }
    if (!word && c === "#") break
    const op = /^(?:&&|\|\||>>|[|;<>&])/.exec(line.slice(i))?.[0] || (!word && /^2>(?:>|&1)?/.exec(line.slice(i))?.[0])
    if (op) { if (op === "&" && !loose) no("no background jobs (&) here"); end(); out.push({ op, at: i }); i += op.length; continue }
    if (/[()`]/.test(c) && !loose) no(`"${c}" is not supported, put it in single quotes if it is text`)
    word ??= { at: i, parts: [] }
    if (c === "\\") { put(line[i + 1] ?? "", true); i += 2 }
    else if (c === "'") { const j = line.indexOf("'", i + 1); if (j < 0 && !loose) no("missing closing single quote"); put(line.slice(i + 1, j < 0 ? undefined : j), true); i = j < 0 ? line.length : j + 1 }
    else if (c === '"') {
      i++; put("", true)
      while (i < line.length && line[i] !== '"') {
        if (line[i] === "\\" && /["\\$`]/.test(line[i + 1] || "")) { put(line[i + 1], true); i += 2 }
        else if (line[i] === "$") variable(true)
        else if (line[i] === "`" && !loose) no("no command substitution here")
        else put(line[i++], true)
      }
      if (i >= line.length && !loose) no("missing closing double quote")
      i++
    } else if (c === "$") variable(false)
    else { put(c, false); i++ }
  }
  i = Math.min(i, line.length); end()
  return out
}
// -> [{ when: ";" | "&&" | "||", pipe: [{ words, redirs: [{ op, word }] }] }]
export function parse(line) {
  const list = []; let when = ";", pipe = [], cmd = { words: [], redirs: [] }
  const toks = lex(line), empty = () => !cmd.words.length && !cmd.redirs.length
  const stage = next => { if (empty()) no(`expected a command before "${next}"`); pipe.push(cmd); cmd = { words: [], redirs: [] } }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (!t.op) cmd.words.push(t)
    else if (t.op === "2>&1") cmd.redirs.push({ op: t.op })
    else if (/[<>]/.test(t.op)) { const w = toks[++i]; if (!w || w.op) no(`expected a file after "${t.op}"`); cmd.redirs.push({ op: t.op, word: w }) }
    else { stage(t.op); if (t.op !== "|") { list.push({ when, pipe }); when = t.op; pipe = [] } }
  }
  if (!empty()) { pipe.push(cmd); list.push({ when, pipe }) }
  else if (pipe.length || when !== ";") no("missing a command at the end")
  return list
}
const MAGIC = /[*?[]/
const quote = s => s.replace(/[\\*?[\]]/g, "\\$&"), unquote = s => s.replace(/\\(.)/gs, "$1")
function matcher(seg) {
  let re = ""
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i], set = c === "[" && /^\[([!^]?)(\]?[^\]]*)\]/.exec(seg.slice(i))
    if (c === "\\") re += "\\x" + (seg.charCodeAt(++i) || 92).toString(16).padStart(2, "0")
    else if (c === "*") { while (seg[i + 1] === "*") i++; re += ".*" }
    else if (c === "?") re += "."
    else if (set) { re += `[${set[1] ? "^" : ""}${set[2].replace(/[\\\]^[]/g, "\\$&")}]`; i += set[0].length - 1 }
    else re += c.replace(/[$()*+./?[\\\]^{|}]/g, "\\$&")
  }
  try { return new RegExp(`^${re}$`, "su") } catch { return null }
}
export function glob(fs, cwd, pattern) {
  let found = [pattern.startsWith("/") ? "/" : ""]
  for (const seg of pattern.split("/").filter(Boolean)) {
    const magic = MAGIC.test(seg.replace(/\\./gs, "")), re = magic && matcher(seg)
    found = found.flatMap(dir => {
      const here = resolve(dir, cwd), put = n => dir && !dir.endsWith("/") ? `${dir}/${n}` : dir + n
      if (!magic) return fs.stat(resolve(unquote(seg), here)) ? [put(unquote(seg))] : []
      if (!re || fs.stat(here)?.type !== "dir") return []
      return fs.readdir(here).filter(n => re.test(n) && (n[0] !== "." || seg[0] === ".")).map(put)
    })
  }
  return found
}

// ---- line width, for the editor ----------------------------------------------
function width(s) {
  let n = 0
  for (const c of s) { const p = c.codePointAt(0); n += /\p{M}|\u200d|\ufe0f/u.test(c) ? 0 : (p >= 0x1100 && p <= 0x115f) || (p >= 0x2e80 && p <= 0xa4cf) || (p >= 0xac00 && p <= 0xd7a3) || (p >= 0xf900 && p <= 0xfaff) || (p >= 0xff00 && p <= 0xff60) || p >= 0x1f300 ? 2 : 1 }
  return n
}
const KEY = /\x1b(?:\[[\d;]*[A-Za-z~]|O[A-Za-z]|[^[O])?|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/g

const HELP = `A small shell written for this demo. It is not bash.

  Files       ls cd pwd cat head mkdir touch cp mv rm
  Text        echo
  Programs    install [name]  uninstall name
  Session     help history clear exit

  You can write: a | b   a > f   a >> f   a < f   2> f   2>&1   a && b   a || b
                 a ; b   *.md   "text"   'text'   $?   $HOME   ~
  Keys: Tab completes, up and down recall, Ctrl+C stops, Ctrl+L clears the screen.

  There are no scripts, no $(…), no background jobs and no full-screen programs.
  In a | b, a finishes before b starts.
  The programs are real WebAssembly. They work on a copy of your files: stopped with
  Ctrl+C, they change nothing. If you edit a file at the same time as they do, your
  version stays and theirs is put beside it (name.conflict-program).

  Start with: install
`

// ---- the shell ------------------------------------------------------------------
// io: { out(text), live(text), log(text) }. "live" is the line being typed: shown, but not kept in the scrollback copy.
export class Shell {
  status = 0; line = ""; cur = 0; row = 0; busy = false; pending = ""; fresh = true; done = false
  constructor({ fs, io, exec, catalog = [], install, uninstall, open = () => {}, changed = () => {}, exit = () => {}, cwd = HOME, history = [], cols = 90 }) {
    Object.assign(this, { fs, io, exec, catalog, install, uninstall, open, changed, exit, cwd, history, cols })
    this.pick = history.length
  }
  get env() { return { HOME, PWD: this.cwd, PATH: "/bin", TERM: "xterm-256color", LANG: "en_GB.UTF-8", USER: "you" } }
  tty(text) {
    if (!text) return
    this.io.out(text.replace(/\r?\n/g, "\r\n"))
    const bare = text.replace(/\x1b\[[\d;]*m/g, ""); if (bare) this.fresh = /[\n\r]$/.test(bare)
  }

  // -- line editor
  get mark() { const c = this.cwd === "/" ? "/" : this.cwd.slice(1); return [`${c} $ `, `\x1b[1;${this.status ? 31 : 36}m${c}\x1b[0m $ `] }
  paint() {
    const [bare, prompt] = this.mark, w = width(bare), end = w + width(this.line), cur = w + width(this.line.slice(0, this.cur)), n = this.cols
    const rows = Math.floor(end / n), row = Math.floor(cur / n), col = cur % n
    this.row = row
    return prompt + this.line + (end % n === 0 ? " \r\x1b[K" : "") + (rows > row ? `\x1b[${rows - row}A` : "") + "\r" + (col ? `\x1b[${col}C` : "")
  }
  draw() { this.io.live((this.row ? `\x1b[${this.row}A` : "") + "\r\x1b[J" + this.paint()) }
  // What a newly attached screen must show after the kept output.
  view() { return this.busy || this.done ? "" : this.paint() }
  prompt() { if (!this.fresh) this.tty("\x1b[7m⏎\x1b[0m\n"); this.row = 0; this.draw() }
  // The typed line becomes part of the kept output.
  commit(tail = "") { this.cur = this.line.length; this.draw(); this.io.log(this.mark[1] + this.line); this.io.out(tail + "\r\n"); this.row = 0; this.fresh = true }
  // xterm leaves the wrapped line being typed as it was, so it is drawn again from where it started.
  resize(cols) { if (cols === this.cols) return; this.cols = cols; if (!this.busy && !this.done) this.draw() }
  set(line, cur = line.length) { this.line = line; this.cur = cur }
  recall(d) {
    const to = this.pick + d; if (to < 0 || to > this.history.length) return
    if (this.pick === this.history.length) this.draft = this.line
    this.pick = to; this.set(this.history[to] ?? this.draft ?? "")
  }
  input(data) {
    if (this.done) return
    if (!this.busy) return this.feed(data)
    const c = data.lastIndexOf("\x03")
    if (c >= 0) { this.pending = data.slice(c + 1); this.job?.abort() } else this.pending += data
  }
  feed(data) {
    KEY.lastIndex = 0
    const { line: L } = this, word = d => { let i = this.cur; const l = this.line, t = d < 0 ? -1 : 0; while (l[i + t] === " ") i += d; while (l[i + t] && l[i + t] !== " ") i += d; return i }
    const step = d => { const l = this.line; let i = this.cur + d; if (/[\udc00-\udfff]/.test(l[i] || "")) i += d; return Math.max(0, Math.min(l.length, i)) }
    const cut = (a, b) => this.set(this.line.slice(0, a) + this.line.slice(b), a)
    const keys = {
      "\x7f": () => cut(step(-1), this.cur), "\b": () => cut(step(-1), this.cur), "\x1b[3~": () => cut(this.cur, step(1)),
      "\x1b[D": () => { this.cur = step(-1) }, "\x1b[C": () => { this.cur = step(1) }, "\x1b[A": () => this.recall(-1), "\x1b[B": () => this.recall(1),
      "\x01": () => { this.cur = 0 }, "\x05": () => { this.cur = this.line.length }, "\x15": () => cut(0, this.cur), "\x0b": () => cut(this.cur, this.line.length), "\x17": () => cut(word(-1), this.cur),
      "\x1b[1;5D": () => { this.cur = word(-1) }, "\x1b[1;5C": () => { this.cur = word(1) }, "\t": () => this.complete(),
      "\x0c": () => { this.io.out("\x1b[H\x1b[2J\x1b[3J"); this.row = 0 },
      "\x03": () => { this.commit("^C"); this.set(""); this.pick = this.history.length; this.status = 130 },
    }
    Object.assign(keys, { "\x1b[H": keys["\x01"], "\x1b[1~": keys["\x01"], "\x1b[F": keys["\x05"], "\x1b[4~": keys["\x05"] })
    for (let m; (m = KEY.exec(data));) {
      let k = m[0].replace(/^\x1bO/, "\x1b[")
      if (k === "\r" || k === "\n") return this.submit(data.slice(KEY.lastIndex))
      if (k === "\x04" && !this.line) { this.commit(); return this.leave() }
      if (Object.hasOwn(keys, k)) keys[k]()
      else if (k >= " ") this.set(this.line.slice(0, this.cur) + k + this.line.slice(this.cur), this.cur + k.length)
    }
    this.draw()
  }
  async submit(rest) {
    const line = this.line
    this.commit(); this.set(""); this.busy = true; this.pending = rest.replace(/^\n/, "")
    if (line.trim() && line !== this.history.at(-1)) { this.history.push(line); if (this.history.length > 200) this.history.shift() }
    this.pick = this.history.length
    await this.run(line)
    this.busy = false; if (this.done) return
    this.prompt(); this.changed()
    const next = this.pending; this.pending = ""; if (next) this.feed(next)
  }
  leave() { this.done = true; this.exit(this.status) }

  complete() {
    const left = this.line.slice(0, this.cur), toks = lex(left, true), last = toks.at(-1), open = last && !last.op && last.end === left.length ? last : null
    const typed = open ? open.parts.map(p => p.s ?? "$").join("") : ""
    if (open?.parts.some(p => p.v)) return
    const before = (open ? toks.slice(0, -1) : toks), cut = before.findLastIndex(t => t.op && !/[<>]/.test(t.op)), cmd = before.slice(cut + 1)
    const names = Object.keys(builtins), manifest = this.catalog.map(p => p.name), inBin = this.fs.stat("/bin") ? this.fs.readdir("/bin") : []
    let list
    if (!cmd.length && !typed.includes("/")) list = [...names, ...inBin].map(n => [n, " "])
    else if (cmd.length && /^(un)?install$/.test(cmd[0].parts?.[0]?.s)) list = (cmd[0].parts[0].s === "install" ? manifest.filter(n => !inBin.includes(n)) : inBin).map(n => [n, " "])
    else {
      const slash = typed.lastIndexOf("/") + 1, dir = typed.slice(0, slash), full = resolve(dir.replace(/^~(?=\/)/, HOME), this.cwd)
      if (this.fs.stat(full)?.type !== "dir") return
      list = this.fs.readdir(full).filter(n => n[0] !== "." || typed[slash] === ".").map(n => [dir + n, this.fs.stat(resolve(n, full)).type === "dir" ? "/" : " "])
    }
    list = [...new Map(list.filter(([n]) => n.startsWith(typed))).entries()].sort(([a], [b]) => a < b ? -1 : 1)
    if (!list.length) return
    const safe = s => s.replace(/[\s'"\\$&|;<>()*?[\]`#]/g, "\\$&"), from = open ? open.at : this.cur
    let common = list[0][0]; for (const [n] of list) while (!n.startsWith(common)) common = common.slice(0, -1)
    if (list.length === 1 || common.length > typed.length) {
      const text = safe(common) + (list.length === 1 ? list[0][1] : "")
      return this.set(this.line.slice(0, from) + text + this.line.slice(this.cur), from + text.length)
    }
    const { line, cur } = this
    this.commit(); this.tty(columns(list.map(([n, s]) => base(n) + s.trim()), this.cols)); this.set(line, cur)
  }

  // -- execution
  async run(line) {
    this.job = new AbortController()
    try {
      for (const { when, pipe } of parse(line)) {
        if (when === "&&" && this.status || when === "||" && !this.status) continue
        let data = null
        for (const [i, cmd] of pipe.entries()) { data = await this.stage(cmd, data, i === pipe.length - 1); if (this.job.signal.aborted) break }
        if (this.job.signal.aborted) { this.status = 130; this.tty("^C\n"); break }
        if (this.done) break
      }
    } catch (e) { this.status = e.status || 1; this.tty(`${e.message}\n`); if (!(e instanceof Oops)) console.error(e) }
    return this.status
  }
  expand(word) {
    let text = "", pattern = "", magic = false
    for (const [i, p] of word.parts.entries()) {
      let s = p.v === undefined ? p.s : p.v === "?" ? String(this.status) : this.env[p.v] ?? ""
      if (!i && !p.q && p.s && /^~(\/|$)/.test(s) && (s.length > 1 || word.parts.length === 1)) s = HOME + s.slice(1)
      text += s; if (p.q || p.v !== undefined) pattern += quote(s); else { pattern += s; magic ||= MAGIC.test(s) }
    }
    if (!text && !word.parts.some(p => p.q)) return []
    const found = magic ? glob(this.fs, this.cwd, pattern) : []
    return found.length ? found : [text]
  }
  async stage({ words, redirs }, stdin, last) {
    const fs = this.fs, path = p => resolve(p, this.cwd), kept = { out: [], err: [] }, files = {}
    let errToOut = false
    const show = { out: new TextDecoder(), err: new TextDecoder() }; let shown = 0, held = 0, full
    const put = kind => x => {
      if (kind === "err" && errToOut) kind = "out"
      const bytes = bytesOf(x), tty = !files[kind] && (kind === "err" || last)
      if ((tty ? shown += bytes.length : held += bytes.length) > (tty ? 4 : 32) * 1048576) { if (!full) { full = tty ? "more than 4 MB shown" : "more than 32 MB of output"; this.job.abort() } return }
      if (tty) this.tty(show[kind].decode(bytes, { stream: true })); else kept[kind].push(bytes)
    }
    const out = put("out"), err = put("err")
    try {
      for (const { op, word } of redirs) {
        if (op === "2>&1") { errToOut = true; continue }
        const names = this.expand(word); if (names.length !== 1) throw new Oops("redirection: it takes exactly one file")
        const name = names[0], p = path(name)
        if (op === "<") { stdin = at(name, () => fs.read(p)); continue }
        // Checked now, written at the end: "bjq . a > a" keeps its input.
        if (fs.stat(p)?.type === "dir") throw new Oops(`${name}: is a folder`)
        if (fs.stat(dirname(p))?.type !== "dir") throw new Oops(`${name}: folder not found`)
        const kind = op[0] === "2" ? "err" : "out"; (files[kind] ||= []).push({ p, name, append: op.endsWith(">>") })
      }
      const [name, ...args] = words.flatMap(w => this.expand(w))
      const tty = last && !files.out
      if (name === undefined) this.status = 0
      else if (Object.hasOwn(builtins, name)) this.status = await builtins[name].call(this, args, { stdin, out, err, tty, path }) ?? 0
      else this.status = await this.program(name, args, { stdin, out, err, tty, path })
    } catch (e) {
      if (!(e instanceof Oops) && !e.status) console.error(e)
      const name = words[0]?.parts.map(p => p.s ?? "").join("")
      if (!this.job.signal.aborted) err(`${name ? name + ": " : ""}${e.message}\n`); this.status = e.status > 0 && e.status < 256 ? e.status : 1
    }
    if (full) this.tty(`\n[stopped: ${full}]`)
    if (this.job.signal.aborted) return null
    let wrote = false
    for (const [kind, list] of Object.entries(files)) for (const [i, f] of list.entries()) try {
      const data = i === list.length - 1 ? join(kept[kind]) : new Uint8Array(0)
      room(fs, data.length); wrote = true
      at(f.name, () => fs.write(f.p, f.append && fs.stat(f.p) ? join([fs.read(f.p), data]) : data))
    } catch (e) { this.tty(`${e.message}\n`); this.status = 1 }
    if (wrote) this.changed(true)
    return join(kept.out)
  }
  async program(name, args, { stdin, out, err, tty, path }) {
    const p = name.includes("/") ? path(name) : `/bin/${name}`, stat = this.fs.stat(p), short = base(p)
    if (!stat) throw new Oops(this.catalog.some(x => x.name === name) ? `not installed. Type "install ${name}".` : 'command not found. Type "help".', 127)
    if (stat.type === "dir") throw new Oops("is a folder", 126)
    if (p === `/bin/${name}` && this.catalog.find(x => x.name === name)?.src) { this.open(name); return 0 }
    const bytes = this.fs.read(p)
    if (dec.decode(bytes.subarray(0, 4)) !== "\0asm") throw new Oops("this file is not a WebAssembly program", 126)
    const before = snapshot(this.fs)
    const r = await this.exec({ bytes, key: `${p}:${stat.ino}:${stat.mtime}:${stat.size}`, name: short, args, env: this.env, cwd: this.cwd, stdin, cols: tty ? this.cols : undefined, fs: before, out, err, signal: this.job.signal })
    if (this.job.signal.aborted) return 130
    const notes = merge(this.fs, before, r.changes, short)
    if (r.changes.removed.length || Object.keys(r.changes.added).length) this.changed(true)
    for (const n of notes) this.tty(`${this.fresh ? "" : "\n"}[${n}]\n`)
    return r.code
  }
}

// ---- builtins -------------------------------------------------------------------
function columns(names, cols) {
  const w = Math.max(...names.map(n => width(n.replace(/\x1b\[[\d;]*m/g, "")))) + 2, per = Math.max(1, Math.floor(cols / w)), rows = Math.ceil(names.length / per); let out = ""
  for (let r = 0; r < rows; r++) { let l = ""; for (let i = r; i < names.length; i += rows) l += names[i] + " ".repeat(w - width(names[i].replace(/\x1b\[[\d;]*m/g, ""))); out += l.trimEnd() + "\n" }
  return out
}
function flags(args, known) {
  const on = new Set(), rest = []; let end = false
  for (const a of args) if (!end && a === "--") end = true; else if (!end && /^-./.test(a)) for (const f of a.slice(1)) { if (!known.includes(f)) throw new Oops(`unknown option -${f}`, 2); on.add(f) } else rest.push(a)
  return [on, rest]
}
const need = (list, n, how) => { if (list.length < n) throw new Oops(`something is missing. Example: ${how}`, 2); return list }
// The demo's own folders stay, and so does the folder you are in.
function own(shell, p, name) { if (!p.slice(1).includes("/")) throw new Oops(`${name}: this folder belongs to the demo`); if (under(shell.cwd, p)) throw new Oops(`${name}: you are inside it`) }
function copy(fs, a, b) { if (fs.stat(a).type === "file") return fs.write(b, fs.read(a)); if (!fs.stat(b)) fs.mkdir(b); for (const n of fs.readdir(a)) copy(fs, resolve(n, a), resolve(n, b)) }
function* inputs(shell, args, io, how) {
  if (!args.length) { if (!io.stdin) throw new Oops(`it needs a file. Example: ${how}`, 2); yield ["", io.stdin]; return }
  for (const a of args) yield [a, a === "-" && io.stdin ? io.stdin : at(a, () => shell.fs.read(io.path(a)))]
}
// cp and mv share how they choose the destination.
function each(shell, io, args, how, fn) {
  need(args, 2, how)
  const fs = shell.fs, to = args.at(-1), dir = fs.stat(io.path(to))?.type === "dir"
  if (args.length > 2 && !dir) throw new Oops(`${to}: several files need a folder`)
  for (const a of args.slice(0, -1)) {
    const from = io.path(a), s = fs.stat(from), dest = dir ? resolve(base(from), io.path(to)) : io.path(to)
    if (!s) throw new Oops(`${a}: not found`)
    if (from === dest) throw new Oops(`${a}: this is the same file`)
    if (under(dest, from)) throw new Oops(`${a}: not possible inside itself`)
    at(a, () => fn(from, dest, s, a))
  }
  shell.changed(true)
}
export const builtins = {
  help(args, { out }) { out(HELP) },
  pwd(args, { out }) { out(this.cwd + "\n") },
  echo(args, { out }) { const n = args[0] === "-n"; out((n ? args.slice(1) : args).join(" ") + (n ? "" : "\n")) },
  cd([to = HOME], { path }) { const p = path(to), s = this.fs.stat(p); if (!s) throw new Oops(`${to}: not found`); if (s.type !== "dir") throw new Oops(`${to}: not a folder`); this.cwd = p },
  ls(args, { out, err, tty, path }) {
    const [on, rest] = flags(args, "la1h"), fs = this.fs, targets = rest.length ? rest : ["."]
    const row = (name, p) => {
      const s = fs.stat(p), dir = s.type === "dir", shown = name + (dir ? "/" : ""), nice = tty && dir ? `\x1b[1m${shown}\x1b[0m` : shown
      return on.has("l") ? `${(dir ? "" : on.has("h") ? human(s.size) : String(s.size)).padStart(9)}  ${new Date(s.mtime).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).padEnd(14)}  ${nice}` : nice
    }
    const show = rows => { if (rows.length) out(tty && !on.has("l") && !on.has("1") ? columns(rows, this.cols) : rows.join("\n") + "\n") }
    let code = 0; const plain = [], dirs = []
    for (const t of targets) { const s = fs.stat(path(t)); if (!s) { err(`ls: ${t}: not found\n`); code = 1 } else (s.type === "dir" ? dirs : plain).push(t) }
    show(plain.map(t => row(t, path(t))))
    for (const t of dirs) { if (targets.length > 1) out(`${t}:\n`); show(fs.readdir(path(t)).filter(n => on.has("a") || n[0] !== ".").map(n => row(n, resolve(n, path(t))))) }
    return code
  },
  cat(args, io) {
    for (const [name, data] of inputs(this, args, io, "cat README.md")) {
      if (io.tty && data.includes(0)) throw new Oops(`${name || "input"}: binary file, not shown`)
      io.out(data)
    }
  },
  head(args, io) {
    let n = 10; const rest = []
    for (let i = 0; i < args.length; i++) { const m = /^-n?(\d+)$/.exec(args[i]); if (m) n = +m[1]; else if (args[i] === "-n") n = /^\d+$/.test(args[++i]) ? +args[i] : need([], 1, "head -n 5 file"); else if (/^-./.test(args[i])) throw new Oops(`unknown option ${args[i]}`, 2); else rest.push(args[i]) }
    for (const [name, data] of inputs(this, rest, io, "head -n 5 data/stock.csv")) {
      let end = 0; for (let k = 0; k < n && end < data.length; k++) { const j = data.indexOf(10, end); end = j < 0 ? data.length : j + 1 }
      if (rest.length > 1) io.out(`==> ${name} <==\n`)
      if (io.tty && data.subarray(0, end).includes(0)) throw new Oops(`${name || "input"}: binary file, not shown`)
      io.out(data.subarray(0, end))
    }
  },
  mkdir(args, { path }) { const [on, rest] = flags(args, "p"); for (const a of need(rest, 1, "mkdir tests")) at(a, () => this.fs.mkdir(path(a), { recursive: on.has("p") })); this.changed(true) },
  touch(args, { path }) { for (const a of need(args, 1, "touch note.txt")) at(a, () => { const p = path(a); this.fs.stat(p) ? this.fs.open(p).mtime = Date.now() : this.fs.write(p, "") }); this.changed(true) },
  rm(args, { path }) {
    const [on, rest] = flags(args, "rRf"), all = on.has("r") || on.has("R")
    if (!rest.length && on.has("f")) return
    for (const a of need(rest, 1, "rm note.txt")) {
      const p = path(a), s = this.fs.stat(p)
      if (!s) { if (on.has("f")) continue; throw new Oops(`${a}: not found`) }
      own(this, p, a); if (s.type === "dir" && !all) throw new Oops(`${a}: is a folder, add -r`)
      this.fs.rm(p); this.changed(true)
    }
  },
  cp(args, io) { const [on, rest] = flags(args, "rR"); each(this, io, rest, "cp a.txt b.txt", (a, b, s, name) => { if (s.type === "dir" && !on.size) throw new Oops(`${name}: is a folder, add -r`); room(this.fs, s.type === "dir" ? usage(this.fs, a) : s.size); copy(this.fs, a, b) }) },
  mv(args, io) { each(this, io, flags(args, "f")[1], "mv a.txt b.txt", (a, b, s, name) => { own(this, a, name); this.fs.rename(a, b) }) },
  history(args, { out }) { out(this.history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}\n`).join("")) },
  clear() { this.io.out("\x1b[H\x1b[2J\x1b[3J"); this.fresh = true },
  exit([code]) { if (code !== undefined) this.status = code & 255; const s = this.status; this.leave(); return s },
  async install(args, { out }) {
    if (!args.length) {
      if (!this.catalog.length) throw new Oops("no program is available in this version of the demo")
      const w = Math.max(...this.catalog.map(p => p.name.length))
      return out(this.catalog.map(p => `  ${p.name.padEnd(w)}  ${human(p.bytes).padStart(8)}  ${this.fs.stat("/bin/" + p.name) ? "installed" : "         "}  ${p.about}\n`).join("") + "\nTo install one: install " + this.catalog[0].name + "\n")
    }
    for (const n of args) {
      const p = this.catalog.find(p => p.name === n)
      if (!p) throw new Oops(`${n}: not in the demo. "install" on its own lists them.`)
      if (this.fs.stat("/bin/" + n)) { out(`${n} is already installed.\n`); continue }
      if (!p.src) out(`Downloading ${n}…\n`)
      const size = await this.install(n, this.job.signal)
      if (p.src) out(`${n} is installed. Its files (${human(p.bytes)}) load when you open it: type ${n}.\n`)
      else out(`${n} is installed: ${human(size)} of WebAssembly in /bin/${n}.\n${p.example ? `Try: ${p.example}\n` : ""}`)
    }
  },
  uninstall(args, { out }) { for (const n of need(args, 1, "uninstall bjq")) { if (n.includes("/") || this.fs.stat("/bin/" + n)?.type !== "file") throw new Oops(`${n}: not installed`); this.uninstall(n); out(`${n} is removed.\n`) } },
}
