// The app's page (D-330): reads the dashboard's report with the local token, turns it into what the
// screen says (lib/app-view.js, the same file the tests run), and draws it with the chosen look.
// Every text from a project or an agent goes into the page as text (textContent), never as markup.
// Nothing moves by itself: the page redraws when the data changes, the minute turns or you drag the
// lens, and it stops asking for data while the window is hidden.
import { appView, momentAt, localClock, orderRow, settingWords, firstStart, NOTHING_FINISHED, plainError } from "/app/lib/app-view.js";

// The looks the app can wear (D-330): The night is the one it uses. A new look is a stylesheet and a sky painter in looks/.
const LOOKS = { night: "The night" };
const DEFAULT_LOOK = "night";
const POLL_MS = 15000;
const params = new URLSearchParams(location.search);
const lookName = Object.hasOwn(LOOKS, params.get("look") ?? "") ? params.get("look") : DEFAULT_LOOK;
document.getElementById("look-css").href = `/app/looks/${lookName}.css`;
const look = await import(`/app/looks/${lookName}.js`);

const $ = (id) => document.getElementById(id);
const app = $("app");
app.dataset.look = lookName;
// The app's window, when the page runs inside it: WebView2 on Windows, or WKWebView on a Mac (D-382), which
// hands its messages to the page through window.cliBatonHost. Both look the same to the rest of this file.
const host = window.chrome?.webview ?? macWindow();
function macWindow() {
  const to = window.webkit?.messageHandlers?.cliBaton;
  if (!to) return null;
  const heard = [];
  window.cliBatonHost = (data) => { for (const f of heard) f({ data }); };
  return { postMessage: (m) => to.postMessage(m), addEventListener: (type, f) => { if (type === "message") heard.push(f); } };
}
const onMac = Boolean(window.webkit?.messageHandlers?.cliBaton) || /Mac/.test(navigator.platform ?? "");
const panel = params.get("panel") === "1"; // the small panel by the clock (D-331)
if (panel) { app.classList.add("panel"); $("panel-acts").hidden = false; }
// The panel by the clock is as high as what is in it (found by hand: two scroll bars): the page says its height,
// and the app sizes the window to it.
if (panel && typeof ResizeObserver === "function") {
  let said = 0;
  new ResizeObserver(() => {
    const h = Math.ceil(app.getBoundingClientRect().height);
    if (!h || h === said) return;
    said = h;
    document.documentElement.dataset.panelHeight = String(h);
    host?.postMessage({ type: "panel-size", height: String(h) });
  }).observe(app);
}

// The token comes in the address's #fragment (it never reaches a server log); kept for this window only.
const fromHash = new URLSearchParams(location.hash.slice(1)).get("token");
if (fromHash) { sessionStorage.setItem("cli-baton-token", fromHash); history.replaceState(null, "", location.pathname + location.search); }
// `cli-baton app` opens the browser with a one-time code, never the token (D-349): traded for it once.
const once = new URLSearchParams(location.hash.slice(1)).get("once");
if (once) {
  history.replaceState(null, "", location.pathname + location.search);
  try { const r = await fetch("/once", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: once }) }); if (r.ok) sessionStorage.setItem("cli-baton-token", (await r.json()).token); } catch { /* the page says it can't reach cli-baton */ }
}
const token = sessionStorage.getItem("cli-baton-token") ?? "";

/** Builds an element: el("button", { class: "do", onclick }, "text" | [children]). Text is always text. */
function el(tag, props = {}, kids = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  // Nested lists of children are flattened: a list inside the list was written out as "[object HTMLElement]".
  for (const c of [].concat(kids).flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const svgIcon = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); s.append(p); return s; };
const ICON = { pause: "M7 4h3.5v16H7zM13.5 4H17v16h-3.5z", play: "M7 4.5v15l12.5-7.5z" };

let report = null, view = null, offline = false, page = "home", lensAt = null, settings = null, busy = false, timer = 0, clockTimer = 0;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const reducedGlass = matchMedia("(prefers-reduced-transparency: reduce)");

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { headers: { authorization: `Bearer ${token}` } } : { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) throw Object.assign(new Error(plainError(data?.reason ?? data?.error ?? `cli-baton answered ${r.status}`, onMac ? "darwin" : "win32")), { status: r.status });
  return data;
}

function toast(text, undo = null) {
  const t = $("toast");
  t.textContent = text;
  // An Undo in the message (found by hand: a dismissed task couldn't be brought back).
  if (undo) t.append(" ", el("button", { type: "button", class: "undo", onclick: async () => { t.textContent = ""; try { await api(undo.path, undo.body); } catch (e) { toast(e.message); return; } await load(); } }, "Undo"));
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.textContent = ""; }, undo ? 10000 : 6000);
}

async function load() {
  if (busy) return;
  busy = true;
  try { report = await api("/dashboard.json"); offline = false; }
  catch (e) { offline = true; if (e.status === 401) report = null; }
  finally { busy = false; }
  render();
  if (refusals.size && !offline) checkRefusals();
}

function schedule() {
  clearTimeout(timer);
  if (document.hidden) return; // hidden: nothing runs
  timer = setTimeout(async () => { await load(); schedule(); }, POLL_MS);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { load().then(schedule); tickClock(); } else { clearTimeout(timer); clearTimeout(clockTimer); } });

// The minute: the clock and the sky follow it, nothing else moves.
function tickClock() {
  clearTimeout(clockTimer);
  if (document.hidden) return;
  clockTimer = setTimeout(() => { if (view) { view.now = Date.now(); if (lensAt == null) renderTime(); paint(); } tickClock(); }, 60000 - (Date.now() % 60000) + 50);
}

const at = () => (lensAt ?? view?.now ?? Date.now());
function splitTime(t) {
  const s = localClock.time(t), m = /^(.*?)\s*([^\d\s:.]+\.?\s*[^\d\s:.]*)$/.exec(s);
  return m && /\d/.test(m[1]) ? [m[1], m[2]] : [s, ""];
}

function render() {
  view = appView(report, { now: Date.now(), offline: offline || !report });
  app.dataset.mood = view.mood;
  renderTime(); renderCards(); renderLine(); renderHold();
  if (page !== "home") renderSheet();
  paint();
  // The window around the page follows what it says: the icon by the clock, its tooltip (D-331).
  host?.postMessage({ type: "state", mood: view.mood, headline: view.headline });
}

function renderTime() {
  const t = at(), [hm, ap] = splitTime(t);
  $("time-hm").textContent = hm; $("time-ap").textContent = ap;
  // A time in the past is marked as one (found by hand: the old time looked like now).
  const past = lensAt != null && t < view.now - 30000, day = (x) => new Date(x).toDateString();
  $("time").classList.toggle("past", past);
  $("time-when").textContent = !past ? "" : day(t) === day(view.now) ? "Earlier today" : day(t) === day(view.now - 86400000) ? "Yesterday" : new Date(t).toLocaleDateString(undefined, { weekday: "long" });
  const said = lensAt == null ? { sentence: view.headline } : momentAt(view, t);
  const say = $("say");
  if (say.textContent !== said.sentence) say.textContent = said.sentence;
  // What is happening now (D-364), as short lines, each on its own, the whole of it in its title.
  const lines = lensAt != null ? [] : view.detailLines ?? (view.detail ? [{ text: view.detail, para: true }] : []);
  const detail = $("detail"), shown = JSON.stringify(lines);
  if (detail.dataset.shown !== shown) { detail.dataset.shown = shown; detail.replaceChildren(...lines.map((l) => el("span", { class: l.para ? "doing para" : "doing", text: l.text, ...(l.title ? { title: l.title } : {}) }))); }
  $("back-now").hidden = lensAt == null;
  const lens = $("lens"), x = pos(t);
  lens.style.left = `${(x * 100).toFixed(3)}%`;
  lens.setAttribute("aria-valuenow", String(Math.round(x * 1000)));
  lens.setAttribute("aria-valuetext", `${localClock.time(t)}. ${said.sentence}`);
}

const pos = (t) => { const l = view.timeline; return Math.max(0, Math.min(1, (t - l.from) / Math.max(1, l.to - l.from))); };
const adapterOf = (s) => (report?.agents ?? []).find((a) => a.target === s.agent)?.adapter ?? s.agent ?? "other";

function renderLine() {
  const track = $("track"), l = view.timeline;
  track.replaceChildren();
  for (const k of l.ticks) {
    const x = `${(pos(k.at) * 100).toFixed(3)}%`;
    const tick = el("i", { class: `tick ${k.major ? "major" : "minor"}`, "aria-hidden": "true" }); tick.style.left = x; track.append(tick);
    if (k.major) { const lab = el("span", { class: "tlabel", "aria-hidden": "true", text: k.label }); lab.style.left = x; track.append(lab); }
  }
  const trackW = track.getBoundingClientRect().width || 1000;
  // Where the lens rests, at now (it is 68px wide): a name shows before it or after it, never half under it.
  const lensL = pos(view.now) * trackW - 36, lensR = lensL + 72;
  for (const s of l.spans) {
    const width = Math.max(0.4, (pos(s.to) - pos(s.from)) * 100), left = pos(s.from) * trackW;
    // The longest label that fits the bar whole: never a word cut off (D-330). The full words are in its title.
    const names = s.wait ? ["Waiting for a reset", "Waiting", "Wait"] : s.ready ? ["Getting ready", "Ready"] : [s.name, s.name.split(" ")[0]];
    const start = left + 10, end = left + (width / 100) * trackW - 12, clear = end < lensL || start > lensR;
    const before = fitLabel(names, (clear ? end : lensL) - start), after = clear ? "" : fitLabel(names, end - lensR);
    const label = after.length > before.length ? after : before;
    const seg = el("div", { class: `seg ${s.wait ? "wait" : s.ready ? "ready" : `a-${String(adapterOf(s)).replace(/[^\w-]/g, "")}`}${s.live ? " live" : ""}`, title: s.wait ? "Waiting for a usage limit to reset" : s.ready ? "Getting ready: the project's tests run once before the work starts" : `${s.name}${s.goal ? `: ${s.goal}` : ""}`, text: label });
    seg.style.left = `${(pos(s.from) * 100).toFixed(3)}%`;
    seg.style.width = `${width.toFixed(3)}%`;
    if (label !== before) seg.style.paddingLeft = `${Math.round(lensR - left)}px`;
    track.append(seg);
  }
  for (const m of l.marks) { const d = el("i", { class: `mark m-${m.kind}`, title: m.text, "aria-hidden": "true" }); d.style.left = `${(pos(m.at) * 100).toFixed(3)}%`; track.append(d); }
  if (l.to > view.now) { const n = el("i", { class: "nowline", "aria-hidden": "true" }); n.style.left = `${(pos(view.now) * 100).toFixed(3)}%`; track.append(n); }
  $("empty").hidden = !l.empty; $("empty").textContent = l.empty ?? "";
  $("lens").hidden = Boolean(l.empty) && !l.spans.length;
}

let measure = null;
/** The first of `labels` that is narrower than `px` in the timeline's type, or "" when none is. */
function fitLabel(labels, px) {
  measure ??= document.createElement("canvas").getContext("2d");
  measure.font = `600 13px ${getComputedStyle(document.body).fontFamily}`;
  return labels.find((t) => measure.measureText(t).width <= px) ?? "";
}

/** A question's changed test expectations (D-355): removed and skipped checks first, then each change old and new. All text from the project, set as text only. */
const CHANGE_TAGS = { removed: ["Removed"], skipped: ["Was", "Now skipped"], deleted: [], changed: ["Was", "Now"] };
function changeList(n) {
  if (!n.changes?.length) return null;
  // The part that differs is marked; text only, from the project.
  const code = (text, m) => (m && m[1] > m[0] ? el("code", {}, [text.slice(0, m[0]), el("mark", { text: text.slice(m[0], m[1]) }), text.slice(m[1])]) : el("code", { text }));
  const row = (cls, tag, text, m) => el("div", { class: cls }, [el("span", { class: "tag", text: tag }), code(text, m)]);
  const items = n.changes.map((c) => {
    const [was, now] = CHANGE_TAGS[c.kind] ?? CHANGE_TAGS.changed;
    return el("li", { class: c.kind === "changed" ? null : "gone" }, [
      el("small", { class: "file", text: c.kind === "deleted" ? `Deleted test file: ${c.file}` : c.name ? `${c.file} · ${c.name}` : c.file }),
      c.old != null && was ? row("was", was, c.old, c.oldMark) : null,
      c.new != null && now ? row("now", now, c.new, c.newMark) : null
    ]);
  });
  if (n.more) items.push(el("li", { class: "more" }, [el("small", { text: `And ${n.more} more.${n.command ? " This shows them all:" : ""}` }), n.command ? el("code", { text: n.command }) : null]));
  return el("ul", { class: "changes", "data-keep": `changes|${n.title}|${n.at}` }, items);
}

function actionButtons(actions, quietFrom = 1) {
  return actions.map((a, i) => el("button", { type: "button", class: i >= quietFrom ? "do quiet" : "do", onclick: (e) => act(a, e.currentTarget) }, a.label));
}

// A Keep it or Undo it that was refused (D-362): the reason stays beside the button, not in a message that fades,
// until it no longer holds. Asked again at each refresh, which changes nothing.
const refusals = new Map();
const refusalKey = (body) => `${body?.project}|${body?.id}`;
let checkingRefusals = false;
async function checkRefusals() {
  if (checkingRefusals || !refusals.size) return;
  checkingRefusals = true;
  try {
    const here = new Set(view.finished.flatMap((f) => f.actions.filter((a) => a.path === "/keep" || a.path === "/undo").map((a) => refusalKey(a.body))));
    for (const [k, r] of refusals) {
      if (!here.has(k)) { refusals.delete(k); continue; }
      try { const c = await api("/keep/check", { ...r.body, what: r.path === "/undo" ? "undo" : "keep" }); if (c?.ok) refusals.delete(k); else if (c?.reason) r.why = plainError(c.reason, onMac ? "darwin" : "win32"); } catch { /* keep what is shown */ }
    }
  } finally { checkingRefusals = false; }
  if (page === "finished") renderSheet();
}
const refusalPart = (f) => {
  const a = f.actions.find((x) => x.path === "/keep" || x.path === "/undo"), r = a && refusals.get(refusalKey(a.body));
  return r ? el("p", { class: "refused", role: "status", text: r.why }) : null;
};

async function act(a, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api(a.path, a.body);
    if (a.path === "/keep" || a.path === "/undo") refusals.delete(refusalKey(a.body));
    const undo = a.path === "/dismiss" && !a.body?.undo && a.body?.id ? { path: "/dismiss", body: { ...a.body, undo: true } }
      : a.path === "/keep" ? { path: "/undo", body: { project: a.body.project, id: a.body.id } } : null;
    // Keep it and Undo it say what they did, in the words cli-baton chose (D-362).
    if ((a.path === "/keep" || a.path === "/undo") && r?.text) { toast(r.text, undo); await load(); return; }
    toast({ "/pickup": "Started: another agent carries on in the same folder. Leave the files there to it until it is done.", "/resume": "Resumed where it stopped.", "/pr": "Opening the pull request…", "/open-folder": "Opening the folder…", "/git-setup": "It is a git project now, with its files saved in it.", "/hand-over": "Asking the session to finish its step and hand over…", "/dismiss": a.body?.undo ? "Brought back." : "Left out of the list. Nothing was deleted.", "/settings": "Settings are back to the defaults. The old file is kept beside the new one." }[a.path] ?? "Done.", undo);
    if (r?.log) console.info("log:", r.log);
  } catch (e) {
    if ((a.path === "/keep" || a.path === "/undo") && e.status === 409) refusals.set(refusalKey(a.body), { why: e.message, path: a.path, body: a.body });
    else toast(e.message);
    if (btn) btn.disabled = false; await load(); return;
  }
  await load();
}

const FOCUSABLE = "button, a[href], input, textarea, select, summary, [role=switch], [tabindex]";
/**
 * Draws `parts` in `box` again, as every refresh does, and keeps what the reader did: what they opened stays open,
 * each list stays where they scrolled it, and the focus stays on the same control (same words, else the same place),
 * so a keyboard or screen reader user isn't sent back to the top every few seconds.
 */
function redraw(box, parts) {
  const had = box.contains(document.activeElement) ? document.activeElement : null;
  const at = had ? { i: [...box.querySelectorAll(FOCUSABLE)].indexOf(had), text: had.textContent, label: had.getAttribute("aria-label"), caret: typeof had.selectionStart === "number" ? [had.selectionStart, had.selectionEnd, had.scrollTop] : null } : null;
  const key = (e) => e.dataset.keep, kept = () => [...box.querySelectorAll("[data-keep]")];
  const was = new Map(kept().map((e) => [key(e), { open: e.open === true, top: e.scrollTop }])), top = box.scrollTop;
  box.replaceChildren(...parts);
  for (const e of kept()) { const w = was.get(key(e)); if (w?.open) e.open = true; if (w?.top) e.scrollTop = w.top; }
  box.scrollTop = top;
  if (!at) return;
  const now = [...box.querySelectorAll(FOCUSABLE)];
  let to = now.find((e) => e.textContent === at.text && e.getAttribute("aria-label") === at.label) ?? now[at.i] ?? now[0];
  // A button that is off can't hold it ("Up" on the first agent): then the one beside it, or the next one that can.
  if (to?.disabled) to = [...to.parentElement.querySelectorAll(FOCUSABLE), ...now.slice(at.i), ...now].find((e) => !e.disabled);
  to?.focus({ preventScroll: true });
  // Typing in a box (D-365): the caret stays where it was, not at the start.
  if (to && at.caret && typeof to.setSelectionRange === "function") { try { to.setSelectionRange(at.caret[0], at.caret[1]); to.scrollTop = at.caret[2]; } catch { /* not a text box */ } }
}

function renderCards() {
  const box = $("cards");
  const cards = view.needs.slice(0, 2).map((n) => el("div", { class: "card" }, [el("b", { text: n.title }), n.why || n.line ? el("p", { class: "why", text: n.why ?? n.line }) : null, changeList(n), gitSetupPart(n), el("div", { class: "acts" }, actionButtons(n.actions)), wordsPart(n, "card")]));
  if (view.needs.length > 2) cards.push(el("p", { class: "more" }, [`${view.needs.length - 2} more need you. `, el("button", { type: "button", class: "do quiet", onclick: () => (panel ? $("panel-open").click() : go("needs")) }, "Show all")]));
  const done = view.finished[0];
  if (done && !view.needs.length && view.mood !== "offline") cards.push(el("div", { class: "card" }, [el("b", { text: done.card }), el("p", { class: "why", text: done.line }), el("div", { class: "acts" }, [el("button", { type: "button", class: "do", onclick: () => (panel ? $("panel-open").click() : go("finished")) }, "Review")])]));
  // Something went wrong in the Windows app: a report for asking for help, to the clipboard only (D-347).
  if (view.mood === "offline" && host && !panel && hostInfo?.report !== false) cards.push(el("div", { class: "card" }, [el("b", { text: "Asking for help?" }), el("p", { class: "why", text: `Copy a report: the version, ${onMac ? "the macOS" : "Windows'"} version and the last lines of the log, without your names, folders, projects or keys. It only goes to your clipboard; you choose where to paste it.` }), el("div", { class: "acts" }, [el("button", { type: "button", class: "do quiet", onclick: () => { host.postMessage({ type: "copy-report" }); toast(onMac ? "Making the report…" : "Copied. Paste it where you ask for help; nothing was sent."); } }, "Copy a report")])]));
  redraw(box, cards);
  box.hidden = !cards.length;
}

function renderHold() {
  const h = $("hold");
  h.replaceChildren(svgIcon(view.paused ? ICON.play : ICON.pause));
  h.setAttribute("aria-label", view.paused ? "Resume cli-baton" : "Pause cli-baton");
  h.title = view.paused ? "Resume: what the pause stopped carries on" : "Pause: everything stops with its work saved, also after a restart";
  h.disabled = view.mood === "offline";
  const pp = $("panel-pause");
  pp.textContent = view.paused ? "Resume" : "Pause"; pp.disabled = h.disabled;
}
$("panel-open").addEventListener("click", () => { if (host) host.postMessage({ type: "open" }); else location.search = ""; });
$("panel-pause").addEventListener("click", () => $("hold").click());
$("hold").addEventListener("click", async () => {
  const want = !view.paused;
  try { await api("/pause", { paused: want }); toast(want ? "Paused. Everything stops with its work saved." : "Resumed."); } catch (e) { toast(e.message); }
  await load();
});

// Pages: Home, and the sheets over it.
function go(p) {
  page = p;
  for (const b of $("bar").querySelectorAll("button")) { if (b.dataset.page === p) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
  $("sheet").hidden = p === "home";
  stepBack();
  // Home goes back to now (found by hand: the clock kept the time the lens was dragged to).
  if (p === "home") { if (lensAt != null && view) { lensAt = null; renderTime(); paint(); } $("say").focus({ preventScroll: true }); return; }
  renderSheet(true);
  if (p === "settings") loadSettings();
  if (p === "agents") { agentsFound = null; loadAgents(); }
}
// In a small window an open page is as wide as the window: words it reaches step back, so none show cut in half.
const smallWindow = matchMedia("(max-width: 820px), (max-height: 600px)");
function stepBack() {
  const s = $("sheet"), top = s.hidden || !smallWindow.matches ? Infinity : innerHeight - parseFloat(getComputedStyle(s).bottom) - s.offsetHeight;
  for (const e of $("home").children) e.classList.toggle("behind", e.getBoundingClientRect().bottom > top + 1);
}
if (typeof ResizeObserver === "function") for (const id of ["sheet", "home"]) new ResizeObserver(stepBack).observe($(id));
for (const what of ["resize", "scroll"]) addEventListener(what, stepBack, { passive: true });
// The pages the bar has: the only places the window may send the page to.
const barPages = () => [...$("bar").querySelectorAll("button[data-page]")].map((b) => b.dataset.page);
$("bar").addEventListener("click", (e) => { const b = e.target.closest("button[data-page]"); if (b) go(b.dataset.page); });
// Escape closes a page and gives the focus back to the button that opened it, as a dialog does.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || page === "home") return;
  const from = page;
  go("home");
  $("bar").querySelector(`button[data-page="${from}"]`)?.focus({ preventScroll: true });
});
// The skip link shows only once the Tab key is used (base.css), not when the window focuses itself.
document.addEventListener("keydown", (e) => { if (e.key === "Tab") document.documentElement.classList.add("tabbed"); }, true);
document.addEventListener("pointerdown", () => document.documentElement.classList.remove("tabbed"), true);

function renderSheet(focus = false) {
  const inner = $("sheet-in");
  const parts = { finished: finishedPage, agents: agentsPage, settings: settingsPage, needs: needsPage, first: firstPage }[page]?.() ?? [];
  if (focus) { inner.replaceChildren(...parts); inner.scrollTop = 0; $("sheet-h")?.focus({ preventScroll: true }); }
  else redraw(inner, parts);
}

const h2 = (text) => el("h2", { id: "sheet-h", tabindex: "-1", text });

// The first start (D-333): which agents were found and signed in, git, and the one switch. Shown until Done.
let setupInfo = null;
let setupLookedAt = null;
async function loadSetup() {
  try { setupInfo = await api("/setup.json"); setupLookedAt = Date.now(); } catch (e) { setupInfo = { error: e.message }; }
  if (page === "first") renderSheet();
}
function firstPage() {
  const out = [h2("Welcome to cli-baton")];
  if (!setupInfo) return [...out, el("p", { class: "lead", text: "Looking for your agents…" })];
  if (setupInfo.error) return [...out, el("p", { class: "lead", text: `It couldn't look just now: ${setupInfo.error}` }), el("div", { class: "acts" }, [el("button", { type: "button", class: "do", onclick: () => { setupInfo = null; renderSheet(); loadSetup(); } }, "Try again")])];
  const v = firstStart(setupInfo);
  out.push(el("p", { class: "lead", text: v.summary }));
  const chip = { ready: ["good", "ready"], "signed-out": ["bad", "sign in"], missing: ["warn", "not installed"], unknown: ["", "installed"], add: ["", "not used yet"] };
  for (const a of v.agents) out.push(el("div", { class: "li" }, [el("div", {}, [el("b", {}, [a.name, el("span", { class: `chip ${chip[a.state][0]}`, text: chip[a.state][1] })]), el("small", { text: a.line })]),
    a.link ? el("a", { class: "do quiet", href: a.link.url, target: "_blank", rel: "noopener noreferrer", "aria-label": `${a.link.label}: ${a.name}`, text: a.link.label }) : null]));
  if (v.also) out.push(el("p", { class: "also", text: v.also }));
  if (v.git) out.push(el("div", { class: "li" }, [el("div", {}, [el("b", {}, ["Git", el("span", { class: "chip warn", text: "missing" })]), el("small", { text: v.git.line })]), el("div", { class: "acts" }, [
    // On a Mac, Apple's own installer brings git (D-393): the window asks macOS to start it.
    ...(onMac && host ? [el("button", { type: "button", class: "do", onclick: () => { host.postMessage({ type: "install-git" }); toast("macOS asks whether to install its command line tools, which bring git. Check again when it is done."); } }, "Install Git")] : []),
    el("a", { class: "do quiet", href: v.git.link.url, target: "_blank", rel: "noopener noreferrer", text: v.git.link.label })])]));
  const w = settingWords("takeover");
  out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: w.label }), el("small", { text: v.takeoverLine })]),
    el("button", { type: "button", class: "sw", role: "switch", "aria-checked": String(v.takeover), "aria-label": w.label, onclick: async () => { try { await api("/settings", { name: "takeover", value: v.takeover ? "off" : "on" }); } catch (e) { toast(e.message); } setupInfo = null; renderSheet(); loadSetup(); } })]));
  // When it last looked (found by hand: "Check again" gave no sign that it did anything).
  if (setupLookedAt) out.push(el("p", { class: "looked", role: "status", text: `Looked at ${new Date(setupLookedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}.` }));
  out.push(el("div", { class: "acts first-acts" }, [
    el("button", { type: "button", class: "do quiet", onclick: () => { setupInfo = null; renderSheet(); loadSetup(); } }, "Check again"),
    el("button", { type: "button", class: "do", onclick: async () => { try { await api("/setup-done", {}); } catch (e) { toast(e.message); } go("home"); host?.postMessage({ type: "notifications-ask" }); } }, v.ready ? "Done" : "Continue anyway")
  ]));
  return out;
}

function needsPage() {
  return [h2("Needs you"), ...view.needs.map((n) => el("div", { class: "li" }, [el("div", {}, [el("b", { text: n.title }), n.why || n.line ? el("small", { text: n.why ?? n.line }) : null, changeList(n), gitSetupPart(n)]), el("div", { class: "acts" }, actionButtons(n.actions)), wordsPart(n, "list")]))];
}

function dismissedPart() {
  if (!view.dismissed?.length) return [];
  return [el("details", { class: "dismissed", "data-keep": "dismissed" }, [el("summary", { text: `Show dismissed (${view.dismissed.length})` }),
    ...view.dismissed.map((d) => el("div", { class: "li" }, [el("div", {}, [el("b", { text: d.title }), el("small", { text: d.line })]), el("div", { class: "acts" }, actionButtons(d.actions))]))])];
}

function finishedPage() {
  if (!view.finished.length) return [h2("Finished"), el("p", { class: "lead", text: view.mood === "offline" ? "Unknown until cli-baton answers." : view.finishedEmpty ?? NOTHING_FINISHED }), ...dismissedPart()];
  // The title and the buttons on one row, then "What was checked" across the whole width (found by hand: under half).
  return [h2("Finished"), el("p", { class: "lead", text: "Each one is saved separately until you keep it." }), ...view.finished.map((f) => el("div", { class: "li done" }, [
    el("div", {}, [
      el("b", {}, [f.title, el("span", { class: `chip ${f.verified ? "good" : "warn"}`, text: f.verified ? "checked" : "not fully checked" })]),
      el("small", { text: f.line })
    ]),
    el("div", { class: "acts" }, actionButtons(f.actions)),
    refusalPart(f),
    wordsPart(f, "done"),
      el("details", { "data-keep": `checked|${f.project}|${f.branch}|${f.at}` }, [el("summary", { text: "What was checked" }),
        f.asked.length ? el("ul", { class: "asked" }, f.asked.map((a) => el("li", {}, [el("span", { class: a.met ? "ok" : "no", text: a.met ? "✓ " : "✗ " }), el("span", { text: a.text }), el("small", { text: a.how })]))) : null,
        el("p", {}, ["Branch ", el("code", { text: f.branch ?? "unknown" }), ...(f.into ? [" from ", el("code", { text: f.into })] : []), f.merged ? ", already merged." : f.pr ? "." : ", not merged yet."]),
        f.pr ? el("p", {}, ["Pull request: ", el("a", { href: f.pr, target: "_blank", rel: "noopener noreferrer", text: f.pr })]) : null,
        ...f.checks.map((c) => el("p", {}, [c.ok ? "✓ " : "✗ ", el("code", { text: c.command })])),
        ...f.problems.map((p) => el("p", { text: `! ${p}` }))]),
    reviewPart(f)
  ])), ...dismissedPart()];
}

/** What the work changed, how to look at it and keep it, and where the pull request stands (found by hand: nothing to review). */
function reviewPart(f) {
  if (!f.changed && !f.commands?.length && !f.prWhy && !f.prState) return null;
  const files = f.changed?.files?.length ? el("ul", { class: "files" }, [
    ...f.changed.files.map((x) => el("li", {}, [f.source ? fileChanges(f, x) : el("span", {}, [el("code", { text: x.file }), el("span", { class: "count", text: ` +${x.added} −${x.removed}` })])])),
    f.changed.more ? el("li", { text: `and ${f.changed.more} more files` }) : null
  ]) : null;
  return el("div", { class: "review" }, [
    f.changed ? el("p", { text: `${f.changed.files.length + (f.changed.more || 0)} file${f.changed.files.length + (f.changed.more || 0) === 1 ? "" : "s"} changed: ${f.changed.added} lines added, ${f.changed.removed} removed.` }) : null,
    files,
    f.prState ? el("p", { class: "state", role: "status", text: f.prState }) : null,
    f.prWhy ? el("p", { text: f.prWhy }) : null,
    // The same by hand, folded away (D-362): Keep it does this for you.
    f.commands?.length ? el("details", { class: "byhand", "data-keep": `byhand|${f.project}|${f.branch}|${f.at}` }, [el("summary", { text: "Do it by hand instead" }), ...f.commands.map(copyRow)]) : null
  ]);
}

/**
 * Not this way (D-365): what should be different, in the person's own words. What they type is kept on this computer
 * until it is sent, through a refresh and a failed send; once cli-baton has it, the box says so.
 */
const draftKey = (w) => `cli-baton-words|${w.body.project}|${w.body.id}`;
const sentWords = new Map();
function wordsPart(item, where) {
  const w = item.words;
  if (!w) return null;
  const key = draftKey(w), id = `words-${where}-${[...key].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7).toString(36)}`;
  const box = el("textarea", { id, rows: 3, maxlength: 4000, class: "words-in", "aria-label": `What should be different about ${w.about}?`, "aria-describedby": `${id}-hint`,
    oninput: (e) => { try { localStorage.setItem(key, e.currentTarget.value); } catch { /* private mode: kept until the page closes */ } } });
  try { box.value = localStorage.getItem(key) ?? ""; } catch { /* none kept */ }
  // "Received" belongs to the run the words started: a later run of the same work doesn't show it.
  const sent = sentWords.get(key)?.run === w.run ? sentWords.get(key).words : null;
  const send = el("button", { type: "button", class: "do", onclick: async (e) => {
    const btn = e.currentTarget, words = box.value.trim();
    if (!words && w.path === "/correct") { toast("Say what should be different first."); box.focus(); return; }
    btn.disabled = true;
    try { await api(w.path, { ...w.body, words }); }
    catch (err) { btn.disabled = false; toast(`Not sent, and your words are kept: ${err.message}`); return; }
    try { localStorage.removeItem(key); } catch { /* none kept */ }
    sentWords.set(key, { words, run: w.run });
    toast("Received. It carries on with your words.");
    await load();
  } }, "Send");
  return el("details", { class: "words", "data-keep": `words|${where}|${key}` }, [
    el("summary", { text: w.label }),
    el("label", { for: id, text: `What should be different? Say it in your own words.` }),
    box,
    el("p", { id: `${id}-hint`, class: "hint", text: w.path === "/answer" ? "It carries on from where it is, with your words. With none, it keeps the tests as they were and changes the code." : "It carries on from where it is, with your words." }),
    el("div", { class: "acts" }, [send]),
    sent != null ? el("p", { class: "state", role: "status", text: `Received: “${sent.length > 120 ? `${sent.slice(0, 119)}…` : sent}”` }) : null
  ]);
}

/**
 * One changed file that opens to show its changes (D-363), read from cli-baton when it is first opened and kept until
 * the work changes. Every line is text; added and removed lines say so in words for a screen reader and with a sign
 * on the screen, not by colour alone.
 */
const diffs = new Map();
function fileChanges(f, x) {
  const key = `${f.source.project}|${f.source.id}|${x.file}|${f.at}|${x.added}|${x.removed}`;
  const body = el("div", { class: "diff", "data-keep": `diffbox|${key}`, tabindex: "0", role: "region", "aria-label": `Changes in ${x.file}` });
  const fill = (d) => body.replaceChildren(...diffLines(d));
  if (diffs.has(key)) fill(diffs.get(key));
  const box = el("details", { class: "file", "data-keep": `diff|${key}`, ontoggle: async (e) => {
    if (!e.currentTarget.open || diffs.has(key)) return;
    body.replaceChildren(el("p", { class: "muted", role: "status", text: "Reading the changes…" }));
    let d;
    try { d = await api(`/diff?project=${encodeURIComponent(f.source.project)}&id=${encodeURIComponent(f.source.id)}&file=${encodeURIComponent(x.file)}`); }
    catch (err) { body.replaceChildren(el("p", { role: "status", text: `Couldn't read the changes: ${err.message}. Close the file and open it again to try once more.` })); return; }
    diffs.set(key, d); fill(d);
  } }, [el("summary", {}, [el("code", { text: x.file }), el("span", { class: "count", text: ` +${x.added} −${x.removed}`, "aria-label": `, ${x.added} lines added, ${x.removed} removed` })]), body]);
  return box;
}

/** The lines of one file's changes, as text. */
function diffLines(d) {
  if (d.kind === "binary") return [el("p", { text: d.status === "added" ? "A new file that isn't text (a picture or another binary file), so there are no lines to show." : "Not text (a picture or another binary file), so there are no lines to show." })];
  if (d.kind === "generated") return [el("p", { text: `Made by a tool (a lock file or built output), not shown: ${d.left} lines changed.` })];
  const out = [];
  if (d.status !== "changed") out.push(el("p", { class: "muted", text: d.status === "added" ? "A new file." : "This file was removed." }));
  for (const h of d.hunks) {
    out.push(el("p", { class: "at", text: `From line ${h.new}` }));
    out.push(el("ol", { class: "lines" }, h.lines.map((l) => el("li", { class: l.t === "+" ? "add" : l.t === "-" ? "del" : "same" }, [
      el("span", { class: "sign", "aria-hidden": "true", text: l.t === "+" ? "+" : l.t === "-" ? "−" : " " }),
      l.t === " " ? null : el("span", { class: "sr", text: l.t === "+" ? "Added: " : "Removed: " }),
      el("span", { class: "text", text: l.text || " " })]))));
  }
  if (d.left) out.push(el("p", { class: "muted", text: `${d.left} more changed lines aren't shown here. The commands below show all of it.` }));
  if (d.hidden) out.push(el("p", { class: "muted", text: `Something that looks like a key or a password was hidden in ${d.hidden === 1 ? "1 line" : `${d.hidden} lines`}.` }));
  if (!d.hunks.length && !d.left) out.push(el("p", { class: "muted", text: "Only the file's mode or name changed." }));
  return out;
}

/** A command to copy, with its own Copy button named by what it does. */
const copyRow = (c) => el("div", { class: "cmd" }, [el("small", { text: c.label }), el("code", { text: c.command }),
  el("button", { type: "button", class: "do quiet copy", "aria-label": `Copy the command: ${c.label}`, onclick: (e) => copyText(c.command, e.currentTarget) }, "Copy")]);

/** A folder that isn't a git project yet: what Set it up commits and leaves out, or why it can't, and the commands. All text set as text only. */
function gitSetupPart(n) {
  const g = n.gitSetup;
  if (!g) return null;
  return el("div", { class: "review git-setup" }, [
    g.refuse ? el("p", { text: g.refuse }) : null,
    g.link ? el("a", { class: "do quiet", href: g.link.url, target: "_blank", rel: "noopener noreferrer", text: g.link.label }) : null,
    g.summary ? el("p", { text: g.summary }) : null,
    g.leftOut?.length ? el("p", { text: "Left out of it:" }) : null,
    g.leftOut?.length ? el("ul", { class: "files" }, g.leftOut.map((l) => el("li", { text: l }))) : null,
    g.gitignore ? el("p", { text: g.gitignore }) : null,
    n.commands?.length ? el("p", { text: "Or do the same yourself, in a terminal:" }) : null,
    ...(n.commands ?? []).map(copyRow)
  ]);
}

async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Copy failed"; }
  setTimeout(() => { btn.textContent = "Copy"; }, 2000);
}

// Who finishes your tasks, first to last (D-399): the same list as `cli-baton models`, saved in the same file.
// Move one up or down, leave one out, add one; each change is saved at once, one at a time.
let agentsList = null, agentsBusy = false, agentsSaid = [], agentsFound = null, agentsQuery = "";
const sentence = (s) => (s ? s[0].toUpperCase() + s.slice(1) : null);
async function agentsCall(path, body) {
  const r = await fetch(path, body === undefined ? { headers: { authorization: `Bearer ${token}` } } : { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!data) throw new Error(`cli-baton answered ${r.status}`);
  return data;
}
async function loadAgents() {
  try { agentsList = await agentsCall("/agents-order.json"); } catch (e) { agentsList = { error: e.message }; }
  if (page === "agents") renderSheet();
}
async function saveAgents(order, skip, done, busyText = "Saving…") {
  if (agentsBusy || !agentsList?.order) return;
  agentsBusy = busyText; agentsSaid = []; renderSheet();
  let r;
  try { r = await agentsCall("/agents-order", { order, skip, stamp: agentsList.stamp }); } catch (e) { r = { ok: false, why: e.message }; }
  agentsSaid = r.said ?? [];
  if (r.ok) { agentsList = r; if (!agentsSaid.length) toast(done); }
  else { toast(r.why ?? "It couldn't be saved."); if (r.changed) { try { agentsList = await agentsCall("/agents-order.json"); } catch { /* keep what is shown */ } } }
  agentsBusy = false;
  if (page === "agents") renderSheet();
  if (agentsSaid.length) document.querySelector("#sheet .said")?.scrollIntoView({ block: "nearest" });
}
async function findAgentModels() {
  const q = agentsQuery.trim();
  if (!q || agentsBusy) return;
  agentsFound = "looking"; renderSheet();
  try {
    const r = await agentsCall(`/agents-find.json?q=${encodeURIComponent(q)}`);
    if (r.error) throw new Error(r.error);
    agentsFound = { q, rows: r.found ?? [] };
  } catch (e) { agentsFound = { error: e.message }; }
  if (page === "agents") { renderSheet(); document.querySelector("form.find + *")?.scrollIntoView({ block: "nearest" }); }
}

function agentsPage() {
  const out = [h2("Agents")];
  const state = new Map((view.agents ?? []).map((a) => [a.adapter, a]));
  const chipOf = (a) => a?.state === "signed-out" ? el("span", { class: "chip bad", text: "sign in" }) : a?.state === "limit" ? el("span", { class: "chip warn", text: "at its limit" }) : a?.state === "working" ? el("span", { class: "chip good", text: "working" }) : null;
  const meterOf = (a) => a?.left != null ? (() => { const m = el("div", { class: "meter", role: "img", "aria-label": `${a.left}% left` }), i = el("i"); i.style.width = `${a.left}%`; m.append(i); return m; })() : null;
  if (!agentsList) return [...out, el("p", { class: "lead", text: view.mood === "offline" ? "Unknown until cli-baton answers." : "Looking at who finishes your tasks…" })];
  if (agentsList.error) return [...out, el("p", { class: "lead", text: `It couldn't look just now: ${agentsList.error}` }), el("div", { class: "acts" }, [el("button", { type: "button", class: "do", onclick: () => { agentsList = null; loadAgents(); } }, "Try again")])];
  const v = agentsList, refs = v.order.map((r) => r.ref), busy = Boolean(agentsBusy);
  const move = (i, by) => { const o = [...refs]; [o[i], o[i + by]] = [o[i + by], o[i]]; saveAgents(o, [], `${v.order[i].name} is number ${i + by + 1} now.`); };
  // While it saves, the buttons do nothing but keep the focus (one that is off would lose it).
  const wait = busy ? { "aria-disabled": "true" } : {};
  out.push(el("p", { class: "lead", text: v.order.length ? "Who finishes your tasks, first to last. The first one with usage left takes the task." : "Nobody finishes your tasks yet: add one below." }));
  if (v.order.length > 1 && !v.yours) out.push(el("p", { class: "looked", text: "Without an order of your own, a task may start with another of these: the one that did best on that kind of task here. An order you set is always kept." }));
  out.push(el("ol", { class: "order", "aria-label": "Who finishes your tasks, first to last" }, v.order.map((r, i) => {
    const a = orderRow(r, state.get(r.adapter), { apart: v.order.some((x) => x.adapter === r.adapter && x.limit) });
    return el("li", { class: "li" }, [
      el("div", {}, [el("b", {}, [`${i + 1}. ${r.name}`, chipOf(a)]), el("small", { text: a.line }), r.limitLine ? el("small", { class: "limit", text: r.limitLine }) : null, meterOf(a)]),
      el("div", { class: "acts tight" }, [
        el("button", { type: "button", class: "do quiet", disabled: i === 0, ...wait, "aria-label": `Move ${r.name} up`, onclick: () => move(i, -1) }, "Up"),
        el("button", { type: "button", class: "do quiet", disabled: i === v.order.length - 1, ...wait, "aria-label": `Move ${r.name} down`, onclick: () => move(i, 1) }, "Down"),
        el("button", { type: "button", class: "do quiet", disabled: v.order.length === 1, ...wait, "aria-label": `Leave ${r.name} out`, title: v.order.length === 1 ? "Keep at least one to finish your tasks" : null, onclick: () => saveAgents(refs.filter((x) => x !== r.ref), [r.ref], `${r.name} is left out.`) }, "Leave out")
      ])
    ]);
  })));
  if (agentsBusy) out.push(el("p", { class: "looked", role: "status", text: agentsBusy }));
  if (agentsSaid.length) out.push(el("div", { class: "said", role: "status" }, agentsSaid.map((t) => el("p", { text: t.replace(/`([^`]+)`/g, "“$1”") }))));
  const addRow = (r) => el("div", { class: "li" }, [
    el("div", {}, [el("b", { text: r.name }), r.note || refs.includes(r.ref) ? el("small", { text: refs.includes(r.ref) ? r.doesLine : sentence(r.note) }) : null, r.warning ? el("small", { class: "warn", text: r.warning }) : null, r.asks ? el("small", { text: r.asks }) : null, r.limitLine ? el("small", { class: "limit", text: r.limitLine }) : null]),
    el("button", { type: "button", class: "do", disabled: refs.includes(r.ref), ...wait, "aria-label": `Add ${r.name}`, onclick: () => saveAgents([...refs, r.ref], [], `${r.name} is added, as number ${refs.length + 1}.`, r.asks ? `Asking ${r.model} one short question…` : "Saving…") }, refs.includes(r.ref) ? "Added" : "Add")
  ]);
  if (v.more.length) out.push(el("h3", { text: "Not used yet" }), ...v.more.map(addRow));
  if (v.opencode) {
    out.push(el("h3", { text: "Another model from OpenCode" }), el("form", { class: "find", onsubmit: (e) => { e.preventDefault(); findAgentModels(); } }, [
      el("label", { for: "agents-q", text: "Part of its name" }),
      (() => { const q = el("input", { id: "agents-q", type: "search", "aria-label": "Find another OpenCode model by part of its name", value: agentsQuery, autocomplete: "off", spellcheck: "false", maxlength: "100" }); q.addEventListener("input", () => { agentsQuery = q.value; }); return q; })(),
      el("button", { type: "submit", class: "do quiet", ...wait }, "Find")
    ]));
    if (agentsFound === "looking") out.push(el("p", { class: "looked", role: "status", text: "Looking in OpenCode…" }));
    else if (agentsFound?.error) out.push(el("p", { class: "looked", role: "status", text: `It couldn't look just now: ${agentsFound.error}` }));
    else if (agentsFound) out.push(...(agentsFound.rows.length ? agentsFound.rows.map(addRow) : [el("p", { class: "looked", role: "status", text: `Nothing called “${agentsFound.q}” in OpenCode.` })]));
  }
  if (v.checkOnly.length) out.push(el("h3", { text: "Only checks finished work" }), ...v.checkOnly.map((r) => el("div", { class: "li" }, [el("div", {}, [el("b", { text: r.name }), el("small", { text: r.doesLine })])])));
  return out;
}

async function loadSettings() {
  try { settings = await api("/settings.json"); } catch (e) { settings = { error: e.message }; }
  // Phone messages (D-366): only this computer's own page can set them up; a phone reads none of it.
  if (settings?.canChange) { try { phone = await api("/phone"); } catch { phone = null; } } else phone = null;
  phoneAgain();
  if (page === "settings") { renderSheet(); phoneInView(); }
}

/**
 * Phone messages, set up here (D-366): notify setup's own steps, one question at a time, a test message, and turning
 * it off. What is typed is held only in this page until it is sent, and nothing typed comes back.
 */
let phone = null, phoneTyped = "", phoneBusy = false;
async function phoneStep(path, body = {}) {
  if (phoneBusy) return;
  phoneBusy = true; renderSheet();
  try { phone = await api(path, body); if (path === "/phone/answer" || path === "/phone/start") phoneTyped = ""; }
  catch (e) { toast(e.message); try { phone = await api("/phone"); } catch { /* keep what is shown */ } }
  finally { phoneBusy = false; renderSheet(); }
  // The step in progress has the focus, and is in view.
  document.querySelector("#sheet-in .phone input, #sheet-in .phone .do")?.focus({ preventScroll: true });
  phoneInView(true);
  phoneAgain();
}
/**
 * Brings the step in progress into view, its field and buttons first: when the step is new, or when asked. A refresh
 * of the same step leaves the page where the reader put it.
 */
let phoneShown = null;
function phoneInView(force = false) {
  const st = phone?.setup, key = st && !st.done ? JSON.stringify([st.kind, st.ask?.question ?? null, st.confirm, st.working]) : null;
  if (!key || (!force && key === phoneShown)) { phoneShown = key; return; }
  phoneShown = key;
  requestAnimationFrame(() => {
    const box = document.querySelector("#sheet-in .phone"), acts = box?.querySelector(".acts");
    acts?.scrollIntoView({ block: "end" });
    // When the whole step fits, show it whole, from its first line.
    const sheet = $("sheet-in");
    if (box && sheet && box.getBoundingClientRect().height <= sheet.clientHeight) box.scrollIntoView({ block: "nearest" });
  });
}
// A step that takes longer than the server waits comes back still working: ask again until it isn't.
let phoneTimer = null;
function phoneAgain() {
  clearTimeout(phoneTimer);
  if (!phone?.setup?.working) return;
  phoneTimer = setTimeout(async () => {
    if (phoneBusy) return phoneAgain();
    try { phone = await api("/phone"); } catch { /* ask again */ }
    if (page === "settings") { renderSheet(); phoneInView(); }
    if (!phone?.setup?.working) document.querySelector("#sheet-in .phone input, #sheet-in .phone .do")?.focus({ preventScroll: true });
    phoneAgain();
  }, 1500);
}
/** A row near the top of Settings that says what is on, and opens to set it up (D-366). */
function phonePart() {
  if (!phone) return [];
  const s = phone.setup, on = phone.set.map((c) => c.name);
  const row = (inner) => [el("details", { class: "li phone-row", "data-keep": "phone-row", ...(s ? { open: true } : {}) }, [
    el("summary", {}, [el("b", { text: "Phone messages" }), el("small", { text: on.length ? on.join(" and ") : "Off" })]),
    el("div", { class: "phone-in" }, inner)])];
  const out = [];
  const name = (k) => phone.services.find((x) => x.kind === k)?.name ?? k;
  const page = (k) => phone.services.find((x) => x.kind === k)?.page;
  if (s && !s.done) {
    const box = [el("p", { class: "lead", text: `Setting up ${name(s.kind)}` }), ...s.lines.map((l) => el("p", { text: l })),
      page(s.kind) ? el("p", {}, [el("a", { href: page(s.kind), target: "_blank", rel: "noopener noreferrer", text: `How it is done, on ${name(s.kind)}'s own page` })]) : null];
    if (s.confirm) box.push(el("p", { role: "status", text: s.confirm }), el("div", { class: "acts" }, [
      el("button", { type: "button", class: "do", disabled: phoneBusy, onclick: () => phoneStep("/phone/answer", { yes: false }) }, "Don't save"),
      el("button", { type: "button", class: "do quiet", disabled: phoneBusy, onclick: () => phoneStep("/phone/answer", { yes: true }) }, "Save anyway")]));
    else if (s.ask?.done) box.push(el("p", { role: "status", text: s.ask.question }), el("div", { class: "acts" }, [
      el("button", { type: "button", class: "do", disabled: phoneBusy, onclick: () => phoneStep("/phone/answer", { text: "" }) }, s.ask.done),
      el("button", { type: "button", class: "do quiet", disabled: phoneBusy, onclick: () => phoneStep("/phone/cancel") }, "Call it off")]));
    else if (s.ask) {
      const id = "phone-in", label = s.ask.label ?? s.ask.question.replace(/:\s*$/, "");
      const input = el("input", { id, type: s.ask.secret ? "password" : "text", "aria-label": label, autocomplete: "off", spellcheck: "false", "aria-describedby": "phone-q", oninput: (e) => { phoneTyped = e.currentTarget.value; },
        onkeydown: (e) => { if (e.key === "Enter") phoneStep("/phone/answer", { text: e.currentTarget.value }); } });
      input.value = phoneTyped;
      box.push(el("p", { id: "phone-q", text: s.ask.question.replace(/:\s*$/, ".") }), el("label", { for: id, text: label }), input,
        s.ask.optional ? el("p", { class: "hint", text: `Leave it empty for ${s.ask.optional}.` }) : null,
        el("div", { class: "acts" }, [el("button", { type: "button", class: "do", disabled: phoneBusy, onclick: () => phoneStep("/phone/answer", { text: input.value }) }, "Next"),
          el("button", { type: "button", class: "do quiet", disabled: phoneBusy, onclick: () => phoneStep("/phone/cancel") }, "Call it off")]));
    } else box.push(el("p", { role: "status", text: "Working on it…" }), el("div", { class: "acts" }, [el("button", { type: "button", class: "do quiet", onclick: () => phoneStep("/phone/cancel") }, "Call it off")]));
    out.push(el("div", { class: "li phone" }, [el("div", {}, box)]));
    return row(out);
  }
  if (s?.done) out.push(el("div", { class: "li phone" }, [el("div", {}, [el("p", { class: "lead", text: s.saved ? `${name(s.kind)} is set up.` : `${name(s.kind)} wasn't set up.` }), ...s.lines.map((l) => el("p", { text: l })),
    el("div", { class: "acts" }, [el("button", { type: "button", class: "do", onclick: () => phoneStep("/phone/clear") }, "Done")])])]));
  for (const c of phone.set) out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: c.name }), el("small", { text: c.canRemove ? "Gets a message when a task is done, stuck, or needs you." : `Set in ${c.from}, so it is changed there.` })]),
    el("div", { class: "acts" }, [el("button", { type: "button", class: "do quiet", onclick: async () => { await phoneStep("/phone/test", { kind: c.kind }); toast(phone?.ok === false ? `The test message didn't arrive: ${String(phone.reason ?? "no reason given").replace(/[.\s]+$/, "")}. If it keeps happening, turn it off and set it up again.` : `A test message went to ${c.name}.`); } }, "Send a test"),
      c.canRemove ? el("button", { type: "button", class: "do quiet", onclick: () => phoneStep("/phone/remove", { kind: c.kind }) }, "Turn off") : null])]));
  const more = phone.services.filter((x) => !phone.set.some((c) => c.kind === x.kind));
  if (!s?.done && more.length) out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: phone.set.length ? "Add another" : "Get a message on your phone" }), el("small", { text: "When a task is done, stuck, or needs you. Pick one; it shows each step and sends a test message." })]),
    el("div", { class: "acts" }, more.map((x) => el("button", { type: "button", class: "do quiet", title: x.need ?? x.note, "aria-label": `Set up ${x.name}: ${x.note}`, onclick: () => phoneStep("/phone/start", { kind: x.kind }) }, x.name)))]));
  return row(out);
}
const SWITCHES = ["takeover", "use-leftover", "screenshot"], CHOICES = ["hand-over", "permissions", "keep-awake"];
function settingsPage() {
  const out = [h2("Settings")];
  if (!settings) return [...out, el("p", { class: "lead", text: "Loading…" })];
  if (settings.error) return [...out, el("p", { class: "lead", text: `Settings can't be read right now: ${settings.error}. Open Settings again in a moment.` })];
  out.push(...phonePart()); // near the top, where someone looks for it
  const by = new Map(settings.settings.map((s) => [s.name, s]));
  for (const name of SWITCHES) {
    const s = by.get(name); if (!s) continue;
    const on = s.value === true;
    const w = settingWords(name);
    out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: w.label }), el("small", { text: w.help })]),
      el("button", { type: "button", class: "sw", role: "switch", "aria-checked": String(on), "aria-label": w.label, disabled: !settings.canChange, onclick: () => saveSetting(name, on ? "off" : "on") })]));
  }
  for (const name of CHOICES) {
    const s = by.get(name); if (!s?.choices) continue;
    const w = settingWords(name);
    const ctl = el("div", { class: "seg-ctl", role: "radiogroup", "aria-label": w.label }, s.choices.map((c) => el("button", { type: "button", role: "radio", "aria-checked": String(String(s.value) === c), disabled: !settings.canChange, onclick: () => saveSetting(name, c) }, w.choices?.[c] ?? c)));
    out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: w.label }), el("small", { text: w.help })]), ctl]));
  }
  if (hostInfo) {
    // A Mac app still in its .dmg (or moved by macOS for its browser mark) would start from a place that goes away.
    if (!onMac || hostInfo.installed) out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: onMac ? "Open at login" : "Start with Windows" }), el("small", { text: onMac ? "Waits in the menu bar from when you log in, so it notices when an agent stops at its limit." : "Waits by the clock from when you sign in, so it notices when an agent stops at its limit." })]),
      el("button", { type: "button", class: "sw", role: "switch", "aria-checked": String(Boolean(hostInfo.autostart)), "aria-label": onMac ? "Open at login" : "Start with Windows", onclick: () => host.postMessage({ type: "autostart", on: hostInfo.autostart ? "off" : "on" }) })]));
    out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: `cli-baton ${hostInfo.version}` }), el("small", { text: updateSaid?.text ?? "Updates come from the project's releases on GitHub, checked only when you ask." })]),
      el("div", { class: "acts" }, [updateSaid?.canInstall ? el("button", { type: "button", class: "do", onclick: () => host.postMessage({ type: "update-install" }) }, updateSaid.failed ? "Install it again" : "Install it") : el("button", { type: "button", class: "do quiet", onclick: () => { updateSaid = { text: "Checking…" }; renderSheet(); host.postMessage({ type: "update-check" }); } }, "Check for updates")])]));
    if (hostInfo.installed) out.push(el("div", { class: "li" }, [el("div", {}, [el("b", { text: "Uninstall cli-baton" }), el("small", { text: "Removes the app and what it added. Your projects stay as they are. It asks first." })]),
      el("button", { type: "button", class: "do quiet", onclick: () => host.postMessage({ type: "uninstall" }) }, "Uninstall…")]));
  }
  out.push(el("p", { class: "foot" }, ["Every other setting: ", el("a", { href: `/#token=${encodeURIComponent(token)}`, target: "_blank", rel: "noopener", text: "the full dashboard" }), "."]));
  return out;
}
async function saveSetting(name, value) {
  try { const r = await api("/settings", { name, value }); const w = settingWords(name); toast(`${w?.label ?? name}: ${w?.choices?.[r.value] ?? (r.value === true ? "on" : r.value === false ? "off" : r.shown ?? "saved")}.`); } catch (e) { toast(e.message); }
  await loadSettings();
}

// The lens: drag it, or click the line, or use the arrow keys. Near the right end it sticks to now.
function setLens(t, { snap = true } = {}) {
  const l = view.timeline;
  t = Math.max(l.from, Math.min(Math.max(l.to, view.now), t));
  // A drag near now snaps to now. The arrow keys don't: their step is smaller than that, so the first press
  // was snapped straight back and the lens never left now (found by the screen check).
  lensAt = t >= view.now || (snap && Math.abs(t - view.now) < (l.to - l.from) * 0.012) ? null : t;
  renderTime(); paint();
}
const fromX = (clientX) => { const r = $("track").getBoundingClientRect(), l = view.timeline; return l.from + ((clientX - r.left) / Math.max(1, r.width)) * (l.to - l.from); };
// The name of the bar under the pointer, short ones too (found by hand: a short bar had no name at all).
$("track").addEventListener("pointermove", (e) => {
  const h = $("hover");
  if (!view || e.buttons) { h.hidden = true; return; }
  const r = $("track").getBoundingClientRect(), l = view.timeline, t = fromX(e.clientX), near = (8 / Math.max(1, r.width)) * (l.to - l.from);
  const s = l.spans.filter((x) => t >= x.from - near && t <= x.to + near).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0];
  if (!s) { h.hidden = true; return; }
  h.textContent = `${s.wait ? "Waiting for a reset" : s.ready ? "Getting ready" : s.name}, ${localClock.time(s.from)} to ${localClock.time(s.to)}`;
  h.hidden = false;
  // Whole inside the window, also for a bar at its edge.
  const half = h.offsetWidth / 2 + 8;
  h.style.left = `${Math.round(Math.max(half, Math.min(innerWidth - half, e.clientX)) - h.offsetParent.getBoundingClientRect().left)}px`;
});
$("track").addEventListener("pointerleave", () => { $("hover").hidden = true; });
for (const target of [$("lens"), $("track")]) {
  target.addEventListener("pointerdown", (e) => {
    if (!view || view.timeline.empty) return;
    target.setPointerCapture(e.pointerId);
    setLens(fromX(e.clientX));
    const move = (v) => setLens(fromX(v.clientX));
    const up = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", up); target.removeEventListener("pointercancel", up); };
    target.addEventListener("pointermove", move); target.addEventListener("pointerup", up); target.addEventListener("pointercancel", up);
  });
}
$("lens").addEventListener("keydown", (e) => {
  const l = view.timeline, span = l.to - l.from, step = { ArrowLeft: -0.01, ArrowDown: -0.01, ArrowRight: 0.01, ArrowUp: 0.01, PageDown: -0.1, PageUp: 0.1 }[e.key];
  if (step) {
    e.preventDefault();
    // A bar narrower than one step is stopped at, not skipped (found by hand: short bars had no name for the keyboard).
    const from = at(), to = from + step * span, lo = Math.min(from, to), hi = Math.max(from, to);
    const mids = l.spans.map((x) => (x.from + x.to) / 2).filter((m) => m > lo + 1 && m < hi - 1 && Math.abs(m - from) > 1000);
    setLens(mids.length ? (step < 0 ? Math.max(...mids) : Math.min(...mids)) : to, { snap: false });
  }
  else if (e.key === "Home") { e.preventDefault(); setLens(l.from, { snap: false }); }
  else if (e.key === "End") { e.preventDefault(); setLens(view.now); }
});
$("now-btn").addEventListener("click", () => { lensAt = null; renderTime(); paint(); $("lens").focus(); });

// The scene: the look paints the canvas. Only on change: data, lens, minute, size.
const canvas = $("sky");
function paint() {
  if (!view) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // The panel has no timeline: the hills sit where they would in the window, low behind its buttons.
  const line = panel ? { left: 0, right: w, top: Math.round(h * 0.78), bottom: h } : box($("track"));
  const drawn = look.paint(ctx, w, h, { at: at(), view, line, text: box($("home")), cards: $("cards").hidden ? null : box($("cards")), reducedMotion: reducedMotion.matches });
  // Where the moon, the sun and the house are, for the check that nothing ever covers them.
  canvas.dataset.drawn = JSON.stringify(drawn ?? {});
  // The floor under the bar in a small window is the scene's own ground, solid (D-330).
  const [r, g, b] = ctx.getImageData(Math.round((w / 2) * dpr), Math.round(h * dpr) - 2, 1, 1).data;
  app.style.setProperty("--floor", `rgb(${r}, ${g}, ${b})`);
}
/** Where an element is on the canvas: a look keeps its deep colours behind the words, and draws the line's time under it. */
function box(e) { const c = canvas.getBoundingClientRect(), r = e.getBoundingClientRect(); return { left: r.left - c.left, right: r.right - c.left, top: r.top - c.top, bottom: r.bottom - c.top }; }
let resizeT = 0;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { fitCards(); paint(); glass(); }, 120); });
// The cards never reach under the glass bar (D-365): when what is open in them (the words being typed) is taller than
// the room above the bar, they scroll instead. Only then, so the cards' shadows stay as they are otherwise.
function fitCards() {
  const c = $("cards"), nav = document.querySelector(".nav");
  if (!c) return;
  if (!nav || c.hidden || getComputedStyle(c).position !== "absolute") { c.classList.remove("tall"); c.style.removeProperty("max-height"); return; }
  const room = Math.floor(nav.getBoundingClientRect().top - 16 - c.getBoundingClientRect().top);
  const tall = room > 120 && c.scrollHeight > room;
  c.classList.toggle("tall", tall);
  if (tall) c.style.maxHeight = `${room}px`; else c.style.removeProperty("max-height");
}
if (typeof ResizeObserver === "function") new ResizeObserver(() => fitCards()).observe($("cards"));

// Glass that bends what is behind it (the technique from the design): a displacement map
// for each floating piece. Off with reduced transparency, where the pieces are solid instead.
let glassId = 0;
function glass() {
  const solid = reducedGlass.matches || params.get("solid") === "1";
  app.classList.toggle("solid", solid);
  const defs = $("glass-defs");
  defs.replaceChildren();
  if (solid) { for (const e of document.querySelectorAll(".glass")) e.style.backdropFilter = ""; return; }
  for (const e of document.querySelectorAll(".glass")) {
    const w = e.offsetWidth, h = e.offsetHeight;
    if (!w || !h) continue;
    const big = e.id === "lens", bevel = big ? 22 : 24, E = big ? 24 : 30, mag = big ? 0.2 : 0;
    const r = Math.min(parseFloat(getComputedStyle(e).borderTopLeftRadius) || 0, w / 2, h / 2);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d"), d = x.createImageData(w, h), S = E + mag * Math.max(w, h) / 2;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const px = i + 0.5 - w / 2, py = j + 0.5 - h / 2, qx = Math.abs(px) - (w / 2 - r), qy = Math.abs(py) - (h / 2 - r);
      let nx = 0, ny = 0, sd;
      if (qx > 0 && qy > 0) { const len = Math.hypot(qx, qy) || 1; sd = len - r; nx = qx / len; ny = qy / len; } else if (qx > qy) { sd = qx - r; nx = 1; } else { sd = qy - r; ny = 1; }
      const t = Math.min(1, Math.max(0, 1 + sd / bevel)), m = 1 - Math.sqrt(1 - t * t), k = (j * w + i) * 4;
      d.data[k] = 128 - 127 * (m * nx * Math.sign(px) * E + mag * px) / S; d.data[k + 1] = 128 - 127 * (m * ny * Math.sign(py) * E + mag * py) / S; d.data[k + 2] = 128; d.data[k + 3] = 255;
    }
    x.putImageData(d, 0, 0);
    const id = `g${glassId++}`, ns = "http://www.w3.org/2000/svg";
    const f = document.createElementNS(ns, "filter");
    for (const [k, v] of Object.entries({ id, x: 0, y: 0, width: w, height: h, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" })) f.setAttribute(k, v);
    const img = document.createElementNS(ns, "feImage");
    for (const [k, v] of Object.entries({ href: c.toDataURL(), x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "m" })) img.setAttribute(k, v);
    const map = document.createElementNS(ns, "feDisplacementMap");
    for (const [k, v] of Object.entries({ in: "SourceGraphic", in2: "m", scale: 2 * S, xChannelSelector: "R", yChannelSelector: "G" })) map.setAttribute(k, v);
    f.append(img, map); defs.append(f);
    e.style.backdropFilter = `${big ? "blur(0.5px) " : "blur(2px) "}url(#${id}) saturate(1.25)`;
  }
}
reducedGlass.addEventListener?.("change", glass);

// The window around the page (Windows app, D-331): it asks for a fresh read when it is shown again, and
// tells what only it knows: its version, whether it starts with Windows, what an update check found (D-332).
let hostInfo = null, updateSaid = null;
if (host) {
  host.addEventListener("message", (e) => {
    const m = e.data ?? {};
    if (m.type === "refresh") load();
    else if (m.type === "host") {
      hostInfo = m;
      // A Mac window's see-through title bar: the page keeps its height free for the window's buttons (D-388).
      document.documentElement.style.setProperty("--win-top", `${Math.max(0, Math.min(60, Number(m.top) || 0))}px`);
      if (page === "settings") renderSheet();
    }
    // The Mac app makes the report in the background and says when it is on the clipboard.
    else if (m.type === "copied") toast("Copied. Paste it where you ask for help; nothing was sent.");
    else if (m.type === "update") { updateSaid = m; if (page === "settings") renderSheet(); }
    // The window's own menu (a Mac's Cmd+comma opens Settings, D-382): only the pages the bar has.
    else if (m.type === "go" && barPages().includes(m.page) && !panel) go(m.page);
  });
  host.postMessage({ type: "ready" });
}

await load();
schedule(); tickClock();
// Shown once, until Done is pressed: not in the small panel by the clock.
// A Mac asks whether cli-baton's notifications may show at the end of the welcome, or, for someone who set cli-baton
// up in the terminal and never sees it, the first time the window shows its page (the app asks once, D-396).
if (!panel && !offline) { await loadSetup(); if (setupInfo && !setupInfo.error && !setupInfo.seen) go("first"); else if (setupInfo && !setupInfo.error) host?.postMessage({ type: "notifications-ask" }); }
document.fonts?.ready.then(glass);
