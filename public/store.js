// The Store window. All text from packages goes through el(), which only ever creates text nodes.
const ACCESS = {
  Fs: ["Files", "Read and change files"], Net: ["Network", "Connect to the internet and your local network"], Process: ["Run programs", "Start other programs on the machine"],
  Native: ["Native code", "Call code outside Blood, which Blood cannot limit"], Build: ["Compiles C", "Compile C code during the install"], Env: ["Environment variables", "Read your session's settings, which sometimes include keys"],
  Db: ["Databases", "Use databases"], Stdio: ["Terminal", "Read and write in its terminal"], Tty: ["Interactive terminal", "Take over the whole terminal screen"],
  Clock: ["Clock", "Read the time"], Random: ["Random numbers", "Draw random numbers"], Scheduler: ["Tasks", "Do several things at once"], Unknown: ["Rest unknown", "It may use more than this: the package sets no limit"],
}
const STRONG = new Set(["Fs", "Net", "Process", "Native", "Build", "Env", "Unknown"])
const STATUS = { works: "Works", fails: "Fails the check", "no-install": "Won't install", unchecked: "Not tested", "": "Unchecked" }
const FROM = { bank: "Blood Bank", watch: "Blood Watch", url: "Added by you" }
const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
const day = v => v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : ""
const number = new Intl.NumberFormat("en-GB"), PAGE = 40

export function storeApp(body, v, { el, api, guard, toast, act }) {
  let all = [], hits = [], shown = 0, turn = 0, back, main, mode = "list"
  const pick = (label, options, change = () => fill()) => el("select", { ariaLabel: label, title: label, onchange: change }, ...options.map(([value, text]) => el("option", { value }, text)))
  const search = el("input", { type: "search", placeholder: "Search packages", ariaLabel: "Search packages" })
  const access = pick("Requested access", [["", "Any access"], ["none", "No access"], ...Object.entries(ACCESS).filter(([k]) => k !== "Unknown").map(([k, [t]]) => [k, t]), ["unknown", "Access unknown"]])
  const status = pick("Status", [["", "Any status"], ["works", "Works"], ["check", "Unchecked"], ["installed", "Installed"]])
  const order = pick("Sort", [["stars", "Most stars"], ["updated", "Most recent"]])
  const info = el("div", { className: "foot", role: "status" }, "Loading packages…"), trouble = el("div", { className: "shop-err", role: "alert", hidden: true })
  const list = el("ul", { className: "rows shop-rows", ariaLabel: "Packages" }), scroll = el("div", { className: "scroll" }, list)
  const url = el("input", { type: "url", placeholder: "https://github.com/owner/repo", ariaLabel: "Add a GitHub repository" }), read = el("button", { className: "plain main" }, "Read repository")
  const add = el("form", { className: "say shop-add", onsubmit: e => { e.preventDefault(); if (url.value.trim()) byUrl(url.value.trim()) } }, el("label", {}, "Add a GitHub repository", url), read)
  const browse = el("div", { className: "shop" }, el("div", { className: "tools shop-tools" }, search, access, status, order), trouble, scroll, info, add)
  const page = el("div", { className: "scroll shop-page", hidden: true, tabIndex: -1 })
  body.append(browse, page)

  const tags = p => p.access === null ? [el("span", { className: "tag strong" }, "Access unknown")]
    : p.access.length ? p.access.map(a => el("span", { className: STRONG.has(a) ? "tag strong" : "tag", title: ACCESS[a]?.[1] ?? "" }, ACCESS[a]?.[0] ?? a)) : [el("span", { className: "tag" }, "No access requested")]
  // Told by the directory or by package.blood. The demo can still offer one it has compiled itself.
  const library = p => p.library && !p.runnable && !p.installed
  const badge = p => el("small", { className: "state" }, p.installed ? "Installed" : STATUS[p.status] ?? "Unchecked")
  const stars = p => p.stars ? `★ ${number.format(p.stars)}` : ""
  const row = p => el("li", { tabIndex: 0, onclick: () => open(p), onkeydown: e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(p) }
    const to = e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.key === "ArrowUp" ? e.currentTarget.previousElementSibling ?? search : null
    if (to) { e.preventDefault(); to.focus() }
  } }, el("span", { className: "n" }, el("b", {}, p.name), " ", el("small", {}, p.path ? `${p.repo}/${p.path}` : p.repo)), el("small", {}, stars(p)), badge(p), p.about ? el("span", { className: "about" }, p.about) : null, el("span", { className: "tags" }, library(p) ? el("span", { className: "tag strong", title: "Nothing to launch: other programs use it" }, "Library") : null, ...tags(p)))
  // Rows are created by pages as you scroll: about 2,300 packages stay instant.
  function more() { list.append(...hits.slice(shown, shown + PAGE).map(row)); shown = Math.min(hits.length, shown + PAGE) }
  scroll.addEventListener("scroll", () => { if (shown < hits.length && scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - 600) more() })
  function fill(keep) {
    const words = plain(search.value).split(/\s+/).filter(Boolean), a = access.value, s = status.value, top = scroll.scrollTop, count = keep ? shown : 0
    hits = all.filter(p => words.every(w => p.text.includes(w)) && (!s || (s === "installed" ? p.installed : s === "works" ? p.status === "works" : p.status !== "works"))
      && (!a || (a === "unknown" ? p.access === null || p.access.includes("Unknown") : a === "none" ? p.access?.length === 0 : p.access?.includes(a))))
      .sort((x, y) => !!y.installed - !!x.installed || (order.value === "stars" ? y.stars - x.stars : (y.updated > x.updated) - (y.updated < x.updated)) || (y.status === "works") - (x.status === "works"))
    shown = 0; list.replaceChildren()
    do more(); while (shown < count && shown < hits.length)
    scroll.scrollTop = keep ? top : 0
    if (!hits.length) list.append(el("li", { className: "empty" }, all.length ? "No package matches." : "No packages to show."))
    info.textContent = `${number.format(hits.length)} of ${number.format(all.length)} packages. Sources: Blood Bank and Blood Watch.`
  }
  async function load(keep) {
    try {
      const r = await api("GET", "store")
      all = r.packages.map(p => ({ ...p, text: plain(`${p.name} ${p.repo} ${p.path} ${p.about}`) }))
      trouble.hidden = !r.errors.length
      trouble.replaceChildren(...r.errors.map(e => el("div", {}, e)))
    } catch (e) { trouble.hidden = false; trouble.replaceChildren(el("div", {}, e.message), el("button", { className: "plain", onclick: () => load() }, "Try again")) }
    fill(keep)
  }
  search.oninput = () => fill()
  search.onkeydown = e => { if (e.key === "ArrowDown") { e.preventDefault(); list.querySelector("li[tabindex]")?.focus() } }

  // ---- one package -----------------------------------------------------------
  const show = (m, ...kids) => { mode = m; browse.hidden = true; page.hidden = false; page.replaceChildren(...kids.filter(Boolean)); page.scrollTop = 0; page.onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); back() } } }
  const home = () => { turn++; mode = "list"; page.hidden = true; browse.hidden = false; const y = list.dataset.at; scroll.scrollTop = y || 0; (last?.isConnected ? last : search).focus({ preventScroll: true }) }
  let last
  function open(p) { last = document.activeElement?.closest?.("li"); list.dataset.at = scroll.scrollTop; sheet(p); if (!p.read && !p.runnable) readMore(p) }
  async function readMore(p) {
    const mine = ++turn
    try { const got = await api("POST", "store/inspect", { url: p.url }); if (mine === turn) sheet(got) }
    catch (e) { if (mine === turn) sheet(p, e.message) }
  }
  async function byUrl(link) {
    const mine = ++turn; read.disabled = true; read.textContent = "Reading…"
    try { const p = await api("POST", "store/inspect", { url: link }); if (mine === turn) { last = null; sheet(p); url.value = ""; load() } }
    catch (e) { toast(e.message) }
    finally { read.disabled = false; read.textContent = "Read repository" }
  }
  const section = (title, ...kids) => el("section", {}, el("h3", {}, title), ...kids)
  const accessList = p => el("ul", { className: "asks" }, ...(p.access === null ? [el("li", {}, el("b", {}, "Access unknown"), "There is no way to tell what this package can do. Read its code before you install it.")]
    : p.access.length ? p.access.map(a => el("li", {}, el("b", {}, ACCESS[a]?.[0] ?? a), ACCESS[a]?.[1] ?? "")) : [el("li", {}, el("b", {}, "No access requested"), "The package says it needs nothing.")]))
  const warning = () => el("p", { className: "soft" }, "This is what the package declares, not a guarantee. Once installed, the app runs with your account's rights.")
  const facts = p => el("dl", {}, ...[["Version", p.version], ["Commit", p.commit || "Not read yet"], ["Source", FROM[p.source] + (p.sources?.length > 1 ? " and Blood Watch" : "")], ["Licence", p.license || "Not stated"], ["Stars", p.stars ? number.format(p.stars) : ""], ["Updated", day(p.updated)], ["Blood version needed", p.toolchain], ["Dependencies", p.deps?.join(", ")]]
    .filter(([, t]) => t).flatMap(([k, t]) => [el("dt", {}, k), el("dd", {}, t)]))
  function sheet(p, error) {
    back = home
    const waiting = !p.read && !p.runnable && !error
    const button = p.runnable && el("button", { className: "plain main", onclick: () => ask(p, button) }, p.installed ? "Reinstall…" : "Install…")
    const close = el("button", { className: "plain", onclick: () => back() }, "← All packages")
    show("sheet", el("div", { className: "shop-top" }, close), el("h2", {}, p.name), el("p", { className: "where" }, el("a", { href: p.url, target: "_blank", rel: "noopener noreferrer" }, p.path ? `${p.repo}/${p.path}` : p.repo), " · ", STATUS[p.status] ?? "Unchecked", library(p) ? " · Library, nothing to launch" : ""),
      p.about ? el("p", {}, p.about) : null, p.error ? el("pre", {}, p.error) : null,
      error ? el("p", { className: "shop-err", role: "alert" }, error, " ", el("button", { className: "plain", onclick: () => { sheet(p); readMore(p) } }, "Try again")) : null,
      p.members?.length ? section("Packages in this repository", el("p", {}, p.why), el("div", { className: "members" }, ...p.members.map(m => el("button", { className: "plain", onclick: () => { const q = { ...p, name: m.path.split("/").pop(), path: m.path, url: m.url, members: null, why: "", read: false, access: null }; sheet(q); readMore(q) } }, m.path)))) : null,
      waiting ? el("p", { className: "soft", role: "status" }, "Reading package.blood…") : null,
      !p.members?.length && !p.runnable && p.why ? el("p", { className: "why" }, p.why) : null,
      el("div", { className: "acts" }, p.installed ? el("button", { className: "plain main", onclick: () => act({ type: "open", app: p.installed }) }, "Open") : null, button || null, p.installed ? el("button", { className: "plain", onclick: () => drop(p) }, "Remove…") : null),
      p.members?.length ? null : section("Requested access", accessList(p), warning()), section("Details", facts(p)))
    ;(main = close).focus({ preventScroll: true })
  }
  // Nothing has run so far. The focused button is the one that keeps it that way.
  function confirmation(p, title, kids, go, does) {
    back = () => sheet(p)
    const no = el("button", { className: "plain cancel", onclick: () => back() }, "Cancel"), yes = go && el("button", { className: "plain main", onclick: async () => { yes.disabled = true; try { await does() } catch (e) { toast(e.message); sheet(p) } } }, go)
    show("ask", el("h2", {}, title), ...kids, el("div", { className: "acts last" }, no, yes || null))
    ;(main = no).focus({ preventScroll: true })
  }
  async function ask(p, button) {
    const mine = ++turn; button.disabled = true; button.textContent = "Preparing…"
    let r; try { r = await api("POST", "store/plan", { id: p.id }) } catch (e) { if (mine === turn) sheet(p, e.message); return }
    if (mine !== turn) return
    const ready = r.ready !== false
    confirmation(r.pkg, `Install ${r.pkg.name}?`, [
      el("p", {}, "Nothing has run yet."),
      r.note ? el("p", { className: ready ? "why" : "shop-err" }, r.note) : null,
      section("Requested access", accessList(r.pkg), warning()),
      section("Version", el("p", {}, r.pkg.path ? `${r.pkg.repo}/${r.pkg.path}` : r.pkg.repo, el("br"), el("code", {}, r.commit))),
      section("Commands that will run", el("pre", { tabIndex: 0, className: "steps" }, ...r.steps.map(x => el("div", {}, x)))),
    ], ready && "Install", async () => { await api("POST", "store/install", { plan: r.plan }); toast("The install is running in its own window. When it is done, the app will be in the menu."); home(); load(true) })
  }
  const drop = p => confirmation(p, `Remove ${p.name}?`, [el("p", {}, "The app and its downloaded code will be deleted. Your own files are not touched.")], "Remove", async () => { await api("POST", "store/remove", { app: p.installed }); toast(`${p.name} is removed.`); home(); load(true) })

  v.focus = () => (mode === "list" ? search : main?.isConnected ? main : page).focus({ preventScroll: true })
  // The desktop redraws when an installation ends: look again at what is installed, without losing the place.
  let timer; v.update = () => { if (all.length) { clearTimeout(timer); timer = setTimeout(guard(async () => { if (mode === "list" && !v.root.hidden) await refresh() }), 400) } }
  async function refresh() {
    const r = await api("GET", "store"), now = new Map(r.packages.map(p => [p.id, p.installed]))
    if (r.packages.length !== all.length || all.some(p => p.installed !== now.get(p.id))) await load(true)
  }
  v.stop.push(() => clearTimeout(timer))
  load()
}
