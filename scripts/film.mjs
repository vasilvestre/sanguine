#!/usr/bin/env node
// Films the real demo and takes the page's screenshots: everything shown is demo/dist running in Chrome.
//   node scripts/film.mjs [shots|film]     needs google-chrome, ffmpeg and a fresh `npm run demo`
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import http from "node:http"
import { spawn, execFileSync } from "node:child_process"
import WebSocket from "ws"

const root = path.resolve(import.meta.dirname, ".."), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sanguine-film-")), only = process.argv[2]
const sleep = ms => new Promise(r => setTimeout(r, ms))
const stage = `<!doctype html><meta charset="utf-8"><title>film</title><style>
@font-face { font-family: UI; src: url(/demo/vendor/ui.woff2); font-weight: 400 900; } * { box-sizing: border-box; }
body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: #dcd8dd; color: #2b1a20; font-family: UI; }
#say { position: absolute; left: 120px; right: 120px; top: 36px; font-size: 46px; font-weight: 750; letter-spacing: -.02em; transition: opacity .25s; }
iframe { position: absolute; left: 120px; top: 128px; width: 1200px; height: 654px; transform: scale(1.4); transform-origin: 0 0; border: 1px solid #8d7b84; border-radius: 9px; }
#card { position: absolute; inset: 0; z-index: 5; background: #dcd8dd; display: flex; flex-direction: column; justify-content: center; padding: 0 160px; gap: 28px; transition: opacity .5s; }
#card h1 { font-size: 132px; line-height: 1; letter-spacing: -.04em; margin: 0; max-width: 13ch; } #card p { font-size: 44px; margin: 0; color: #5f4d55; } #card img { width: 110px; }
#hand { position: absolute; left: 0; top: 0; width: 30px; z-index: 4; transition: transform .45s cubic-bezier(.3,.1,.2,1); pointer-events: none; }
</style><iframe src="/demo/"></iframe><div id="say"></div>
<svg id="hand" viewBox="0 0 24 24"><path d="M4 2l15 11-7 1-4 7z" fill="#2b1a20" stroke="#fff" stroke-width="1.6"/></svg>
<div id="card"><img src="/demo/icon.svg"><h1></h1><p></p></div>`
const mime = { html: "text/html", js: "text/javascript", mjs: "text/javascript", css: "text/css", svg: "image/svg+xml", json: "application/json", wasm: "application/wasm", woff2: "font/woff2", webmanifest: "application/manifest+json", wgsl: "text/plain" }
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname)
  if (name === "/stage") return res.writeHead(200, { "Content-Type": "text/html" }).end(stage)
  const base = path.join(root, "demo/dist"), file = path.join(base, name.replace(/^\/demo/, "").replace(/\/$/, "/index.html"))
  if (!file.startsWith(base) || !fs.existsSync(file)) return res.writeHead(404).end()
  res.writeHead(200, { "Content-Type": mime[file.split(".").pop()] || "application/octet-stream" }).end(fs.readFileSync(file))
})
await new Promise(r => server.listen(0, "127.0.0.1", r))
const home = `http://127.0.0.1:${server.address().port}`
const chrome = spawn("google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${tmp}/chrome`, "--no-first-run", "--hide-scrollbars", "--window-size=1920,1080", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
const quit = code => { chrome.kill(); server.close(); setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); process.exit(code) }, 600) }
const limit = setTimeout(() => { console.error("too long, stopping"); quit(1) }, 170e3)
try {
  const debug = await new Promise((ok, no) => { let b = ""; chrome.stderr.on("data", d => { b += d; const m = /ws:\/\/[^/]+/.exec(b); if (m) ok(m[0].replace("ws", "http")) }); chrome.on("exit", () => no(new Error("Chrome stopped"))) })
  const target = (await (await fetch(debug + "/json")).json()).find(t => t.type === "page")
  const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 1e9 }); await new Promise(r => ws.on("open", r))
  let n = 0; const wait = new Map(), frames = [], problems = []
  let filming = false
  const cdp = (method, params = {}) => new Promise((ok, no) => { wait.set(++n, [ok, no]); ws.send(JSON.stringify({ id: n, method, params })) })
  ws.on("message", raw => {
    const m = JSON.parse(raw)
    if (m.id) { const [ok, no] = wait.get(m.id); wait.delete(m.id); return m.error ? no(new Error(m.error.message)) : ok(m.result) }
    if (m.method === "Page.screencastFrame") {
      ws.send(JSON.stringify({ id: ++n, method: "Page.screencastFrameAck", params: { sessionId: m.params.sessionId } })); wait.set(n, [() => {}, () => {}])
      if (filming) { const f = path.join(tmp, `f${String(frames.length).padStart(5, "0")}.jpg`); fs.writeFileSync(f, Buffer.from(m.params.data, "base64")); frames.push([f, m.params.metadata.timestamp]) }
    }
    if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
  })
  const js = async expression => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || expression); return r.result.value }
  await cdp("Page.enable"); await cdp("Runtime.enable")
  // `doc` is the demo's document, alone in the page or inside the stage.
  const doc = `(document.querySelector("iframe[src='/demo/']")?.contentDocument ?? document)`
  const until = async (test, what) => { for (let i = 0; i < 150; i++) { if (await js(`(() => { const d = ${doc}; try { return !!(${test}) } catch { return false } })()`)) return; await sleep(100) } throw new Error("never seen: " + what) }
  const find = (css, text) => `[...d.querySelectorAll(${JSON.stringify(css)})].filter(e => e.getClientRects().length).find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}))`
  const key = async (k, code, alt, keyCode, text) => { for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: k, code, modifiers: alt ? 1 : 0, windowsVirtualKeyCode: keyCode, ...(type === "keyDown" && text ? { text } : {}) }) }
  const digit = n => key(n, "Digit" + n, true, 48 + +n)
  const enter = () => key("Enter", "Enter", false, 13, "\r"), alt = k => key(k, "Key" + k.toUpperCase(), true, k.toUpperCase().charCodeAt(0))
  const type = async (text, ms = 24) => { for (const c of text) { await cdp("Input.insertText", { text: c }); await sleep(ms) } }
  const click = async (css, text, times = 1) => {
    await until(find(css, text), text)
    const [x, y] = await js(`(() => { const d = ${doc}, e = ${find(css, text)}; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(), i = d.defaultView.frameElement, f = i?.getBoundingClientRect(), k = i ? f.width / i.offsetWidth : 1; return [(r.x + Math.min(r.width / 2, 90)) * k + (f?.x ?? 0), (r.y + r.height / 2) * k + (f?.y ?? 0)] })()`)
    await js(`{ const h = document.querySelector("#hand"); if (h) h.style.transform = "translate(${x}px, ${y}px)" }`); await sleep(filming ? 550 : 50)
    for (let c = 1; c <= times; c++) for (const t of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type: t, x, y, button: "left", clickCount: c })
  }
  const screen = `[...d.querySelectorAll(".xterm-rows")].map(e => e.textContent).join("")`
  const open = async name => { await alt("k"); await until(`!d.querySelector("#menu").hidden`, "menu"); await sleep(filming ? 350 : 50); await type(name); await until(find("#found button", name), name); await sleep(filming ? 450 : 100); await enter() }
  const ready = async () => { await until(`${screen}.includes("project $")`, "prompt"); await sleep(600); await click(".term", ""); await sleep(200) }
  const run = async (line, sees) => { await type(line, filming ? 20 : 0); await sleep(filming ? 250 : 50); await enter(); await until(`${screen}.includes(${JSON.stringify(sees)})`, sees); await sleep(300) }
  const size = (width, height, deviceScaleFactor = 1) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false })
  const install = async (name) => { await open("Store"); await until(`d.querySelector(".shop-rows li b")`, "packages"); await sleep(filming ? 900 : 200); await js(`${doc}.querySelector(".shop-tools input").select()`); await type(name); await sleep(filming ? 900 : 300); await click(".shop-rows li b", name); await click(".shop-page button", "Install"); await until(find("h2", "Install"), "confirmation") }

  if (only !== "film") {
    fs.mkdirSync(path.join(root, "site/shots"), { recursive: true })
    const shot = async name => { await sleep(700); fs.writeFileSync(path.join(root, `site/shots/${name}.png`), Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64")) }
    await size(1280, 800, 1.5); await cdp("Page.navigate", { url: home + "/demo/" }); await sleep(800); await ready()
    await run("install bsqlite && install bjq", "bjq is installed"); await run("clear", "project $")
    await run("bjq -c 'group_by(.city) | map({city: .[0].city, orders: length}) | .[:4][]' data/orders.json", "orders")
    await click(".rows .n", "data", 2); await click(".rows .n", "workshop.db", 2); await until(`d.querySelector(".sql td")`, "table"); await shot("desk")
    await digit("2"); await size(1000, 750, 1.5); await install("bmd"); await shot("store")
    await click(".shop-page button", "Cancel"); await click(".shop-page button", "← All packages"); await size(1280, 800, 1.5); await digit("3")
    await install("Work OS"); await click(".shop-page button", "Install"); await sleep(1200); await open("Work OS"); await sleep(2500); await alt("z"); await sleep(1500); await shot("work-os")
  }
  if (only !== "shots") {
    await size(1920, 1080); await cdp("Page.navigate", { url: home + "/stage" }); await sleep(1500)
    // A separate tab identity starts from the first files, whatever the shots did.
    await js(`sessionStorage.clear()`); await cdp("Page.navigate", { url: home + "/stage?new" }); await sleep(1500)
    const say = t => js(`{ const s = document.querySelector("#say"); s.style.opacity = 0; setTimeout(() => { s.textContent = ${JSON.stringify(t)}; s.style.opacity = 1 }, 250) }`)
    const card = (h, p) => js(`{ const c = document.querySelector("#card"); c.querySelector("h1").textContent = ${JSON.stringify(h)}; c.querySelector("p").textContent = ${JSON.stringify(p)}; c.style.opacity = 1; c.style.pointerEvents = "auto" }`)
    const uncard = () => js(`{ const c = document.querySelector("#card"); c.style.opacity = 0; c.style.pointerEvents = "none" }`)
    await card("A desktop you share with your agents", "Sanguine, filmed in its real browser demo"); await until(`${screen}.includes("project $")`, "prompt")
    await cdp("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 }); filming = true
    await sleep(2800); await say("Programs are really installed, then really run"); await uncard(); await sleep(700)
    await click(".term", ""); await run("install bjq", "bjq is installed"); await sleep(500)
    await run("bjq -c 'group_by(.city) | map({city: .[0].city, orders: length}) | .[:6][]' data/orders.json", "orders\":"); await sleep(1700)
    await say("What a program writes shows up in your files"); await run("bjq '[.[] | select(.status == \"pending\")]' data/orders.json > pending.json", "pending.json"); await until(find(".rows .n", "pending.json"), "pending.json"); await sleep(400); await click(".rows .n", "pending.json", 2); await sleep(2200)
    await say("Open a database with a double-click"); await click(".term", ""); await run("install bsqlite", "bsqlite is installed"); await click(".rows .n", "data", 2); await sleep(500); await click(".rows .n", "workshop.db", 2); await until(`d.querySelector(".sql td")`, "table"); await click(".sql nav button", "orders"); await sleep(2200)
    await digit("2"); await say("Nothing installs before you say so")
    await install("Work OS"); await sleep(3000); await click(".shop-page button", "Install"); await sleep(1500)
    await say("Work OS, a tiny office for coding agents"); await open("Work OS"); await sleep(1800); await alt("z"); await sleep(4000); await digit("1"); await sleep(600)
    await say("Four themes, all from the keyboard")
    for (const t of ["Ember", "Slate", "Lichen", "Sanguine"]) { await alt("t"); await sleep(250); await type(t, 25); await sleep(300); await enter(); await sleep(300); if (await js(`!${doc}.querySelector("#menu").hidden`)) await alt("k"); await sleep(900) }
    await card("Try it in your browser", "vasilvestre.dev/sanguine"); await sleep(3200)
    filming = false; const end = Date.now() / 1000; await cdp("Page.stopScreencast")
    if (frames.length < 100) throw new Error(`only ${frames.length} frames`)
    const list = frames.map(([f, t], i) => `file '${f}'\nduration ${Math.max(.001, (frames[i + 1]?.[1] ?? end) - t).toFixed(4)}`).join("\n") + `\nfile '${frames.at(-1)[0]}'\n`
    fs.writeFileSync(path.join(tmp, "list.txt"), list)
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(tmp, "list.txt"), "-vf", "fps=30,scale=1920:1080,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-movflags", "+faststart", path.join(root, "site/sanguine.mp4")], { stdio: "inherit" })
    console.log(`site/sanguine.mp4: ${frames.length} frames, ${(end - frames[0][1]).toFixed(0)} s, ${(fs.statSync(path.join(root, "site/sanguine.mp4")).size / 1048576).toFixed(1)} MB`)
  }
  if (problems.length) console.warn("Page errors:\n" + problems.join("\n"))
  clearTimeout(limit); quit(0)
} catch (e) { console.error(e); quit(1) }
