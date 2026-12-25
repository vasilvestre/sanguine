import { Terminal } from "/vendor/xterm.mjs"
import { FitAddon } from "/vendor/fit.mjs"
import { storeApp } from "/store.js"

// The browser-only demo sets this before the page starts: { api(method, route, data), socket(), raw(path) }.
const local = globalThis.sanguineLocal

const $ = s => document.querySelector(s)
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) if (k in e && k !== "list") e[k] = v; else e.setAttribute(k, v)
  e.append(...kids.filter(k => k != null)); return e
}
const small = matchMedia("(max-width: 700px)")
const names = { toi: "You", claude: "Claude", opencode: "OpenCode" }
const label = by => names[by] || by
const color = by => `var(--${names[by] ? by : "autre"})`
const badge = by => { const b = el("span", { className: "who" }, label(by)); b.style.setProperty("--c", color(by)); return b }
let toastTimer
function toast(text) { const t = $("#toast"); t.textContent = text; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 4500) }
async function api(method, route, data) {
  if (local) return local.api(method, route, data)
  const get = method === "GET"
  const r = await fetch("/api/" + route + (get && data ? "?" + new URLSearchParams(data) : ""), { method, headers: get ? {} : { "Content-Type": "application/json" }, body: get ? undefined : JSON.stringify(data) })
  const out = await r.json().catch(() => ({ error: "Unreadable answer" }))
  if (!r.ok) throw Object.assign(new Error(out.error), { status: r.status })
  return out
}
const guard = fn => async (...a) => { try { return await fn(...a) } catch (e) { toast(e.message) } }

// ---- link with the server ------------------------------------------------
let ws, state = { windows: [], apps: [], layouts: {}, ratios: {}, notes: { state: "off" } }
const views = new Map(), terms = new Map(), onMessage = new Set()
const send = m => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); else toast("Connection lost, retrying…") }
function connect() {
  ws = local ? local.socket() : new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`)
  ws.onopen = () => { $("#bar").classList.remove("off"); for (const t of terms.values()) t.attach(); send({ type: "space", ws: here }) }
  ws.onclose = () => { $("#bar").classList.add("off"); $("#place").textContent = "Disconnected"; setTimeout(connect, 1500) }
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.type === "state") { state = m; render() }
    else if (m.type === "term") terms.get(m.id)?.write(m.data)
    else if (m.type === "snapshot") terms.get(m.id)?.restore(m)
    else if (m.type === "error") toast(m.error)
    else if (m.type === "message") {
      for (const f of onMessage) f(m.message)
      const j = state.windows.find(w => w.app === "journal" && (small.matches || w.ws === here))
      if (m.message.by !== "toi" && (!j || j.min || (small.matches && front()?.id !== j.id))) toast(`${label(m.message.by)}: ${m.message.text.slice(0, 120)}`)
    }
  }
}

// ---- windows ---------------------------------------------------------------
const AGENTS = 5, GAP = 8
let here = 1, zoomed = null, wantFocus = false, lastFront
try { here = Number(localStorage.space) || 1 } catch {}
const mine = () => state.windows.filter(w => !w.min && (small.matches || w.ws === here))
const front = () => mine().sort((a, b) => b.z - a.z)[0]
const tiled = () => !small.matches && state.layouts?.[here] !== "float"
const act = m => { wantFocus = true; send({ ...m, ws: here }) }
const isPrivate = w => w.term && !w.shared

// Splits the free area in two again and again, along its longer side.
function tiles(list) {
  const d = $("#desk"), out = new Map()
  let r = { x: GAP, y: GAP, w: d.clientWidth - GAP * 2, h: d.clientHeight - GAP * 2 }
  list.forEach((w, i) => {
    if (i === list.length - 1) return out.set(w.id, r)
    const k = i ? .5 : state.ratios?.[here] || .5
    if (r.w >= r.h * 1.15) { const a = (r.w - GAP) * k; out.set(w.id, { ...r, w: a }); r = { ...r, x: r.x + a + GAP, w: r.w - a - GAP } }
    else { const a = (r.h - GAP) * k; out.set(w.id, { ...r, h: a }); r = { ...r, y: r.y + a + GAP, h: r.h - a - GAP } }
  })
  return out
}
function place(v, w, tile) {
  const s = v.root.style
  if (zoomed === w.id) tile = { x: 0, y: 0, w: $("#desk").clientWidth, h: $("#desk").clientHeight }
  if (tile) Object.assign(s, { left: tile.x + "px", top: tile.y + "px", width: tile.w + "px", height: tile.h + "px" })
  else for (const [css, k] of [["left", "x"], ["top", "y"], ["width", "w"], ["height", "h"]]) s[css] = w[k] * 100 + "%"
}
function drag(v, handle, apply) {
  handle.addEventListener("pointerdown", e => {
    if (e.button || small.matches || zoomed || (e.target !== handle && e.target.closest("button"))) return
    handle.setPointerCapture(e.pointerId); v.dragging = true
    const d = $("#desk").getBoundingClientRect(), o = { ...v.win }, sx = e.clientX, sy = e.clientY, tile = tiled()
    let over
    const move = e => {
      if (tile) {
        // In tiles, dropping a window on another swaps them.
        v.root.style.transform = `translate(${e.clientX - sx}px, ${e.clientY - sy}px)`; v.root.classList.add("held")
        over = document.elementsFromPoint(e.clientX, e.clientY).map(x => x.closest(".win")).find(x => x && x !== v.root)
        for (const [, x] of views) x.root.classList.toggle("target", x.root === over)
      } else { v.geo = apply(o, (e.clientX - sx) / d.width, (e.clientY - sy) / d.height); place(v, v.geo) }
    }
    const stop = () => {
      handle.removeEventListener("pointermove", move); v.dragging = false
      v.root.style.transform = ""; v.root.classList.remove("held")
      for (const [id, x] of views) { if (over && x.root === over) send({ type: "swap", id: v.win.id, with: id }); x.root.classList.remove("target") }
      if (v.geo) { const { x, y, w, h } = v.geo; send({ type: "move", id: v.win.id, x, y, w, h }) } v.geo = null
    }
    handle.addEventListener("pointermove", move); handle.addEventListener("lostpointercapture", stop, { once: true })
  })
}
function closeWin(w) { const v = views.get(w.id); if (v?.dirty && !confirm("Close without saving?")) return; if (zoomed === w.id) zoomed = null; act({ type: "close", id: w.id }) }
function build(w) {
  const v = { win: w, sub: el("span", { className: "sub" }), stop: [] }
  const body = el("div", { className: "body" })
  const head = el("header", {}, el("b", {}, w.title), v.sub, w.by !== "toi" ? badge(w.by) : null)
  if (w.term) head.append(v.share = el("button", { className: "share", onclick: () => send({ type: "share", id: w.id, on: !v.win.shared }) }))
  head.append(
    el("button", { className: "ctl", title: "Minimise", ariaLabel: "Minimise", onclick: () => act({ type: "min", id: w.id }) }, "–"),
    el("button", { className: "ctl", title: "Close", ariaLabel: "Close", onclick: () => closeWin(v.win) }, "×"))
  const grip = el("div", { className: "grip" })
  v.root = el("section", { className: "win", ariaLabel: w.title, tabIndex: -1 }, head, body, grip)
  v.root.addEventListener("pointerdown", e => { if (front()?.id !== v.win.id && !e.target.closest(".ctl")) send({ type: "focus", id: w.id }) }, true)
  head.addEventListener("dblclick", e => { if (!e.target.closest("button")) zoom(w.id) })
  drag(v, head, (o, dx, dy) => ({ ...o, x: Math.min(.95, Math.max(.05 - o.w, o.x + dx)), y: Math.min(.93, Math.max(0, o.y + dy)) }))
  drag(v, grip, (o, dx, dy) => ({ ...o, w: Math.min(1, Math.max(.16, o.w + dx)), h: Math.min(1, Math.max(.16, o.h + dy)) }))
  $("#desk").append(v.root); views.set(w.id, v)
  // Sized before the app starts, so terminals measure the right box.
  place(v, w, tiled() && w.ws === here ? tiles(mine()).get(w.id) : null)
  ;(w.term ? termApp : w.src ? frameApp : { files: filesApp, editor: editorApp, sqlite: sqliteApp, journal: journalApp, notes: notesApp, store: (b, v) => storeApp(b, v, { el, api, guard, toast, act }) }[w.app])(body, v)
}
function render() {
  $("#place").textContent = state.root
  if (document.documentElement.dataset.theme !== state.theme) { document.documentElement.dataset.theme = state.theme; for (const t of terms.values()) t.theme(); wall() }
  if (!state.windows.some(w => w.id === zoomed)) zoomed = null
  const f = front(), list = mine()
  // A zoomed window must not hide the one that just came to the front.
  if (zoomed && f && f.id !== zoomed) zoomed = null
  const rects = tiled() ? tiles(list) : new Map()
  $("#desk").classList.toggle("tiled", tiled())
  for (const [id, v] of views) if (!state.windows.some(w => w.id === id)) { v.stop.forEach(s => s()); v.root.remove(); views.delete(id) }
  for (const w of state.windows) {
    if (!views.has(w.id)) build(w)
    const v = views.get(w.id); v.win = w
    v.root.hidden = !list.includes(w)
    if (!v.dragging && !v.root.hidden) place(v, w, rects.get(w.id))
    v.root.style.zIndex = zoomed === w.id ? 1e6 : Math.ceil(w.z * 2); v.root.classList.toggle("front", w.id === f?.id)
    if (v.share) { v.share.ariaPressed = String(w.shared); v.share.textContent = w.shared ? "Shared" : "Private"; v.share.title = isPrivate(w) ? "Let the agents read and use this terminal" : "Hide this terminal from the agents" }
    v.update?.()
  }
  $("#empty").hidden = list.length > 0
  $("#spaces").replaceChildren(...[1, 2, 3, 4, AGENTS].map(n => {
    const count = state.windows.filter(w => w.ws === n).length
    return el("button", { className: (n === here ? "on" : "") + (count ? " full" : ""), ariaLabel: n === AGENTS ? "Agents' workspace" : `Workspace ${n}`, onclick: () => go(n) }, n === AGENTS ? `Agents${count ? " " + count : ""}` : n)
  }))
  $("#tasks").replaceChildren(...state.windows.filter(w => small.matches || w.ws === here).map(w => {
    const b = el("button", { className: (w.id === f?.id ? "on " : "") + (w.by !== "toi" ? "by" : ""), onclick: () => act({ type: w.id === front()?.id && !small.matches ? "min" : "focus", id: w.id }) }, w.path ? w.path.split("/").pop() : w.title)
    b.style.setProperty("--c", color(w.by)); return b
  }))
  if (wantFocus && f && f.id !== lastFront && $("#menu").hidden && !small.matches) { const v = views.get(f.id); v.focus ? v.focus() : v.root.focus({ preventScroll: true }) }
  if (f?.id !== lastFront) wantFocus = false
  lastFront = f?.id
}
function go(n) { here = n; zoomed = null; try { localStorage.space = n } catch {} lastFront = null; act({ type: "space" }); wantFocus = true; render() }
function zoom(id = front()?.id) { zoomed = zoomed === id ? null : id; render() }
function toward(dir) {
  const f = front(); if (!f) return
  const box = id => { const r = views.get(id).root.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }
  const [x, y] = box(f.id), [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[dir]
  let best, score = Infinity
  for (const w of mine()) {
    if (w.id === f.id) continue
    const [a, b] = box(w.id), along = (a - x) * dx + (b - y) * dy, side = Math.abs((a - x) * dy) + Math.abs((b - y) * dx)
    if (along > 4 && along + side * 2 < score) { score = along + side * 2; best = w }
  }
  return best
}
async function immersive() {
  if (document.fullscreenElement) return document.exitFullscreen()
  await document.documentElement.requestFullscreen()
  // Chromium then hands over the system keys, so Super works like Alt here.
  try { await navigator.keyboard?.lock(["MetaLeft", "MetaRight", "AltLeft", "Tab", "Space"]) } catch {}
}

// ---- menu ------------------------------------------------------------------
const themes = { sanguine: "Sanguine, chalk on paper", braise: "Ember, dark and red", ardoise: "Slate, dark and blue", lichen: "Lichen, light and green" }
const start = id => () => act({ type: "open", app: id })
const setTheme = id => () => send({ type: "theme", theme: id, ws: here })
const setRatio = d => () => tiled() && send({ type: "ratio", ratio: (state.ratios?.[here] || .5) + d, ws: here })
const flip = () => act({ type: "layout", layout: tiled() ? "float" : "tile" })
const commands = () => [
  { name: tiled() ? "Floating windows" : "Tiled windows", hint: "Alt L", run: flip },
  { name: zoomed ? "Leave zoom" : "Zoom the window", hint: "Alt Z", run: () => zoom() },
  { name: "Close the window", hint: "Alt W", run: () => front() && closeWin(front()) },
  { name: "Full screen", hint: "Alt P", run: guard(immersive) },
  { name: "Keyboard shortcuts", hint: "Alt H", run: help },
  ...[1, 2, 3, 4, AGENTS].map(n => ({ name: n === AGENTS ? "Go to the agents' workspace" : `Go to workspace ${n}`, hint: `Alt ${n}`, run: () => go(n) })),
  ...[1, 2, 3, 4, AGENTS].map(n => ({ name: `Send the window to ${n === AGENTS ? "the agents' workspace" : "workspace " + n}`, hint: `Alt Shift ${n}`, run: () => front() && send({ type: "send", id: front().id, to: n }) })),
]
let picks = [], at = 0, asked = 0
function menu(on = $("#menu").hidden, only) {
  const m = $("#menu"); m.hidden = !on; $("#start").ariaExpanded = String(on)
  if (!on) { wantFocus = true; lastFront = null; return render() }
  const q = $("#query"); q.value = ""; fill(only); q.focus()
}
const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
function draw(list) {
  picks = list; at = 0
  let kind
  $("#found").replaceChildren(...list.flatMap((p, i) => [
    p.kind !== kind ? el("div", { className: "kind" }, kind = p.kind) : null,
    el("button", { role: "option", id: "pick" + i, onclick: () => choose(i), onpointermove: () => i !== at && mark(i) }, el("b", {}, p.name), p.about ? el("span", {}, p.about) : null, p.hint ? el("em", {}, p.hint) : null),
  ]).filter(Boolean))
  if (!list.length) $("#found").append(el("div", { className: "empty" }, "No results."))
  mark(0)
}
function mark(i) { at = i; for (const b of $("#found").querySelectorAll("button")) b.ariaSelected = String(b.id === "pick" + i); $("#query").setAttribute("aria-activedescendant", "pick" + i); $("#pick" + i)?.scrollIntoView({ block: "nearest" }) }
function choose(i = at) { const p = picks[i]; if (!p) return; if (!p.stay) menu(false); p.run() }
async function fill(only) {
  const text = $("#query").value, words = plain(text).split(/\s+/).filter(Boolean), mineAsked = ++asked
  const ready = { thorn: "via Thorn", absent: "not installed" }
  const hit = p => words.every(w => plain(`${p.name} ${p.about || ""}`).includes(w))
  const base = [
    ...(words.length ? state.windows.map(w => ({ kind: "Open", name: w.path ? w.path.split("/").pop() : w.title, about: w.ws === AGENTS ? "Agents' workspace" : `Workspace ${w.ws}`, run: () => { if (!small.matches) go(w.ws); act({ type: "focus", id: w.id }) } })) : []),
    ...state.apps.filter(a => !a.hidden).map(a => ({ kind: "Applications", name: a.name, about: a.about, hint: a.id === "terminal" ? "Alt Enter" : a.id === "notes" ? "Alt N" : [a.lang, ready[a.ready]].filter(Boolean).join(", "), run: start(a.id) })),
    ...(words.length ? commands().filter(() => !small.matches).map(c => ({ kind: "Desktop", ...c })) : []),
    ...(words.length || only === "themes" || small.matches ? Object.entries(themes).map(([id, name]) => ({ kind: "Themes", name, hint: id === state.theme ? "current" : "", about: words.length ? "Theme" : "", stay: only === "themes", run: setTheme(id) })) : []),
  ].filter(p => (only !== "themes" || p.kind === "Themes") && hit(p))
  if (!words.length && !only && !small.matches) base.push({ kind: "Desktop", name: "Change theme", hint: "Alt T", stay: true, run: () => { $("#query").value = ""; fill("themes") } }, ...commands().slice(0, 5).map(c => ({ kind: "Desktop", ...c })))
  draw(base)
  if (!words.length || only) return
  const [found, linked] = await Promise.all([api("GET", "find", { q: text }).catch(() => []), state.notes?.state === "ready" ? api("POST", "notes", { op: "switcher", query: text, limit: 6 }).catch(() => []) : []])
  if (mineAsked !== asked || (!found.length && !linked.length)) return
  const keep = at
  draw([...base, ...linked.filter(n => !n.missing).map(n => ({ kind: "Notes", name: n.path.replace(/\.md$/, ""), run: () => openNote(n.path) })), ...found.map(p => ({ kind: "Files", name: p.split("/").pop(), about: p, run: () => openFile(p) }))])
  mark(Math.min(keep, picks.length - 1))
}
function help() {
  const keys = [["Alt K", "Menu: apps, notes, files, commands"], ["Alt Enter", "Terminal"], ["Alt N", "Notes"], ["Alt 1 to 5", "Switch workspace (5: agents)"], ["Alt Shift 1 to 5", "Send the window there"], ["Alt arrows", "Go to the neighbouring window"], ["Alt Shift arrows", "Swap with the neighbour"], ["Alt L", "Tiled or floating windows"], ["Alt - and Alt =", "Width of the first window"], ["Alt Z", "Zoom"], ["Alt W", "Close"], ["Alt T", "Themes"], ["Alt P", "Full screen, where Super replaces Alt"]]
  const d = el("dialog", { id: "help", onclick: e => e.target === d && d.close(), onclose: () => d.remove() }, el("h2", {}, "Shortcuts"), el("dl", {}, ...keys.flatMap(([k, t]) => [el("dt", {}, k), el("dd", {}, t)])), el("button", { className: "plain main", onclick: () => d.close() }, "Close"))
  document.body.append(d); d.showModal()
}
$("#start").onclick = () => menu()
$("#query").oninput = () => fill()
$("#query").onkeydown = e => {
  const n = { ArrowDown: 1, ArrowUp: -1 }[e.key]
  if (n) { e.preventDefault(); mark((at + n + picks.length) % picks.length) }
  else if (e.key === "Enter") { e.preventDefault(); choose() }
  else if (e.key === "Escape") { e.preventDefault(); menu(false) }
}
document.addEventListener("pointerdown", e => { if (!$("#menu").hidden && !e.target.closest("#menu, #start")) menu(false) })
// Runs before xterm sees the key. Digits use their position, so AZERTY works too.
addEventListener("keydown", e => {
  if (!(e.altKey || (e.metaKey && document.fullscreenElement)) || e.ctrlKey || e.getModifierState("AltGraph")) return
  const digit = /^(?:Digit|Numpad)([1-5])$/.exec(e.code)?.[1], key = e.key.length === 1 ? e.key.toLowerCase() : e.key, f = front()
  let run
  if (digit) run = e.shiftKey ? () => f && send({ type: "send", id: f.id, to: +digit }) : () => go(+digit)
  else if (e.key.startsWith("Arrow")) run = () => { const w = toward(e.key); if (w) e.shiftKey ? tiled() && send({ type: "swap", id: f.id, with: w.id }) : act({ type: "focus", id: w.id }) }
  else if (!e.shiftKey || key === "+") run = { k: () => menu(), Enter: start("terminal"), n: start("notes"), l: flip, z: () => zoom(), w: () => f && closeWin(f), t: () => menu(true, "themes"), h: help, p: guard(immersive), "-": setRatio(-.05), "=": setRatio(.05), "+": setRatio(.05) }[key]
  if (!run) return
  e.preventDefault(); e.stopImmediatePropagation(); run()
}, true)

// ---- apps --------------------------------------------------------------------
const ansi = { background: "#21151a", foreground: "#efe4e8", cursor: "#e0705c", cursorAccent: "#21151a", selectionBackground: "#6b3a3a", black: "#3a2830", red: "#e8705c", green: "#93b56d", yellow: "#dba850", blue: "#7fa9cc", magenta: "#c08fb8", cyan: "#7dbab0", white: "#d9cbd0", brightBlack: "#8d7780", brightRed: "#f58f7d", brightGreen: "#aed088", brightYellow: "#eec274", brightBlue: "#9dc3e2", brightMagenta: "#d8abd1", brightCyan: "#9ad4ca", brightWhite: "#fff8fa" }
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
const theme = () => ({ ...ansi, background: css("--night"), cursorAccent: css("--night"), foreground: css("--nightink"), cursor: css("--cursor"), selectionBackground: css("--select") })
function termApp(body, v) {
  const id = v.win.term, box = el("div", { className: "term" })
  const x = new Terminal({ fontFamily: "Mono, monospace", fontSize: 13, theme: theme(), cursorBlink: false, scrollback: 4000 }), fit = new FitAddon()
  let ctrl = false
  const input = data => send({ type: "input", id: v.win.id, data })
  const keys = el("div", { className: "keys" }, ...[["ctrl"], ["esc", "\x1b"], ["tab", "\t"], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["←", "\x1b[D"], ["→", "\x1b[C"], ["/", "/"], ["|", "|"], ["-", "-"]].map(([t, s]) =>
    el("button", { onpointerdown: e => e.preventDefault(), onclick: e => { if (s) input(s); else { ctrl = !ctrl; e.target.classList.toggle("on", ctrl) } x.focus() } }, t)))
  body.append(box, keys); x.loadAddon(fit); x.open(box)
  x.onData(d => { if (ctrl && /^[a-z]$/i.test(d)) { d = String.fromCharCode(d.toUpperCase().charCodeAt(0) - 64); ctrl = false; keys.firstChild.classList.remove("on") } input(d) })
  let live = false
  const resize = () => { if (!live || !box.clientWidth || v.root.hidden || document.hidden || (small.matches && !v.root.classList.contains("front"))) return; const before = `${x.cols}x${x.rows}`; fit.fit(); if (`${x.cols}x${x.rows}` !== before || !v.sized) { v.sized = true; send({ type: "resize", id: v.win.id, cols: x.cols, rows: x.rows }) } }
  let t; const ro = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(resize, 80) }); ro.observe(box)
  const view = {
    theme: () => { x.options.theme = theme() },
    attach: () => { live = false; send({ type: "attach", id: v.win.id }) },
    write: d => live && x.write(d),
    restore: s => { x.reset(); x.resize(s.cols, s.rows); x.write(s.data, () => { v.sized = false; resize() }); live = true },
  }
  terms.set(id, view); document.fonts.load("13px Mono").then(() => { x.options.fontFamily = "Mono, monospace "; view.attach() })
  v.focus = () => x.focus()
  v.stop.push(() => { terms.delete(id); ro.disconnect(); x.dispose() })
}

const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`
const when = t => { const d = new Date(t), today = d.toDateString() === new Date().toDateString(); return today ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) }
const openFile = p => act({ type: "open", app: /\.(db|sqlite3?)$/i.test(p) ? "sqlite" : "editor", path: p })
function filesApp(body, v) {
  let dir = "", picked, last = ""
  const list = el("ul", { className: "rows", role: "listbox", ariaLabel: "Files" }), at = el("span", { className: "grow" })
  const join = n => dir ? `${dir}/${n}` : n
  const refresh = async (force) => {
    const items = await api("GET", "files", { path: dir }), key = JSON.stringify([dir, picked, items])
    if (key === last && !force) return
    last = key; at.textContent = dir || "Workspace"; up.disabled = !dir; ren.disabled = del.disabled = !items.some(i => i.name === picked)
    list.replaceChildren(...items.map(i => {
      const go = () => i.dir ? cd(join(i.name)) : openFile(join(i.name))
      return el("li", { className: i.dir ? "d" : "", role: "option", tabIndex: 0, ariaSelected: String(i.name === picked),
        onclick: () => { if (matchMedia("(pointer: coarse)").matches && picked === i.name) return go(); picked = i.name; sync() }, ondblclick: go,
        onkeydown: e => { if (e.key === "Enter") go() } },
        el("span", { className: "n" }, i.name), el("small", {}, i.dir ? "" : size(i.size)), el("small", {}, when(i.mtime)))
    }))
    if (!items.length) list.replaceChildren(el("div", { className: "empty" }, "This folder is empty."))
  }
  const sync = () => { for (const li of list.children) li.ariaSelected = String(li.firstChild.textContent === picked); ren.disabled = del.disabled = false }
  const cd = guard(async d => { const old = dir; dir = d; picked = undefined; try { await refresh(true) } catch (e) { dir = old; throw e } })
  const up = el("button", { onclick: () => cd(dir.split("/").slice(0, -1).join("/")) }, "Up")
  const act = fn => guard(async () => { await fn(); await refresh(true) })
  const add = el("button", { title: "End the name with / to create a folder", onclick: act(async () => { const n = prompt("File name (end with / for a folder)"); if (!n) return; if (n.endsWith("/")) await api("POST", "mkdir", { path: join(n.slice(0, -1)) }); else { await api("PUT", "file", { path: join(n), text: "" }); openFile(join(n)) } }) }, "New")
  const ren = el("button", { disabled: true, onclick: act(async () => { const n = prompt("New name", picked); if (n && n !== picked) { await api("POST", "rename", { path: join(picked), to: join(n) }); picked = n } }) }, "Rename")
  const del = el("button", { disabled: true, onclick: act(async () => { await api("POST", "trash", { path: join(picked) }); toast(`${picked} is in the trash (.sanguine/corbeille)`); picked = undefined }) }, "Trash")
  body.append(el("div", { className: "tools" }, up, at, add, ren, del), el("div", { className: "scroll" }, list))
  cd(""); const t = setInterval(() => { if (!document.hidden && !v.root.hidden) refresh().catch(() => {}) }, 2000)
  v.stop.push(() => clearInterval(t))
}

function editorApp(body, v) {
  const p = v.win.path
  v.sub.textContent = p || ""
  if (!p) return body.append(el("div", { className: "empty" }, "Open a file from Files."))
  if (/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(p)) return body.append(el("img", { className: "pic", alt: p, src: local ? local.raw(p) : "/api/raw?" + new URLSearchParams({ path: p }) }))
  let mtime, base = ""
  const area = el("textarea", { className: "edit", spellcheck: false, ariaLabel: p, disabled: true }), note = el("span", { className: "grow" })
  const mark = () => { v.dirty = area.value !== base; save.disabled = !v.dirty; v.sub.textContent = p + (v.dirty ? " (edited)" : "") }
  const load = guard(async () => { const f = await api("GET", "file", { path: p }); mtime = f.mtime; base = f.text; area.value = f.text; base = area.value; area.disabled = false; note.textContent = ""; back.hidden = true; mark() })
  const save = el("button", { className: "main", disabled: true, onclick: guard(async () => {
    const text = area.value
    try { mtime = (await api("PUT", "file", { path: p, text, mtime })).mtime; base = text; mark() }
    catch (e) { if (e.status !== 409) throw e; note.textContent = "Changed elsewhere"; back.hidden = false; toast("This file changed while you were editing it. Nothing was overwritten.") }
  }) }, "Save")
  const back = el("button", { hidden: true, onclick: load }, "Load the other version")
  area.oninput = mark
  area.onkeydown = e => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); if (v.dirty) save.click() } }
  body.append(el("div", { className: "tools" }, note, back, save), area); load()
  // Follows edits made elsewhere as long as nothing is being typed here.
  const t = setInterval(async () => { if (document.hidden || v.root.hidden || mtime === undefined) return; try { const f = await api("GET", "file", { path: p }); if (f.mtime === mtime) return; if (!v.dirty) { const s = area.scrollTop; mtime = f.mtime; area.value = f.text; base = area.value; area.scrollTop = s; mark() } else { note.textContent = "Changed elsewhere"; back.hidden = false } } catch {} }, 2500)
  v.stop.push(() => clearInterval(t))
}

function frameApp(body, v) {
  const f = el("iframe", { className: "frame", src: v.win.src, title: v.win.title })
  // Keys pressed inside the frame never reach the desktop, so its shortcuts are handed over.
  f.onload = () => { try { f.contentWindow.addEventListener("keydown", e => { if (e.altKey && !e.getModifierState("AltGraph") && !dispatchEvent(new KeyboardEvent("keydown", e))) { e.preventDefault(); e.stopImmediatePropagation() } }, true) } catch {} }
  body.append(f); v.focus = () => f.focus()
}

function sqliteApp(body, v) {
  const p = v.win.path
  v.sub.textContent = p || ""
  if (!p) {
    const input = el("input", { placeholder: "data/app.db", ariaLabel: "Path to the database" })
    return body.append(el("div", { className: "empty" }, "Double-click a .db file in Files, or type its path:"), el("form", { className: "say", onsubmit: e => { e.preventDefault(); if (input.value.trim()) { send({ type: "open", app: "sqlite", path: input.value.trim() }); send({ type: "close", id: v.win.id }) } } }, input, el("button", { className: "plain main" }, "Open")))
  }
  const side = el("nav", { ariaLabel: "Tables" }), out = el("div", { className: "scroll" }), foot = el("div", { className: "foot" }), q = el("textarea", { spellcheck: false, ariaLabel: "SQL query" })
  const run = async () => {
    const t0 = performance.now()
    try {
      const r = await api("POST", "sql", { path: p, sql: q.value, limit: 200 })
      out.replaceChildren(el("table", {}, el("thead", {}, el("tr", {}, ...r.columns.map(c => el("th", {}, c)))), el("tbody", {}, ...r.rows.map(row => el("tr", {}, ...row.map(c => c === null ? el("td", { className: "null" }, "NULL") : el("td", { title: String(c) }, String(c))))))))
      foot.textContent = `${r.rows.length} row${r.rows.length === 1 ? "" : "s"}${r.more ? " (there are more)" : ""}, ${Math.round(performance.now() - t0)} ms, read only`
    } catch (e) { out.replaceChildren(el("div", { className: "err" }, e.message)); foot.textContent = "Read only" }
  }
  const pick = (name, b) => { for (const x of side.children) x.classList.toggle("on", x === b); q.value = `SELECT * FROM "${name.replaceAll('"', '""')}"`; run() }
  q.onkeydown = e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); run() } }
  body.append(el("div", { className: "sql" }, side, el("div", { className: "right" }, el("form", { onsubmit: e => { e.preventDefault(); run() } }, q, el("button", { className: "plain main" }, "Run")), out, foot)))
  api("POST", "sql", { path: p, sql: "SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name", limit: 500 }).then(r => {
    for (const [n] of r.rows) { const b = el("button", {}, n); b.onclick = () => pick(n, b); side.append(b) }
    side.firstChild ? side.firstChild.click() : out.replaceChildren(el("div", { className: "empty" }, "No tables in this database."))
  }, e => out.replaceChildren(el("div", { className: "err" }, e.message)))
}

function journalApp(body, v) {
  const box = el("div", { className: "msgs" }), scroll = el("div", { className: "scroll" }, box), input = el("input", { placeholder: "Write to Claude and OpenCode", ariaLabel: "Message" })
  const seen = new Set()
  const add = m => { if (seen.has(m.n)) return; seen.add(m.n); box.querySelector(".empty")?.remove(); box.append(el("div", { className: "msg" }, badge(m.by), el("time", {}, when(m.at)), el("p", {}, m.text))); scroll.scrollTop = 1e9 }
  body.append(scroll, el("form", { className: "say", onsubmit: e => { e.preventDefault(); if (input.value.trim() && ws?.readyState === 1) { send({ type: "say", text: input.value }); input.value = "" } } }, input, el("button", { className: "plain main" }, "Send")))
  onMessage.add(add); v.stop.push(() => onMessage.delete(add))
  guard(async () => { const all = await api("GET", "journal"); if (!all.length && !seen.size) box.append(el("div", { className: "empty" }, "Nothing yet. Everyone sees what you and the agents write here.")); all.forEach(add) })()
}

// ---- notes: Hemalith's engine does the indexing, links and rendering --------
let jump
const openNote = p => { if (!jump) wantedNote = p; else jump(p); act({ type: "open", app: "notes" }) }
let wantedNote
const allowed = { A: ["class", "href", "data-path", "data-target"], CODE: ["class"], INPUT: ["type", "checked", "disabled"], TD: ["align"], TH: ["align"], SPAN: ["class"] }
const tags = new Set("H1 H2 H3 H4 H5 H6 P A UL OL LI PRE CODE EM STRONG DEL MARK BLOCKQUOTE TABLE THEAD TBODY TR TD TH HR BR SPAN DIV INPUT SUP SUB".split(" "))
// The engine already escapes HTML. This keeps the page safe even if it misses something.
function clean(html) {
  const doc = new DOMParser().parseFromString(html, "text/html")
  for (const e of [...doc.body.querySelectorAll("*")]) {
    if (e.tagName === "IMG") { e.replaceWith(e.alt ? `[image: ${e.alt}]` : "[image]"); continue }
    if (!tags.has(e.tagName)) { e.remove(); continue }
    for (const a of [...e.attributes]) if (!allowed[e.tagName]?.includes(a.name)) e.removeAttribute(a.name)
    if (e.tagName === "INPUT") { e.type = "checkbox"; e.disabled = true }
    if (e.hasAttribute("href")) { if (/^https?:/i.test(e.getAttribute("href"))) { e.target = "_blank"; e.rel = "noopener noreferrer" } else e.setAttribute("href", "#") }
  }
  return [...doc.body.childNodes]
}
function notesApp(body, v) {
  let path, page, mode = "read", timer, files = "", saving = Promise.resolve(), turn = 0
  const note = m => api("POST", "notes", m)
  const search = el("input", { type: "search", placeholder: "Search, or tag:#project", ariaLabel: "Search the notes" })
  const list = el("ul", { className: "rows" }), view = el("article", { className: "note", tabIndex: 0 }), links = el("section", { className: "links" })
  const read = el("div", { className: "scroll" }, view, links), area = el("textarea", { className: "edit", hidden: true, ariaLabel: "Note text" }), graph = el("canvas", { className: "graph", hidden: true })
  const wait = el("div", { className: "empty" }, "The notes engine is starting."), title = el("span", { className: "grow" })
  const tab = (id, t) => el("button", { onclick: () => show(id) }, t)
  const tabs = { read: tab("read", "Read"), edit: tab("edit", "Write"), graph: tab("graph", "Graph") }
  const main = el("div", { className: "right" }, el("div", { className: "tools" }, title, ...Object.values(tabs), el("button", { onclick: guard(add) }, "New")), read, area, graph)
  const whole = el("div", { className: "notes", hidden: true }, el("nav", {}, search, el("div", { className: "scroll" }, list)), main)
  body.append(wait, whole)
  const name = p => p.replace(/\.md$/, "")
  const row = (p, sub, go) => el("li", { tabIndex: 0, ariaSelected: String(p === path), onclick: go, onkeydown: e => e.key === "Enter" && go() }, el("span", { className: "n" }, name(p)), sub ? el("small", {}, sub) : null)
  async function fillList(force) {
    const mineTurn = ++turn, q = search.value.trim()
    const r = q ? await note({ op: "search", query: q, limit: 60 }) : await note({ op: "refresh" })
    if (mineTurn !== turn) return
    const key = JSON.stringify([q, path, q ? r.hits : r.files.map(f => f.path)])
    if (key !== files || force) {
      files = key
      list.replaceChildren(...(q ? r.hits.map(h => row(h.path, h.text, () => load(h.path))) : r.files.filter(f => f.path.endsWith(".md")).sort((a, b) => b.mtime - a.mtime).map(f => row(f.path, "", () => load(f.path)))))
      if (!list.children.length) list.append(el("div", { className: "empty" }, q ? "No notes found." : "No notes yet. Create the first one with New."))
    }
    const now = !q && r.files.find(f => f.path === path)
    if (now && page && now.revision !== page.file.revision && !v.dirty) await load(path)
    return r
  }
  async function load(p) {
    await flush()
    const got = await note({ op: "read", path: p }); path = p; page = got; area.value = got.text; v.dirty = false
    title.textContent = v.sub.textContent = name(p)
    for (const li of list.children) li.ariaSelected = String(li.firstChild?.textContent === name(p))
    if (mode === "graph") show("read"); else await paint()
  }
  async function paint() {
    if (!path || mode !== "read") return
    const p = path, [html, c] = await Promise.all([note({ op: "render", path: p, text: area.value }), note({ op: "context", path: p })])
    if (p !== path) return
    view.replaceChildren(...clean(html))
    links.replaceChildren(...(c.backlinks.length ? [el("h3", {}, "Notes that link here"), ...c.backlinks.map(b => el("button", { onclick: guard(() => load(b.path)) }, el("b", {}, name(b.path)), el("span", {}, b.text)))] : []))
  }
  // Saves run one after the other, each with the revision the previous one returned.
  const flush = () => { clearTimeout(timer); return saving = saving.then(async () => {
    if (!v.dirty || !path) return
    const text = area.value
    try { page.file = await note({ op: "save", path, revision: page.file.revision, text }); page.text = text; v.dirty = area.value !== text; v.sub.textContent = name(path) + (v.dirty ? " (edited)" : "") }
    catch (e) { if (e.status === 409) { toast("This note changed elsewhere. Copy your text before opening it again: nothing was overwritten."); v.sub.textContent = name(path) + " (conflict)" } throw e }
  }) .catch(e => { saving = Promise.resolve(); throw e }) }
  area.oninput = () => { v.dirty = true; v.sub.textContent = name(path) + " (edited)"; clearTimeout(timer); timer = setTimeout(() => flush().catch(e => e.status === 409 || toast(e.message)), 900) }
  async function add() {
    const n = prompt("Note title"); if (!n?.trim()) return
    const p = n.trim().replace(/\.md$/, "") + ".md"
    await flush(); await note({ op: "create", path: p, text: `# ${n.trim().split("/").pop()}\n\n` }); await load(p); await show("edit"); await fillList(true)
  }
  async function show(m) {
    if (m !== "graph" && !path) return toast("Choose or create a note first.")
    if (mode === "edit" && m !== "edit") await flush().catch(e => toast(e.message))
    mode = m; read.hidden = m !== "read"; area.hidden = m !== "edit"; graph.hidden = m !== "graph"
    for (const [k, b] of Object.entries(tabs)) b.ariaPressed = String(k === m)
    if (m === "edit") area.focus(); else if (m === "read") await guard(paint)(); else await guard(drawGraph)()
  }
  read.onclick = guard(async e => {
    const a = e.target.closest("a.internal-link"); if (!a) return
    e.preventDefault()
    if (a.dataset.path) return load(a.dataset.path)
    const t = a.dataset.target; if (t && confirm(`Create the note “${t}”?`)) { await note({ op: "create", path: t + ".md", text: `# ${t}\n\n` }); await load(t + ".md"); await fillList(true) }
  })
  let spots = []
  async function drawGraph() {
    const g = await note({ op: "graph-layout" }), n = g.nodes.length, W = graph.clientWidth, H = graph.clientHeight, r = devicePixelRatio
    if (!W) return
    const pos = g.nodes.map((_, i) => ({ x: Math.cos(i * 2.4) * Math.sqrt(i + 1) * 30, y: Math.sin(i * 2.4) * Math.sqrt(i + 1) * 30, d: 0 }))
    const edges = []; for (let i = 0; i < g.endpoints.length; i += 2) { const [a, b] = [g.endpoints[i], g.endpoints[i + 1]]; if (a !== b) { edges.push([pos[a], pos[b]]); pos[a].d++; pos[b].d++ } }
    for (let k = 0, steps = n > 400 ? 40 : 160; k < steps; k++) {
      const cool = 1 - k / steps
      for (const p of pos) { p.fx = -p.x * .02; p.fy = -p.y * .02 }
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const a = pos[i], b = pos[j], dx = a.x - b.x, dy = a.y - b.y, f = 900 / (dx * dx + dy * dy + 20); a.fx += dx * f; a.fy += dy * f; b.fx -= dx * f; b.fy -= dy * f }
      for (const [a, b] of edges) { const dx = b.x - a.x, dy = b.y - a.y; a.fx += dx * .05; a.fy += dy * .05; b.fx -= dx * .05; b.fy -= dy * .05 }
      for (const p of pos) { const l = Math.hypot(p.fx, p.fy) || 1, m = Math.min(l, 14 * cool); p.x += p.fx / l * m; p.y += p.fy / l * m }
    }
    const xs = pos.map(p => p.x), ys = pos.map(p => p.y), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1, k = Math.min(Math.max(W - 140, W * .5) / w, Math.max(H - 80, H * .5) / h, 2.4)
    graph.width = W * r; graph.height = H * r
    const c = graph.getContext("2d"); c.scale(r, r)
    for (const p of pos) { p.sx = W / 2 + (p.x - x0 - w / 2) * k; p.sy = H / 2 + (p.y - y0 - h / 2) * k }
    c.strokeStyle = css("--edge"); for (const [a, b] of edges) { c.beginPath(); c.moveTo(a.sx, a.sy); c.lineTo(b.sx, b.sy); c.stroke() }
    c.font = "12px UI"; c.textAlign = "center"
    spots = pos.map((p, i) => { const s = 4 + Math.min(8, Math.sqrt(p.d) * 2); c.fillStyle = g.nodes[i] === path ? css("--chalk") : css("--soft"); c.beginPath(); c.arc(p.sx, p.sy, s, 0, 7); c.fill(); if (n < 80 || p.d > 6) { c.fillStyle = css("--ink"); c.fillText(name(g.nodes[i]).split("/").pop(), p.sx, p.sy + s + 13) } return { x: p.sx, y: p.sy, path: g.nodes[i] } })
  }
  graph.onclick = guard(e => { const b = graph.getBoundingClientRect(), hit = spots.map(s => [Math.hypot(s.x - e.clientX + b.x, s.y - e.clientY + b.y), s]).sort((a, b) => a[0] - b[0])[0]; if (hit?.[0] < 24) return load(hit[1].path) })
  let st; search.oninput = () => { clearTimeout(st); st = setTimeout(guard(() => fillList()), 120) }
  let opened = false
  v.update = () => {
    const s = state.notes
    if (s.state === "ready" && !opened) {
      opened = true; wait.hidden = true; whole.hidden = false
      jump = guard(load)
      guard(async () => { const r = await fillList(true), first = wantedNote || r.files.filter(f => f.path.endsWith(".md")).sort((a, b) => b.mtime - a.mtime)[0]?.path; wantedNote = null; if (first) await load(first) })()
    } else if (s.state !== "ready") {
      opened = false; wait.hidden = false; whole.hidden = true
      wait.textContent = { absent: "The notes engine is not installed. Install Thorn (npm i -g @anomaly/thorn), then open this window again.", failed: `The engine stopped: ${s.detail}`, starting: "The notes engine is getting ready. The first time, Thorn compiles it, which can take a while." + (s.detail ? `\n${s.detail}` : "") }[s.state] || "The notes engine is starting."
    }
  }
  v.focus = () => (mode === "edit" ? area : opened ? search : v.root).focus({ preventScroll: true })
  const t = setInterval(() => { if (opened && !document.hidden && !v.root.hidden) fillList().catch(() => {}) }, 3000)
  const ro = new ResizeObserver(() => mode === "graph" && guard(drawGraph)()); ro.observe(graph)
  v.stop.push(() => { clearInterval(t); ro.disconnect(); jump = null; if (v.dirty) flush().catch(() => {}) })
  tabs.read.ariaPressed = "true"
  guard(async () => { state.notes = await api("GET", "notes"); v.update() })()
}

// ---- wallpaper: red chalk strokes following a slow field ----------------------
function wall() {
  const c = $("#wall"), w = c.clientWidth, h = c.clientHeight, r = Math.min(2, devicePixelRatio)
  c.width = w * r; c.height = h * r
  const g = c.getContext("2d"); g.scale(r, r)
  const tint = css("--wall"); let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  const angle = (x, y) => Math.sin(x * .0021 + 1) * 1.3 + Math.cos(y * .0034 - x * .0009) * 1.5
  g.lineCap = "round"
  for (let i = 0; i < w * h / 520; i++) {
    let x = rnd() * w, y = rnd() * h
    const dense = .5 + .5 * Math.sin(x * .0034 + y * .005 + 2)
    if (rnd() > dense * dense) continue
    g.strokeStyle = `rgb(${tint} / ${.05 + dense * .17 * rnd()})`; g.lineWidth = .6 + rnd() * 1.5
    g.beginPath(); g.moveTo(x, y)
    for (let k = 0; k < 14; k++) { const a = angle(x, y); x += Math.cos(a) * 5; y += Math.sin(a) * 5; g.lineTo(x, y) }
    g.stroke()
  }
}
let wt; new ResizeObserver(() => { clearTimeout(wt); wt = setTimeout(wall, 60); render() }).observe($("#desk"))
small.addEventListener("change", render)
const clock = () => { $("#clock").textContent = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) }; clock(); setInterval(clock, 5000)
connect()
