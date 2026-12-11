// Live page: sport tabs, week strip + calendar, fetching and refresh.
// Card building lives in cards.js.

// How often today's scores refresh: fast while a game is on (or about to
// start), slow otherwise. Only leagues with a game on get the fast refresh.
const LIVE_MS = 5000;
const IDLE_MS = 60000;
const BACKOFF_MS = 30000; // cool down if ESPN errors or rate-limits
// Which leagues a tab shows. "all" (Home) = every league turned on in settings.
const enabledLeagues = () => SETTINGS.order.filter((k) => SETTINGS.leagues.includes(k)); // your order
const leaguesFor = (v) => (v === "all" ? enabledLeagues() : [v]);
const isView = (v) => v === "all" || enabledLeagues().includes(v);

const $ = (id) => document.getElementById(id);
const main = $("main");
const dateFull = $("date-full");
const calWrap = $("date-center"); // ‹ date › and the calendar pop-up under it
const cal = $("cal");
const leagueBtn = $("league-btn");
const leagueMenu = $("league-menu");

// Tab: from the link (#nba) if there is one, else the last one picked, else All
// Tab: from an old link with #nba if there is one, else the last one picked,
// else All. The address itself stays plain (no #…).
let view = [location.hash.slice(1), savedView()].find(isView) || "all";
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
// (Settings' reload button opens ?r=…, past every cache: the address stays plain)
if (/[?&]r=/.test(location.search)) history.replaceState(null, "", location.pathname);
let filter = null;    // "live" | "close" | "later" | "final" | null: one at a time
let day = startOfDay(new Date());
let calMonth = null;  // first day of the month shown in the calendar
let last = {};        // last good games per league, so a failed refresh keeps the old cards
let requestId = 0;    // ignore responses from a day/tab the user already left
let timer = null;
let busy = new Set(); // leagues with a game on right now (refreshed every 5s)
let fetchedAt = {};   // league → when its scores were last fetched
let hadError = false; // last refresh hit a failed/declined request → back off

// ---------- dates ----------
function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}
function sameDay(a, b) {
  return a.getTime() === b.getTime();
}
function isToday(d) {
  return sameDay(d, startOfDay(new Date()));
}
function yyyymmdd(d) {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}${m}${dd}`;
}
function fromYmd(s) {
  return new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
}

// ---------- league button + menu ----------
// The league you're on is a glass pill in the date row (its logo + short name).
// Clicking it grows it into a vertical menu (like the Apple Sports prototype):
// every league turned on in settings, always in the same order, the one you're
// on highlighted, and a gear for Settings. Picking one, a click outside, or Esc
// closes it.
const espnImg = (path) => `https://a.espncdn.com/combiner/i?img=${path}&w=96&h=96`; // ESPN's resizer: small, sharp
const LEAGUE_LOGO = {
  nba: espnImg("/i/teamlogos/leagues/500/nba.png"),
  nfl: espnImg("/i/teamlogos/leagues/500/nfl.png"),
  mlb: espnImg("/i/teamlogos/leagues/500/mlb.png"),
  ufc: espnImg("/i/teamlogos/leagues/500/ufc.png"),
  ncaab: espnImg("/redesign/assets/img/icons/NCAASports_MensBasketball.png"),
  ncaaf: espnImg("/redesign/assets/img/icons/NCAASports_Football.png"),
};
// Home (the "all" view: every league together): a house
const ALL_ICON = `<svg class="lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 19.5v-9L12 3.5l8.5 7v9a1 1 0 0 1-1 1h-5v-6h-5v6h-5a1 1 0 0 1-1-1z"/></svg>`; // (the walls go straight down from the roof's ends)
const GEAR_ICON = `<svg class="lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
// Search (search.js): a magnifier, at the top left of the league menu
const SEARCH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>`;
// A team's logo by its ESPN id (the team lists have no logos): dark in dark mode
const teamLogo = (k, id) => smallLogo(`https://a.espncdn.com/i/teamlogos/${k === "ncaab" || k === "ncaaf" ? "ncaa" : k}/500/${id}.png`);
// Names that may not fit (data-full / data-short): the full name where it
// fits, else the short one ("Golden State Warriors" → "Warriors")
function fitShortNames(root) {
  const spans = [...root.querySelectorAll("[data-full]")];
  if (!spans.length || !root.offsetWidth) return;
  spans.forEach((el) => { el.textContent = el.dataset.full; });
  const over = spans.map((el) => el.scrollWidth > el.clientWidth + 0.5);
  spans.forEach((el, i) => { if (over[i]) el.textContent = el.dataset.short; });
}
const leagueIcon = (k) => (k === "all" ? ALL_ICON : `<img class="lg" data-lg="${k}" src="${LEAGUE_LOGO[k]}" alt="" onerror="this.remove()">`);
const leagueName = (k) => (k === "all" ? "Home" : LEAGUES[k].name);

// The league button / tab shows league k. When it changes, the old logo and
// name fade and slide out as the new ones slide in: from the right when you
// swiped to the next league (dir 1), from the left for the previous one
// (dir -1), or just a quick cross-fade (dir 0, picked from the menu).
const FACE_EASE = "cubic-bezier(0.25, 1, 0.5, 1)";
function renderLeagueBtn(k = view, dir = 0) {
  if (leagueBtn.dataset.k === k) return; // already showing it
  const first = !leagueBtn.dataset.k;
  leagueBtn.dataset.k = k;
  leagueBtn.querySelectorAll(".lb-old").forEach((f) => f.remove()); // (rapid swipes: only one leaving)
  const old = leagueBtn.querySelector(".lb-face");
  const face = document.createElement("span");
  face.className = "lb-face";
  face.innerHTML = `${leagueIcon(k)}<span>${leagueName(k)}</span>`;
  if (first || !old || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    leagueBtn.replaceChildren(face);
    return;
  }
  // The old one stays exactly where it was, on top, while it leaves (.lb-old:
  // taken out of the row, it keeps its place there with no position read, so
  // a swipe's release never waits on a layout)
  old.classList.add("lb-old");
  leagueBtn.append(face);
  const dx = dir * 12;
  const outAnim = old.animate(
    [{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translate3d(${-dx}px, 0, 0) scale(0.92)` }],
    { duration: 130, easing: FACE_EASE, fill: "forwards" },
  );
  outAnim.finished.then(() => old.remove(), () => old.remove());
  face.animate(
    [{ opacity: 0, transform: `translate3d(${dx}px, 0, 0) scale(0.92)` }, { opacity: 1, transform: "none" }],
    { duration: 190, easing: FACE_EASE },
  );
}
// Every league's logo, loaded and decoded early, so a new one shows at once
setTimeout(() => {
  for (const url of Object.values(LEAGUE_LOGO)) {
    const img = new Image();
    img.src = url;
    img.decode?.().catch(() => {});
  }
}, 1000);
const FS_ENTER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-6 6M10 20H4v-6M4 20l6-6"/></svg>`;
const FS_EXIT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6"/></svg>`;
const fsSupported = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
const isNativeFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
let fsMode = false;
const isFullscreen = () => fsMode || isNativeFullscreen();
function setFsMode(on, syncNative = true) {
  fsMode = !!on;
  document.body.classList.toggle("fs-mode", fsMode);
  if (!fsMode) document.body.classList.remove("fs-top", "fs-bot");
  if (syncNative && fsSupported()) {
    if (fsMode && !isNativeFullscreen()) {
      (document.documentElement.requestFullscreen?.() || document.documentElement.webkitRequestFullscreen?.())?.catch?.(() => {});
    } else if (!fsMode && isNativeFullscreen()) {
      (document.exitFullscreen?.() || document.webkitExitFullscreen?.())?.catch?.(() => {});
    }
  }
  if (leagueMenuOpen()) renderLeagueMenu();
  requestAnimationFrame(() => placeBubble(true));
}
function toggleFullscreen() {
  setFsMode(!isFullscreen(), true);
}
for (const ev of ["fullscreenchange", "webkitfullscreenchange"]) {
  document.addEventListener(ev, () => {
    const native = isNativeFullscreen();
    if (native !== fsMode) setFsMode(native, false);
  });
}
// Hover near top / bottom edges in fullscreen mode reveals header / bottom nav
// immediately as overlays and hides them the instant the cursor leaves
document.addEventListener("pointermove", (e) => {
  if (!fsMode || e.pointerType === "touch") return;
  const keepTop = leagueMenuOpen() || settingsWanted || cal.classList.contains("open");
  const topShown = document.body.classList.contains("fs-top");
  const wantTop = keepTop || (topShown ? (e.clientY <= topEl.offsetHeight || topEl.contains(e.target)) : e.clientY <= 48);
  document.body.classList.toggle("fs-top", wantTop);

  const botShown = document.body.classList.contains("fs-bot");
  const wantBot = botShown ? (tabbarEl.contains(e.target) || e.clientY >= innerHeight - 24) : e.clientY >= innerHeight - 64;
  document.body.classList.toggle("fs-bot", wantBot);
}, { passive: true });
document.addEventListener("pointerleave", () => {
  if (!fsMode) return;
  if (!(leagueMenuOpen() || settingsWanted || cal.classList.contains("open"))) document.body.classList.remove("fs-top");
  document.body.classList.remove("fs-bot");
});

// Touch fullscreen exit handle: a subtle top-center grabber pill that exits
// fullscreen on tap or downward drag
const fsGrab = Object.assign(document.createElement("button"), {
  className: "fs-grab",
  type: "button",
  innerHTML: "<i></i>",
});
fsGrab.setAttribute("aria-label", "Exit full screen");
document.body.append(fsGrab);
let fsDrag = null, fsSwallow = false;
fsGrab.addEventListener("pointerdown", (e) => {
  if (!fsMode || e.button > 0) return;
  fsDrag = { y: e.clientY, t: e.timeStamp, moved: false };
  fsGrab.setPointerCapture?.(e.pointerId);
});
fsGrab.addEventListener("pointermove", (e) => {
  if (!fsDrag) return;
  const dy = Math.max(0, e.clientY - fsDrag.y);
  if (!fsDrag.moved && dy < 4) return;
  fsDrag.moved = true;
  fsGrab.classList.add("dragging");
  fsGrab.style.setProperty("--fs-dy", `${Math.min(dy * 0.45, 24)}px`);
});
const endFsDrag = (e) => {
  if (!fsDrag) return;
  const { y, t, moved } = fsDrag;
  fsDrag = null;
  fsGrab.classList.remove("dragging");
  fsGrab.style.removeProperty("--fs-dy");
  if (!moved) return; // tap handled by click
  fsSwallow = true;
  setTimeout(() => (fsSwallow = false), 0);
  const dy = Math.max(0, e.clientY - y), v = dy / Math.max(1, e.timeStamp - t);
  if (dy >= 28 || (dy > 14 && v > 0.35)) setFsMode(false);
};
fsGrab.addEventListener("pointerup", endFsDrag);
fsGrab.addEventListener("pointercancel", endFsDrag);
fsGrab.addEventListener("click", () => {
  if (fsSwallow) { fsSwallow = false; return; }
  if (fsMode) setFsMode(false);
});

function renderLeagueMenu() {
  // Always the same order; the league you're on is highlighted. Search on top
  // left, Fullscreen + Gear on top right. Your favorite teams under the
  // leagues (each opens its team page).
  const fs = isFullscreen();
  const fsBtn = `<button class="lg-gear lg-fs" data-fullscreen aria-label="${fs ? "Exit full screen" : "Full screen"}" title="${fs ? "Exit full screen (F)" : "Full screen (F)"}">${fs ? FS_EXIT_ICON : FS_ENTER_ICON}</button>`;
  const favs = SETTINGS.favorites
    .map(({ league: k, id }) => [k, id, LEAGUES[k] && !LEAGUES[k].fights ? teamById(k, id) : null])
    .filter(([, , t]) => t);
  leagueMenu.innerHTML =
    `<div class="lg-top"><button class="lg-gear lg-search" data-search aria-label="Search" title="Search">${SEARCH_ICON}</button><div class="lg-actions">${fsBtn}<button class="lg-gear" data-settings aria-label="Settings" title="Settings">${GEAR_ICON}</button></div></div>` +
    `<div class="lg-list">` +
    ["all", ...enabledLeagues()]
      .map((k) => `<button class="lg-item" data-view="${k}"${k === view ? ' aria-current="true"' : ""}>${leagueIcon(k)}<span>${leagueName(k)}</span></button>`)
      .join("") +
    `</div>` +
    (favs.length
      ? `<div class="lg-list lg-favs" aria-label="Favorite teams">` +
        favs.map(([k, id, t]) => `<button class="lg-item" data-team="${k}:${escText(id)}"><img class="lg" src="${teamLogo(k, id)}" alt="" onerror="logoFailed(this)"><span data-full="${escText(t[2])}" data-short="${escText(t[3] || t[2])}">${escText(t[2])}</span></button>`).join("") +
        `</div>`
      : "");
  fitShortNames(leagueMenu);
}
const leagueMenuOpen = () => leagueBtn.getAttribute("aria-expanded") === "true";
// Start it at the button's exact size, so it looks like the button growing
function sizeMenuToButton() {
  if (!leagueMenu.offsetWidth || !leagueMenu.offsetHeight) return;
  leagueMenu.style.setProperty("--from-sx", leagueBtn.offsetWidth / leagueMenu.offsetWidth);
  leagueMenu.style.setProperty("--from-sy", leagueBtn.offsetHeight / leagueMenu.offsetHeight);
}
function openLeagueMenu() {
  if (settingsWanted) closeSettings();
  renderLeagueMenu();
  // (the team lists name your favorites: if they're still loading, the
  // favorites join the menu when they arrive)
  if (!teamsReady() && SETTINGS.favorites.length) loadTeams().then(() => { if (leagueMenuOpen() && teamsReady()) renderLeagueMenu(); });
  sizeMenuToButton();
  void leagueMenu.offsetWidth;
  leagueMenu.classList.add("is-open");
  leagueBtn.setAttribute("aria-expanded", "true");
}
function closeLeagueMenu() {
  sizeMenuToButton(); // shrinks back into the button
  leagueMenu.classList.remove("is-open");
  leagueBtn.setAttribute("aria-expanded", "false");
}
// Phones (under 700px): the filters are a tab bar at the bottom (Games ·
// Live · Close · Later · Final).
const tabBar = matchMedia("(max-width: 699.98px)"); // (the same width as in style.css)

// One bubble behind the active filter (Games when none is on), sliding from
// tab to tab: in the header and in the phone tab bar alike.
const tabbarEl = $("tabbar");
const filterRow = tabbarEl.querySelector(".date-left");
const bubble = document.createElement("span");
bubble.className = "tab-bubble";
filterRow.prepend(bubble);
let bubbleRaf = 0;
// Runs fn once the next frame is out: a slide set off now starts at once,
// and the heavier redraw that goes with it comes a frame later
const afterFrame = (fn) => requestAnimationFrame(() => setTimeout(fn, 0));
function placeBubble(snap = false) {
  const active = filterRow.querySelector(".live-toggle.on") || $("games-btn");
  if (!active || !active.offsetWidth) return; // (not laid out yet)
  // Batch layout reads before style writes (and ignore :active scale transforms)
  const x = active.offsetLeft, y = active.offsetTop, w = active.offsetWidth, h = active.offsetHeight;
  if (snap) {
    bubble.classList.remove("ready");
    cancelAnimationFrame(bubbleRaf);
  }
  // Appears in place the first time (or on snap); slides on user tab switches
  slideThumb(bubble, { x, y, w, h }, bubble.classList.contains("ready"));
  if (!bubble.classList.contains("ready")) {
    cancelAnimationFrame(bubbleRaf);
    bubbleRaf = requestAnimationFrame(() => {
      bubbleRaf = requestAnimationFrame(() => bubble.classList.add("ready"));
    });
  }
}
// Snap silently when layout/fonts resize the filter row (never slide after paint)
const bubbleSizer = new ResizeObserver(() => placeBubble(true));
bubbleSizer.observe(filterRow, { box: "border-box" });
filterRow.querySelectorAll(".live-toggle").forEach((b) => bubbleSizer.observe(b, { box: "border-box" }));
tabBar.addEventListener("change", () => placeBubble(true));
document.fonts?.ready.then(() => placeBubble(true));
leagueBtn.onclick = () => (leagueMenuOpen() ? closeLeagueMenu() : openLeagueMenu());
leagueMenu.onclick = (e) => {
  const b = e.target.closest("[data-view], [data-settings], [data-fullscreen], [data-search], [data-team]");
  if (!b) return;
  // Picking anything closes it: first, so its size is read before the new
  // league's colors change every style on the page (no forced restyle)
  closeLeagueMenu();
  if (b.dataset.view && b.dataset.view !== view) applyTheme(b.dataset.view);
  if ("search" in b.dataset) return openSearch({ focus: true });
  // (on the search page: a league, or Settings, leaves it)
  if (searchIsOpen() && (b.dataset.view || "settings" in b.dataset)) {
    if (b.dataset.view) return leaveSearchFor(b.dataset.view);
    return exitSearch(openSettings);
  }
  if (b.dataset.team) {
    const [k, id] = b.dataset.team.split(":");
    return ensureTeamModule().then(() => typeof openTeamRoot === "function" && openTeamRoot(id, k));
  }
  if ("fullscreen" in b.dataset) return toggleFullscreen();
  if ("settings" in b.dataset) return openSettings();
  // (the menu starts closing and the colors fading this frame; the league's
  // games are drawn the next, so neither waits on the redraw)
  const v = b.dataset.view;
  if (v && v !== view) afterFrame(() => { if (v !== view) setView(v); });
};
document.addEventListener("pointerdown", (e) => {
  if (leagueMenuOpen() && !leagueMenu.contains(e.target) && !leagueBtn.contains(e.target)) closeLeagueMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (leagueMenuOpen()) return closeLeagueMenu();
    if (fsMode && !document.body.classList.contains("game-open") && !settingsWanted && !cal.classList.contains("open") && !cardMenuOpen()) {
      setFsMode(false);
    }
  }
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.target.closest?.("input, textarea, select, [contenteditable]")) {
    if (e.key === "f" || e.key === "F") toggleFullscreen();
    else if (e.key === "a" || e.key === "A" || e.key === "d" || e.key === "D") {
      if (document.body.classList.contains("sheet-open") || leagueMenuOpen() || cardMenuOpen() || settingsWanted || cal.classList.contains("open")) return;
      const tabs = dialTabs();
      const cur = Math.max(0, tabs.findIndex((b) => b.classList.contains("on")));
      const next = tabs[cur + (e.key === "a" || e.key === "A" ? -1 : 1)];
      if (next) {
        e.preventDefault();
        pickTab(next);
      }
    }
  }
});
// ← / → change the league, in the league menu's order, with Search before
// Home (not with a game or team open: there they move between games, game.js).
// In the search field they move its cursor, unless it's empty.
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const t = e.target;
  if (t.closest?.("textarea, select, [contenteditable]") || (t.closest?.("input") && !(t.id === "search-input" && !t.value))) return;
  if (document.body.classList.contains("game-open") || cardMenuOpen() || settingsWanted || cal.classList.contains("open")) return;
  const views = ["search", "all", ...enabledLeagues()];
  const cur = searchIsOpen() ? 0 : views.indexOf(view);
  const next = views[cur + (e.key === "ArrowLeft" ? -1 : 1)];
  e.preventDefault();
  if (!next) return;
  if (leagueMenuOpen()) closeLeagueMenu();
  if (next === "search") return openSearch({ focus: true });
  if (searchIsOpen()) return leaveSearchFor(next);
  if (next !== view) setView(next);
});

// The leagues with a theme (their accent: scoreboard.css). The status bar
// takes the page's top color (--page-top: the gray with a hint of the
// league's accent), as a hex: pageTop(league). CSS mixes it (color-mix), so
// it's read off a hidden probe in that league's theme and turned into a hex
// with a 1px canvas; cached per mode, cleared when the mode changes.
const THEME_COLOR = { all: 1, nba: 1, nfl: 1, mlb: 1, ncaab: 1, ncaaf: 1, ufc: 1 };
let pageTopCache = new Map(), topProbe = null, topCtx = null;
function pageTop(key = activeTheme) {
  const k = THEME_COLOR[key] ? key : "all";
  let hex = pageTopCache.get(k);
  if (hex) return hex;
  if (!topProbe) {
    topProbe = document.createElement("div");
    topProbe.className = "theme-fade"; // (carries a league's accent and tint, like the fade layers)
    topProbe.setAttribute("aria-hidden", "true");
    topProbe.style.cssText = "position:fixed;width:0;height:0;background-color:var(--page-top)";
    document.body.append(topProbe);
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    topCtx = c.getContext("2d", { willReadFrequently: true });
  }
  topProbe.dataset.theme = k;
  topCtx.clearRect(0, 0, 1, 1);
  topCtx.fillStyle = "#000";
  topCtx.fillStyle = getComputedStyle(topProbe).backgroundColor;
  topCtx.fillRect(0, 0, 1, 1);
  const [r, g, b] = topCtx.getImageData(0, 0, 1, 1).data;
  hex = "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  pageTopCache.set(k, hex);
  return hex;
}
let activeTheme = null;
let bgFadeEl = null, topFadeEl = null, themeFadeAnims = [];
function ensureThemeFades() {
  if (bgFadeEl) return;
  bgFadeEl = document.createElement("div");
  bgFadeEl.className = "theme-fade bg-fade";
  bgFadeEl.setAttribute("aria-hidden", "true");
  document.body.prepend(bgFadeEl);
  topFadeEl = document.createElement("div");
  topFadeEl.className = "theme-fade top-fade";
  topFadeEl.setAttribute("aria-hidden", "true");
  $("top")?.prepend(topFadeEl);
}
// Every layer that carries the other league's colors during a blend: the
// page's, the header's, and the pinned section headers' (.title-fade). They
// all move together, so a pinned section header never shows as a band of
// the old color over a background that's already changing.
function fadeLayers() {
  return bgFadeEl ? [bgFadeEl, topFadeEl, ...main.querySelectorAll(".title-fade")] : [];
}
function setFade(theme, opacity, transition) {
  for (const el of fadeLayers()) {
    if (theme !== undefined) el.dataset.theme = theme;
    if (transition !== undefined) el.style.transition = transition;
    if (opacity !== undefined) el.style.opacity = opacity;
  }
}
function clearThemeBlend() {
  for (const a of themeFadeAnims) a.cancel();
  themeFadeAnims = [];
  setFade(undefined, "", "");
}
function darkenHex(hex, factor = 0.2) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * factor);
  const g = Math.round(((n >> 8) & 255) * factor);
  const b = Math.round((n & 255) * factor);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
// A color part way from one to another (t: 0 → 1)
function mixHex(a, b, t) {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  const ch = (s) => Math.round(((x >> s) & 255) + (((y >> s) & 255) - ((x >> s) & 255)) * t);
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, "0")).join("")}`;
}
// iOS fades its status bar to a new color over ~100ms after a short wait
// (measured with the game sheet's scrim): page color fades use the same
const STATUS_FADE_MS = 100, STATUS_FADE_DELAY = 28;
let lastMetaThemeColor = null;
// themeKey: a league ("nba"), or an exact color ("#1a2b3c") mid-swipe
function syncThemeColor(themeKey) {
  const dark = document.body.classList.contains("sheet-open");
  const base = themeKey?.[0] === "#" ? themeKey : pageTop(themeKey || activeTheme);
  const color = dark ? darkenHex(base, 0.2) : base;
  if (color === lastMetaThemeColor) return;
  lastMetaThemeColor = color;
  // Replace <meta name="theme-color"> cleanly (insert new before removing old) so
  // iOS 15-18 Safari & PWA always repaint the status bar / Dynamic Island chrome immediately.
  const oldMeta = document.querySelector('meta[name="theme-color"]');
  if (oldMeta) {
    const fresh = document.createElement("meta");
    fresh.name = "theme-color";
    fresh.content = color;
    oldMeta.before(fresh);
    oldMeta.remove();
  }
}
// ---------- light / dark ----------
// Settings → Appearance: System, Light or Dark (localStorage "colorMode";
// none for System). Light
// and Dark each in its style: Light Style (Light, or Dim: a darker light
// mode; "lightStyle") and Dark Style (Dark, or Black: near black; "darkStyle").
// html[data-mode] is the result: light, dim, dark or black.
// index.html sets it before the page draws; this keeps it current.
const MODE_KEY = "colorMode", LIGHT_STYLE_KEY = "lightStyle", DARK_STYLE_KEY = "darkStyle";
const systemLight = matchMedia("(prefers-color-scheme: light)");
const readKey = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const writeKey = (k, v, dflt) => { try { v === dflt ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
// (older saves kept the style in colorMode: "dim" → Light + Dim, "black" → Dark + Black;
// Classic, since removed (or a Dark Style of "classic") → Dark)
{
  const m = readKey(MODE_KEY);
  if (m === "dim") { writeKey(LIGHT_STYLE_KEY, "dim"); writeKey(MODE_KEY, "light"); }
  else if (m === "black") { writeKey(DARK_STYLE_KEY, m); writeKey(MODE_KEY, "dark"); }
  if (readKey(DARK_STYLE_KEY) === "classic") { writeKey(DARK_STYLE_KEY, "dark", "dark"); writeKey(MODE_KEY, "dark"); }
  if (readKey(MODE_KEY) === "classic") writeKey(MODE_KEY, "dark");
}
function modePref() { const m = readKey(MODE_KEY); return m === "light" || m === "dark" ? m : "system"; }
function lightStylePref() { return readKey(LIGHT_STYLE_KEY) === "dim" ? "dim" : "light"; }
function darkStylePref() { return readKey(DARK_STYLE_KEY) === "black" ? "black" : "dark"; }
function applyMode() {
  const pref = modePref();
  const light = pref === "system" ? systemLight.matches : pref === "light";
  const mode = light ? lightStylePref() : darkStylePref();
  const root = document.documentElement;
  if (root.dataset.mode !== mode) {
    root.dataset.mode = mode;
    fixLogos();
  }
  pageTopCache.clear();
  syncThemeColor();
  for (const b of document.querySelectorAll("#mode-seg [data-mode]")) b.setAttribute("aria-checked", String(b.dataset.mode === pref));
  for (const b of document.querySelectorAll("#light-style-seg [data-style]")) b.setAttribute("aria-checked", String(b.dataset.style === lightStylePref()));
  for (const b of document.querySelectorAll("#dark-style-seg [data-style]")) b.setAttribute("aria-checked", String(b.dataset.style === darkStylePref()));
}
function setModePref(pref) {
  writeKey(MODE_KEY, pref, "system");
  applyMode();
}
systemLight.addEventListener("change", applyMode);

// ---------- card size ----------
// Settings → Card Size: html[data-card-size] (index.html sets it before the
// page draws; localStorage "cardSize"). Default is the grid as designed.
// Small: the cards of a 393px phone (175px, so under 265px they take the
// compact phone design: scoreboard.css @container) at any window width, as
// many columns as fit. Large aims for 480px cards, never over 1.5× that.
// Phones: Small and Default keep their 2 columns, Large goes to one. Not in
// the side panel beside an open game (its own columns).
const sidePanelMQ = matchMedia("(min-width: 700px)"); // an open game sits beside the cards (game.css)
const SIZE_KEY = "cardSize", SIZE_MIN = 175; // (not CARD_MIN: game.js has one, and the files share one scope)
const SIZE_AIM = { small: SIZE_MIN, large: 480 };
function cardSizePref() {
  try { const z = localStorage.getItem(SIZE_KEY); return z in SIZE_AIM ? z : "default"; } catch { return "default"; }
}
function sizeColumns() {
  const aim = SIZE_AIM[cardSizePref()];
  const grid = main.querySelector(".grid");
  if (!aim || !grid || (document.body.classList.contains("game-open") && sidePanelMQ.matches)) return; // (under 700px the game is a sheet over the cards: they keep their size)
  const w = grid.clientWidth, gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
  if (!w) return;
  const fit = (cw) => (w + gap) / (cw + gap); // how many cards of width cw fit
  const cols = Math.max(1, Math.min(Math.floor(fit(SIZE_MIN)), Math.max(Math.round(fit(aim)), Math.ceil(fit(aim * 1.5) - 0.001))));
  if (main.style.getPropertyValue("--size-cols") !== String(cols)) {
    main.style.setProperty("--size-cols", cols);
    fitWhenLabels(main);
  }
}
function setCardSize(z) {
  try { z === "default" ? localStorage.removeItem(SIZE_KEY) : localStorage.setItem(SIZE_KEY, z); } catch {}
  const root = document.documentElement;
  if (z === "default") delete root.dataset.cardSize;
  else root.dataset.cardSize = z;
  for (const b of document.querySelectorAll("#size-seg [data-size]")) b.setAttribute("aria-checked", String(b.dataset.size === z));
  main.style.removeProperty("--size-cols");
  sizeColumns();
  fitWhenLabels(main);
  dispatchEvent(new Event("resize")); // (whatever measures the page measures it again)
}
$("size-seg")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-size]");
  if (b) setCardSize(b.dataset.size);
});
for (const b of document.querySelectorAll("#size-seg [data-size]")) b.setAttribute("aria-checked", String(b.dataset.size === cardSizePref()));
new ResizeObserver(() => sizeColumns()).observe(main);
$("mode-seg")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]");
  if (b) setModePref(b.dataset.mode);
});
$("light-style-seg")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-style]");
  if (b) { writeKey(LIGHT_STYLE_KEY, b.dataset.style, "light"); applyMode(); }
});
$("dark-style-seg")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-style]");
  if (b) { writeKey(DARK_STYLE_KEY, b.dataset.style, "dark"); applyMode(); }
});
applyMode();

function setSheetOpen(open) {
  const on = !!open;
  // (the page's own background, behind iOS's status bar: set inline, as a
  // class on <html> restyled the whole page, ~8ms as a sheet starts to move)
  document.documentElement.style.backgroundColor = on && tabBar.matches ? "var(--sheet-dark-top)" : "";
  document.body.classList.toggle("sheet-open", on);
  syncThemeColor();
  // (its new colors resolved now, with the status bar's: a style flush only,
  // not a layout, which would lay out a sheet just built mid-tap)
  const topEl = $("top");
  if (topEl) void getComputedStyle(topEl).backgroundColor;
}
function applyTheme(v, { fade = true } = {}) {
  const t = THEME_COLOR[v] ? v : "all";
  const prev = activeTheme;
  if (prev === t) {
    if (!fade) clearThemeBlend();
    syncThemeColor(t);
    return;
  }
  activeTheme = t;
  const canFade = fade && prev && typeof reducedMotion === "function" && !reducedMotion();
  if (canFade) {
    ensureThemeFades();
    clearThemeBlend();
    setFade(prev);
  } else {
    clearThemeBlend();
  }
  document.documentElement.dataset.theme = t;
  syncThemeColor(t);
  if (canFade) {
    // The same timing as iOS's own status bar fade (a short wait, then 100ms
    // linear: like .gv-scrim), so the page and the status bar change together
    // instead of the page racing ahead of it
    const opts = { duration: STATUS_FADE_MS, delay: STATUS_FADE_DELAY, easing: "linear", fill: "backwards" };
    themeFadeAnims = fadeLayers().map((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], opts));
  }
}

function savedView() {
  try { return localStorage.getItem("view"); } catch { return null; }
}
// prefill: the new view's page, already on screen (a swipe just slid it in)
function setView(v, prefill = "", clearData = false) {
  view = v;
  enter = prefill ? null : { dx: 0 }; // (a swipe already slid it in)
  setTimeout(() => { try { localStorage.setItem("view", v); } catch {} }, 0); // remembered per browser (off critical frame)
  applyTheme(v, { fade: !prefill });
  renderLeagueBtn();
  if (leagueMenuOpen()) renderLeagueMenu();
  refreshAll(prefill, clearData);
}

// ---------- date title ----------
let shownToday = ""; // which day was "Today" when the title was last drawn (to notice midnight)
function showDay() {
  shownToday = yyyymmdd(new Date());
  renderDateTitle();
}

// "Wednesday, Nov 25"
// "Wednesday, Nov 25" — "Wed, Nov 25" on phones (under 480px), where the long
// form + the controls beside it don't fit.
const tiny = matchMedia("(max-width: 479.98px)");
const wideDesktopMQ = matchMedia("(min-width: 700px)");
// (short on phones, and on a narrow side panel with a game open: game.js)
const short = () => tiny.matches || (document.body.classList.contains("side-narrow") && document.body.classList.contains("game-open") && wideDesktopMQ.matches);
function renderDateTitle() {
  // Today reads "Today, Nov 28" instead of the weekday. Another year: the
  // date with its year and no weekday, "December 14, 2025" ("Dec 14, 2025"
  // on phones)
  dateFull.textContent = isToday(day)
    ? `Today, ${day.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
    : day.getFullYear() !== new Date().getFullYear()
      ? day.toLocaleDateString(undefined, { month: short() ? "short" : "long", day: "numeric", year: "numeric" })
      : day.toLocaleDateString(undefined, { weekday: short() ? "short" : "long", month: "short", day: "numeric" });
}
tiny.addEventListener("change", renderDateTitle);

function go(newDay) {
  const to = startOfDay(newDay);
  // (the new day's games drift in from the side you're heading: later from the right)
  enter = { dx: to > day ? 16 : to < day ? -16 : 0 };
  day = to;
  followsToday = isToday(day);
  if (filter && !isToday(day)) setFilter(null, true, false); // live games only exist today
  showDay();
  refreshAll("", true);
}

// ---------- calendar ----------
// Two views: the days of a month, or (click the "November 2026" title) a grid
// of months with ‹ year › to jump to any month/year.
let calMode = "days";

// ---------- your teams' game days (stars in the calendar) ----------
// Each favorite team's season schedule from ESPN (regular season + playoffs),
// as local dates ("20261204") per league. On All the calendar stars every
// favorite's game days; on a league (NBA…) only that league's. Saved on this
// device and refetched once a day, or when you change your favorites.
let favDays = {};    // league → Set of dates
let favDaysFor = ""; // which favorites (and day) favDays is for
function favDaysKey() {
  return "v2|" + yyyymmdd(new Date()) + "|" + SETTINGS.favorites.map((f) => `${f.league}:${f.id}`).join(",");
}
// Does one of your teams (in the league you're on) play on day d?
const favPlays = (d) => {
  const ymd = yyyymmdd(d);
  return (view === "all" ? enabledLeagues().map((k) => favDays[k]) : [favDays[view]]).some((days) => days?.has(ymd));
};
async function loadFavDays() {
  const key = favDaysKey();
  if (favDaysFor === key) return;
  favDaysFor = key;
  try {
    const saved = JSON.parse(localStorage.getItem("favDays"));
    if (saved?.key === key) {
      favDays = Object.fromEntries(Object.entries(saved.days).map(([k, v]) => [k, new Set(v)]));
      return;
    }
  } catch {}
  const days = {};
  let anyOk = !SETTINGS.favorites.length;
  await Promise.all(SETTINGS.favorites.flatMap(({ league, id }) => {
    const base = LEAGUES[league]?.api.replace(/\/scoreboard$/, `/teams/${id}/schedule`);
    if (!base) return [];
    return [base, `${base}?seasontype=3`].map(async (url) => { // regular season, then playoffs
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(url, { signal: ac.signal });
        if (!res.ok) return;
        anyOk = true;
        const data = await res.json();
        for (const ev of data.events || []) (days[league] ??= new Set()).add(yyyymmdd(new Date(ev.date)));
      } catch {} finally { clearTimeout(t); }
    });
  }));
  if (favDaysFor !== key) return; // favorites changed meanwhile
  if (!anyOk) { favDaysFor = ""; return; } // offline/failed: retry next time calendar opens
  favDays = days;
  try {
    localStorage.setItem("favDays", JSON.stringify({ key, days: Object.fromEntries(Object.entries(days).map(([k, v]) => [k, [...v]])) }));
  } catch {}
  if (!cal.hidden && calMode === "days") renderCal(); // stars in (calendar showing, even mid-open)
}

// ---------- UFC event days (dots in the calendar when UFC is selected) ----------
const ufcDays = new Map();    // year → Set of "YYYYMMDD"
const ufcLoading = new Set(); // years currently fetching
const ufcHasEvent = (d) => view === "ufc" && !!ufcDays.get(d.getFullYear())?.has(yyyymmdd(d));
async function loadUfcDays(year) {
  if (ufcDays.has(year) || ufcLoading.has(year)) return;
  const cacheKey = `ufcDays:${year}`;
  const todayKey = yyyymmdd(new Date());
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    if (saved?.day === todayKey && Array.isArray(saved.dates)) {
      ufcDays.set(year, new Set(saved.dates));
      if (!cal.hidden && calMode === "days" && view === "ufc") renderCal();
      return;
    }
  } catch {}
  ufcLoading.add(year);
  try {
    const res = await fetch(`${LEAGUES.ufc.api}?dates=${year}0101-${year}1231`);
    if (!res.ok) return;
    const data = await res.json();
    const dates = new Set();
    for (const ev of data.events || []) if (ev.date) dates.add(yyyymmdd(new Date(ev.date)));
    for (const c of data.leagues?.[0]?.calendar || []) {
      const raw = typeof c === "string" ? c : c.startDate || c.value;
      if (raw) { const dt = new Date(raw); if (!isNaN(dt)) dates.add(yyyymmdd(dt)); }
    }
    ufcDays.set(year, dates);
    try { localStorage.setItem(cacheKey, JSON.stringify({ day: todayKey, dates: [...dates] })); } catch {}
    if (!cal.hidden && calMode === "days" && view === "ufc") renderCal();
  } catch {} finally {
    ufcLoading.delete(year);
  }
}

function renderCal() {
  if (calMode === "months") return renderMonths();
  const start = addDays(calMonth, -calMonth.getDay());
  if (view === "ufc") {
    const years = new Set([start.getFullYear(), addDays(start, 41).getFullYear()]);
    years.forEach((y) => loadUfcDays(y));
  }
  const title = calMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const today = startOfDay(new Date());
  let cells = "";
  for (let i = 0; i < 42; i++) { // always 6 rows, so the popover doesn't change height
    const d = addDays(start, i);
    const hasFav = favPlays(d);
    const hasUfc = !hasFav && ufcHasEvent(d);
    const cls = ["cal-day",
      d.getMonth() !== calMonth.getMonth() && "out",
      sameDay(d, today) && "is-today",
      sameDay(d, day) && "selected",
      hasFav && "fav",
      hasUfc && "has-ev"].filter(Boolean).join(" ");
    // A small gold star under the date when one of your teams plays; a dot for UFC event days
    const mark = hasFav ? CAL_STAR : hasUfc ? `<i class="cal-dot" aria-hidden="true"></i>` : "";
    const aria = hasFav ? `${d.getDate()}, your team plays` : hasUfc ? `${d.getDate()}, UFC event` : "";
    cells += `<button class="${cls}" data-date="${yyyymmdd(d)}"${aria ? ` aria-label="${aria}"` : ""}>${d.getDate()}${mark}</button>`;
  }
  cal.innerHTML = `
    <div class="cal-head">
      <button class="cal-nav" data-month="-1" aria-label="Previous month">${CAL_PREV}</button>
      <button class="cal-title" data-mode="months" aria-label="Pick month and year">${title}${CAL_CARET}</button>
      <button class="cal-nav" data-month="1" aria-label="Next month">${CAL_NEXT}</button>
    </div>
    <button class="cal-today" data-today>Today${RETURN_ICON}</button>
    <div class="cal-dows">${["S", "M", "T", "W", "T", "F", "S"].map((c) => `<span>${c}</span>`).join("")}</div>
    <div class="cal-grid">${cells}</div>`;
}

const CAL_CARET = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>`;
// The calendar's ‹ › are the same chevrons as the header's day arrows
const CAL_PREV = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>`;
const CAL_NEXT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 5.5 16 12l-6.5 6.5"/></svg>`;
// ↩ for the calendar's Today button: a line runs right along the top, curves
// down on the right, and the arrowhead points left at the bottom (one path, so
// no darker overlap)
const RETURN_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.25h1.5a4 4 0 0 1 0 8h-7M6 6.75 2.5 10.25 6 13.75"/></svg>`;
const CAL_STAR = STAR.replace('class="fav-star"', 'class="cal-star" aria-hidden="true"').replace(' aria-label="Favorite"', "");

function renderMonths() {
  const year = calMonth.getFullYear();
  const now = new Date();
  const months = Array.from({ length: 12 }, (_, m) => {
    const cls = ["cal-month",
      year === now.getFullYear() && m === now.getMonth() && "is-today",
      year === day.getFullYear() && m === day.getMonth() && "selected"].filter(Boolean).join(" ");
    const name = new Date(year, m, 1).toLocaleDateString(undefined, { month: "short" });
    return `<button class="${cls}" data-pick="${m}">${name}</button>`;
  }).join("");
  cal.innerHTML = `
    <div class="cal-head">
      <button class="cal-nav" data-year="-1" aria-label="Previous year">${CAL_PREV}</button>
      <button class="cal-title" data-mode="days" aria-label="Back to days">${year}</button>
      <button class="cal-nav" data-year="1" aria-label="Next year">${CAL_NEXT}</button>
    </div>
    <button class="cal-today" data-today>Today${RETURN_ICON}</button>
    <div class="cal-months">${months}</div>`;
}

let calCloseTimer = 0;
function openCal() {
  clearTimeout(calCloseTimer);
  loadFavDays(); // (stars appear once loaded, if they weren't already)
  calMonth = new Date(day.getFullYear(), day.getMonth(), 1);
  calMode = "days";
  renderCal();
  cal.hidden = false;
  void cal.offsetWidth;
  cal.classList.add("open");
  dateFull.setAttribute("aria-expanded", "true");
}
function closeCal() {
  clearTimeout(calCloseTimer);
  cal.classList.remove("open");
  dateFull.setAttribute("aria-expanded", "false");
  calCloseTimer = setTimeout(() => { if (!cal.classList.contains("open")) cal.hidden = true; }, 200);
}

// Touch: swipe the calendar left for the next month, right for the previous
// one (in the month picker: next / previous year), like its ‹ ›. The new one
// slides in from the side you swiped toward.
{
  let start = null;
  let swiped = false; // a swipe just ended: skip a tap that comes with it
  cal.addEventListener("touchstart", (e) => {
    swiped = false;
    const t = e.touches[0];
    // (from the very edge: the browser's back / forward, not a month)
    start = e.touches.length === 1 && !browserEdgeSwipe(t.clientX) ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  cal.addEventListener("touchend", (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x, dy = t.clientY - start.y;
    start = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < 1.5 * Math.abs(dy)) return; // a tap, or mostly up / down
    swiped = true;
    const n = dx < 0 ? 1 : -1;
    calMonth = calMode === "months"
      ? new Date(calMonth.getFullYear() + n, calMonth.getMonth(), 1)
      : new Date(calMonth.getFullYear(), calMonth.getMonth() + n, 1);
    renderCal();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cal.querySelector(".cal-grid, .cal-months")?.animate(
        [{ opacity: 0.3, transform: `translateX(${n * 24}px)` }, { opacity: 1, transform: "none" }],
        { duration: 220, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
      );
    }
  }, { passive: true });
  cal.addEventListener("click", (e) => {
    if (!swiped) return;
    swiped = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}
cal.onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.month) {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + Number(b.dataset.month), 1);
    renderCal();
  } else if (b.dataset.mode) {            // title: switch between days and months
    calMode = b.dataset.mode;
    renderCal();
  } else if (b.dataset.year) {            // ‹ › in the months view
    calMonth = new Date(calMonth.getFullYear() + Number(b.dataset.year), calMonth.getMonth(), 1);
    renderCal();
  } else if (b.dataset.pick) {            // a month → back to its days
    calMonth = new Date(calMonth.getFullYear(), Number(b.dataset.pick), 1);
    calMode = "days";
    renderCal();
  } else if (b.dataset.date) {
    go(fromYmd(b.dataset.date));
    closeCal();
  } else if ("today" in b.dataset) {
    go(new Date());
    closeCal();
  }
};
const toggleCal = () => (cal.classList.contains("open") ? closeCal() : openCal());
// The full date opens the calendar (click, or Enter/Space when focused)
dateFull.tabIndex = 0;
dateFull.setAttribute("role", "button");
dateFull.setAttribute("aria-label", "Pick a date");
dateFull.onclick = toggleCal;
dateFull.onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleCal(); }
};
document.addEventListener("pointerdown", (e) => {
  if (cal.classList.contains("open") && !calWrap.contains(e.target)) closeCal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && cal.classList.contains("open")) closeCal();
});

// ↑ / ↓ change the day: up the day before, down the day after (not while
// typing in a box, or with ⌘/Ctrl/Alt/Shift held; with a game open they move
// between games instead: game.js; not on the search page)
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  if (document.body.classList.contains("game-open") || searchIsOpen()) return;
  if (leagueMenuOpen() || cardMenuOpen() || settingsWanted || cal.classList.contains("open")) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  e.preventDefault();
  stepDay(e.key === "ArrowUp" ? -1 : 1);
});
// ‹ › beside the date (same as ↑ / ↓)
function stepDay(n) {
  go(addDays(day, n));
  syncCal();
}
function syncCal() {
  if (cal.classList.contains("open")) { // keep an open calendar in step
    calMonth = new Date(day.getFullYear(), day.getMonth(), 1);
    calMode = "days";
    renderCal();
  }
}

// ---------- settings ----------
// (opened from the league menu) League toggles decide which leagues show (and
// what All includes); favorites get the gold star, sort first, and — in
// college — show even when unranked.
const settingsPanel = $("settings");
const leagueToggles = $("league-toggles");
const favList = $("fav-list");
const teamSearch = $("team-search");
const teamResults = $("team-results");
const CHIP_STAR = STAR.replace("fav-star", "chip-star");
// The team lists (teams.js, ~26 KB) are only needed in settings, so they load
// the first time settings opens, or as soon as you point at / touch the gear,
// so they're usually ready by the time you click.
let teamsLoading = null;
function loadTeams() {
  teamsLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "teams.js?v=2"; // (bump when teams.js changes, or a cached old copy is used)
    s.onload = resolve;
    s.onerror = () => { teamsLoading = null; s.remove(); reject(); }; // try again next time
    document.head.append(s);
  });
  return teamsLoading.catch(() => {}); // offline: settings still open, just without team names
}
const teamsReady = () => typeof TEAMS !== "undefined";
const teamById = (k, id) => (teamsReady() ? TEAMS[k]?.find((t) => t[0] === id) : null);

function renderSettings() {
  leagueToggles.innerHTML = SETTINGS.order.map((k) => {
    const on = SETTINGS.leagues.includes(k);
    return `<button class="chip ${on ? "on" : ""}" data-league="${k}" data-key="${k}" aria-pressed="${on}">${LEAGUES[k].name}</button>`;
  }).join("");
  const favs = SETTINGS.favorites.map(({ league: k, id }) => {
    const t = teamById(k, id);
    return t ? `<div class="fav-chip" data-key="${k}:${id}">${CHIP_STAR}<b>${t[1]}</b><span data-full="${t[2]}" data-short="${t[3] || t[2]}">${t[2]}</span><small>${LEAGUES[k].name}</small>
      <button data-remove="${k}:${id}" aria-label="Unfollow ${t[2]}">×</button></div>` : "";
  });
  favList.innerHTML = favs.join("") || `<p class="hint">No favorites yet</p>`;
  fitFavNames();
  renderResults();
}
// A favorite's full name ("San Francisco 49ers") when it fits; when it would
// be cut off, its short name ("49ers"; a college's school, "Georgia"): the
// code beside it already says where it's from.
function fitFavNames() {
  if (settingsPanel.hidden || !favList.offsetWidth) return;
  const spans = [...favList.querySelectorAll("span[data-full]")];
  if (!spans.length) return;
  spans.forEach((el) => { el.textContent = el.dataset.full; });
  const over = spans.map((el) => el.scrollWidth > el.clientWidth + 0.5);
  spans.forEach((el, i) => { if (over[i]) el.textContent = el.dataset.short; });
}
new ResizeObserver(fitFavNames).observe(favList);

// Best matches first: team code starts with what you typed ("gs"), then a word in
// the name does ("war" → Warriors), then it's anywhere in the name ("dela-WAR-e").
const normSearch = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function matchRank(q, code, name) {
  if (code.toLowerCase().startsWith(q)) return 0;
  const n = normSearch(name);
  if (n.split(/[\s'.-]+/).some((w) => w.startsWith(q))) return 1;
  return n.includes(q) ? 2 : -1;
}
function renderResults() {
  const q = normSearch(teamSearch.value.trim());
  if (!q || !teamsReady()) { teamResults.innerHTML = ""; return; }
  const hits = [];
  for (const k of LEAGUE_ORDER) {
    for (const [id, code, name] of TEAMS[k] || []) {
      if (isFavorite(k, id)) continue;
      const rank = matchRank(q, code, name);
      if (rank >= 0) hits.push([k, id, code, name, rank]);
    }
  }
  hits.sort((a, b) => a[4] - b[4]); // stable: keeps league order within a tier
  teamResults.innerHTML = hits.slice(0, 8)
    .map(([k, id, code, name]) => `<button data-add="${k}:${id}"><b>${code}</b><span>${name}</span><small>${LEAGUES[k].name}</small></button>`)
    .join("") || `<p class="hint">No teams found</p>`;
}

function settingsChanged() {
  saveSettings();
  renderSettings();
  dayStore.clear(); // (games are read with the favorites marked: read again)
  setView(isView(view) ? view : "all", "", true); // re-renders the cards with the new favorites
}

settingsPanel.onclick = (e) => {
  if (justDragged) return; // the click that ends a drag isn't a tap
  const b = e.target.closest("button");
  if (!b) return;
  if ("close" in b.dataset) return closeSettings(); // the × at the top
  if (b.dataset.league) {
    const k = b.dataset.league;
    const on = SETTINGS.leagues.includes(k);
    if (on && SETTINGS.leagues.length === 1) return; // keep at least one league
    SETTINGS.leagues = on ? SETTINGS.leagues.filter((x) => x !== k) : [...SETTINGS.leagues, k];
  } else if (b.dataset.add) {
    const [k, id] = b.dataset.add.split(":");
    SETTINGS.favorites.push({ league: k, id });
    teamSearch.value = "";
  } else if (b.dataset.remove) {
    const [k, id] = b.dataset.remove.split(":");
    SETTINGS.favorites = SETTINGS.favorites.filter((f) => !(f.league === k && f.id === id));
  } else return;
  settingsChanged();
};
teamSearch.oninput = renderResults;

// ---------- drag to reorder (league chips, favorite teams) ----------
// Pointer events, so it works with a mouse and with touch (iPhone Safari has no
// HTML drag-and-drop for touch). Press and move a few pixels to start dragging
// — a plain tap still toggles/does nothing. The chip follows the pointer; other
// chips slide aside as it passes their middle; letting go saves the new order.
let justDragged = false;
function sortable(container, onReorder) {
  const vertical = container.dataset.axis === "y";
  let drag = null;
  container.addEventListener("pointerdown", (e) => {
    const item = e.target.closest("[data-key]");
    if (!item || e.button !== 0 || e.target.closest("[data-remove]")) return;
    drag = { item, id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false };
  });
  container.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { item } = drag;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
      const r = item.getBoundingClientRect();
      Object.assign(drag, { moved: true, grabX: drag.x0 - r.left, grabY: drag.y0 - r.top, baseLeft: r.left, baseTop: r.top });
      try { item.setPointerCapture(e.pointerId); } catch {} // keep getting moves even off the chip
      item.classList.add("dragging");
    }
    e.preventDefault();
    // Is the pointer over another chip? Move the dragged one before/after it.
    let over = null, overR = null;
    for (const el of container.querySelectorAll("[data-key]")) {
      if (el === item) continue;
      const r = el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        over = el; overR = r; break;
      }
    }
    if (over) {
      const after = vertical ? e.clientY > overR.top + overR.height / 2 : e.clientX > overR.left + overR.width / 2;
      const ref = after ? over.nextElementSibling : over;
      if (ref !== item && item.nextElementSibling !== ref) {
        slideOthers(container, item, () => container.insertBefore(item, ref));
        item.style.transform = "none";
        const nr = item.getBoundingClientRect();
        drag.baseLeft = nr.left;
        drag.baseTop = nr.top;
      }
    }
    // Keep the dragged chip under the pointer (zero forced layout unless reordered)
    item.style.transform = `translate3d(${e.clientX - drag.grabX - drag.baseLeft}px, ${e.clientY - drag.grabY - drag.baseTop}px, 0)`;
  });
  const end = () => {
    if (!drag) return;
    const { item, moved } = drag;
    drag = null;
    if (!moved) return;
    item.classList.remove("dragging");
    item.style.transform = "";
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
    onReorder([...container.querySelectorAll("[data-key]")].map((el) => el.dataset.key));
  };
  container.addEventListener("pointerup", end);
  container.addEventListener("pointercancel", end);
}
// Animate the other chips from their old spots to their new ones
function slideOthers(container, dragged, move) {
  const others = [...container.querySelectorAll("[data-key]")].filter((el) => el !== dragged);
  const before = new Map(others.map((el) => [el, el.getBoundingClientRect()]));
  move();
  for (const el of others) {
    const a = before.get(el), b = el.getBoundingClientRect();
    if (a.left !== b.left || a.top !== b.top) {
      el.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: "none" }],
        { duration: 160, easing: "ease-out" });
    }
  }
}
sortable(leagueToggles, (keys) => {
  SETTINGS.order = keys;
  settingsChanged();
});
sortable(favList, (keys) => {
  SETTINGS.favorites = keys.map((k) => {
    const [league, id] = k.split(":");
    return { league, id };
  });
  settingsChanged();
});

let settingsWanted = false; // open, or opening (the team list may still be loading)
let settingsCloseTimer = 0;
async function openSettings() {
  clearTimeout(settingsCloseTimer);
  settingsWanted = true;
  await loadTeams();
  if (!settingsWanted) return; // closed while loading
  renderSettings();
  settingsPanel.hidden = false;
  fitFavNames(); // (measured now it's shown: hidden, nothing has a width)
  void settingsPanel.offsetWidth;
  settingsPanel.classList.add("open");
  document.body.classList.add("settings-open");
}
function closeSettings() {
  clearTimeout(settingsCloseTimer);
  settingsWanted = false;
  settingsPanel.classList.remove("open");
  document.body.classList.remove("settings-open");
  settingsCloseTimer = setTimeout(() => { if (!settingsPanel.classList.contains("open")) settingsPanel.hidden = true; }, 200);
}
// Start loading the team list as soon as you reach for the league button
leagueBtn.addEventListener("pointerenter", loadTeams);
leagueBtn.addEventListener("pointerdown", loadTeams);
document.addEventListener("pointerdown", (e) => {
  if (settingsWanted && !settingsPanel.contains(e.target) && !leagueMenu.contains(e.target)) closeSettings();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && settingsWanted) closeSettings();
});

// ---------- data ----------
// A request that hangs (flaky Wi-Fi, a laptop waking from sleep) would hold up
// every refresh after it, so give up after 8s and keep the last scores.
const FETCH_TIMEOUT_MS = 8000;
let loadAbort = null;
// id: the refresh asking. A slow answer for a refresh that's been replaced
// (you've moved to another day or league since) mustn't overwrite the games
// kept for the one on screen: it's returned, not kept.
async function fetchLeague(key, id, parentSignal) {
  const abort = new AbortController();
  const onParent = () => abort.abort();
  parentSignal?.addEventListener("abort", onParent, { once: true });
  const timeout = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const { api, query } = LEAGUES[key];
    const res = await fetch(`${api}?dates=${yyyymmdd(day)}${query ? `&${query}` : ""}`, { cache: "no-store", signal: abort.signal, priority: "high" });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    const games = toGames(data.events, LEAGUES[key]);
    if (id !== requestId) return games;
    fetchedAt[key] = Date.now();
    storeDay(yyyymmdd(day), key, games);
    return (last[key] = games);
  } catch (err) {
    if (id !== requestId || parentSignal?.aborted) return last[key] || null;
    hadError = true;
    console.error(err);
    return last[key] || null;
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener("abort", onParent);
  }
}

// ---------- "Next game" (shown on today) ----------
// A game is on, or due to start within a minute (or late starting, up to 3h).
const isBusy = (games) => (games || []).some((g) => {
  const untilStart = g.start - Date.now();
  return g.phase === "in" || (g.phase === "pre" && untilStart < 60000 && untilStart > -3 * 3600000);
});
// Fetch a league again if it has a game on, or its scores are a minute old.
const stale = (key) => !last[key] || busy.has(key) || Date.now() - (fetchedAt[key] || 0) >= IDLE_MS - 1000;

// Background neighbor prefetching: keeps adjacent leagues warm in `last` for
// the active day so swiping left/right never slides in a blank screen or waits
// on the network. Scoped per dayKey so date changes cancel stale prefetches.
let prefetchAbort = null, prefetchDay = "", prefetchTimer = 0;
const prefetchInFlight = new Map(); // "dayKey:league" → Promise<games | null>
function resetPrefetch() {
  clearTimeout(prefetchTimer);
  prefetchAbort?.abort();
  prefetchAbort = null;
  prefetchInFlight.clear();
  prefetchDay = yyyymmdd(day);
}
function prefetchLeague(key) {
  const dayKey = yyyymmdd(day);
  if (!LEAGUES[key]) return Promise.resolve(null);
  if (last[key] && !stale(key)) return Promise.resolve(last[key]);
  const mapKey = `${dayKey}:${key}`;
  if (prefetchInFlight.has(mapKey)) return prefetchInFlight.get(mapKey);
  if (!prefetchAbort || prefetchDay !== dayKey) {
    prefetchAbort?.abort();
    prefetchAbort = new AbortController();
    prefetchDay = dayKey;
  }
  const { signal } = prefetchAbort;
  const { api, query } = LEAGUES[key];
  const p = fetch(`${api}?dates=${dayKey}${query ? `&${query}` : ""}`, { cache: "no-store", signal, priority: "low" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data || yyyymmdd(day) !== dayKey) return null;
      const games = toGames(data.events, LEAGUES[key]);
      fetchedAt[key] = Date.now();
      last[key] = games;
      storeDay(dayKey, key, games);
      if (isToday(day)) saveScores([key], [games]);
      return games;
    })
    .catch(() => null)
    .finally(() => prefetchInFlight.delete(mapKey));
  prefetchInFlight.set(mapKey, p);
  return p;
}
function schedulePrefetch(wait = 150) {
  clearTimeout(prefetchTimer);
  const dayKey = yyyymmdd(day);
  prefetchTimer = setTimeout(() => {
    if (yyyymmdd(day) !== dayKey) return;
    const views = ["all", ...enabledLeagues()];
    const idx = views.indexOf(view);
    // Prioritize immediate swipe neighbors first, then remaining enabled leagues
    const priority = [];
    for (const d of [1, -1]) {
      const to = views[idx + d];
      if (to && to !== "all") priority.push(to);
    }
    for (const k of enabledLeagues()) if (!priority.includes(k)) priority.push(k);
    const missing = priority.filter((k) => !last[k] || stale(k));
    if (!missing.length) return;
    // Fetch immediate neighbors first so swipe ghosts fill ASAP, then the rest
    const firstBatch = missing.slice(0, 2);
    const restBatch = missing.slice(2);
    Promise.all(firstBatch.map(prefetchLeague)).then((res) => {
      if (yyyymmdd(day) !== dayKey) return;
      if (res.some(Boolean) && ghosts) whenSettled(() => drawGhosts(true), 20);
      if (!restBatch.length) return;
      Promise.all(restBatch.map(prefetchLeague)).then((res2) => {
        if (yyyymmdd(day) !== dayKey) return;
        if (res2.some(Boolean) && ghosts) whenSettled(() => drawGhosts(true), 20);
      });
    });
  }, wait);
}

// Days already seen, and the days either side of the one on screen (fetched
// ahead, quietly): their games, so stepping to one draws it at once (then
// refreshed behind it) instead of waiting on the network with the old day dimmed
const dayStore = new Map(); // "20261207" → { last: { league: games }, fetchedAt: { league: ms } }
const DAY_STORE_MAX = 9;
function storeDay(dayKey, key, games) {
  let s = dayStore.get(dayKey);
  if (!s) {
    s = { last: {}, fetchedAt: {} };
    dayStore.set(dayKey, s);
    if (dayStore.size > DAY_STORE_MAX) dayStore.delete(dayStore.keys().next().value);
  }
  s.last[key] = games;
  s.fetchedAt[key] = Date.now();
}
let dayAheadTimer = 0;
function prefetchAdjacentDays() {
  clearTimeout(dayAheadTimer);
  if (navigator.connection?.saveData) return;
  const base = yyyymmdd(day), from = new Date(day), leagues = leaguesFor(view);
  dayAheadTimer = setTimeout(() => (window.requestIdleCallback || setTimeout)(async () => {
    for (const d of [1, -1]) {
      if (yyyymmdd(day) !== base) return; // (moved on meanwhile: that day's own neighbors instead)
      const other = new Date(from);
      other.setDate(other.getDate() + d);
      const k = yyyymmdd(other), s = dayStore.get(k);
      const need = leagues.filter((lg) => LEAGUES[lg] && (!s?.last[lg] || Date.now() - s.fetchedAt[lg] > 10 * 60000));
      await Promise.all(need.map((lg) => {
        const { api, query } = LEAGUES[lg];
        return fetch(`${api}?dates=${k}${query ? `&${query}` : ""}`, { cache: "no-store", priority: "low", signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => { if (data) storeDay(k, lg, toGames(data.events, LEAGUES[lg])); })
          .catch(() => {});
      }));
    }
  }, { timeout: 2000 }), 1200);
}

let firstLoadDone = false;
function markFirstLoadDone() {
  if (firstLoadDone) return;
  firstLoadDone = true;
  window.__firstLoadDone = true;
  schedulePostLoadWarmup();
}
async function load() {
  loadAbort?.abort();
  loadAbort = new AbortController();
  const { signal } = loadAbort;
  const id = ++requestId;
  const dayKey = yyyymmdd(day);
  hadError = false;
  try {
    const leagues = leaguesFor(view);
    // All, with leagues still to come: the ones that are in are drawn as they
    // arrive (the rest left out until they come, never a "Couldn't load" for
    // one that's only still loading). While the last day's games are still
    // up (dimmed), they wait a moment first, so a quick answer lands all at once.
    const progressive = leagues.length > 1 && leagues.some((k) => !last[k]);
    const firstWait = main.classList.contains("is-loading") ? 700 : 0;
    const t0 = performance.now();
    let progTimer = 0;
    const flushProg = () => {
      progTimer = 0;
      if (id !== requestId || !leagues.some((k) => last[k])) return;
      renderSoon(leagues, leagues.map((k) => last[k] ?? []));
    };
    const results = await Promise.all(leagues.map((k) => {
      if (!stale(k)) return last[k];
      // Reuse an in-flight prefetch for this exact league & day if one is running
      const inFlight = prefetchInFlight.get(`${dayKey}:${k}`);
      const p = inFlight ? inFlight.then((g) => g || fetchLeague(k, id, signal)) : fetchLeague(k, id, signal);
      if (progressive) {
        p.then(() => { if (id === requestId && !progTimer) progTimer = setTimeout(flushProg, Math.max(16, firstWait - (performance.now() - t0))); });
      }
      return p;
    }));
    clearTimeout(progTimer);
    if (id !== requestId) return; // a newer refresh took over (it schedules the next one)
    busy = new Set(leagues.filter((k, i) => isBusy(results[i])));
    if (shownToday !== yyyymmdd(new Date())) showDay(); // past midnight: "Today" moves on
    saveScores(leagues, results);
    renderSoon(leagues, results); // (rolls the scores that changed, too)
    markFirstLoadDone();
    schedulePrefetch(150);
    prefetchAdjacentDays();
  } catch (err) {
    console.error(err);
    markFirstLoadDone();
  } finally {
    // Whatever happened, keep refreshing: one bad refresh mustn't stop updates.
    if (id === requestId) schedule();
  }
}

const FILTER_KEEP = {
  live: (g) => g.phase === "in" || g.startingSoon || isStartingSoon(g.phase, g.start),
  close: (g) => g.close,
  later: (g) => g.phase === "pre" && !(g.startingSoon || isStartingSoon(g.phase, g.start)),
  final: (g) => g.phase === "post",
};
// Pinned games already seen matching Live or Close stay on that tab if they
// finish or stop being close, until you switch tabs or unpin them.
const HOLD_PIN_FILTERS = new Set(["live", "close"]);
const heldPins = new Set();
function emptyMsg(name = "", fights = false) {
  const what = name ? `${name} ${fights ? "events" : "games"}` : "games"; // UFC has events, not games
  if (filter === "live") return `No live ${what} right now`;
  if (filter === "close") return `No close ${what} right now`;
  if (filter === "later") return `No upcoming ${what}`;
  if (filter === "final") return `No final ${what}`;
  return `No ${what}`;
}

let touching = false;    // a finger is down on the games (see the swipe code)
let heldRender = null;   // a refresh that came in meanwhile: drawn when it lifts
let lgSegAnimate = false; // (a standings pick: slide the thumb on the next draw)
// A league's standings on the page: measured once it's in place (also after a
// swipe lands, whose page was drawn off to the side)
function setupStandings(animate = false) {
  if (!main.querySelector(".lg-standings")) return;
  if (typeof syncSegBars === "function") syncSegBars(animate, main); // (the standings switcher's thumb)
  if (typeof alignStandingsNames === "function") alignStandingsNames(main); // (the numbers line up from card to card)
  if (typeof scrollFadesAll === "function") scrollFadesAll(main.querySelectorAll(".lg-standings .gv-scroll")); // (a fade where more columns scroll in)
}
// A new day, filter or league (not a swipe, which slides its page in): its
// games fade in when they're drawn, from the top of the page (the old ones
// stay up, dimmed, until then: .is-loading)
let enter = null; // { dx }
function enterPage() {
  const e = enter;
  enter = null;
  main.classList.remove("is-loading");
  if (scrollY > 0) { dropScrollRoom(); scrollTo(0, 0); } // (unseen: it's fading in)
  if (settled()) fadeIn(main, e.dx);
}
// "Last Refreshed: 4:12 PM" at the bottom of each league page: when its
// scores were last fetched, in the device's own time. Kept out of the page's
// HTML (compared each refresh to see what changed: a new time would rebuild
// it every time) and put back at the end after a rebuild.
// (with seconds, in the device's own format: "4:12:07 PM")
const REFRESH_FMT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
const refreshTime = (ms) => REFRESH_FMT.format(new Date(ms));
const refreshedEl = document.createElement("p");
refreshedEl.className = "refreshed";
// Before this visit's first fetch, today's saved scores say when they were
// fetched (savedAt): shown from the start, never popping in later.
// (only for display: fetchedAt also decides when to fetch, and saved
// scores always get a fresh fetch)
function syncRefreshed(leagues) {
  const at = Math.max(0, ...leagues.map((k) => fetchedAt[k] || (isToday(day) && last[k] === savedCache?.[k] ? savedAt[k] : 0) || 0));
  if (!at) return refreshedEl.remove();
  const t = `Last Refreshed: ${refreshTime(at)}`;
  if (refreshedEl.textContent !== t) refreshedEl.textContent = t;
  if (main.lastElementChild !== refreshedEl) main.append(refreshedEl);
}
function render(leagues, results) {
  // Never swap out the page under a finger: the rest of that touch would be
  // lost (a swipe would stop dead). Draw it once the finger lifts.
  if (touching) return (heldRender = [leagues, results]);
  const html = pageHtml(leagues, results);
  if (html === shownPage) {
    if (enter) { enter = null; main.classList.remove("is-loading"); }
    syncRefreshed(leagues);
    window.refreshGameView?.();
    if (typeof prepSearchLater === "function") prepSearchLater(); // (the search page, ready to swipe to: search.js)
    return;
  }
  update(html);
  syncRefreshed(leagues);
  if (enter) enterPage();
  shownPage = html; // (after: update() may still need the page that was there)
  setupStandings(lgSegAnimate);
  lgSegAnimate = false;
  prepareGhosts(); // the leagues either side, for swiping
  if (typeof prepSearchLater === "function") prepSearchLater(); // (the search page, ready to swipe to: search.js)
  window.refreshGameView?.(); // the open game (game.js), with the fresh scores
  if (typeof preloadVisibleSoon === "function") preloadVisibleSoon(); // (the games on screen: ready before they're tapped)
}
// The page for these leagues' games, as HTML (also drawn ahead for swiping)
function pageHtml(leagues, results) {
  for (const games of results) for (const g of games || []) {
    g.pinned = pins.has(g.id);
    g.spoiled = spoiled.has(g.id);
  }
  // Filter by game state (Live, Close, Later, Final). null = failed to load, kept as is.
  // Pinned games that were already live/close on this tab stay if they finish or
  // stop being close, without leaking unrelated pinned games into other tabs.
  const keep = FILTER_KEEP[filter] || null;
  if (keep) {
    const hold = HOLD_PIN_FILTERS.has(filter);
    results = results.map((games) => games && games.filter((g) => {
      if (keep(g)) {
        if (hold && g.pinned) heldPins.add(g.id);
        return true;
      }
      return hold && g.pinned && heldPins.has(g.id);
    }));
  }
  const all = leagues.length > 1;
  // One league: its games, then (pro leagues) its standings (game.js)
  if (!all) return section(leagues[0], LEAGUES[leagues[0]].name, results[0], false) + (window.leagueStandingsHtml ? leagueStandingsHtml(leagues[0]) : "");
  // All: games with a team you follow, or that you pinned, go in a Favorites
  // section on top (from every league) and are left out of their league's
  // section below. Sports with nothing that day are skipped, so it's not a
  // list of "No games".
  // Favorites: your teams' games first, then the games you pinned. Each group
  // goes sport by sport (your league order), each sport in the same order as
  // its own section: live, upcoming, final by time.
  const mine = (g) => g.fav || g.pinned;
  const favs = [
    ...results.flatMap((games) => sortGames((games || []).filter((g) => g.fav))),
    ...results.flatMap((games) => sortGames((games || []).filter((g) => !g.fav && g.pinned))),
  ];
  const html = [
    favs.length ? section("favorites", "Favorites", favs, true, true) : "",
    ...leagues.map((key, i) => {
      const games = results[i] && results[i].filter((g) => !mine(g));
      return games && !games.length ? "" : section(key, LEAGUES[key].title || LEAGUES[key].name, games, true);
    }),
  ].join("");
  return html || `<p class="message">${emptyMsg()}</p>`;
}

// ---------- updating the page ----------
// Refreshes every few seconds mustn't move what you're looking at. Usually only
// scores/clocks change: then just those cards are swapped and the rest of the
// page isn't touched. When games come or go (a game turns close, ends, gets
// pinned), the page is rebuilt and the card you were looking at is put back
// in the same spot on screen.
let shownLayout = null;            // the page with every card blanked out
let shownCards = new Map();        // game id → that card's HTML
let shownPage = "";                // the page's HTML as last drawn
const PREFILLED = {};              // shownLayout: a swipe put shownPage on screen (not split up yet)
// Safari on iPhone: if the page gets shorter for even a moment while you're
// near the bottom (a short page, e.g. with Live / Close on), it pulls you up
// the page. So a rebuild never lets the page get shorter under you: room is
// held below it first (scrollRoom), then trimmed to just what keeps you where
// you are, and it melts away as you scroll back up. Your position is never
// written unless the card you were looking at moved.
function update(html) {
  updateCards(html);
  fitWhenLabels(main);
}
// Anything scrolling (the page, a game's page, a table sideways): a redraw
// waits until it stops, so it never fights a flick that's still coasting
// (iOS drops the coast, or snaps back to where the redraw started)
let lastScrollAt = 0;
addEventListener("scroll", () => (lastScrollAt = performance.now()), { passive: true, capture: true });
const scrollingNow = () => performance.now() - lastScrollAt < 160;
// A redraw from a refresh: now, or once the finger is up and nothing scrolls
let heldTimer = 0;
function renderSoon(leagues, results) {
  const draw = (l, r) => { render(l, r); rollScores(); };
  if (!touching && !sliding && !scrollingNow()) return draw(leagues, results);
  heldRender = [leagues, results];
  clearTimeout(heldTimer);
  heldTimer = setTimeout(function check() {
    if (touching || sliding || scrollingNow()) return (heldTimer = setTimeout(check, 90));
    heldTimer = 0;
    const r = heldRender;
    heldRender = null;
    if (r) draw(...r);
  }, 90);
}
// A page's layout (every card blanked out, collapse state ignored so toggling a
// section never forces a full innerHTML wipe on the next 5s poll)
function parsePage(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const cards = new Map();
  tpl.content.querySelectorAll(".league").forEach((s) => {
    s.classList.remove("collapsed");
    s.querySelector(".collapse")?.removeAttribute("aria-expanded");
  });
  tpl.content.querySelectorAll(".card[data-id]").forEach((c) => {
    cards.set(c.dataset.id, c.outerHTML);
    c.replaceChildren(); // blank it: what's left is the page's layout
  });
  return { layout: tpl.innerHTML, cards };
}
// Patch a changed card in place when its team logos didn't change, avoiding
// <img> destruction / async re-decode flicker and preserving :hover states.
function patchCard(el, cardHtml) {
  const tpl = document.createElement("template");
  tpl.innerHTML = cardHtml;
  const fresh = tpl.content.firstElementChild;
  if (!fresh) return;
  const oldImgs = el.querySelectorAll(".team img");
  const newImgs = fresh.querySelectorAll(".team img");
  if (oldImgs.length === newImgs.length && [...oldImgs].every((img, i) => img.getAttribute("src") === newImgs[i].getAttribute("src"))) {
    // Reuse the decoded <img> DOM nodes inside the fresh card markup
    newImgs.forEach((ni, i) => ni.replaceWith(oldImgs[i]));
  }
  el.className = fresh.className;
  el.replaceChildren(...fresh.childNodes);
}
let lastChangedCards = null; // null = full rebuild; array = only patched card elements
function updateCards(html) {
  if (shownLayout === PREFILLED) ({ layout: shownLayout, cards: shownCards } = parsePage(shownPage));
  const { layout, cards } = parsePage(html);
  let rebuilt = false;
  if (layout === shownLayout) {
    const changed = [];
    for (const [id, cardHtml] of cards) {
      if (cardHtml === shownCards.get(id)) continue;
      const el = main.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
      if (el) { patchCard(el, cardHtml); changed.push(el); }
    }
    lastChangedCards = changed;
  } else {
    rebuilt = true;
    lastChangedCards = null;
    const onScreen = visibleCards();
    const y = scrollY;
    holdPageHeight();
    main.innerHTML = html;
    // the first of them that's still on the page goes back where it was
    let target = y;
    for (const { id, top } of onScreen) {
      const el = main.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
      if (el) { target = Math.max(0, y + el.getBoundingClientRect().top - top); break; }
    }
    settlePageHeight(target);
  }
  shownLayout = layout;
  shownCards = cards;
  return rebuilt;
}
// The cards on screen below the header, top to bottom, and where each is.
// None at the very top of the page: there, just stay at the top.
function visibleCards() {
  if (scrollY <= 0) return [];
  const below = stickyTop();
  return [...main.querySelectorAll(".card[data-id]")]
    .map((el) => ({ id: el.dataset.id, top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom }))
    .filter((c) => c.bottom > below && c.top < innerHeight);
}

// ---------- pinned games ----------
// On the All page, tap a game to pin it: it joins your favorite teams' games in
// Favorites. Tap it again to unpin. Pins are kept (per device) until you unpin;
// each game only ever shows on its own day, so old pins never get in the way.
const pins = new Set(readPins());
function readPins() {
  try { return JSON.parse(localStorage.getItem("pins")) || []; } catch { return []; }
}
let lastPinTap = 0;
function togglePin(card) {
  // The card leaves the spot under your finger, so a quick second tap would
  // land on a different game: ignore it.
  if (performance.now() - lastPinTap < 300) return;
  lastPinTap = performance.now();
  const id = card.dataset.id;
  const pinning = !pins.has(id);
  pinning ? pins.add(id) : (pins.delete(id), heldPins.delete(id));
  savePins();
  // Pinning into a collapsed Favorites opens it, so you can see the game land
  if (pinning && collapsed.delete("favorites")) {
    try { localStorage.setItem("collapsed", JSON.stringify([...collapsed])); } catch {}
  }
  rerenderInPlace(card.closest(".league"));
}
// Clear (Favorites header): unpin every game pinned on this day. Your teams' games stay.
function clearPins() {
  main.querySelectorAll('.league[data-key="favorites"] .card.pinned').forEach((c) => {
    pins.delete(c.dataset.id);
    heldPins.delete(c.dataset.id);
  });
  savePins();
  rerenderInPlace(main.querySelector('.league[data-key="favorites"]'));
}
function savePins() {
  try { localStorage.setItem("pins", JSON.stringify([...pins])); } catch {}
}

// ---------- spoiler block (right-click a card → Hide score) ----------
// Masks scores, live/final status, and winner dimming so a delayed stream isn't
// spoiled, and moves the card to the end of its section with an eye icon to unhide.
const spoiled = new Set(readSpoiled());
function readSpoiled() {
  try { return JSON.parse(localStorage.getItem("spoiled")) || []; } catch { return []; }
}
function saveSpoiled() {
  try { localStorage.setItem("spoiled", JSON.stringify([...spoiled])); } catch {}
}
function toggleSpoiled(card) {
  const id = card.dataset.id;
  spoiled.has(id) ? spoiled.delete(id) : spoiled.add(id);
  saveSpoiled();
  rerenderInPlace(card.closest(".league"));
}

// ---------- card menu (Pin Game, Hide Score) ----------
// Two shapes, one menu:
// - Right-click (a mouse): a panel slides down over the card itself, covering
//   it exactly, so it's always in the same place: on the game it acts on.
// - Long press (a finger): a sheet slides up over the bottom of the screen
//   (the thumb's reach, buttons full width), the game named at its top since
//   it isn't on the card.
const cardMenu = $("card-menu");
const cardMenuScrim = document.createElement("div");
cardMenuScrim.className = "cm-scrim";
cardMenu.before(cardMenuScrim);
let menuCardId = null;
let menuCloseTimer = 0;
const cardMenuOpen = () => !cardMenu.hidden && !cardMenu.classList.contains("closing");
const escapeHtml = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const CM_CLOSE_MS = 240; // (the longer of the two slides out: scoreboard.css)
function openCardMenu(card, asSheet = false) {
  const id = card.dataset.id;
  menuCardId = id;
  clearTimeout(menuCloseTimer);
  const isPinned = pins.has(id);
  const isSpoiled = spoiled.has(id);
  const canPin = !card.classList.contains("followed");
  const names = [...card.querySelectorAll(".team .abbr")].map((a) => a.title || a.textContent.trim());
  const logos = [...card.querySelectorAll(".team")].map((t) => t.querySelector("img")?.getAttribute("src") || "");
  // (its status as the card says it; at halftime just "Halftime", not the countdown)
  const whenEl = card.querySelector(".when")?.cloneNode(true);
  whenEl?.querySelector(".ht-cd")?.remove();
  const when = whenEl?.textContent.trim() || "";
  const lg = LEAGUES[card.dataset.league];
  // The sheet's top: Cancel (top left), then the league (its logo and full
  // name), then the game side by side, like its page's header: away, "at"
  // (secondary), home, each with its logo over its whole name; then its time
  const close = asSheet
    ? `<div class="cm-top"><button class="cm-close" data-action="close">Cancel</button></div>`
    : `<button class="cm-close" data-action="close">Cancel</button>`;
  const head = asSheet && names.length === 2
    ? `<div class="cm-head">${lg ? `<span class="cm-lg">${leagueIcon(lg.key)}<span>${escapeHtml(lg.title || lg.name)}</span></span>` : ""}<div class="cm-match">${[0, 1].map((i) => `<div class="cm-team">${logos[i] ? `<img src="${escapeHtml(logos[i])}" alt="" width="40" height="40">` : ""}<b>${escapeHtml(names[i])}</b></div>`).join(`<span class="cm-at">at</span>`)}</div>${when ? `<span class="cm-when">${escapeHtml(when)}</span>` : ""}</div>`
    : "";
  cardMenu.innerHTML = close + head +
    (canPin ? `<button role="menuitem" class="cm-primary" data-action="pin">${PIN.replace('class="pin-mark"', 'class="cm-ic fill"')}<span>${isPinned ? "Unpin Game" : "Pin Game"}</span></button>` : "") +
    `<button role="menuitem" data-action="spoiler"><span class="cm-ic">${isSpoiled ? EYE : EYE_OFF}</span><span>${isSpoiled ? "Show Score" : "Hide Score"}</span></button>`;
  cardMenu.classList.remove("open", "closing", "in-card", "as-sheet");
  cardMenu.classList.add(asSheet ? "as-sheet" : "in-card");
  cardMenu.classList.toggle("one", !canPin);
  // (a narrow card, as in the side panel: no room for the two side by side)
  cardMenu.classList.toggle("stack", !asSheet && canPin && card.getBoundingClientRect().width < 300);
  if (asSheet) noSelect(true);
  cardMenu.style.cssText = "";
  if (!asSheet) {
    const r = card.getBoundingClientRect();
    cardMenu.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;--cm-r:${getComputedStyle(card).borderTopLeftRadius}`;
  }
  cardMenuScrim.classList.toggle("on", asSheet);
  cardMenu.hidden = false;
  void cardMenu.offsetHeight; // (start from the closed state, so it slides)
  cardMenu.classList.add("open");
}
function closeCardMenu() {
  if (!cardMenuOpen()) return;
  if (cardMenu.contains(document.activeElement) && menuCardId) // (opened from the keyboard: back to the card)
    main.querySelector(`.card[data-id="${CSS.escape(menuCardId)}"]`)?.focus({ preventScroll: true });
  menuCardId = null;
  noSelect(false);
  clearTimeout(menuCloseTimer);
  if (cardMenu.classList.contains("in-card")) { // (on a card: no motion, it just goes)
    cardMenu.classList.remove("open");
    cardMenu.hidden = true;
    return;
  }
  cardMenu.classList.remove("open");
  cardMenu.classList.add("closing");
  cardMenuScrim.classList.remove("on");
  clearTimeout(menuCloseTimer);
  menuCloseTimer = setTimeout(() => {
    cardMenu.hidden = true;
    cardMenu.classList.remove("closing");
  }, CM_CLOSE_MS);
}
// (the panel sits over its card: when the page moves or reflows, it would
// drift off it. The sheet doesn't follow a card, and a phone's address bar
// coming and going counts as a resize, so it stays.)
const closeCardPanel = () => { if (cardMenu.classList.contains("in-card")) closeCardMenu(); };
addEventListener("resize", closeCardPanel);
main.addEventListener("contextmenu", (e) => {
  const card = e.target.closest(".card[data-id]");
  if (!card) return;
  e.preventDefault();
  if (held) return; // Android also fires this on a long press: ours already opened it
  cancelHold();
  const fromKeys = document.activeElement === card; // (the menu key or Shift+F10 on a focused card)
  openCardMenu(card);
  if (fromKeys) cardMenu.querySelector("[data-action]:not([data-action='close'])")?.focus({ preventScroll: true });
});

// Keyboard: Tab reaches each card; Enter or Space opens its game and puts
// focus on the game's close button; closing it brings focus back to the card
// (found by id: the scoreboard may have redrawn it meanwhile).
let kbCardId = null;
main.addEventListener("keydown", (e) => {
  const card = e.target;
  if (!card.matches?.(".card[data-id]") || (e.key !== "Enter" && e.key !== " ")) return;
  e.preventDefault();
  kbCardId = card.dataset.id;
  card.click();
  const until = performance.now() + 2000; // (the game module may still be loading)
  (function focusClose() {
    const x = [...document.querySelectorAll("#game-view [data-close]:not(.gv-grab)")].find((b) => b.getClientRects().length); // (the one showing: phone and desktop differ)
    if (x && document.documentElement.classList.contains("game-open")) x.focus({ preventScroll: true });
    else if (performance.now() < until) setTimeout(focusClose, 50);
  })();
});
new MutationObserver(() => {
  if (!kbCardId || document.documentElement.classList.contains("game-open")) return;
  main.querySelector(`.card[data-id="${CSS.escape(kbCardId)}"]`)?.focus({ preventScroll: true });
  kbCardId = null;
}).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

// Touch: press and hold a card for the same menu. iPhone Safari never fires
// "contextmenu" for a long press, so time it ourselves. Moving the finger (a
// scroll or a swipe) cancels it. Letting go after it opened doesn't count as a
// tap, so it doesn't also pin the card.
const HOLD_MS = 450;
let hold = null;   // { timer, x, y, id } while a finger is down on a card
let held = false;  // the menu opened from this press
function cancelHold() {
  if (hold) clearTimeout(hold.timer);
  hold = null;
  if (!cardMenuOpen()) noSelect(false);
}
// Safari: a long press on a card (which can't be selected) goes on to select
// the page around it, all blue. While a finger holds a card, and while its
// sheet is open, nothing on the page can be selected.
function noSelect(on) {
  document.documentElement.classList.toggle("no-select", on);
  if (on) getSelection()?.removeAllRanges();
}
document.addEventListener("selectstart", (e) => { if (hold || cardMenuOpen()) e.preventDefault(); });
main.addEventListener("pointerdown", (e) => {
  held = false;
  if (e.pointerType !== "touch") return;
  const card = e.target.closest(".card[data-id]");
  if (!card) return;
  cancelHold();
  noSelect(true);
  hold = {
    x: e.clientX,
    y: e.clientY,
    id: e.pointerId,
    timer: setTimeout(() => {
      held = true;
      navigator.vibrate?.(10); // a little tick, where the phone supports it
      openCardMenu(card, true);
      hold = null;
    }, HOLD_MS),
  };
});
main.addEventListener("pointermove", (e) => {
  if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) cancelHold();
});
for (const type of ["pointerup", "pointercancel"]) main.addEventListener(type, cancelHold);
// The tap that ends a long press: swallow it before main's tap-to-pin sees it
main.addEventListener("click", (e) => {
  if (!held) return;
  held = false;
  e.stopImmediatePropagation();
  e.preventDefault();
}, true);
// The sheet follows a finger down; let go past a third of its height (or with
// a quick flick) and it goes, otherwise it springs back.
let cmDrag = null, cmDragged = false;
cardMenu.addEventListener("touchstart", (e) => {
  if (!cardMenu.classList.contains("as-sheet") || !cardMenuOpen() || e.touches.length > 1) return;
  const y = e.touches[0].clientY;
  cmDrag = { y0: y, y, t: e.timeStamp, v: 0, h: cardMenu.offsetHeight, on: false };
  cmDragged = false;
}, { passive: true });
cardMenu.addEventListener("touchmove", (e) => {
  if (!cmDrag) return;
  const y = e.touches[0].clientY, dt = e.timeStamp - cmDrag.t;
  if (dt > 0) cmDrag.v = (y - cmDrag.y) / dt;
  cmDrag.y = y; cmDrag.t = e.timeStamp;
  const dy = y - cmDrag.y0;
  if (!cmDrag.on && dy < 8) return;
  if (!cmDrag.on) { cmDrag.on = cmDragged = true; cardMenu.style.transition = cardMenuScrim.style.transition = "none"; }
  e.preventDefault(); // (the page behind stays put)
  const d = Math.max(0, dy - 8);
  cardMenu.style.transform = `translateY(${d}px)`;
  cardMenuScrim.style.opacity = String(1 - Math.min(1, d / cmDrag.h));
}, { passive: false });
function endCardMenuDrag() {
  const g = cmDrag;
  cmDrag = null;
  if (!g || !g.on) return;
  const d = g.y - g.y0 - 8;
  cardMenu.style.transition = cardMenuScrim.style.transition = "";
  if (d > g.h / 3 || g.v > 0.5) {
    // (carry on down at a gliding pace, not the slow-start ease of a tap close)
    cardMenu.style.transition = "transform 0.2s cubic-bezier(0, 0, 0.2, 1)";
    cardMenuScrim.style.opacity = "";
    closeCardMenu();
    setTimeout(() => { cardMenu.style.transition = ""; }, CM_CLOSE_MS);
  } else {
    cardMenuScrim.style.opacity = "";
  }
  cardMenu.style.transform = "";
}
cardMenu.addEventListener("touchend", endCardMenuDrag);
cardMenu.addEventListener("touchcancel", endCardMenuDrag);
cardMenu.onclick = (e) => {
  if (cmDragged) { cmDragged = false; return; } // (a drag that sprang back isn't a tap)
  const b = e.target.closest("[data-action]");
  if (!b || !menuCardId) return;
  const target = main.querySelector(`.card[data-id="${CSS.escape(menuCardId)}"]`);
  closeCardMenu();
  if (!target) return;
  if (b.dataset.action === "pin") togglePin(target);
  else if (b.dataset.action === "spoiler") toggleSpoiled(target);
};
document.addEventListener("pointerdown", (e) => {
  if (cardMenuOpen() && !cardMenu.contains(e.target)) closeCardMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && cardMenuOpen()) closeCardMenu();
});

// Touch: with the calendar, the league menu, Settings or a card's menu open, a
// tap outside it only closes it: nothing under the finger reacts (not on
// touch down, like the ‹ › buttons and the tab bar, nor on the tap itself)
let swallowOutsideTap = false;
document.addEventListener("pointerdown", (e) => {
  swallowOutsideTap = false;
  if (e.pointerType === "mouse") return;
  const t = e.target;
  const closers = [
    cal.classList.contains("open") && !calWrap.contains(t) && closeCal,
    leagueMenuOpen() && !leagueMenu.contains(t) && !leagueBtn.contains(t) && closeLeagueMenu,
    settingsWanted && !settingsPanel.contains(t) && !leagueMenu.contains(t) && closeSettings,
    cardMenuOpen() && !cardMenu.contains(t) && closeCardMenu,
  ].filter(Boolean);
  if (!closers.length) return;
  for (const close of closers) close();
  swallowOutsideTap = true;
  e.stopPropagation();
}, true);
document.addEventListener("click", (e) => {
  if (!swallowOutsideTap) return;
  swallowOutsideTap = false;
  e.preventDefault();
  e.stopPropagation();
}, true);
addEventListener("scroll", closeCardPanel, { passive: true, capture: true }); // (any scroller: the side column too)
// Re-draw the page after pinning, straight to the new layout (no motion), and
// keep your place: section `sec` stays where it is on screen (or, if it's gone
// — the last pin was removed — the one after it).
function rerenderInPlace(sec) {
  const keys = sec ? [sec.dataset.key, sec.nextElementSibling?.dataset.key].filter(Boolean) : [];
  const sectionEl = () => keys.map((k) => main.querySelector(`.league[data-key="${k}"]`)).find(Boolean);
  const anchorBefore = sectionEl()?.getBoundingClientRect().top;

  // Straight to its new spot, no motion
  const leagues = leaguesFor(view);
  render(leagues, leagues.map((k) => last[k] ?? null));
  rollScores(); // same scores: just keeps its memory in step
  const anchor = sectionEl();
  if (anchor && anchorBefore !== undefined) scrollBy(0, anchor.getBoundingClientRect().top - anchorBefore);
}
// A league's standings switched to another view (Division / Playoffs, here or
// on a game's page): only its tables are swapped, in place. The switcher stays
// exactly where it is on screen even when the new tables are shorter (the page
// never shrinks under you), and they fade in. false: not on the page.
function swapLeagueStandings(lg, animate = false) {
  const box = main.querySelector(`.lg-standings[data-league="${lg}"]`);
  const grid = box?.querySelector(".lg-standings-grid");
  if (!grid || typeof leagueStandingsGridHtml !== "function") return false;
  const v = standingsView[lg];
  box.querySelectorAll("[data-standings]").forEach((b) => b.classList.toggle("on", b.dataset.standings === v));
  syncSegBars(animate, box);
  const swap = () => {
    if (standingsView[lg] !== v || !grid.isConnected) return; // (picked again, or redrawn, meanwhile)
    const y = scrollY;
    holdPageHeight();
    grid.innerHTML = leagueStandingsGridHtml(lg);
    alignStandingsNames(box);
    scrollFadesAll(box.querySelectorAll(".gv-scroll"));
    settlePageHeight(y);
    if (animate) fadeIn(grid);
    const leagues = leaguesFor(view);
    shownPage = pageHtml(leagues, leagues.map((k) => last[k] ?? null));
    shownLayout = PREFILLED;
  };
  // A tap: the thumb starts sliding this frame, the tables are swapped the next
  if (animate) afterFrame(swap);
  else swap();
  return true;
}
// A league's standings view picked on a game's page: the scoreboard's own
// standings for that league follow (tables swapped in place), and a page
// drawn beside this one for swiping is drawn again
function standingsViewChanged(lg) {
  swapLeagueStandings(lg);
  if (ghosts && (ghosts[1].to === lg || ghosts[-1].to === lg)) whenSettled(() => drawGhosts(true), 50);
}
// Something new on screen fades in (and, given dx, drifts in from that side)
// rather than just appearing
const FADE_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
function fadeIn(el, dx = 0, ms = 220) {
  if (!el || reducedMotion() || document.hidden) return;
  el.animate(
    [{ opacity: 0, transform: dx ? `translate3d(${dx}px, 0, 0)` : "none" }, { opacity: 1, transform: "none" }],
    { duration: ms, easing: FADE_EASE },
  );
}

// ---------- score roll ----------
// When a score changes, every digit rolls down: the new one drops
// in from above as the old one drops out below, like a scoreboard counter.
let shownScores = new Map(); // "game:side" → the score last shown
function rollScores() {
  // Fast path: when an in-place live poll only patched a subset of cards,
  // inspect ONLY those cards' score nodes instead of scanning the whole DOM.
  if (Array.isArray(lastChangedCards)) {
    const cards = lastChangedCards;
    lastChangedCards = null;
    if (!cards.length) return;
    for (const card of cards) {
      card.querySelectorAll(".score[data-k]").forEach((el) => {
        const k = el.dataset.k;
        const score = el.dataset.v ?? el.textContent;
        const before = shownScores.get(k);
        shownScores.set(k, score);
        if (before !== undefined && before !== score && !reducedMotion()) roll(el, before, score);
      });
    }
    return;
  }
  const now = new Map();
  main.querySelectorAll(".score[data-k]").forEach((el) => {
    const score = el.dataset.v ?? el.textContent;
    now.set(el.dataset.k, score);
    const before = shownScores.get(el.dataset.k);
    if (before !== undefined && before !== score && !reducedMotion()) roll(el, before, score);
  });
  shownScores = now;
}
const ROLL_MS = 800; // (a touch slower than the 600 it was, so it reads as a roll)
function roll(el, from, to) {
  clearTimeout(el._rollTimer);
  const n = Math.max(from.length, to.length);
  const a = from.padStart(n), b = to.padStart(n); // line digits up from the right
  const ease = "cubic-bezier(0.3, 0.7, 0.2, 1)";
  el.textContent = "";
  el.dataset.v = to; // (mid-roll the text holds old and new digits: "27" → "29" reads "2297"; this is the real score)
  el.classList.add("rolling");
  for (let i = 0; i < n; i++) {
    if (b[i] === " ") continue;
    const col = document.createElement("span");
    col.className = "digit";
    const next = document.createElement("span");
    next.textContent = b[i];
    col.append(next);
    el.append(col);
    next.animate([{ transform: "translateY(-1em)" }, { transform: "none" }], { duration: ROLL_MS, easing: ease });
    if (a[i] !== " ") {
      const old = document.createElement("span");
      old.className = "old";
      old.textContent = a[i];
      col.append(old);
      old.animate([{ transform: "none" }, { transform: "translateY(1em)" }], { duration: ROLL_MS, easing: ease, fill: "forwards" });
    }
  }
  el._rollTimer = setTimeout(() => { el.textContent = to; el.classList.remove("rolling"); }, ROLL_MS + 50); // back to plain text
}

// Sections in All have a header with a chevron that collapses them. Which ones
// are collapsed is remembered per browser.
const collapsed = new Set(readCollapsed());
function readCollapsed() {
  try { return JSON.parse(localStorage.getItem("collapsed")) || []; } catch { return []; }
}
const CHEVRON = `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 14.5 12 9l5.5 5.5"/></svg>`;

// Favorites' header: a gold star where the leagues' headers have their logo
const FAV_HEAD_STAR = STAR.replace('class="fav-star"', 'class="lg lg-star" aria-hidden="true"').replace(' aria-label="Favorite"', "");
function section(key, name, games, showTitle, sorted = false) {
  const body =
    games === null ? `<p class="message">Couldn't load ${name} scores. Retrying…</p>`
    : !games.length ? `<p class="message">${emptyMsg(name, !!LEAGUES[key]?.fights)}</p>`
    : `<div class="grid">${(sorted ? games : sortGames(games)).map(card).join("")}</div>`;
  if (!showTitle) return `<section class="league solo">${body}</section>`; // one league: no header
  const shut = collapsed.has(key);
  const clear = key === "favorites" && games?.some((g) => g.pinned); // only when there are pins to clear
  const count = Array.isArray(games) ? `<span class="lg-count">(${games.length})</span>` : "";
  return `
    <section class="league ${shut ? "collapsed" : ""}" data-key="${key}">
      <h2 class="league-title"><i class="theme-fade title-fade" aria-hidden="true"></i><button class="collapse" aria-expanded="${!shut}"><span class="lg-label">${LEAGUES[key] ? leagueIcon(key) : key === "favorites" ? FAV_HEAD_STAR : ""}<span class="lg-name">${name}${count}</span></span>${CHEVRON}</button>${clear ? `<button class="clear-pins">Clear</button>` : ""}</h2>
      <div class="league-body"><div class="league-inner">${body}</div></div>
    </section>`;
}

main.onclick = (e) => {
  if (e.target.closest(".clear-pins")) return clearPins();
  // A league's standings: Division / Playoffs — slide thumb immediately and
  // swap ONLY the standings grid in place (zero full-page rebuild or hitch)
  const stBtn = e.target.closest(".lg-standings [data-standings]");
  if (stBtn) {
    const lg = stBtn.closest(".lg-standings").dataset.league;
    const nextView = stBtn.dataset.standings;
    if (standingsView[lg] === nextView) return;
    standingsView[lg] = nextView;
    if (swapLeagueStandings(lg, true)) return;
    lgSegAnimate = true;
    return rerenderInPlace(null);
  }
  const unhide = e.target.closest(".unhide-btn");
  if (unhide) return toggleSpoiled(unhide.closest(".card"));
  // (Team logos on cards used to open the team page directly; off for now to
  //  avoid misclicks. The whole card opens the game. cards.js still tags them
  //  .team-logo-hit[data-team-id] if this comes back.)
  // A card opens its game (game.js). Pinning is on right-click / long-press.
  const card = e.target.closest(".card[data-id]");
  if (card) {
    const id = card.dataset.id;
    if (typeof openGame === "function") return openGame(id);
    return ensureGameModule().then(() => typeof openGame === "function" && openGame(id));
  }
  const b = e.target.closest(".collapse");
  if (!b) return;
  const sec = b.closest(".league");
  const next = sec.nextElementSibling;
  // Everything measured before it starts closing. (With "reduce motion" it
  // closes at once, so measuring after would count the closed part twice.)
  const shrink = sec.querySelector(".league-body").offsetHeight; // what collapsing removes
  // Its header at the top of the screen (pinned under the date bar, or the
  // first section with the page at the top)?
  const st = stickyTop();
  const atTop = sec.querySelector(".league-title").getBoundingClientRect().top <= st + 2;
  // Where the next section and the page's end will be once it has closed
  const nextTop = next ? next.getBoundingClientRect().top + scrollY - shrink : 0;
  const pageEnd = main.lastElementChild.getBoundingClientRect().bottom + scrollY - shrink
    + parseFloat(getComputedStyle(main).paddingBottom); // (room for the phone tab bar)
  const pageAfter = document.documentElement.scrollHeight - scrollRoom.offsetHeight - shrink;
  const shut = sec.classList.toggle("collapsed");
  b.setAttribute("aria-expanded", String(!shut));
  shut ? collapsed.add(sec.dataset.key) : collapsed.delete(sec.dataset.key);
  try { localStorage.setItem("collapsed", JSON.stringify([...collapsed])); } catch {}
  if (!shut) return;
  // Does everything left fit on the screen once it has closed? Then go to the
  // top, so every section is in view: closed headers are never left hidden
  // above you with nothing below to read (say, after closing them all).
  if (pageEnd <= innerHeight) {
    dropScrollRoom();
    return scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
  }
  if (!next) return; // the last section: the page just ends sooner
  // A section further down just closes where it is: the ones below move up
  // and you stay where you are (with room to, near the bottom of the page).
  if (!atTop) return makeRoomToScroll(scrollY, pageAfter);
  // The section at the top: jump to the next one while the cards close. Aim
  // at where its header will be once this one has shrunk, so it lands right
  // under the page header (instead of leaving you deep inside the next one).
  const target = Math.max(0, nextTop - st);
  makeRoomToScroll(target, pageAfter);
  scrollTo({ top: target, behavior: reducedMotion() ? "auto" : "smooth" });
};

// Near the bottom of a short page, the page may end before the next section
// can reach the top: the browser would stop short and leave part of the
// section you just closed on screen. So add just enough empty space below the
// page to get there. The space then shrinks away as you scroll back up (never
// faster than you scroll, so nothing jumps), and is dropped when the page is
// redrawn for another league, day or filter.
const scrollRoom = document.createElement("div");
scrollRoom.setAttribute("aria-hidden", "true");
main.after(scrollRoom);
let roomHeldUntil = 0; // while the section is still closing (the page still shrinking), keep it all
// target: where to scroll to; pageAfter: the page's height once the section
// has closed (without this extra space)
let scrollRoomH = 0;
function makeRoomToScroll(target, pageAfter) {
  scrollRoomH = Math.max(0, target + innerHeight - pageAfter);
  scrollRoom.style.height = `${scrollRoomH}px`;
  roomHeldUntil = performance.now() + 500; // the close animation is 0.35s
}
function dropScrollRoom() {
  scrollRoomH = 0;
  scrollRoom.style.height = "";
}
// Before swapping part of the page: hold its whole height below it, so the
// page can't get shorter (and the browser can't pull you up) mid-swap
function holdPageHeight() {
  if (scrollY <= 0) return;
  scrollRoomH = document.documentElement.scrollHeight;
  scrollRoom.style.height = `${scrollRoomH}px`;
}
// After it: just the room that keeps you at `target` (none, if the page is
// long enough), and scroll there only if you're not already
function settlePageHeight(target) {
  const page = document.documentElement.scrollHeight - scrollRoomH;
  const need = Math.max(0, Math.round(target + innerHeight - page));
  scrollRoomH = need;
  scrollRoom.style.height = need ? `${need}px` : "";
  if (Math.abs(scrollY - target) > 0.5) scrollTo(0, target);
}
// The same for anything that scrolls by itself (a game's or team's page):
// returns the function to call once the swap is done
// (the room holds the old height, so the position can't be pulled up meanwhile;
// a scroll of our own in between, like jumping to the tabs, is kept)
function holdScrollHeight(box) {
  if (!box || box.scrollTop <= 0) return () => {};
  let room = box.querySelector(":scope > .scroll-room");
  if (!room) {
    room = document.createElement("div");
    room.className = "scroll-room";
    room.setAttribute("aria-hidden", "true");
    box.append(room);
  }
  room.style.height = `${box.scrollHeight}px`;
  return () => {
    if (!room.isConnected) return;
    const page = box.scrollHeight - room.offsetHeight;
    const need = Math.max(0, Math.round(box.scrollTop + box.clientHeight - page));
    if (need) room.style.height = `${need}px`;
    else room.remove();
  };
}
// ...and that room shrinks away as you scroll back up (never faster than you
// scroll, so nothing moves)
addEventListener("scroll", (e) => {
  const box = e.target;
  const room = box?.lastElementChild;
  if (!room?.classList?.contains("scroll-room")) return;
  const h = room.offsetHeight;
  const need = Math.max(0, Math.round(box.scrollTop + box.clientHeight - (box.scrollHeight - h)));
  if (need >= h) return;
  if (need) room.style.height = `${need}px`;
  else room.remove();
}, { passive: true, capture: true });
addEventListener("scroll", () => {
  if (!scrollRoomH || performance.now() < roomHeldUntil) return;
  const page = document.documentElement.scrollHeight - scrollRoomH;
  const needed = Math.max(0, scrollY + innerHeight - page); // what keeps you where you are
  if (needed < scrollRoomH) {
    scrollRoomH = needed;
    scrollRoom.style.height = needed ? `${needed}px` : "";
  }
}, { passive: true });
const reducedMotionMQ = matchMedia("(prefers-reduced-motion: reduce)");
const reducedMotion = () => reducedMotionMQ.matches;

// ---------- header ----------
// The whole header stays pinned. Section headers pin right under it: --sticky-top
// is its exact (fractional) height, tucked 1px under so no hairline shows.
let alignSectionHeaders = null;
const topEl = $("top");
let lastStickyTop = 0;
const stickyTop = () => (lastStickyTop > 0 ? lastStickyTop - 1 : topEl.getBoundingClientRect().height - 1);
function updateStickyTop() {
  const h = topEl.getBoundingClientRect().height;
  if (h > 0 && Math.abs(h - lastStickyTop) > 0.25) {
    lastStickyTop = h;
    document.documentElement.style.setProperty("--sticky-top", `${h - 1}px`);
    alignSectionHeaders?.();
  }
}
new ResizeObserver(updateStickyTop).observe(topEl, { box: "border-box" });
updateStickyTop();
// (in the observer itself, after layout and before paint: the short label
// never trails a width change by a frame; height-only changes skip it)
let fitWhenW = 0;
new ResizeObserver(() => {
  const w = main.clientWidth;
  if (!w || w === fitWhenW) return;
  fitWhenW = w;
  fitWhenLabels(main);
}).observe(main);

// ---------- refresh / instant start ----------
// Today's latest scores are cached in memory and persisted on this device, so
// opening the site or switching tabs shows them straight away while fresh ones load.
// With them, when each league was fetched (savedAt): the page's "Last
// Refreshed" is there the moment they're drawn, saying how old they are.
let savedCacheDay = "", savedCache = null, savedJson = "", savedAt = {};
function saveScores(leagues, results) {
  if (!isToday(day)) return;
  try {
    const todayKey = yyyymmdd(day);
    const saved = { ...(readSaved() || {}) };
    leagues.forEach((k, i) => { if (results[i]) { saved[k] = results[i]; if (fetchedAt[k]) savedAt[k] = fetchedAt[k]; } });
    savedCacheDay = todayKey;
    savedCache = saved;
    const json = JSON.stringify({ day: todayKey, leagues: saved, at: savedAt });
    if (json === savedJson) return;
    savedJson = json;
    localStorage.setItem("scores", json);
  } catch {} // storage full or blocked: just no instant start
}
function readSaved() {
  const todayKey = yyyymmdd(day);
  if (savedCache && savedCacheDay === todayKey) return savedCache;
  try {
    const raw = localStorage.getItem("scores");
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (s?.day !== todayKey) return null;
    for (const games of Object.values(s.leagues)) for (const g of games) g.start = new Date(g.start);
    savedAt = s.at || {};
    savedCacheDay = todayKey;
    savedCache = s.leagues;
    savedJson = raw;
    return savedCache;
  } catch { return null; }
}
function showSaved() {
  if (!isToday(day)) return false;
  const saved = readSaved();
  const leagues = leaguesFor(view);
  if (!saved || !leagues.every((k) => saved[k])) return false;
  leagues.forEach((k) => { if (!last[k]) last[k] = saved[k]; });
  render(leagues, leagues.map((k) => last[k]));
  return true;
}

function renderFromCache(fastFilter = false) {
  shownScores = new Map();
  dropScrollRoom();
  const leagues = leaguesFor(view);
  if (leagues.every((k) => last[k])) {
    if (fastFilter) {
      const html = pageHtml(leagues, leagues.map((k) => last[k]));
      if (html !== shownPage) {
        main.innerHTML = html;
        fitWhenLabels(main);
        shownPage = html;
        shownLayout = PREFILLED;
        setupStandings(false);
        enterPage();
        prepareGhosts(150);
        if (typeof preloadVisibleSoon === "function") preloadVisibleSoon();
      } else enter = null;
      requestAnimationFrame(() => rollScores());
      return true;
    }
    render(leagues, leagues.map((k) => last[k]));
    rollScores();
    return true;
  }
  return false;
}

function refreshAll(prefill = "", clearData = false) {
  shownScores = new Map(); // a new day or tab: nothing to roll from
  dropScrollRoom(); // (space left from closing a section)
  if (prefill) {
    // A swipe just slid this page in: backfill any missing last[k] from saved
    // scores so newly visible cards are immediately tappable and pinnable.
    if (isToday(day)) {
      const saved = readSaved();
      if (saved) leaguesFor(view).forEach((k) => { if (!last[k] && saved[k]) last[k] = saved[k]; });
    }
    shownLayout = PREFILLED;
    shownPage = prefill;
    main.classList.remove("is-loading");
    if (typeof preloadVisibleSoon === "function") preloadVisibleSoon();
    clearTimeout(timer);
    loadAbort?.abort();
    requestId++; // a refresh still loading is for the league you left
    const leagues = leaguesFor(view);
    if (leagues.some(stale)) whenSettled(load, 80);
    else {
      busy = new Set(leagues.filter((k) => isBusy(last[k])));
      schedule();
      schedulePrefetch(80);
    }
    return;
  }
  if (clearData) {
    resetPrefetch();
    const stored = dayStore.get(yyyymmdd(day)); // (seen before, or fetched ahead: drawn now, refreshed behind)
    last = stored ? { ...stored.last } : {};
    fetchedAt = stored ? { ...stored.fetchedAt } : {};
    busy = new Set();
  }
  shownLayout = null;
  shownPage = "";
  const rendered = renderFromCache() || showSaved(); // (a day: from dayStore, if it has every league)
  // Nothing to show yet: what was there stays, dimmed, until the new games
  // come (no blank page flashing in between)
  if (!rendered) main.childElementCount ? main.classList.add("is-loading") : (main.innerHTML = "");
  load();
}

// ---------- midnight ----------
// A tab left open overnight: the day you were watching as "today" keeps
// refreshing while any of its games is still on (a late game past midnight),
// then the page moves on to the new today by itself.
let followsToday = true; // you're on today (not a day you picked)
const dayRolledOver = () => followsToday && !isToday(day);
const goToday = () => go(new Date());

function schedule() {
  clearTimeout(timer);
  if (document.hidden) return;
  // Today's games change; other days only while a game is still on.
  // Past/future days are otherwise fetched once. Back off if a fetch failed.
  if (isToday(day) || busy.size) timer = setTimeout(load, hadError ? BACKOFF_MS : busy.size ? LIVE_MS : IDLE_MS);
  // Last night's games are over: keep the finals up a minute, then move on.
  else if (dayRolledOver()) timer = setTimeout(goToday, IDLE_MS);
}

// ---------- wiring ----------
// ‹ › can be clicked or held. A press steps one day right away; held for
// 0.4s it keeps stepping (about 8 days a second). While held only the date
// changes; the games load once, for the day you let go on.
function holdToStep(btn, n) {
  let wait = null, repeat = null, skipped = false;
  const stop = () => {
    clearTimeout(wait);
    clearInterval(repeat);
    if (skipped) { skipped = false; go(day); } // load the day you landed on
  };
  btn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; // left mouse button / touch only
    btn.setPointerCapture(e.pointerId);
    stepDay(n);
    wait = setTimeout(() => {
      repeat = setInterval(() => {
        day = addDays(day, n);
        showDay(); // just the date for now
        syncCal();
        skipped = true;
      }, 120);
    }, 400);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) btn.addEventListener(type, stop);
  // Keyboard (Enter / Space on the focused arrow) still steps one day
  btn.addEventListener("click", (e) => { if (e.detail === 0) stepDay(n); });
}
holdToStep($("prev"), -1);
holdToStep($("next"), 1);

// Touch: drag the date sideways to step through days, like turning a dial:
// a day for every 36px. Drag right to go back in time (the dates slide along
// with your finger), left to go forward. Only the date changes while you
// drag; the games load once, for the day you let go on. A tap still opens
// the calendar.
{
  const DAY_PX = 36;
  let drag = null;      // { id, x0, from, steps, moved }
  let dragged = false;  // a drag just ended: skip the tap that comes with it
  dateFull.addEventListener("pointerdown", (e) => {
    dragged = false;
    if (e.pointerType === "mouse") return;
    drag = { id: e.pointerId, x0: e.clientX, from: day, steps: 0, moved: false };
  });
  dateFull.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x0;
    if (!drag.moved) {
      if (Math.abs(dx) < 8) return; // still a tap
      drag.moved = true;
      try { dateFull.setPointerCapture(e.pointerId); } catch {}
    }
    const steps = Math.round(-dx / DAY_PX);
    if (steps === drag.steps) return;
    drag.steps = steps;
    day = addDays(drag.from, steps);
    showDay(); // just the date for now
    syncCal();
    navigator.vibrate?.(5); // a tick per day, where the phone supports it
  });
  const end = () => {
    if (!drag) return;
    const { moved, steps } = drag;
    drag = null;
    if (!moved) return;
    dragged = true;
    if (steps) go(day); // load the day you landed on
  };
  dateFull.addEventListener("pointerup", end);
  dateFull.addEventListener("pointercancel", end);
  dateFull.addEventListener("click", (e) => {
    if (!dragged) return;
    dragged = false;
    e.stopImmediatePropagation();
  }, true);
}
// Touch: swipe between leagues like a slideshow, in the league menu's order
// (All, then your leagues). The page follows your finger and the next league
// slides in beside it; let go past a quarter of the screen, or flick, and it
// glides the rest of the way at your finger's speed. Otherwise both glide
// back. At either end it only stretches a little and springs back. Up / down
// stays a normal scroll. Swipes starting at the screen's edges are left to
// the browser (Back / Forward).
//
// To keep it smooth:
// - the leagues on either side are drawn ahead of time into two pages kept
//   painted just off screen, so a swipe only moves things;
// - when a slide lands, the page that slid in becomes the page as it is, and
//   the page you left becomes the page to swipe back to (nothing redrawn);
// - anything heavy (drawing the next neighbor, checking for fresh scores)
//   waits until the slide has settled.
const EDGE = 24;           // px from the screen's side edges (the browser's own back / forward: game.js browserEdgeSwipe)
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)"; // snappy iOS-style deceleration, no sluggish tail
// The glide after letting go (a league, a game, a sheet springing back): it
// carries on at the finger's own speed and eases to a stop, like iOS paging.
// The curve's starting slope is set so its first frames move exactly as fast
// as the finger was (no jolt as it lets go), and it's long enough to read as
// a glide, not a snap. dist: px still to go; v: release speed (px/ms) toward it.
// Letting go of a swipe: the page carries on at exactly the finger's speed and
// settles into place like a spring that never overshoots (critically damped),
// as an iOS page does: no jolt the moment the finger lifts, no timed ease.
// The spring is sampled into a CSS linear() curve, so the glide still runs on
// the compositor. min / max: the caller's pace (a sheet glides slower than the
// scores): the spring reaches 99% of the way at about their middle with no
// speed; a quicker finger only makes it quicker (stiff enough to never pass
// the spot). The tail after that is a last few px easing in.
// The curve starts one frame in (HEAD_MS): a transition's first frame is drawn
// at its start, so without it the page would stand still for a frame the
// moment the finger lifts. (One 120Hz frame: on a 60Hz screen that frame
// moves half as far, never ahead of where it should be.)
const HEAD_MS = 8;
const springEase = typeof CSS !== "undefined" && CSS.supports?.("transition-timing-function", "linear(0, 1)");
const springCache = new Map();
// The spring itself: dist px to go, starting at v px/ms toward the spot, with
// stiffness w (rad/ms; a quicker start only makes it stiffer, never past the
// spot). at(t): how far along it is (0 → 1) t ms in, counted from the start
// of the move (the curve itself starts HEAD_MS in).
function springCurve(dist, v, w) {
  w = Math.max(w, v / dist);
  const c = w - v / dist; // (≥ 0: what's left, (1 + c·t)·e^(-w·t), never goes below 0)
  const left = (t) => (1 + c * t) * Math.exp(-w * t);
  let end = 24;
  while (end < 2000 && left(end) * dist > 0.5) end += 4; // (until under half a px from the spot)
  const ms = end - HEAD_MS;
  const n = Math.max(12, Math.min(80, Math.round(ms / 8)));
  const key = `${ms}|${n}|${w.toFixed(5)}|${c.toFixed(5)}`;
  let ease = springCache.get(key);
  if (!ease) {
    const pts = [];
    for (let i = 0; i <= n; i++) pts.push(i === n ? 1 : +(1 - left(HEAD_MS + (ms * i) / n)).toFixed(4));
    ease = `linear(${pts.join(", ")})`;
    if (springCache.size > 200) springCache.clear();
    springCache.set(key, ease);
  }
  return { ms, ease, at: (t) => 1 - left(HEAD_MS + t) };
}
function glideTiming(dist, v, min = 250, max = 400) {
  dist = Math.abs(dist);
  v = Math.max(0, v);
  if (reducedMotion() || dist < 1) return { ms: 0, ease: "linear" };
  if (springEase) {
    const { ms, ease } = springCurve(dist, v, 6.64 / ((min + max) / 2)); // (rad/ms; (1 + 6.64)e^-6.64 ≈ 1% left)
    return { ms, ease };
  }
  const ms = Math.round(Math.min(max, Math.max(min, (1.7 * dist) / Math.max(v, 0.45))));
  const k = Math.min(4, Math.max(1, (v * ms) / dist)); // (slope 1: as fast as a steady glide)
  // (0.25 … 0.5, 1): from a quick finger it only ever slows down; from a slow
  // one it speeds up gently, never more than ~1.6× its average (no kick)
  return { ms, ease: `cubic-bezier(0.25, ${(0.25 * k).toFixed(3)}, 0.5, 1)` };
}
// Where an element is drawn right now, mid-transition (its translate x)
const shownX = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 || 0;
const touchScreen = matchMedia("(pointer: coarse)");
function makeGhost(side) {
  const g = document.createElement("div");
  g.className = "swipe-ghost";
  g.dataset.side = side;
  g.setAttribute("aria-hidden", "true");
  g.inert = true;
  g.innerHTML = "<div></div>";
  document.body.append(g);
  return g;
}
let ghosts = null;         // lazily created only on touch devices (no desktop GPU layers)
function ensureGhosts() {
  if (!ghosts) ghosts = { 1: makeGhost(1), [-1]: makeGhost(-1) };
  return ghosts;
}
let ghostsView = null;     // the view the ghosts were drawn around
let ghostsKey = "", ghostsDrawnAt = 0;
let slide = null;          // the drag in progress
let sliding = false;       // the glide after letting go is still running
const settled = () => !touching && !sliding;
// Run fn once no slide is running (now, or a little later)
function whenSettled(fn, wait = 0) {
  setTimeout(function check() { settled() ? fn() : setTimeout(check, 80); }, wait);
}

// Draw a single neighbor side (1 = next, -1 = prev) from cached/saved scores.
// Only decodes the first 16 above-the-fold images so offscreen logos never
// saturate the image decoder before a swipe.
const ghostKey = () => `${view}|${filter || ""}|${yyyymmdd(day)}`;
function drawGhostSide(n, savedRef) {
  const gs = ensureGhosts();
  const g = gs[n];
  flushGhost(g);
  const views = ["all", ...enabledLeagues()];
  fillGhost(g, views[views.indexOf(view) + n], savedRef);
  g._key = ghostKey();
}
// A page beside this one, drawn with league `to` (none: blank)
function fillGhost(g, to, savedRef) {
  let html = "";
  if (to) {
    const leagues = leaguesFor(to);
    const results = leagues.map((k) => last[k] ?? (savedRef.v ??= (isToday(day) && readSaved()) || {})[k]);
    if (!results.includes(undefined)) html = pageHtml(leagues, results);
  }
  g.to = to;
  if (g.html !== html) {
    g.firstChild.innerHTML = g.html = html;
    const imgs = g.querySelectorAll("img");
    for (let j = 0; j < Math.min(imgs.length, 16); j++) imgs[j].decode?.().catch(() => {});
    // Its standings: measured now only if they'd show on the first screen.
    // Further down they're skipped by layout until they come near
    // (content-visibility, scoreboard.css), and measuring them would lay
    // them out: in a swipe's first frame that was ~7ms. Measured once it
    // lands, when idle (land).
    const st = g.querySelector(".lg-standings");
    if (st && st.getBoundingClientRect().top - g.getBoundingClientRect().top < innerHeight) {
      if (typeof syncSegBars === "function") syncSegBars(false, g);
      if (typeof alignStandingsNames === "function") alignStandingsNames(g);
      g._stMeasured = true;
    } else {
      g._stMeasured = false;
    }
  }
}
// A third page, drawn during a glide (the page thread is free then: the
// glide runs on the compositor) with the league after the one arriving. When
// it lands, it becomes that side's page (land), so a quick next swipe finds
// its page ready instead of drawing one in its first frames (10-24ms).
let spare = null; // { el, key }: key = the view and side it was drawn for
function drawSpare(n, arriving) {
  if (!ghosts) return;
  const views = ["all", ...enabledLeagues()];
  const i = views.indexOf(arriving);
  if (i < 0) return;
  const el = spare?.el || makeGhost(n);
  el.dataset.side = n;
  spare = { el, key: `${arriving}|${n}|${filter || ""}|${yyyymmdd(day)}` };
  fillGhost(el, views[i + n], { v: null });
}

// Draw the leagues on either side of this one, from the scores already here
// (this view's, or today's saved ones). One not here yet stays blank and is
// drawn as soon as its background prefetch arrives. Only redrawn when changed.
function drawGhosts(force = false) {
  const key = ghostKey();
  if (!force && ghosts && ghostsKey === key && ghostsView === view && Date.now() - ghostsDrawnAt < 30000) return;
  const savedRef = { v: null };
  drawGhostSide(1, savedRef);
  drawGhostSide(-1, savedRef);
  ghostsView = view;
  ghostsKey = key;
  ghostsDrawnAt = Date.now();
}
let ghostTimer = null;
function prepareGhosts(wait = 50) {
  if (!touchScreen.matches && !wheelSwiped) return; // (touch screens, and a trackpad once it has swiped: cards.js)
  clearTimeout(ghostTimer);
  ghostTimer = setTimeout(() => (settled() ? drawGhosts() : prepareGhosts(80)), wait);
}

const SWIPE_GAP = 16; // physical gutter between sliding league pages (native iOS feel)
// Past the first / last page nothing moves (no stretch): a page only ever
// moves toward a page that's there. (Every swipe on the site: the games',
// game.js sideX / gwX, too.)
function moveSlide(s) {
  // (base: where a page caught mid-glide was)
  const base = s.base && ghosts && !ghosts[s.base < 0 ? 1 : -1].to ? 0 : s.base;
  const dx = base + s.dx;
  const n = dx < 0 ? 1 : -1;
  s.n = n;
  const gs = ensureGhosts();
  const g = gs[n];
  const key = ghostKey();
  // Lazily prepare ONLY the side being dragged toward if a rapid consecutive
  // swipe started before the post-land frame finished drawing it
  if (g._key === key && g.pending) flushGhost(g);
  else if (g._key !== key) drawGhostSide(n, { v: null });
  // Past Home, to its left: the search page, coming in with the finger
  const peek = !g.to && n === -1 && view === "all" && typeof peekSearch === "function"; // (a finger or a trackpad)
  const stride = s.w + SWIPE_GAP;
  if (peek) {
    s.peek = peekSearch();
    s.top ||= document.querySelector(".top");
    main.style.transform = s.top.style.transform = `translate3d(${dx}px, 0, 0)`; // (the scores, their header and tab bar: off to the right)
    tabbarEl.style.translate = `${dx}px 0`; // (translate: its transform centers it)
    for (const el of s.peek) el.style.transform = `translate3d(${dx - stride}px, 0, 0)`;
    return;
  }
  if (s.peek) { // (turned back the other way)
    for (const el of s.peek) el.style.transform = "";
    s.top.style.transform = tabbarEl.style.translate = "";
    s.peek = null;
  }
  const x = g.to ? dx : 0; // (nothing there: it stays put)
  s.f = dx; // (the finger's distance, and where the page is drawn for it)
  s.shown = x;
  const p = g.to ? Math.min(1, Math.abs(x) / s.w) : 0;
  // The pages move as they are, side by side, at full strength: no dimming
  // as they go (that read as a slideshow's crossfade, not as pages)
  main.style.transform = `translate3d(${x}px, 0, 0)`;
  g.style.transform = `translate3d(${x + n * stride}px, 0, 0)`;
  gs[-n].style.transform = ""; // (back off screen if you changed direction)
  // Continuous 1:1 finger-driven background + header color blending at 120Hz
  if (g.to && !reducedMotion()) {
    ensureThemeFades();
    if (s.blendTo !== g.to) {
      clearThemeBlend();
      setFade(g.to);
      s.blendTo = g.to;
    }
    setFade(undefined, String(p));
    // The status bar follows the finger too: iOS can't fade it along with the
    // page frame by frame, but it does follow a color that changes in small
    // steps (each one it fades to in ~100ms), so it moves in step with the page
    statusBlend(s, pageTop(g.to), p);
  } else if (s.blendTo) {
    clearThemeBlend();
    s.blendTo = null;
    statusBlend(s, null, 0);
  }
}
const STATUS_STEPS = 10;
function statusBlend(s, to, p) {
  const step = to ? Math.round(p * STATUS_STEPS) : 0;
  const key = step ? `${to}|${step}` : "";
  if (s.statusKey === key || (!s.statusKey && !key)) return;
  s.statusKey = key;
  const root = document.documentElement.style;
  if (!step) {
    root.removeProperty("--status-top");
    return syncThemeColor(activeTheme);
  }
  const c = mixHex(pageTop(activeTheme), to, step / STATUS_STEPS);
  root.setProperty("--status-top", c);
  syncThemeColor(c);
}
// Finger speed (px per ms) at the moment you let go: from where it was
// ~80ms earlier, so a quick flick counts even if it covered little ground.
function releaseSpeed(s) {
  if (s.vx !== undefined) return s.vx; // (a trackpad's: cards.js measured it)
  const now = s.samples[s.samples.length - 1];
  const then = s.samples.find((p) => now.t - p.t <= 80) || s.samples[0];
  return now.t > then.t ? (now.x - then.x) / (now.t - then.t) : 0;
}
let glide = null; // the glide after letting go: { n, go, timer, onEnd }
function endSlide(s, cancelled = false) {
  if (s.peek) return endPeek(s, cancelled);
  const g = ghosts[s.n];
  const vx = releaseSpeed(s);
  const dx = s.f ?? s.base + s.dx;
  const flick = Math.abs(vx) > 0.18 && Math.sign(vx) === Math.sign(dx) && Math.abs(s.dx) > 10;
  // Never commit a league switch on touchcancel (e.g., iOS app-switch / lock)
  // (a page caught mid-glide and let go: it goes to whichever page is nearer)
  const go = !cancelled && !!g.to && (Math.abs(dx) > s.w * (s.base ? 0.5 : 0.22) || flick);
  const stride = s.w + SWIPE_GAP;
  const prevTheme = activeTheme;
  const shownDx = s.shown ?? dx; // (where the page is: a stretch moves less than the finger)
  const p = g.to ? Math.min(1, Math.abs(dx) / s.w) : 0;
  // The glide: on at the page's own speed, settling into place (glideTiming)
  const pageV = g.to ? Math.abs(vx) : 0;
  const rest = go ? Math.max(0, stride - Math.abs(shownDx)) : Math.abs(shownDx);
  const toward = go ? pageV * (Math.sign(vx) === Math.sign(dx) ? 1 : 0) : pageV * (Math.sign(vx) === -Math.sign(dx) ? 1 : 0);
  const { ms, ease } = glideTiming(rest, toward, go ? 250 : 200, go ? 400 : 340);
  document.documentElement.style.removeProperty("--status-top");
  // Update league button + html[data-theme] + status bar IMMEDIATELY on commit
  // so iOS PWA's status bar (--edge-top) and Safari's theme-color switch with 0ms lag.
  if (go) {
    renderLeagueBtn(g.to, s.n);
    const t = THEME_COLOR[g.to] ? g.to : "all";
    activeTheme = t;
    document.documentElement.dataset.theme = t;
    syncThemeColor(t);
    for (const k of leaguesFor(g.to)) if (stale(k)) prefetchLeague(k);
  } else {
    syncThemeColor(activeTheme);
  }
  sliding = true;
  if (go && ms) { const to = g.to, n = s.n; requestAnimationFrame(() => requestAnimationFrame(() => { if (glide?.go && glide.n === n && sliding) drawSpare(n, to); })); }
  const tr = ms ? `transform ${ms}ms ${ease}` : "none";
  main.style.transition = g.style.transition = tr;
  main.style.transform = `translate3d(${go ? -s.n * stride : 0}px, 0, 0)`;
  g.style.transform = `translate3d(${go ? 0 : s.n * stride}px, 0, 0)`;
  if (g.to && !reducedMotion()) {
    ensureThemeFades();
    // The colors change in the status bar's own time (iOS: a short wait, then a
    // 100ms fade to the color it was just given), not over the whole glide: the
    // status bar is at its new color right away, so the page's has to be too
    const opTr = ms ? `opacity ${STATUS_FADE_MS}ms linear ${STATUS_FADE_DELAY}ms` : "none";
    if (go && prevTheme && prevTheme !== activeTheme) {
      // Theme already flipped to new league for instant status bar: fade the OLD
      // theme overlay smoothly from (1 - p) -> 0 so the page gradient has zero jump.
      // (an animation from (1 - p): no forced style / layout to start it)
      for (const a of themeFadeAnims) a.cancel();
      setFade(prevTheme, "0", "none");
      themeFadeAnims = ms ? fadeLayers().map((el) => el.animate({ opacity: [1 - p, 0] }, { duration: STATUS_FADE_MS, delay: STATUS_FADE_DELAY, easing: "linear", fill: "backwards" })) : [];
    } else if (!go) {
      if (s.blendTo !== g.to) {
        clearThemeBlend();
        setFade(g.to);
      }
      setFade(undefined, "0", opTr);
    } else {
      clearThemeBlend();
    }
  } else {
    clearThemeBlend();
  }
  const onEnd = (e) => { if (e.target === main && e.propertyName === "transform") finishGlide(); };
  main.addEventListener("transitionend", onEnd);
  glide = { n: s.n, go, onEnd, timer: setTimeout(finishGlide, ms + 50) };
}
// The search page, let go of: on in (pulled far enough, or flicked), the
// scores off to the right, then it's open; or back off to the left
function endPeek(s, cancelled) {
  const vx = releaseSpeed(s);
  const dx = s.base + s.dx;
  const flick = vx > 0.18 && s.dx > 10;
  const go = !cancelled && dx > 0 && (dx > s.w * 0.22 || flick);
  const stride = s.w + SWIPE_GAP;
  const rest = go ? Math.max(0, stride - dx) : Math.abs(dx);
  const { ms, ease } = glideTiming(rest, Math.abs(vx), go ? 250 : 200, go ? 400 : 340);
  const moving = [main, s.top, ...s.peek];
  const tr = ms ? `transform ${ms}ms ${ease}, opacity ${ms}ms ${ease}` : "none";
  for (const el of moving) el.style.transition = tr;
  tabbarEl.style.transition = ms ? `translate ${ms}ms ${ease}` : "none";
  main.style.transform = s.top.style.transform = `translate3d(${go ? stride : 0}px, 0, 0)`;
  tabbarEl.style.translate = `${go ? stride : 0}px 0`;
  for (const el of s.peek) el.style.transform = `translate3d(${go ? 0 : -stride}px, 0, 0)`;
  sliding = true;
  setTimeout(() => {
    if (go) openSearch(); else unpeekSearch(); // (open first: it covers the scores going back in place)
    for (const el of [main, s.top]) el.style.transition = el.style.transform = "";
    tabbarEl.style.transition = tabbarEl.style.translate = "";
    main.style.opacity = "";
    main.classList.remove("sliding");
    sliding = false;
  }, ms + 30);
}
// The glide's end. Also called early when you start the next swipe before it
// finished: it lands at once, so swipes can follow each other as fast as you go.
function finishGlide() {
  if (!glide) return;
  const { n, go, timer, onEnd } = glide;
  glide = null;
  clearTimeout(timer);
  main.removeEventListener("transitionend", onEnd);
  if (go) {
    heldRender = null; // (for the league you left)
    land(n);
  }
  clearThemeBlend();
  main.style.transition = main.style.transform = main.style.opacity = "";
  main.classList.remove("sliding");
  for (const side of [1, -1]) ghosts[side].style.transition = ghosts[side].style.transform = ghosts[side].style.opacity = "";
  sliding = false;
}
// A touch mid-glide: where the page that's arriving is drawn right now (the
// page it lands as is put there), then the glide is ended
function catchGlide() {
  if (!glide) return 0;
  const x = glide.go ? shownX(ghosts[glide.n]) : shownX(main);
  finishGlide();
  return Math.round(x);
}
// (caught by a touch that isn't a swipe, e.g. at the screen's edge: it just
// finishes gliding back into place from there)
function settleCaught(base) {
  const s = { base, dx: 0, w: innerWidth, n: 0, blendTo: null, samples: [{ x: 0, t: 0 }] };
  startSliding();
  moveSlide(s);
  endSlide(s, true);
}
// The page that slid in (from side n) becomes the page. The page you left
// becomes the page on the other side, to swipe back to; the side it came in
// from gets the next league along, drawn right after the landing frame paints.
function land(n) {
  const g = ghosts[n], back = ghosts[-n];
  const to = g.to, html = g.html, from = view, fromHtml = shownPage, stMeasured = g._stMeasured;
  const fromNodes = [...main.childNodes];
  if (scrollY > 0) scrollTo(0, 0); // the new league starts at its top, as the slide showed
  main.replaceChildren(...g.firstChild.childNodes);
  // Clear any stuck class carried over; at scrollY=0 nothing is pinned yet
  main.querySelectorAll(".league-title.stuck").forEach((h) => h.classList.remove("stuck"));
  if (!stMeasured) whenIdle(() => setupStandings()); // (below the first screen: drawGhostSide)
  else if (main.querySelector(".lg-standings")) {
    // Already measured in ghost; only ensure ResizeObserver watches the moved set
    const set = main.querySelector(".lg-standings");
    if (typeof standingsRO !== "undefined" && standingsRO && set && !watchedSets.has(set)) {
      standingsRO.observe(set);
      watchedSets.add(set);
    }
  }
  g.to = undefined;
  g.html = null; // empty: drawn on the very next frame
  g._key = "";
  g._stMeasured = false;
  back.firstChild.replaceChildren();
  back.to = from;
  back.html = fromHtml;
  back._key = `${to}|${filter || ""}|${yyyymmdd(day)}`;
  back._stMeasured = false;
  back.pending = fromNodes; // moved in right after landing (or immediately if swiped back)
  if (touching) flushGhost(back); // or now if a finger is on them: they must stay in the page

  setView(to, html);
  ghostsView = null; // the next one along still to draw
  // The next one along, drawn during the glide (drawSpare): it takes this
  // side's place, and the page that just emptied becomes the spare
  const ready = spare && spare.key === `${to}|${n}|${filter || ""}|${yyyymmdd(day)}` && spare.el.firstChild.childElementCount > 0;
  if (ready) {
    const el = spare.el;
    spare = { el: g, key: "" };
    g.style.transition = g.style.transform = g.style.opacity = ""; // (off screen again, at its side)
    ghosts[n] = el;
    el._key = ghostKey();
  }
  // Prepare the ONE missing side right after the landing frame paints (no 600ms lag!)
  clearTimeout(ghostTimer);
  requestAnimationFrame(() => {
    ghostTimer = setTimeout(() => {
      if (!settled()) return prepareGhosts(60);
      flushGhost(back);
      if (!ready) drawGhostSide(n, { v: null });
      ghostsView = view;
      ghostsKey = `${view}|${filter || ""}|${yyyymmdd(day)}`;
      ghostsDrawnAt = Date.now();
    }, 16);
  });
}
// After the frames that are moving: idle time, or within 500ms at the latest
const whenIdle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 500 }) : setTimeout(f, 120));
function flushGhost(g) {
  if (!g.pending) return;
  g.firstChild.replaceChildren(...g.pending);
  g.pending = null;
}

// A swipe has begun: get the page ready to move
function startSliding() {
  cancelHold(); // not a long press either
  clearTimeout(ghostTimer);
  // (the header's height: kept current by its ResizeObserver. Measured here
  // only if it never was: read right after a landing swapped the page in, it
  // laid the whole page out on the spot, 8-10ms as a new swipe began)
  if (!lastStickyTop) updateStickyTop();
  ensureGhosts();
  main.classList.add("sliding"); // (main is on its own layer all along on touch screens: style.css)
}
// A touch is followed on the whole document while it lasts, not just the
// games: the element under the finger can move (a swipe landing moves the
// page you were on to the side), and its touch events go with it.
const seen = new WeakSet(); // (each event handled once: main and document both hear most)
function onTouchMove(e) {
  if (seen.has(e)) return;
  seen.add(e);
  if (!slide) return;
  const t = e.touches[0];
  const dx = t.clientX - slide.x0;
  const dy = t.clientY - slide.y0;
  if (!slide.sideways) {
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return; // lock quickly for instant finger tracking
    // Mostly up / down (a scroll), or a card menu / league menu is up: not a swipe
    if (Math.abs(dx) < 1.15 * Math.abs(dy) || held || cardMenuOpen() || leagueMenuOpen()) return (slide = null);
    // On a table that scrolls sideways, and it can still go that way: its drag
    // (at its very left or right, a drag past that end is the page's)
    if (sideScrollsToward(slide.scroller, dx)) return (slide = null);
    slide.sideways = true;
    startSliding();
  }
  e.preventDefault(); // ours now: the page doesn't scroll while it slides
  slide.samples.push({ x: t.clientX, t: e.timeStamp });
  if (slide.samples.length > 12) slide.samples.shift();
  slide.dx = dx;
  moveSlide(slide); // straight away: touch moves already come once per frame
}
function onTouchEnd(e) {
  if (seen.has(e)) return;
  seen.add(e);
  if (e.type === "touchend" && e.touches.length > 0) return;
  document.removeEventListener("touchmove", onTouchMove, { passive: false });
  document.removeEventListener("touchend", onTouchEnd);
  document.removeEventListener("touchcancel", onTouchEnd);
  touching = false;
  const s = slide;
  slide = null;
  if (s) e.type === "touchcancel" ? s.sideways && endSlide(s, true) : release(s, e);
  // A refresh that came in while the finger was down (once any coast stops)
  if (heldRender) renderSoon(...heldRender);
}
// The finger lifted: finish the swipe
function release(s, e) {
  const t = e.changedTouches[0];
  const dx = t.clientX - s.x0;
  const dy = t.clientY - s.y0;
  s.samples.push({ x: t.clientX, t: e.timeStamp });
  if (!s.sideways) {
    // A flick so quick it ended before we saw it move: still a swipe if it
    // went clearly sideways
    const quick = e.timeStamp - s.samples[0].t < 250;
    if (!quick || Math.abs(dx) < 24 || Math.abs(dx) < 1.15 * Math.abs(dy) || held || cardMenuOpen() || leagueMenuOpen() || sideScrollsToward(s.scroller, dx)) return;
    startSliding();
  }
  s.dx = dx;
  moveSlide(s);
  endSlide(s);
}
// The tab bar's place, kept: read on every touch, right after a landing it
// laid the whole page out on the spot (up to ~20ms as a new swipe began).
// Measured again when it may have moved: its size, the window's, the page's
// classes (full screen, a sheet open).
let tabbarRect = null;
const dropTabbarRect = () => { tabbarRect = null; };
new ResizeObserver(dropTabbarRect).observe(tabbarEl);
addEventListener("resize", dropTabbarRect, { passive: true });
new MutationObserver(dropTabbarRect).observe(document.body, { attributes: true, attributeFilter: ["class"] });
function nearBottomBar(x, y) {
  if (!tabBar.matches) return false;
  if (y >= innerHeight - 28) return true; // iOS home-indicator zone (app switcher)
  const r = tabbarRect ||= tabbarEl.getBoundingClientRect();
  return r.width > 0 && x >= r.left - 14 && x <= r.right + 14 && y >= r.top - 14 && y <= r.bottom + 14;
}
// Anywhere below the header: mid-glide your finger can land on the page that's
// sliding in (it ignores touches) or the bare background, not the games.
document.addEventListener("touchstart", (e) => {
  // Never steal touches from the header, mobile bottom tabbar/dial, menus, or open game/team sheets
  if (dial || e.target.closest?.(".top, .tabbar, .card-menu, .game-view, .team-view, .search-view") || document.body.classList.contains("sheet-open") || searchIsOpen()) return;
  const t = e.touches[0];
  if (nearBottomBar(t.clientX, t.clientY)) return;
  touching = true;
  document.addEventListener("touchmove", onTouchMove, { passive: false });
  document.addEventListener("touchend", onTouchEnd);
  document.addEventListener("touchcancel", onTouchEnd);
  const w = innerWidth;
  // A long note or a standings table scrolls sideways itself: not a league swipe
  slide = e.touches.length === 1 && t.clientX > EDGE && t.clientX < w - EDGE
    ? { x0: t.clientX, y0: t.clientY, w, dx: 0, base: 0, sideways: false, n: 0, blendTo: null, scroller: sideScroller(e.target), samples: [{ x: t.clientX, t: e.timeStamp }] }
    : null;
  // Still gliding from the last swipe: caught where it is, like a page on
  // iOS. It lands (the page arriving becomes the page), but stays drawn right
  // where it was under your finger, and this touch carries on moving it.
  if (sliding) {
    const base = catchGlide();
    if (slide && Math.abs(base) >= 1) {
      slide.base = base;
      slide.sideways = true; // (a page in motion: this touch is a swipe)
      startSliding();
      moveSlide(slide);
    } else if (Math.abs(base) >= 1) settleCaught(base);
  }
}, { passive: true });
// Fully isolate touch events on the mobile bottom tab bar so dialing/swiping
// across filter tabs never triggers a league page swipe underneath
tabbarEl.addEventListener("touchstart", (e) => { if (tabBar.matches) e.stopPropagation(); }, { passive: true });
tabbarEl.addEventListener("touchmove", (e) => { if (tabBar.matches) e.stopPropagation(); }, { passive: true });
main.addEventListener("touchmove", onTouchMove, { passive: false }); // (keeps the browser waiting for us on the games)
// Trackpad: the same swipe from two fingers sideways (cards.js turns its
// wheel steps into a drag). Anywhere on the scores, header included; not
// with a game, team page, search or a menu open (a game: game.js's).
wheelSwipers.push({
  claim: (e) => !document.body.classList.contains("game-open") && !document.body.classList.contains("sheet-open")
    && !(typeof searchIsOpen === "function" && searchIsOpen()) && !(typeof isTeamOpen === "function" && isTeamOpen())
    && !dial && !held && !cardMenuOpen() && !leagueMenuOpen() && !cal.classList.contains("open")
    && !e.target.closest?.(".settings, .cal, .league-menu, .card-menu"),
  start() {
    const base = sliding ? catchGlide() : 0; // (still gliding from the last one: caught where it is)
    touching = true; // (a refresh waits till it's over, as for a finger)
    slide = { x0: 0, y0: 0, w: innerWidth, dx: 0, base, sideways: true, n: 0, blendTo: null, scroller: null, samples: [], wheel: true };
    startSliding();
  },
  move(dx) {
    if (!slide?.wheel) return;
    slide.dx = dx;
    moveSlide(slide);
  },
  end(dx, vx) {
    const s = slide;
    slide = null;
    touching = false;
    if (!s?.wheel) return;
    s.dx = dx;
    s.vx = vx;
    endSlide(s);
    if (heldRender) renderSoon(...heldRender);
  },
});
main.addEventListener("touchend", onTouchEnd);
main.addEventListener("touchcancel", onTouchEnd);


// Filters: Games (all of them, no filter), Live (in progress), Close (late
// and close), Later (upcoming), Final (finished). One at a time, always one
// lit; Live…Final apply to today, so picking one from another day jumps to today.
const filterBtns = { live: $("live-btn"), close: $("close-btn"), later: $("later-btn"), final: $("final-btn") };
const gamesBtn = $("games-btn"); // the tab for no filter (all games)
// The tab you're on, tapped again (the phone's tab bar, like an iPhone
// app's): back to the top of the page, if you'd scrolled down
// (our own ease-out, quicker than the browser's smooth scroll, whose speed
// can't be set (~830ms from 1300px down in Chrome): 250ms + 1ms per 5px,
// at most 500ms. A finger or wheel on the
// page stops it where it is.)
let toTopRaf = 0;
function tabToTop() {
  if (!tabBar.matches || scrollY <= 0) return;
  cancelAnimationFrame(toTopRaf);
  if (reducedMotion()) return scrollTo(0, 0);
  const from = scrollY, t0 = performance.now(), ms = Math.min(500, 250 + from / 5);
  const stop = () => { cancelAnimationFrame(toTopRaf); off(); };
  const off = () => { for (const ev of ["touchstart", "wheel"]) removeEventListener(ev, stop); };
  for (const ev of ["touchstart", "wheel"]) addEventListener(ev, stop, { passive: true, once: true });
  const step = (now) => {
    const p = Math.min(1, (now - t0) / ms);
    scrollTo(0, Math.round(from * (1 - (1 - (1 - p) ** 3)))); // (ease-out cubic)
    if (p < 1) toTopRaf = requestAnimationFrame(step);
    else off();
  };
  toTopRaf = requestAnimationFrame(step);
}
gamesBtn.onclick = () => {
  if (!filter) return tabToTop(); // already there
  setFilter(null);
  if (!renderFromCache(true)) refreshAll();
};
function setFilter(f, save = true, fade = save) {
  if (f !== filter) heldPins.clear();
  if (fade && f !== filter) enter = { dx: 0 };
  filter = f;
  for (const [k, b] of Object.entries(filterBtns)) {
    b.classList.toggle("on", k === f);
    b.setAttribute("aria-pressed", String(k === f));
  }
  gamesBtn.classList.toggle("on", !f); // Games: no filter
  gamesBtn.setAttribute("aria-pressed", String(!f));
  placeBubble();
}
for (const [k, b] of Object.entries(filterBtns)) {
  b.onclick = () => {
    // Clicking the filter you're on keeps it (like any tab bar): Games is
    // how you go back to every game (or Esc on a keyboard).
    if (filter === k) return tabToTop();
    setFilter(k);
    // (the bubble starts sliding this frame; the games are swapped the next,
    // so the slide never waits on them)
    afterFrame(() => {
      if (filter !== k) return; // (another tab picked meanwhile: it does its own)
      if (filter && !isToday(day)) go(new Date());
      else if (!renderFromCache(true)) refreshAll();
    });
  };
}
// Esc backs out one step at a time: if a menu, Settings or the calendar is
// open, Esc just closes that (their own handlers); only when nothing is open
// does it turn off the filter. Checked before those handlers run (capture),
// so closing something never also clears the filter in the same press.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !filter || e.target.closest?.("input, textarea")) return;
  const somethingOpen = leagueMenuOpen() || cardMenuOpen() || settingsWanted || cal.classList.contains("open") || searchIsOpen()
    || document.body.classList.contains("game-open"); // (an open game: Esc closes it)
  if (somethingOpen) return;
  setFilter(null);
  if (!renderFromCache()) refreshAll();
}, true);

// The tab bar as a dial (phones): drag sideways along the bar and the bubble
// moves the other way, like turning a dial, from tab to tab; let go and the
// tab it's on is picked. So every tab is in reach of your thumb wherever it
// rests on the bar. A plain tap still just picks the tab you tap.
const DIAL_GAIN = 2.5; // bubble moves 2.5px for each px your finger moves
const dialTabs = () => [gamesBtn, ...Object.values(filterBtns)]; // left to right
let dial = null;       // { id, x0, bubble0, moved, tab, tabs, w }
let dialed = false;    // a dial just ended: skip the tap that comes with it
tabbarEl.addEventListener("pointerdown", (e) => {
  dialed = false;
  if (!tabBar.matches || e.pointerType === "mouse" || leagueMenuOpen() || !e.target.closest(".date-left")) return; // (not the league button)
  const bar = filterRow.getBoundingClientRect();
  const b = bubble.getBoundingClientRect();
  dial = { id: e.pointerId, x0: e.clientX, bubble0: b.left - bar.left, moved: false, tab: null, tabs: null, w: b.width };
});
tabbarEl.addEventListener("pointermove", (e) => {
  if (!dial || e.pointerId !== dial.id) return;
  const dx = e.clientX - dial.x0;
  if (!dial.moved) {
    if (Math.abs(dx) < 6) return; // still a tap
    dial.moved = true;
    const bar = filterRow.getBoundingClientRect();
    dial.tabs = dialTabs().map((t) => { const r = t.getBoundingClientRect(); return { t, left: r.left - bar.left, width: r.width }; });
    try { tabbarEl.setPointerCapture(e.pointerId); } catch {} // keep the moves even off the bar
    tabbarEl.classList.add("dialing");
    bubble.classList.remove("ready"); // follows the finger exactly, no lag
  }
  // Bubble goes the opposite way to the finger, kept inside the bar
  const tabs = dial.tabs;
  const first = tabs[0].left, lastTab = tabs[tabs.length - 1];
  const w = dial.w;
  const x = Math.min(lastTab.left + lastTab.width - w, Math.max(first, dial.bubble0 - dx * DIAL_GAIN));
  // The tab under the bubble's middle lights up, and the bubble takes its width
  const mid = x + w / 2;
  const on = tabs.find((t) => mid < t.left + t.width) || lastTab;
  if (on.t !== dial.tab) {
    dial.tab?.classList.remove("dial-on");
    on.t.classList.add("dial-on");
    dial.tab = on.t;
    dial.w = on.width;
    navigator.vibrate?.(5); // a click per tab, where the phone supports it
  }
  slideThumb(bubble, { x, y: bubble._box?.y, w: on.width }, false);
});
function endDial(pick) {
  const d = dial;
  dial = null;
  if (!d?.moved) return;
  dialed = true;
  tabbarEl.classList.remove("dialing");
  d.tab?.classList.remove("dial-on");
  bubble.classList.add("ready"); // glides onto the tab
  if (pick && d.tab) pickTab(d.tab);
  placeBubble();
}
tabbarEl.addEventListener("pointerup", () => endDial(true));
tabbarEl.addEventListener("pointercancel", () => endDial(false));
// The tap that ends a dial isn't a tap on a tab
tabbarEl.addEventListener("click", (e) => {
  if (!dialed) return;
  dialed = false;
  e.stopImmediatePropagation();
  e.preventDefault();
}, true);
// Pick the tab the dial landed on (Games = no filter)
function pickTab(t) {
  const k = Object.keys(filterBtns).find((f) => filterBtns[f] === t) || null;
  if (k === filter) return; // already there
  setFilter(k);
  if (filter && !isToday(day)) go(new Date());
  else if (!renderFromCache(true)) refreshAll();
}
// Lock portrait orientation where the browser/PWA allows it on phones
if (tabBar.matches && touchScreen.matches) screen.orientation?.lock?.("portrait").catch?.(() => {});

document.addEventListener("visibilitychange", async () => {
  if (document.hidden) return schedule();
  if (dayRolledOver()) {
    // Back after midnight (e.g. the next morning): check whether last night's
    // games are still on; if not, go straight to today.
    if (busy.size) await load();
    if (!busy.size) return goToday();
    return;
  }
  if (isToday(day) || busy.size) load();
  else schedule();
});

// Section headers are see-through while they scroll with the page (nothing is
// under them there) and painted with the page's gradient once they near the
// top: from HEAD_LEAD px before they pin (so a scroll the page runs ahead of
// us never shows cards under one that isn't painted yet), while pinned, and
// while the next one pushes them up and away (cards are under them then).
// --head-y is where on the screen a header is, so its gradient is cut from
// the page's at that height: exact while pinned (it doesn't move), and within
// the frame's scroll while it moves. Offsets are cached whenever sections or
// layout change, so scroll frames do pure arithmetic, no layout reads.
{
  const HEAD_LEAD = 96; // (a fast flick can move ~80px between frames)
  let scrollQueued = false, measureQueued = false;
  let cachedHeads = []; // [{ h, top, bot, hh }] (document y of its section, its height)
  const applyStuck = () => {
    scrollQueued = false;
    if (!cachedHeads.length) return;
    const y = scrollY, st = stickyTop();
    for (let i = 0; i < cachedHeads.length; i++) {
      const c = cachedHeads[i];
      const inFlow = c.top - y;
      const at = inFlow > st ? inFlow : Math.min(st, c.bot - y - c.hh); // (where it is on the screen)
      const stuck = at <= st + HEAD_LEAD && at + c.hh > st;
      if (c.h.classList.contains("stuck") !== stuck) c.h.classList.toggle("stuck", stuck);
      if (stuck && c.h._y !== at) {
        c.h._y = at;
        c.h.style.setProperty("--head-y", `${at}px`);
      }
    }
  };
  const measureHeads = () => {
    measureQueued = false;
    const y = scrollY;
    const secs = [...main.querySelectorAll(".league")];
    const next = [];
    for (const sec of secs) {
      const h = sec.querySelector(":scope > .league-title");
      if (!h) continue;
      const r = sec.getBoundingClientRect();
      next.push({ h, top: r.top + y, bot: r.bottom + y, hh: h.offsetHeight });
    }
    cachedHeads = next;
    applyStuck();
  };
  alignSectionHeaders = measureHeads;
  const queueScroll = () => { if (!scrollQueued) { scrollQueued = true; requestAnimationFrame(applyStuck); } };
  const queueMeasure = () => { if (!measureQueued) { measureQueued = true; requestAnimationFrame(measureHeads); } };
  addEventListener("scroll", queueScroll, { passive: true });
  addEventListener("resize", queueMeasure, { passive: true });
  new MutationObserver(queueMeasure).observe(main, { childList: true });
  new ResizeObserver(queueMeasure).observe(main);
}

// Phones: the bottom tab bar lives at the end of <body>, not inside the sticky
// header (iPhone Safari lets a fixed bar inside a sticky element drift with it
// while scrolling). Desktop: back in the header row, where it lays out inline.
{
  const home = tabbarEl.parentNode, next = tabbarEl.nextSibling;
  const placeTabbar = () => {
    if (tabBar.matches) { if (tabbarEl.parentNode !== document.body) document.body.append(tabbarEl); }
    else if (tabbarEl.parentNode !== home) home.insertBefore(tabbarEl, next);
    placeBubble(true);
  };
  tabBar.addEventListener("change", placeTabbar);
  placeTabbar();
}

// Back where you left off: populate header first so placeBubble measures settled dimensions
applyTheme(view);
showDay();
renderLeagueBtn();
// (the filter isn't remembered: a fresh visit always starts on Games)
try { localStorage.removeItem("filter"); } catch {} // (cleans up the old saved one)
setFilter(null, false);
placeBubble(true);
refreshAll();

// ---------- Lazy critical-path loaders (game & mobile team modules) ----------
// Keeps initial paint fast: only scoreboard.css + cards.js + app.js block startup.
// Stylesheets always insert in strict cascade order: scoreboard.css -> game.css -> team.css.
function loadCssOnce(href, id, afterEl) {
  const existing = document.getElementById(id);
  if (existing) {
    if (existing.dataset.loaded === "1") return Promise.resolve();
    return new Promise((res) => {
      existing.addEventListener("load", () => res(), { once: true });
      existing.addEventListener("error", () => res(), { once: true });
    });
  }
  return new Promise((res) => {
    const link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => { link.dataset.loaded = "1"; res(); };
    link.onerror = () => res();
    (afterEl || document.head.lastElementChild).after(link);
  });
}
function loadScriptOnce(src, id) {
  const existing = document.getElementById(id);
  if (existing) {
    if (existing.dataset.loaded === "1") return Promise.resolve();
    return new Promise((res, rej) => {
      existing.addEventListener("load", () => res(), { once: true });
      existing.addEventListener("error", rej, { once: true });
    });
  }
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.id = id;
    s.src = src;
    s.onload = () => { s.dataset.loaded = "1"; res(); };
    s.onerror = rej;
    document.body.appendChild(s);
  });
}
let gameModPromise = null;
function ensureGameModule() {
  if (gameModPromise) return gameModPromise;
  const anchor = document.getElementById("css-scoreboard");
  gameModPromise = Promise.all([
    loadCssOnce("game.css", "css-game", anchor),
    loadScriptOnce("game.js", "js-game"),
  ]).then(() => {
    // If currently on a single league view, render cached/loaded standings right away
    const leagues = leaguesFor(view);
    if (leagues.length === 1) window.onLeagueStandingsLoaded?.(leagues[0]);
  }).catch((err) => {
    gameModPromise = null;
    console.error("Failed to load game module:", err);
  });
  return gameModPromise;
}
let teamModPromise = null;
function ensureTeamModule() {
  if (teamModPromise) return teamModPromise;
  teamModPromise = ensureGameModule().then(() => {
    const anchor = document.getElementById("css-game") || document.getElementById("css-scoreboard");
    return Promise.all([
      loadCssOnce("team.css", "css-team", anchor),
      loadScriptOnce("team.js", "js-team"),
    ]);
  }).catch((err) => {
    teamModPromise = null;
    console.error("Failed to load team module:", err);
  });
  return teamModPromise;
}

// Anticipation (McMaster-Carr's way): whatever the pointer comes to rest on,
// or a finger touches down on, starts loading then, before the click, so it
// opens at once: a game (a card, a search result, a team page's row), a
// team, a league. Each is loaded once and kept fresh by its own loader (a
// second hover costs nothing). A pointer only passing over doesn't count:
// it has to stay 60ms.
const INTENT_SEL = ".card[data-id], [data-game], [data-tp-game], [data-team], .lg-item[data-view], [data-league]";
function warmIntent(el) {
  if (navigator.connection?.saveData) return;
  const gid = el.dataset.id || el.dataset.game || el.dataset.tpGame;
  if (gid) {
    const team = el.dataset.tpGame && typeof openTeamLeague !== "undefined" ? openTeamLeague : null;
    const league = el.dataset.league || team;
    const snap = (typeof searchSnaps !== "undefined" && searchSnaps.get(gid)) || (team && typeof teamSnapForGame === "function" ? teamSnapForGame(gid, team) : null);
    return void ensureGameModule().then(() => typeof preloadGame === "function" && preloadGame(gid, { league, snap }));
  }
  if (el.dataset.team) {
    const [k, id] = el.dataset.team.split(":");
    return void ensureTeamModule().then(() => typeof loadTeamData === "function" && loadTeamData(k, id));
  }
  const k = el.dataset.view || el.dataset.league;
  if (k === "all") for (const x of enabledLeagues()) prefetchLeague(x);
  else if (LEAGUES[k]) prefetchLeague(k);
}
let intentEl = null, intentTimer = 0;
document.addEventListener("pointerover", (e) => {
  if (e.pointerType === "touch") return; // (a finger: on touching down, below)
  const el = e.target.closest?.(INTENT_SEL);
  if (el === intentEl) return;
  intentEl = el;
  clearTimeout(intentTimer);
  if (el) intentTimer = setTimeout(() => warmIntent(el), 60);
}, { passive: true });
document.addEventListener("pointerdown", (e) => {
  const el = e.target.closest?.(INTENT_SEL);
  if (el) warmIntent(el);
}, { passive: true, capture: true });
document.addEventListener("focusin", (e) => { // (the keyboard: a card or row tabbed to)
  const el = e.target.closest?.(INTENT_SEL);
  if (el) warmIntent(el);
});

// Phased background warmup: runs AFTER visible scores finish painting so
// background standings/TV/module fetches never steal bandwidth from first paint.
const scheduleIdle = window.requestIdleCallback || ((fn) => setTimeout(fn, 140));
let warmupStarted = false;
function schedulePostLoadWarmup() {
  if (warmupStarted) return;
  warmupStarted = true;
  const onSingleLeague = leaguesFor(view).length === 1;
  const loadDeferred = () => {
    ensureGameModule().then(() => {
      // Stagger conference standings with active league prioritized first
      if (typeof loadConfStandings === "function") {
        const order = enabledLeagues().slice();
        if (onSingleLeague && order.includes(view)) {
          order.splice(order.indexOf(view), 1);
          order.unshift(view);
        }
        order.forEach((k, i) => setTimeout(() => loadConfStandings(k), i * 250));
      }
      if (typeof prefetchWatch === "function") prefetchWatch();
      scheduleIdle(() => ensureTeamModule(), { timeout: 2000 });
      // the search page's coming games (Games to Watch): there before it opens
      setTimeout(() => scheduleIdle(() => typeof loadUpcoming === "function" && loadUpcoming(), { timeout: 3000 }), 1500);
    });
  };
  if (onSingleLeague) setTimeout(loadDeferred, 0);
  else scheduleIdle(loadDeferred, { timeout: 900 });
}
// Safety ceiling: if initial network is offline/very slow, still warm modules cleanly
setTimeout(markFirstLoadDone, 1200);

// Service Worker: the app's files from the phone (instant opens, sw.js).
// Updates: a new version (sw.js VERSION) downloads in the background and is
// switched to when the app is put away, never while it's in use, so the next
// time it's opened it's the new one. Coming back to the app looks for one.
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  addEventListener("load", () => {
    scheduleIdle(() => navigator.serviceWorker.register("sw.js").then(watchForUpdates).catch(() => {}), { timeout: 3000 });
  }, { once: true });
}
function watchForUpdates(reg) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return; // (the first install: nothing to reload)
    reloading = true;
    location.reload();
  });
  let armed = false;
  const whenPutAway = () => {
    if (!reg.waiting || !navigator.serviceWorker.controller || armed) return;
    armed = true;
    const go = () => reg.waiting?.postMessage("activate");
    if (document.hidden) return go();
    document.addEventListener("visibilitychange", function away() {
      if (!document.hidden) return;
      document.removeEventListener("visibilitychange", away);
      go();
    });
  };
  whenPutAway();
  reg.addEventListener("updatefound", () => {
    const w = reg.installing;
    w?.addEventListener("statechange", () => { if (w.state === "installed") whenPutAway(); });
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
}

// Settings → the reload button: the latest version, whatever's been cached
// (the Home Screen app or Safari holding an old copy). Offline it does
// nothing, so a working copy is never thrown away: the latest page has to
// come through first. Then: the service worker unregistered, every saved
// cache deleted (app shell and logos alike), the browser's own copy of every
// app file fetched again, and the page opened at a new address (?r=…) so
// nothing can answer with an old one.
const APP_FILES = ["./", "scoreboard.css", "cards.js", "app.js", "game.css", "game.js", "team.css", "team.js", "teams.js?v=2", "manifest.json", "sw.js"]; // (sw.js CORE_ASSETS, less the fonts and icon)
async function hardRefresh(btn) {
  if (btn.classList.contains("is-busy")) return;
  btn.classList.add("is-busy");
  const fresh = (u) => fetch(u, { cache: "reload" }).catch(() => {});
  try {
    const page = await fetch(`./?r=${Date.now()}`, { cache: "reload" });
    if (!page.ok) throw new Error();
  } catch {
    btn.classList.remove("is-busy"); // (offline: keep the copy that works)
    return;
  }
  const clear = (async () => {
    const regs = await navigator.serviceWorker?.getRegistrations?.().catch(() => []) || [];
    await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
    const keys = await (window.caches?.keys().catch(() => []) || []);
    await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
    await Promise.all(APP_FILES.map(fresh));
  })();
  await Promise.race([clear, new Promise((r) => setTimeout(r, 8000))]); // (never stuck: go anyway)
  location.replace(`${location.pathname}?r=${Date.now()}`);
}
$("hard-refresh")?.addEventListener("click", (e) => hardRefresh(e.currentTarget));

// A league's standings arrived (game.js): draw them under its games
window.onLeagueStandingsLoaded = (league) => {
  const leagues = leaguesFor(view);
  if (leagues.length === 1 && leagues[0] === league) renderSoon(leagues, leagues.map((k) => last[k] ?? null));
  // (a page beside this one, ready for a swipe, drawn before they came: again)
  else if (ghosts && (ghosts[1].to === league || ghosts[-1].to === league)) whenSettled(() => drawGhosts(true), 50);
};
// A league's standings scrolled sideways: rAF-batched fade updates (game.js scrollFades)
const lgPendingFades = new Set();
let lgFadeRaf = 0;
main.addEventListener("scroll", (e) => {
  if (!e.target.classList?.contains("gv-scroll") || typeof scrollFades !== "function") return;
  lgPendingFades.add(e.target);
  if (!lgFadeRaf) {
    lgFadeRaf = requestAnimationFrame(() => {
      lgFadeRaf = 0;
      lgPendingFades.forEach(scrollFades);
      lgPendingFades.clear();
    });
  }
}, { capture: true, passive: true });
addEventListener("resize", () => {
  const els = main.querySelectorAll(".lg-standings .gv-scroll");
  if (els.length && typeof alignStandingsNames === "function") { alignStandingsNames(main); syncSegBars(false, main); scrollFadesAll(els); } // (the switcher's thumb: its new size and place)
  // the neighbor pages waiting off screen for a swipe (a phone turned sideways)
  if (ghosts && typeof alignStandingsNames === "function") {
    for (const g of [ghosts[1], ghosts[-1]]) if (g.querySelector(".lg-standings")) { alignStandingsNames(g); syncSegBars(false, g); }
  }
}, { passive: true });
