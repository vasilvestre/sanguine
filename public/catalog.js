// Reads the two Blood directories and GitHub repositories. Shared by the server and the browser-only demo:
// only fetch and string parsing here. Everything fetched is untrusted and only ever leaves as plain, capped values.
const WATCH = "https://blood-watch.kit-langton.workers.dev/data/repos.csv", BANK = "https://bloodbank.console.so/"
export const CAPS = ["Fs", "Net", "Process", "Env", "Db", "Stdio", "Tty", "Clock", "Random", "Scheduler"]
// Also used in `access`: Native (native code), Build (compiles C), Unknown (part of the access can't be read).
const LIBRARY = "This is a library: other programs use it, and it has nothing to launch. It can't be installed as an app."
const SHA = /^[0-9a-f]{40}$/, REF = /^[\w][\w.\/@+-]{0,120}$/
const bad = (message, status = 400) => Object.assign(new Error(message), { status })
// Control and bidirectional characters could disguise a name or a command.
const clip = (v, n) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, n) : ""
const count = v => Math.max(0, Math.min(1e9, Math.floor(Number(v)) || 0))
const date = v => { const t = Date.parse(v); return t ? new Date(t).toISOString() : "" }
const okRepo = v => typeof v === "string" && /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(v) && !/\/\.{1,2}$/.test(v)
const okPath = v => typeof v === "string" && v.length < 300 && (!v || v.split("/").every(s => /^[\w.@][\w.@-]*$/.test(s) && !/^(\.+|\.git)$/i.test(s)))
const idOf = (repo, path) => (path ? `${repo}/${path}` : repo).toLowerCase()
const link = (repo, ref, path) => `https://github.com/${repo}` + (ref ? `/tree/${encodeURIComponent(ref)}${path ? "/" + path : ""}` : "")
const licence = v => { const s = clip(v, 60); return /^(not stated|noassertion|null)$/i.test(s) ? "" : s }

async function get(fetch, url, max, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw Object.assign(bad(`status ${r.status}`, 502), { http: r.status, limited: r.headers.get("x-ratelimit-remaining") === "0" || r.status === 429 })
  const reader = r.body.getReader(), text = new TextDecoder()
  let out = "", size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out + text.decode()
    if ((size += value.length) > max) { reader.cancel().catch(() => {}); throw bad("response too large", 502) }
    out += text.decode(value, { stream: true })
  }
}

// ---- the two directories ---------------------------------------------------
export function parseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += c; i++ } else quoted = false }
    else if (c === '"' && !cell) quoted = true
    else if (c === "," || c === "\n") { row.push(cell.replace(/\r$/, "")); cell = ""; if (c === "\n") { rows.push(row); row = [] } }
    else cell += c
  }
  if (cell || row.length) rows.push([...row, cell])
  return rows
}
export function readWatch(text) {
  const [head = [], ...rows] = parseCsv(text), at = Object.fromEntries(head.map((h, i) => [h.trim(), i]))
  if (at.repository === undefined) throw bad("unexpected format", 502)
  return rows.slice(0, 20000).filter(r => okRepo(r[at.repository])).map(r => {
    const repo = r[at.repository], ref = SHA.test(r[at.commit]) ? r[at.commit] : ""
    return { id: idOf(repo, ""), name: repo.split("/")[1], repo, path: "", ref, commit: ref, url: link(repo, ref), about: "", source: "watch", stars: count(r[at.stars]), license: licence(r[at.license]), updated: date(r[at.pushed_at]), status: "", access: null, runnable: false }
  })
}
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const unescape = s => s.replace(/<[^>]*>/g, "").replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, d, x, n) => { const c = d ? +d : x ? parseInt(x, 16) : 0; return n ? entities[n] ?? all : c > 0 && c < 0x110000 ? String.fromCodePoint(c) : "" })
const states = new Set(["works", "fails", "no-install", "unchecked"])
const banked = (repo, path, ref, more) => ({ id: idOf(repo, path), repo, path, ref, commit: SHA.test(ref) ? ref : "", url: link(repo, ref, path), source: "bank", runnable: false, library: true, why: LIBRARY, ...more })
// Blood Bank only lists packages whose package.blood names no program to run (its about page says so): all are libraries.
// The site's own search data: exact access and the exact version that was tested.
export function readBank(text) {
  const { packages } = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1))
  if (!Array.isArray(packages)) throw bad("unexpected format", 502)
  return packages.slice(0, 20000).flatMap(p => {
    if (!p || !okRepo(p.repo)) return []
    const command = String(p.command ?? ""), [, treeRef = "", treePath = ""] = /^https:\/\/github\.com\/[^/]+\/[^/]+\/tree\/([^/]+)\/?(.*)$/.exec(p.source) || []
    const path = / --path (\S+)/.exec(command)?.[1] ?? treePath, tested = / github:[^@\s]+@(\S+)/.exec(command)?.[1] || treeRef
    if (!okPath(path)) return []
    const status = states.has(p.status) ? p.status : "", known = (status === "works" || status === "fails") && Array.isArray(p.needs)
    const access = known ? [...new Set(p.needs.map(n => CAPS.includes(n) || n === "Native" ? n : "Unknown"))] : null
    return banked(p.repo, path, REF.test(tested) ? tested : "", { name: clip(p.name, 80) || p.repo, about: clip(p.description, 300), stars: count(p.stars), license: licence(p.license), updated: date(p.pushed), status, access, error: clip(p.error, 400) || undefined })
  })
}
// Fallback on the page itself, which only says roughly what a package can touch.
export function readBankPage(html) {
  const out = []
  for (const [, page, row] of html.matchAll(/<a class="go" href="p\/([^"]{3,400})\/index\.html">([\s\S]{0,6000}?)<\/a>/g)) {
    const [owner, name, ...rest] = page.split("/"), repo = `${owner}/${name}`, path = rest.join("/"), part = re => clip(unescape(re.exec(row)?.[1] ?? ""), 300)
    if (!okRepo(repo) || !okPath(path)) continue
    const status = /class="st ([\w-]+)"/.exec(row)?.[1]
    out.push(banked(repo, path, "", { name: part(/<b>([\s\S]*?)<\/b>/).slice(0, 80) || name, about: part(/class="d">([\s\S]*?)<\/span>/), stars: 0, license: "", updated: "", status: states.has(status) ? status : "", access: /data-tip="Type O\|/.test(row) ? [] : null }))
  }
  if (!out.length) throw bad("unexpected format", 502)
  return out
}
export async function catalog(fetch) {
  const errors = [], from = (name, job) => job.catch(e => { errors.push(`${name} is not answering (${clip(e.message, 120)}). Its packages are missing from the list.`); return [] })
  const [watch, bank] = await Promise.all([
    from("Blood Watch", get(fetch, WATCH, 8e6).then(readWatch)),
    from("Blood Bank", get(fetch, BANK + "packages.js", 8e6).then(readBank).catch(() => get(fetch, BANK, 8e6).then(readBankPage))),
  ])
  const repos = new Map(watch.map(w => [w.id, w])), ids = new Map()
  for (const p of bank) {
    const w = repos.get(p.repo.toLowerCase())
    if (w) { p.stars = Math.max(p.stars, w.stars); p.license ||= w.license; p.updated = p.updated > w.updated ? p.updated : w.updated; p.sources = ["bank", "watch"] }
    if (!ids.has(p.id)) ids.set(p.id, p)
  }
  const covered = new Set(bank.map(p => p.repo.toLowerCase()))
  for (const w of watch) if (!covered.has(w.id) && !ids.has(w.id)) ids.set(w.id, w)
  return { packages: [...ids.values()], at: Date.now(), errors, counts: { bank: bank.length, watch: watch.length } }
}

// ---- package.blood -----------------------------------------------------------
// Reads the literal subset of Blood that manifests use. Anything else throws, and the access is then unknown.
export function parseManifest(text) {
  if (text.length > 65536) throw bad("package.blood is too large")
  const tokens = []; let end = 0
  for (const m of text.matchAll(/\s+|\/\/[^\n]*|"((?:[^"\\\n]|\\.)*)"|([A-Za-z_]\w*)|(-?\d[\w.]*)|([{}[\]():,.])/g)) {
    if (m.index !== end) break
    end += m[0].length
    if (m[1] !== undefined) tokens.push({ s: m[1].replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t" })[c] ?? c) })
    else if (m[2] || m[3] || m[4]) tokens.push({ w: m[2], n: m[3], p: m[4] })
  }
  if (end !== text.length) throw bad("package.blood can't be read")
  let i = 0
  const is = p => tokens[i]?.p === p, eat = p => is(p) && !!++i, need = p => { if (!eat(p)) throw bad("package.blood can't be read") }
  const word = () => { const w = tokens[i++]?.w; if (!w) throw bad("package.blood can't be read"); return w }
  function value(depth) {
    if (depth > 20 || !tokens[i]) throw bad("package.blood can't be read")
    const t = tokens[i]
    if (t.s !== undefined) { i++; return t.s }
    if (t.n) { i++; return Number(t.n) }
    if (eat("[")) { const out = []; while (!eat("]")) { out.push(value(depth + 1)); eat(",") } return out }
    const node = { type: "", fields: Object.create(null) }
    if (eat(".")) node.type = "."
    node.type += word(); while (eat(".")) node.type += "." + word()
    if (eat("(")) { node.fields.value = value(depth + 1); eat(","); need(")") }
    else if (eat("{")) while (!eat("}")) { const k = word(); need(":"); if (k in node.fields) throw bad("package.blood can't be read"); node.fields[k] = value(depth + 1); eat(",") }
    return node
  }
  const out = []; while (i < tokens.length) out.push(value(0))
  return out
}
const top = (text, type) => { const n = parseManifest(text).find(n => n.type === type); if (!n) throw bad("package.blood can't be read"); return n.fields }
const list = v => Array.isArray(v) ? v : []
const isTrue = v => v?.type === "true"
export function readManifest(text, workspace, main = "") {
  const p = top(text, "Package"), w = workspace ? top(workspace, "Workspace") : {}
  const access = new Set(), allow = v => { for (const c of list(v)) { const n = String(c?.type).slice(1); access.add(CAPS.includes(n) ? n : "Unknown") } }
  const deps = list(p.deps).map(d => d?.fields ?? {}), names = new Set(deps.map(d => d.name))
  const grants = [...list(p.grants), ...list(w.grants).filter(g => names.has(list(g?.fields?.via)[0]))].map(g => g?.fields ?? {})
  allow(p.caps)
  for (const d of [...deps, ...grants]) { allow(d.caps); if (isTrue(d.allow_ffi) || list(d.allow_callbacks).length) access.add("Native") }
  // What `main` asks for is a hint: without `caps`, the manifest sets no limit, so the rest stays unknown.
  const needs = /\bpub\s+fn\s+main\s*\([^)]*\)[^{]*?\bneeds\s*\{([^}]*)\}/.exec(main)?.[1] ?? ""
  for (const [, n] of needs.matchAll(/std\.sys\.(\w+)/g)) if (CAPS.includes(n)) access.add(n)
  if (!Array.isArray(p.caps)) access.add("Unknown")
  // A dependency from the same repository keeps its own rights, which are not written here.
  if (deps.some(d => !d.source || d.source.type === ".Path")) access.add("Unknown")
  const sources = [], flags = []
  if (p.ffi) {
    access.add("Native")
    const walk = (v, d = 0) => { if (d > 6 || !v?.fields) return; for (const [k, x] of Object.entries(v.fields)) if (k === "c_sources") sources.push(...list(x)); else if (k === "c_flags" || k === "ld_flags") flags.push(...list(x)); else walk(x, d + 1) }
    walk(p.ffi)
  }
  if (sources.length) access.add("Build")
  const entry = typeof p.entry === "string" && /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)+$/.test(p.entry) && p.entry.length < 200 ? p.entry : ""
  const pin = w.toolchain ?? p.toolchain, order = [...CAPS, "Native", "Build", "Unknown"]
  return {
    name: clip(p.name, 80), version: clip(p.version, 40), entry, toolchain: typeof pin === "string" && /^\d+\.\d+\.\d+$/.test(pin) ? pin : undefined,
    access: access.size === 1 && access.has("Unknown") ? null : order.filter(a => access.has(a)),
    csources: sources.length || undefined, flags: flags.length ? flags.slice(0, 40).map(f => clip(f, 80)) : undefined,
    deps: deps.slice(0, 60).map(d => clip(d.name, 80) + (d.source?.type === ".Git" ? ` (${clip(d.source.fields.url, 120)})` : "")).filter(Boolean),
    src: okPath(p.src) && p.src !== "." ? p.src : "",
  }
}

// ---- one repository ------------------------------------------------------------
export function parseUrl(url) {
  const m = typeof url === "string" && url.length < 600 && /^https:\/\/github\.com\/([^/?#\s]+)\/([^/?#\s]+?)(?:\.git)?(?:\/tree\/([^/?#\s]+)((?:\/[^/?#\s]+)*))?\/?$/i.exec(url.trim())
  let ref = "", path = ""
  try { if (m?.[3]) { ref = decodeURIComponent(m[3]); path = decodeURIComponent(m[4].slice(1)) } } catch { ref = "\0" }
  if (!m || !okRepo(`${m[1]}/${m[2]}`) || (m[3] && !REF.test(ref)) || ref.includes("..") || !okPath(path)) throw bad("Give the address of a GitHub repository, like https://github.com/owner/repo")
  return { repo: `${m[1]}/${m[2]}`, ref, path, id: idOf(`${m[1]}/${m[2]}`, path) }
}
// `known` is what a directory says about the package. Its test result only holds for the version it tested.
export async function inspect(fetch, url, known) {
  const want = parseUrl(url), { ref, path } = want
  if (known?.id !== want.id) known = undefined
  let repo = known?.repo ?? want.repo, meta
  const github = (route, max, accept = "application/vnd.github+json") => get(fetch, `https://api.github.com/repos/${repo}${route}`, max, { Accept: accept }).catch(e => { throw e.limited ? bad("GitHub limits anonymous reads. Try again in an hour.", 429) : e.http === 404 || e.http === 422 ? bad("Repository or version not found on GitHub. It may be private.", 404) : bad(`GitHub is not answering (${clip(e.message, 120)})`, 502) })
  if (!known) { try { meta = JSON.parse(await github("", 2e6)) } catch (e) { throw e.status ? e : bad("GitHub's answer can't be read", 502) } if (okRepo(meta?.full_name)) repo = meta.full_name }
  const commit = SHA.test(ref) ? ref : (await github(`/commits/${encodeURIComponent(ref || "HEAD")}`, 1000, "application/vnd.github.sha")).trim()
  if (!SHA.test(commit)) throw bad("GitHub gave no commit", 502)
  const raw = (file, max = 65536) => get(fetch, `https://raw.githubusercontent.com/${repo}/${commit}/${file}`, max).catch(e => { if (e.http === 404) return null; throw bad(`Can't read ${file} (${clip(e.message, 120)})`, 502) })
  const here = path ? path + "/" : "", same = known && known.ref && (known.ref === ref || known.ref === commit)
  const pkg = {
    id: idOf(repo, path), name: known?.name ?? (path || repo).split("/").pop(), repo, path, ref: commit, commit, url: link(repo, commit, path), about: known?.about || clip(meta?.description, 300),
    source: known?.source ?? "url", sources: known?.sources, stars: known?.stars ?? count(meta?.stargazers_count), license: known?.license ?? licence(meta?.license?.spdx_id), updated: known?.updated ?? date(meta?.pushed_at),
    status: !known ? "" : same ? known.status : known.status && "unchecked", access: same ? known.access : null, error: same ? known.error : undefined, runnable: false, read: true,
  }
  const [text, workspace] = await Promise.all([raw(here + "package.blood"), raw("workspace.blood")])
  if (text === null) {
    // A repository of several packages: list them, the user picks one.
    let files = []; try { files = list(JSON.parse(await github(`/git/trees/${commit}?recursive=1`, 2e7)).tree) } catch (e) { if (e.status) throw e }
    pkg.members = files.map(f => f?.path).filter(f => typeof f === "string" && f.startsWith(here) && f.endsWith("/package.blood")).map(f => f.slice(0, -14)).filter(okPath).slice(0, 200).map(p => ({ path: p, url: link(repo, commit, p) }))
    pkg.why = pkg.members.length ? "This repository holds several packages. Pick the one you want." : "There is no package.blood file here, so this is not a Blood package that can be installed."
    return pkg
  }
  let m
  try { m = readManifest(text, workspace) } catch { pkg.why = "Its package.blood file couldn't be read, so its access is unknown."; pkg.access = null; return pkg }
  if (m.entry) {
    const [main, lock, rootLock] = await Promise.all([raw(`${here}${m.src ? m.src + "/" : ""}main.blood`, 3e5).catch(() => null), raw(here + "package.lock", 4e6).catch(() => null), path ? raw("package.lock", 4e6).catch(() => null) : null])
    if (main) m = readManifest(text, workspace, main)
    if (m.deps.length && !lock && !rootLock) pkg.unlocked = true
  }
  const { name, src, access, ...more } = m
  // Blood Bank measured the access of the version it tested: keep whatever either side knows.
  const all = new Set([...(access ?? ["Unknown"]), ...(pkg.access ?? [])])
  if (same && Array.isArray(known.access) && !known.access.includes("Unknown")) all.delete("Unknown")
  Object.assign(pkg, more, { name: name || pkg.name, access: all.size === 1 && all.has("Unknown") ? null : [...all], runnable: !!m.entry })
  if (!m.entry) Object.assign(pkg, { library: true, why: LIBRARY })
  return pkg
}
export const detail = (fetch, pkg) => inspect(fetch, pkg.url, pkg)
