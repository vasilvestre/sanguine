// The Store window. All text from packages goes through el(), which only ever creates text nodes.
const ACCESS = {
  Fs: ["Fichiers", "Lire et modifier des fichiers"], Net: ["Réseau", "Se connecter à Internet et au réseau local"], Process: ["Lancer des programmes", "Démarrer d'autres programmes sur la machine"],
  Native: ["Code natif", "Appeler du code hors de Blood, que Blood ne peut pas limiter"], Build: ["Compile du C", "Compiler du code C pendant l'installation"], Env: ["Variables d'environnement", "Lire la configuration de ta session, parfois des clés"],
  Db: ["Bases de données", "Utiliser des bases de données"], Stdio: ["Terminal", "Lire et écrire dans son terminal"], Tty: ["Terminal interactif", "Prendre la main sur tout l'écran du terminal"],
  Clock: ["Horloge", "Lire l'heure"], Random: ["Hasard", "Tirer des nombres au hasard"], Scheduler: ["Tâches", "Faire plusieurs choses à la fois"], Unknown: ["Reste inconnu", "D'autres accès sont possibles : le paquet ne fixe pas de limite"],
}
const STRONG = new Set(["Fs", "Net", "Process", "Native", "Build", "Env", "Unknown"])
const STATUS = { works: "Marche", fails: "Échoue au contrôle", "no-install": "Ne s'installe pas", unchecked: "Pas testé", "": "À vérifier" }
const FROM = { bank: "Blood Bank", watch: "Blood Watch", url: "Ajouté par toi" }
const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
const day = v => v ? new Date(v).toLocaleDateString("fr", { day: "numeric", month: "long", year: "numeric" }) : ""
const number = new Intl.NumberFormat("fr"), PAGE = 40

export function storeApp(body, v, { el, api, guard, toast, act }) {
  let all = [], hits = [], shown = 0, turn = 0, back, main, mode = "list"
  const pick = (label, options, change = () => fill()) => el("select", { ariaLabel: label, title: label, onchange: change }, ...options.map(([value, text]) => el("option", { value }, text)))
  const search = el("input", { type: "search", placeholder: "Chercher un paquet", ariaLabel: "Chercher un paquet" })
  const access = pick("Accès demandés", [["", "Tous les accès"], ["none", "Aucun accès"], ...Object.entries(ACCESS).filter(([k]) => k !== "Unknown").map(([k, [t]]) => [k, t]), ["unknown", "Accès inconnu"]])
  const status = pick("État", [["", "Tous les états"], ["works", "Marche"], ["check", "À vérifier"], ["installed", "Installés"]])
  const order = pick("Tri", [["stars", "Plus d'étoiles"], ["updated", "Plus récents"]])
  const info = el("div", { className: "foot", role: "status" }, "Chargement des paquets…"), trouble = el("div", { className: "shop-err", role: "alert", hidden: true })
  const list = el("ul", { className: "rows shop-rows", ariaLabel: "Paquets" }), scroll = el("div", { className: "scroll" }, list)
  const url = el("input", { type: "url", placeholder: "https://github.com/proprietaire/depot", ariaLabel: "Ajouter un dépôt GitHub" }), read = el("button", { className: "plain main" }, "Lire le dépôt")
  const add = el("form", { className: "say shop-add", onsubmit: e => { e.preventDefault(); if (url.value.trim()) byUrl(url.value.trim()) } }, el("label", {}, "Ajouter un dépôt GitHub", url), read)
  const browse = el("div", { className: "shop" }, el("div", { className: "tools shop-tools" }, search, access, status, order), trouble, scroll, info, add)
  const page = el("div", { className: "scroll shop-page", hidden: true, tabIndex: -1 })
  body.append(browse, page)

  const tags = p => p.access === null ? [el("span", { className: "tag strong" }, "Accès inconnu")]
    : p.access.length ? p.access.map(a => el("span", { className: STRONG.has(a) ? "tag strong" : "tag", title: ACCESS[a]?.[1] ?? "" }, ACCESS[a]?.[0] ?? a)) : [el("span", { className: "tag" }, "Aucun accès demandé")]
  const badge = p => el("small", { className: "state" }, p.installed ? "Installé" : STATUS[p.status] ?? "À vérifier")
  const stars = p => p.stars ? `★ ${number.format(p.stars)}` : ""
  const row = p => el("li", { tabIndex: 0, onclick: () => open(p), onkeydown: e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(p) }
    const to = e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.key === "ArrowUp" ? e.currentTarget.previousElementSibling ?? search : null
    if (to) { e.preventDefault(); to.focus() }
  } }, el("span", { className: "n" }, el("b", {}, p.name), " ", el("small", {}, p.path ? `${p.repo}/${p.path}` : p.repo)), el("small", {}, stars(p)), badge(p), p.about ? el("span", { className: "about" }, p.about) : null, el("span", { className: "tags" }, ...tags(p)))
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
    if (!hits.length) list.append(el("li", { className: "empty" }, all.length ? "Aucun paquet ne correspond." : "Aucun paquet à montrer."))
    info.textContent = `${number.format(hits.length)} paquet${hits.length > 1 ? "s" : ""} sur ${number.format(all.length)}. Sources : Blood Bank et Blood Watch.`
  }
  async function load(keep) {
    try {
      const r = await api("GET", "store")
      all = r.packages.map(p => ({ ...p, text: plain(`${p.name} ${p.repo} ${p.path} ${p.about}`) }))
      trouble.hidden = !r.errors.length
      trouble.replaceChildren(...r.errors.map(e => el("div", {}, e)))
    } catch (e) { trouble.hidden = false; trouble.replaceChildren(el("div", {}, e.message), el("button", { className: "plain", onclick: () => load() }, "Réessayer")) }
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
    const mine = ++turn; read.disabled = true; read.textContent = "Lecture…"
    try { const p = await api("POST", "store/inspect", { url: link }); if (mine === turn) { last = null; sheet(p); url.value = ""; load() } }
    catch (e) { toast(e.message) }
    finally { read.disabled = false; read.textContent = "Lire le dépôt" }
  }
  const section = (title, ...kids) => el("section", {}, el("h3", {}, title), ...kids)
  const accessList = p => el("ul", { className: "asks" }, ...(p.access === null ? [el("li", {}, el("b", {}, "Accès inconnu"), "Impossible de dire ce que ce paquet peut faire. Lis son code avant de l'installer.")]
    : p.access.length ? p.access.map(a => el("li", {}, el("b", {}, ACCESS[a]?.[0] ?? a), ACCESS[a]?.[1] ?? "")) : [el("li", {}, el("b", {}, "Aucun accès demandé"), "Le paquet dit n'avoir besoin de rien.")]))
  const warning = () => el("p", { className: "soft" }, "C'est ce que le paquet déclare, pas une garantie. Une fois installée, l'app tourne avec les droits de ton compte.")
  const facts = p => el("dl", {}, ...[["Version", p.version], ["Commit", p.commit || "Pas encore lu"], ["Source", FROM[p.source] + (p.sources?.length > 1 ? " et Blood Watch" : "")], ["Licence", p.license || "Non précisée"], ["Étoiles", p.stars ? number.format(p.stars) : ""], ["Mis à jour", day(p.updated)], ["Blood demandé", p.toolchain], ["Dépendances", p.deps?.join(", ")]]
    .filter(([, t]) => t).flatMap(([k, t]) => [el("dt", {}, k), el("dd", {}, t)]))
  function sheet(p, error) {
    back = home
    const waiting = !p.read && !p.runnable && !error
    const button = p.runnable && el("button", { className: "plain main", onclick: () => ask(p, button) }, p.installed ? "Réinstaller…" : "Installer…")
    const close = el("button", { className: "plain", onclick: () => back() }, "← Tous les paquets")
    show("sheet", el("div", { className: "shop-top" }, close), el("h2", {}, p.name), el("p", { className: "where" }, el("a", { href: p.url, target: "_blank", rel: "noopener noreferrer" }, p.path ? `${p.repo}/${p.path}` : p.repo), " · ", STATUS[p.status] ?? "À vérifier"),
      p.about ? el("p", {}, p.about) : null, p.error ? el("pre", {}, p.error) : null,
      error ? el("p", { className: "shop-err", role: "alert" }, error, " ", el("button", { className: "plain", onclick: () => { sheet(p); readMore(p) } }, "Réessayer")) : null,
      p.members?.length ? section("Paquets de ce dépôt", el("p", {}, p.why), el("div", { className: "members" }, ...p.members.map(m => el("button", { className: "plain", onclick: () => { const q = { ...p, name: m.path.split("/").pop(), path: m.path, url: m.url, members: null, why: "", read: false, access: null }; sheet(q); readMore(q) } }, m.path)))) : null,
      waiting ? el("p", { className: "soft", role: "status" }, "Lecture de package.blood…") : null,
      !p.members?.length && !waiting && !p.runnable && p.why ? el("p", { className: "why" }, p.why) : null,
      el("div", { className: "acts" }, p.installed ? el("button", { className: "plain main", onclick: () => act({ type: "open", app: p.installed }) }, "Ouvrir") : null, button || null, p.installed ? el("button", { className: "plain", onclick: () => drop(p) }, "Retirer…") : null),
      p.members?.length ? null : section("Accès demandés", accessList(p), warning()), section("Détails", facts(p)))
    ;(main = close).focus({ preventScroll: true })
  }
  // Nothing has run so far. The focused button is the one that keeps it that way.
  function confirmation(p, title, kids, go, does) {
    back = () => sheet(p)
    const no = el("button", { className: "plain cancel", onclick: () => back() }, "Annuler"), yes = go && el("button", { className: "plain main", onclick: async () => { yes.disabled = true; try { await does() } catch (e) { toast(e.message); sheet(p) } } }, go)
    show("ask", el("h2", {}, title), ...kids, el("div", { className: "acts last" }, no, yes || null))
    ;(main = no).focus({ preventScroll: true })
  }
  async function ask(p, button) {
    const mine = ++turn; button.disabled = true; button.textContent = "Préparation…"
    let r; try { r = await api("POST", "store/plan", { id: p.id }) } catch (e) { if (mine === turn) sheet(p, e.message); return }
    if (mine !== turn) return
    const ready = r.ready !== false
    confirmation(r.pkg, `Installer ${r.pkg.name} ?`, [
      el("p", {}, "Rien n'a encore été lancé."),
      r.note ? el("p", { className: ready ? "why" : "shop-err" }, r.note) : null,
      section("Accès demandés", accessList(r.pkg), warning()),
      section("Version", el("p", {}, r.pkg.path ? `${r.pkg.repo}/${r.pkg.path}` : r.pkg.repo, el("br"), el("code", {}, r.commit))),
      section("Commandes qui seront lancées", el("pre", { tabIndex: 0, className: "steps" }, ...r.steps.map(x => el("div", {}, x)))),
    ], ready && "Installer", async () => { await api("POST", "store/install", { plan: r.plan }); toast("L'installation tourne dans sa propre fenêtre. À la fin, l'app sera dans le menu."); home(); load(true) })
  }
  const drop = p => confirmation(p, `Retirer ${p.name} ?`, [el("p", {}, "L'app et le code téléchargé seront supprimés. Tes fichiers ne sont pas touchés.")], "Retirer", async () => { await api("POST", "store/remove", { app: p.installed }); toast(`${p.name} est retiré.`); home(); load(true) })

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
