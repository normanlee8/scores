// Live page: sport tabs, week strip + calendar, fetching and refresh.
// Card building lives in cards.js.

// How often today's scores refresh: fast while a game is on (or about to
// start), slow otherwise. Only leagues with a game on get the fast refresh.
const LIVE_MS = 5000;
const IDLE_MS = 60000;
// Which leagues a tab shows. "All" = every league turned on in settings.
const enabledLeagues = () => SETTINGS.order.filter((k) => SETTINGS.leagues.includes(k)); // your order
const leaguesFor = (v) => (v === "all" ? enabledLeagues() : [v]);
const isView = (v) => v === "all" || enabledLeagues().includes(v);

const $ = (id) => document.getElementById(id);
const main = $("main");
const viewsTrack = $("views");
const daysTrack = $("days");
const daysRow = $("days-row");
const dateFull = $("date-full");
const todayLink = $("today");
const nextLink = $("next-game");
const calWrap = $("cal-wrap");
const calBtn = $("cal-btn");
const cal = $("cal");

// Tab: from the link (#nba) if there is one, else the last one picked, else All
// Tab: from an old link with #nba if there is one, else the last one picked,
// else All. The address itself stays plain (no #…).
let view = [location.hash.slice(1), savedView()].find(isView) || "all";
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
let filter = null;    // "live" | "close" | null: the Live / Close filters (one at a time)
let day = startOfDay(new Date());
let calMonth = null;  // first day of the month shown in the calendar
let last = {};        // last good games per league, so a failed refresh keeps the old cards
let requestId = 0;    // ignore responses from a day/tab the user already left
let timer = null;
let busy = new Set(); // leagues with a game on right now (refreshed every 5s)
let fetchedAt = {};   // league → when its scores were last fetched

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

// ---------- sliding bubble ----------
// The league bar (.slider) has one .bubble behind its tabs; it slides to the active one.
function moveBubble(track, target, animate) {
  const bubble = track.querySelector(".bubble");
  if (!bubble || !target) return;
  if (!animate) bubble.style.transition = "none";
  bubble.style.width = `${target.offsetWidth}px`;
  bubble.style.height = `${target.offsetHeight}px`;
  bubble.style.transform = `translate(${target.offsetLeft}px, ${target.offsetTop}px)`;
  bubble.style.opacity = 1;
  if (!animate) {
    bubble.offsetWidth; // apply the jump before turning transitions back on
    bubble.style.transition = "";
  }
}
function placeBubbles() {
  moveBubble(viewsTrack, viewsTrack.querySelector(".active"), false);
  if (stripCenter) slideTo(daysFrom(stripCenter, day), false); // keep the date row aligned too
}

// ---------- sport tabs ----------
// Built from the leagues turned on in settings: All + each enabled league.
function renderTabs() {
  $("tab-list").innerHTML = ["all", ...enabledLeagues()]
    // mark the current tab right away so the bubble can be placed on first paint
    .map((k) => `<button class="tab${k === view ? " active" : ""}" data-view="${k}">${k === "all" ? "All" : LEAGUES[k].name}</button>`)
    .join("");
}
function savedView() {
  try { return localStorage.getItem("view"); } catch { return null; }
}
function setView(v, animate = true) {
  view = v;
  main.classList.toggle("pinnable", v === "all"); // tap a card to pin it (All only)
  try { localStorage.setItem("view", v); } catch {} // remembered per browser
  viewsTrack.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  moveBubble(viewsTrack, viewsTrack.querySelector(".active"), animate);
  refreshAll();
}

// ---------- date strip + title ----------
// The selected day always sits in the middle of 7 visible days, under a fixed
// bubble. Changing day slides the row of dates so the new one lands in the
// middle. The row holds extra days on each side so there's something to slide
// in; after each slide it's rebuilt around the new day (invisible, same spot).
const SPAN = 14;           // days rendered on each side of the selected day
let stripCenter = null;    // the day the row was last built around
let stripToday = "";       // which day was "Today" when the row was built
let recenterTimer = null;

function renderStrip() {
  stripCenter = day;
  stripToday = yyyymmdd(new Date());
  let html = "";
  for (let i = -SPAN; i <= SPAN; i++) {
    const d = addDays(day, i);
    const dow = isToday(d) ? "Today" : d.toLocaleDateString(undefined, { weekday: "short" });
    const letter = d.toLocaleDateString(undefined, { weekday: "narrow" }); // phones: "S"
    const mon = d.toLocaleDateString(undefined, { month: "short" });
    html += `
      <button class="day" data-ymd="${yyyymmdd(d)}">
        <span class="dow"><span class="long">${dow}</span><span class="short">${letter}</span></span>
        <span class="dom"><span class="mon">${mon} </span>${d.getDate()}</span>
      </button>`;
  }
  daysRow.innerHTML = html;
  slideTo(0, false);
}

// shift = how many days the selected day is from stripCenter
function slideTo(shift, animate) {
  const dayWidth = daysRow.parentElement.clientWidth / 7;
  daysRow.style.transition = animate ? "" : "none";
  daysRow.style.transform = `translateX(${-(SPAN - 3 + shift) * dayWidth}px)`;
  if (!animate) {
    daysRow.offsetWidth; // apply the jump before turning transitions back on
    daysRow.style.transition = "";
  }
  const ymd = yyyymmdd(day);
  daysRow.querySelectorAll(".day").forEach((b) => b.classList.toggle("selected", b.dataset.ymd === ymd));
}

const daysFrom = (a, b) => Math.round((b - a) / 86400000);

function showDay(animate) {
  const shift = stripCenter ? daysFrom(stripCenter, day) : Infinity;
  clearTimeout(recenterTimer);
  if (animate && Math.abs(shift) <= SPAN - 3) {
    slideTo(shift, true);
    recenterTimer = setTimeout(renderStrip, 400); // after the 0.35s slide
  } else {
    renderStrip(); // far jump (e.g. from the calendar): no slide
  }
  renderDateTitle();
  todayLink.hidden = isToday(day);
  nextLink.hidden = true; // shown again by findNext() once a date is found (today only)
}

// "Wednesday, Nov 25"
// "Wednesday, Nov 25" — "Wed, Nov 25" on the narrowest phones (under 360px),
// where the long form + the controls beside it don't fit.
const tiny = matchMedia("(max-width: 359.98px)");
function renderDateTitle() {
  dateFull.textContent = day.toLocaleDateString(undefined, { weekday: tiny.matches ? "short" : "long", month: "short", day: "numeric" });
}
tiny.addEventListener("change", renderDateTitle);

function go(newDay) {
  day = startOfDay(newDay);
  followsToday = isToday(day);
  if (filter && !isToday(day)) setFilter(null); // live games only exist today
  showDay(true);
  refreshAll();
}

// ---------- calendar ----------
// Two views: the days of a month, or (click the "November 2026" title) a grid
// of months with ‹ year › to jump to any month/year.
let calMode = "days";

function renderCal() {
  if (calMode === "months") return renderMonths();
  const start = addDays(calMonth, -calMonth.getDay());
  const title = calMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  let cells = "";
  for (let i = 0; i < 42; i++) { // always 6 rows, so the popover doesn't change height
    const d = addDays(start, i);
    const cls = ["cal-day",
      d.getMonth() !== calMonth.getMonth() && "out",
      isToday(d) && "is-today",
      sameDay(d, day) && "selected"].filter(Boolean).join(" ");
    cells += `<button class="${cls}" data-date="${yyyymmdd(d)}">${d.getDate()}</button>`;
  }
  cal.innerHTML = `
    <div class="cal-head">
      <button class="cal-nav" data-month="-1" aria-label="Previous month">‹</button>
      <button class="cal-title" data-mode="months" aria-label="Pick month and year">${title}${CAL_CARET}</button>
      <button class="cal-nav" data-month="1" aria-label="Next month">›</button>
    </div>
    <div class="cal-dows">${["S", "M", "T", "W", "T", "F", "S"].map((c) => `<span>${c}</span>`).join("")}</div>
    <div class="cal-grid">${cells}</div>
    <button class="cal-today" data-today>Today</button>`;
}

const CAL_CARET = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>`;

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
      <button class="cal-nav" data-year="-1" aria-label="Previous year">‹</button>
      <button class="cal-title" data-mode="days" aria-label="Back to days">${year}</button>
      <button class="cal-nav" data-year="1" aria-label="Next year">›</button>
    </div>
    <div class="cal-months">${months}</div>
    <button class="cal-today" data-today>Today</button>`;
}

function openCal() {
  calMonth = new Date(day.getFullYear(), day.getMonth(), 1);
  calMode = "days";
  renderCal();
  cal.hidden = false;
  requestAnimationFrame(() => cal.classList.add("open"));
  calBtn.setAttribute("aria-expanded", "true");
}
function closeCal() {
  cal.classList.remove("open");
  calBtn.setAttribute("aria-expanded", "false");
  setTimeout(() => { if (!cal.classList.contains("open")) cal.hidden = true; }, 200);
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
calBtn.onclick = toggleCal;
// The full date opens the calendar too (click, or Enter/Space when focused)
dateFull.tabIndex = 0;
dateFull.setAttribute("role", "button");
dateFull.setAttribute("aria-label", "Pick a date");
dateFull.onclick = toggleCal;
dateFull.onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleCal(); }
};
document.addEventListener("pointerdown", (e) => {
  if (cal.classList.contains("open") && !calWrap.contains(e.target) && !dateFull.contains(e.target)) closeCal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && cal.classList.contains("open")) closeCal();
});

// ← / → change the day (not while typing in a box, or with ⌘/Ctrl/Alt/Shift held)
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  e.preventDefault();
  go(addDays(day, e.key === "ArrowLeft" ? -1 : 1));
  if (cal.classList.contains("open")) { // keep an open calendar in step
    calMonth = new Date(day.getFullYear(), day.getMonth(), 1);
    calMode = "days";
    renderCal();
  }
});

// ---------- settings (gear) ----------
// League toggles decide which tabs show (and what All includes); favorites get
// the gold star, sort first, and — in college — show even when unranked.
const settingsBtn = $("settings-btn");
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
    s.src = "teams.js";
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
    return t ? `<div class="fav-chip" data-key="${k}:${id}">${CHIP_STAR}<b>${t[1]}</b><span>${t[2]}</span><small>${LEAGUES[k].name}</small>
      <button data-remove="${k}:${id}" aria-label="Unfollow ${t[2]}">×</button></div>` : "";
  });
  favList.innerHTML = favs.join("") || `<p class="hint">No favorites yet</p>`;
  renderResults();
}

// Best matches first: team code starts with what you typed ("gs"), then a word in
// the name does ("war" → Warriors), then it's anywhere in the name ("dela-WAR-e").
function matchRank(q, code, name) {
  if (code.toLowerCase().startsWith(q)) return 0;
  const n = name.toLowerCase();
  if (n.split(/[\s'.-]+/).some((w) => w.startsWith(q))) return 1;
  return n.includes(q) ? 2 : -1;
}
function renderResults() {
  const q = teamSearch.value.trim().toLowerCase();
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
  renderTabs();
  setView(isView(view) ? view : "all", false); // re-renders the cards with the new favorites
}

settingsPanel.onclick = (e) => {
  if (justDragged) return; // the click that ends a drag isn't a tap
  const b = e.target.closest("button");
  if (!b) return;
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
      Object.assign(drag, { moved: true, grabX: drag.x0 - r.left, grabY: drag.y0 - r.top });
      try { item.setPointerCapture(e.pointerId); } catch {} // keep getting moves even off the chip
      item.classList.add("dragging");
    }
    e.preventDefault();
    // Is the pointer over another chip? Move the dragged one before/after it.
    const over = [...container.querySelectorAll("[data-key]")].find((el) => {
      if (el === item) return false;
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    if (over) {
      const r = over.getBoundingClientRect();
      const after = vertical ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
      const ref = after ? over.nextElementSibling : over;
      if (ref !== item && item.nextElementSibling !== ref) slideOthers(container, item, () => container.insertBefore(item, ref));
    }
    // Keep the dragged chip under the pointer (wherever it now sits in the list)
    item.style.transform = "none";
    const r = item.getBoundingClientRect();
    item.style.transform = `translate(${e.clientX - drag.grabX - r.left}px, ${e.clientY - drag.grabY - r.top}px)`;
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

async function openSettings() {
  settingsBtn.setAttribute("aria-expanded", "true");
  await loadTeams();
  if (settingsBtn.getAttribute("aria-expanded") !== "true") return; // closed while loading
  renderSettings();
  settingsPanel.hidden = false;
  requestAnimationFrame(() => settingsPanel.classList.add("open"));
}
function closeSettings() {
  settingsPanel.classList.remove("open");
  settingsBtn.setAttribute("aria-expanded", "false");
  setTimeout(() => { if (!settingsPanel.classList.contains("open")) settingsPanel.hidden = true; }, 200);
}
settingsBtn.onclick = () => (settingsBtn.getAttribute("aria-expanded") === "true" ? closeSettings() : openSettings());
settingsBtn.addEventListener("pointerenter", loadTeams);
settingsBtn.addEventListener("pointerdown", loadTeams);
document.addEventListener("pointerdown", (e) => {
  if (settingsPanel.classList.contains("open") && !settingsPanel.contains(e.target) && !settingsBtn.contains(e.target)) closeSettings();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && settingsPanel.classList.contains("open")) closeSettings();
});

// ---------- data ----------
// A request that hangs (flaky Wi-Fi, a laptop waking from sleep) would hold up
// every refresh after it, so give up after 8s and keep the last scores.
const FETCH_TIMEOUT_MS = 8000;
async function fetchLeague(key) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const { api, query } = LEAGUES[key];
    const res = await fetch(`${api}?dates=${yyyymmdd(day)}${query ? `&${query}` : ""}`, { cache: "no-store", signal: abort.signal });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    calendars[key] = data.leagues?.[0]?.calendar; // for the "Next game" link
    fetchedAt[key] = Date.now();
    return (last[key] = toGames(data.events, LEAGUES[key]));
  } catch (err) {
    console.error(err);
    return last[key] || null;
  } finally {
    clearTimeout(timeout);
  }
}

// ---------- "Next game" (shown on today) ----------
// The page only loads one day at a time, but every scoreboard response includes
// the league's calendar: game days (NBA, college basketball), upcoming fight
// nights (UFC), or weeks (NFL, college football). A listed game day / fight night
// is used as-is. Days only get fetched to check when the calendar can't say:
// football (weeks → try the next 14 days) and college (a day can have games but
// none you'd see: Top 25 or a team you follow). Worked out once per tab per day.
const calendars = {};   // league → calendar from its latest scoreboard response
let nextDate = null;    // the date the link jumps to
let nextFor = "";       // which tab + day nextDate was found for
const etDay = (iso) => fromYmd(new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/New_York" }).replaceAll("-", ""));

// → { days, exact }: exact = these are real game days (no need to check them)
function candidateDays(key, after) {
  const cal = calendars[key];
  let days, exact = false;
  if (Array.isArray(cal) && typeof cal[0] === "string") { days = cal.map(etDay); exact = true; }              // game days
  else if (Array.isArray(cal) && cal[0]?.event) { days = cal.map((c) => etDay(c.startDate)); exact = true; } // fight nights
  else days = Array.from({ length: 14 }, (_, i) => addDays(after, i + 1));                                  // try the next 2 weeks
  days = days.filter((d) => d > after).sort((a, b) => a - b).slice(0, 14);
  return { days, exact: exact && !LEAGUES[key].top25 }; // college still filters what you see
}

async function hasGames(key, d) {
  const { api, query } = LEAGUES[key];
  try {
    const res = await fetch(`${api}?dates=${yyyymmdd(d)}${query ? `&${query}` : ""}`);
    return res.ok && toGames((await res.json()).events, LEAGUES[key]).length > 0;
  } catch { return false; }
}

async function firstDayWithGames(key, after) {
  const { days, exact } = candidateDays(key, after);
  if (exact) return days[0] || null; // straight from the calendar, no fetching
  for (let i = 0; i < days.length; i += 4) { // 4 at a time, earliest first
    const batch = days.slice(i, i + 4);
    const found = await Promise.all(batch.map((d) => hasGames(key, d)));
    const hit = batch.find((_, j) => found[j]);
    if (hit) return hit;
  }
  return null;
}

async function findNext() {
  const key = `${view}|${yyyymmdd(day)}`;
  if (!isToday(day)) return;
  if (nextFor === key) { nextLink.hidden = !nextDate; return; } // already know it
  nextFor = key;
  nextDate = null;
  const hits = (await Promise.all(leaguesFor(view).map((k) => firstDayWithGames(k, day)))).filter(Boolean);
  if (nextFor !== key) return; // tab or day changed meanwhile
  nextDate = hits.length ? hits.reduce((a, b) => (a < b ? a : b)) : null;
  $("next-label").textContent = view === "ufc" ? "Next event" : "Next game";
  nextLink.setAttribute("aria-label", `${$("next-label").textContent}: ${nextDate?.toDateString()}`);
  nextLink.hidden = !nextDate || !isToday(day);
}

// A game is on, or due to start within a minute (or late starting, up to 3h).
const isBusy = (games) => (games || []).some((g) => {
  const untilStart = g.start - Date.now();
  return g.phase === "in" || (g.phase === "pre" && untilStart < 60000 && untilStart > -3 * 3600000);
});
// Fetch a league again if it has a game on, or its scores are a minute old.
const stale = (key) => !last[key] || busy.has(key) || Date.now() - (fetchedAt[key] || 0) >= IDLE_MS - 1000;

async function load() {
  const id = ++requestId;
  try {
    const leagues = leaguesFor(view);
    const results = await Promise.all(leagues.map((k) => (stale(k) ? fetchLeague(k) : last[k])));
    if (id !== requestId) return; // a newer refresh took over (it schedules the next one)
    busy = new Set(leagues.filter((k, i) => isBusy(results[i])));
    if (stripToday !== yyyymmdd(new Date())) showDay(false); // past midnight: "Today" moves on
    saveScores(leagues, results);
    render(leagues, results);
    rollScores();
    findNext();
  } catch (err) {
    console.error(err);
  } finally {
    // Whatever happened, keep refreshing: one bad refresh mustn't stop updates.
    if (id === requestId) schedule();
  }
}

function render(leagues, results) {
  for (const games of results) for (const g of games || []) g.pinned = pins.has(g.id);
  // Live: only games in progress. Close: only live games that are late and
  // close (rules in cards.js). null = failed to load, kept as is.
  const keep = filter === "live" ? (g) => g.phase === "in" : filter === "close" ? (g) => g.close : null;
  if (keep) results = results.map((games) => games && games.filter(keep));
  const all = leagues.length > 1;
  if (!all) return update(section(leagues[0], LEAGUES[leagues[0]].name, results[0], false));
  // All: games with a team you follow, or that you pinned, go in a Favorites
  // section on top (from every league) and are left out of their league's
  // section below. Sports with nothing that day are skipped, so it's not a
  // list of "No games".
  // Favorites go sport by sport (your league order), each sport in the same
  // order as its own section: your teams, then live, upcoming, final by time.
  const mine = (g) => g.fav || g.pinned;
  const favs = results.flatMap((games) => sortGames((games || []).filter(mine)));
  const html = [
    favs.length ? section("favorites", "Favorites", favs, true, true) : "",
    ...leagues.map((key, i) => {
      const games = results[i] && results[i].filter((g) => !mine(g));
      return games && !games.length ? "" : section(key, LEAGUES[key].title || LEAGUES[key].name, games, true);
    }),
  ].join("");
  update(html || `<p class="message">${filter ? `No ${filter} games right now` : "No games"}</p>`);
}

// ---------- updating the page ----------
// Refreshes every few seconds mustn't move what you're looking at. Usually only
// scores/clocks change: then just those cards are swapped and the rest of the
// page isn't touched. When games come or go (a game turns close, ends, gets
// pinned), the page is rebuilt and the card you were looking at is put back
// in the same spot on screen.
let shownLayout = null;            // the page with every card blanked out
let shownCards = new Map();        // game id → that card's HTML
// Safari on iPhone: if the page gets shorter for even a moment while you're
// near the bottom (a short page, e.g. with Live / Close on), it pulls you up
// the page — often all the way to the top. So during an update the page never
// gets shorter (for a second), and if your position still changes while
// you're not touching the screen, you're put straight back.
let lastInput = 0;   // when you last touched, wheeled, clicked or pressed a key
for (const type of ["touchstart", "touchmove", "wheel", "pointerdown", "keydown"]) {
  addEventListener(type, () => (lastInput = performance.now()), { passive: true, capture: true });
}
const idle = () => performance.now() - lastInput > 2500; // incl. a flick's coasting
let holdTimer = null;
function update(html) {
  if (main.childElementCount) { // (not when starting from an empty page)
    main.style.minHeight = `${main.offsetHeight}px`;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => (main.style.minHeight = ""), 1000);
  }
  const wasIdle = idle();
  updateCards(html);
  if (wasIdle) keepScroll(scrollY);
}
function keepScroll(want) {
  const check = () => { if (idle() && Math.abs(scrollY - want) > 1) scrollTo(0, want); };
  requestAnimationFrame(() => requestAnimationFrame(check)); // after Safari lays it out
  setTimeout(check, 1100); // and after the height hold / score roll end
}
function updateCards(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const cards = new Map();
  tpl.content.querySelectorAll(".card[data-id]").forEach((c) => {
    cards.set(c.dataset.id, c.outerHTML);
    c.replaceChildren(); // blank it: what's left is the page's layout
  });
  const layout = tpl.innerHTML;
  if (layout === shownLayout) {
    for (const [id, cardHtml] of cards) {
      if (cardHtml === shownCards.get(id)) continue;
      const el = main.querySelector(`.card[data-id="${id}"]`);
      if (el) el.outerHTML = cardHtml;
    }
  } else {
    const onScreen = visibleCards();
    main.innerHTML = html;
    // the first of them that's still on the page goes back where it was
    for (const { id, top } of onScreen) {
      const el = main.querySelector(`.card[data-id="${id}"]`);
      if (el) { scrollBy(0, el.getBoundingClientRect().top - top); break; }
    }
  }
  shownLayout = layout;
  shownCards = cards;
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
  pins.has(id) ? pins.delete(id) : pins.add(id);
  savePins();
  rerenderInPlace(card.closest(".league"));
}
// Clear (Favorites header): unpin every game pinned on this day. Your teams' games stay.
function clearPins() {
  main.querySelectorAll('.league[data-key="favorites"] .card.pinned').forEach((c) => pins.delete(c.dataset.id));
  savePins();
  rerenderInPlace(main.querySelector('.league[data-key="favorites"]'));
}
function savePins() {
  try { localStorage.setItem("pins", JSON.stringify([...pins])); } catch {}
}
// Re-draw the page after pinning, straight to the new layout (no motion), and
// keep your place: section `sec` stays where it is on screen (or, if it's gone
// — the last pin was removed — the one after it).
function rerenderInPlace(sec) {
  const keys = [sec.dataset.key, sec.nextElementSibling?.dataset.key].filter(Boolean);
  const sectionEl = () => keys.map((k) => main.querySelector(`.league[data-key="${k}"]`)).find(Boolean);
  const anchorBefore = sectionEl()?.getBoundingClientRect().top;

  // Straight to its new spot, no motion
  const leagues = leaguesFor(view);
  render(leagues, leagues.map((k) => last[k] ?? null));
  rollScores(); // same scores: just keeps its memory in step
  const anchor = sectionEl();
  if (anchor && anchorBefore !== undefined) scrollBy(0, anchor.getBoundingClientRect().top - anchorBefore);
}
// ---------- score roll ----------
// When a score changes, every digit rolls down: the new one drops
// in from above as the old one drops out below, like a scoreboard counter.
let shownScores = new Map(); // "game:side" → the score last shown
function rollScores() {
  const now = new Map();
  main.querySelectorAll(".score[data-k]").forEach((el) => {
    const score = el.textContent;
    now.set(el.dataset.k, score);
    const before = shownScores.get(el.dataset.k);
    if (before !== undefined && before !== score && !reducedMotion()) roll(el, before, score);
  });
  shownScores = now;
}
function roll(el, from, to) {
  const n = Math.max(from.length, to.length);
  const a = from.padStart(n), b = to.padStart(n); // line digits up from the right
  const ease = "cubic-bezier(0.3, 0.7, 0.2, 1)";
  el.textContent = "";
  el.classList.add("rolling");
  for (let i = 0; i < n; i++) {
    if (b[i] === " ") continue;
    const col = document.createElement("span");
    col.className = "digit";
    const next = document.createElement("span");
    next.textContent = b[i];
    col.append(next);
    el.append(col);
    next.animate([{ transform: "translateY(-1em)" }, { transform: "none" }], { duration: 600, easing: ease });
    if (a[i] !== " ") {
      const old = document.createElement("span");
      old.className = "old";
      old.textContent = a[i];
      col.append(old);
      old.animate([{ transform: "none" }, { transform: "translateY(1em)" }], { duration: 600, easing: ease, fill: "forwards" });
    }
  }
  setTimeout(() => { el.textContent = to; el.classList.remove("rolling"); }, 650); // back to plain text
}

// Sections in All have a header with a chevron that collapses them. Which ones
// are collapsed is remembered per browser.
const collapsed = new Set(readCollapsed());
function readCollapsed() {
  try { return JSON.parse(localStorage.getItem("collapsed")) || []; } catch { return []; }
}
const CHEVRON = `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 14.5 12 9l5.5 5.5"/></svg>`;

function section(key, name, games, showTitle, sorted = false) {
  const body =
    games === null ? `<p class="message">Couldn't load ${name} scores. Retrying…</p>`
    : !games.length ? `<p class="message">No ${filter ? `${filter} ` : ""}${name} games${filter ? " right now" : ""}</p>`
    : `<div class="grid">${(sorted ? games : sortGames(games)).map(card).join("")}</div>`;
  if (!showTitle) return `<section class="league">${body}</section>`;
  const shut = collapsed.has(key);
  const clear = key === "favorites" && games?.some((g) => g.pinned); // only when there are pins to clear
  return `
    <section class="league ${shut ? "collapsed" : ""}" data-key="${key}">
      <h2 class="league-title"><button class="collapse" aria-expanded="${!shut}">${name}${CHEVRON}</button>${clear ? `<button class="clear-pins">Clear</button>` : ""}</h2>
      <div class="league-body"><div class="league-inner">${body}</div></div>
    </section>`;
}

main.onclick = (e) => {
  if (e.target.closest(".clear-pins")) return clearPins();
  const card = e.target.closest(".pinnable .card");
  if (card) return card.classList.contains("followed") ? null : togglePin(card); // team games stay
  const b = e.target.closest(".collapse");
  if (!b) return;
  const sec = b.closest(".league");
  const next = sec.nextElementSibling;
  const shrink = sec.querySelector(".league-body").offsetHeight; // what collapsing removes
  const shut = sec.classList.toggle("collapsed");
  b.setAttribute("aria-expanded", String(!shut));
  shut ? collapsed.add(sec.dataset.key) : collapsed.delete(sec.dataset.key);
  try { localStorage.setItem("collapsed", JSON.stringify([...collapsed])); } catch {}
  // Collapsing jumps to the next section while the cards close: aim at where the
  // next section's header will be once this one has shrunk, so it lands right
  // under the page header.
  if (!shut || !next) return;
  const nextTop = next.getBoundingClientRect().top + scrollY - shrink;
  scrollTo({ top: Math.max(0, nextTop - stickyTop()), behavior: reducedMotion() ? "auto" : "smooth" });
};
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- header ----------
// The whole header stays pinned. Section headers pin right under it: --sticky-top
// is its exact (fractional) height, tucked 1px under so no hairline shows.
const topEl = $("top");
const dateRow = document.querySelector(".date-title");

// ---------- header fold ----------
// The chevron at the right of the date row folds the league bar + date strip
// away for more room, and back. Remembered per browser.
const foldBtn = $("fold-btn");
let foldTimer = null;
function setFolded(folded, animate = true) {
  if (folded && settingsPanel.classList.contains("open")) closeSettings();
  topEl.classList.toggle("instant", !animate);
  topEl.classList.add("folding"); // clip while it moves
  topEl.classList.toggle("folded", folded);
  if (!animate) topEl.offsetHeight; // apply it now, before transitions come back on
  foldBtn.setAttribute("aria-expanded", String(!folded));
  foldBtn.setAttribute("aria-label", folded ? "Show leagues and dates" : "Hide leagues and dates");
  try { localStorage.setItem("header", folded ? "folded" : "open"); } catch {}
  clearTimeout(foldTimer);
  foldTimer = setTimeout(() => topEl.classList.remove("folding", "instant"), animate && !reducedMotion() ? 400 : 0);
}
foldBtn.onclick = () => setFolded(!topEl.classList.contains("folded"));
// Empty space on the date row does the same. Not Live, Close, the date itself
// (opens the calendar), or any other button or the calendar pop-up.
dateRow.addEventListener("click", (e) => {
  if (e.target.closest("button, a, h1, .cal")) return;
  setFolded(!topEl.classList.contains("folded"));
});
try { if (localStorage.getItem("header") === "folded") setFolded(true, false); } catch {}
const stickyTop = () => topEl.getBoundingClientRect().height - 1;
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--sticky-top", `${stickyTop()}px`);
}).observe(topEl);

// ---------- refresh ----------
// ---------- instant start ----------
// Today's latest scores are saved on this device, so opening the site (or
// switching tabs) shows them straight away while fresh ones load, usually a
// fraction of a second later. Other days aren't saved.
function saveScores(leagues, results) {
  if (!isToday(day)) return;
  try {
    const saved = readSaved() || {};
    leagues.forEach((k, i) => { if (results[i]) saved[k] = results[i]; });
    localStorage.setItem("scores", JSON.stringify({ day: yyyymmdd(day), leagues: saved }));
  } catch {} // storage full or blocked: just no instant start
}
function readSaved() {
  try {
    const s = JSON.parse(localStorage.getItem("scores"));
    if (s?.day !== yyyymmdd(day)) return null;
    for (const games of Object.values(s.leagues)) for (const g of games) g.start = new Date(g.start);
    return s.leagues;
  } catch { return null; }
}
function showSaved() {
  if (!isToday(day)) return;
  const saved = readSaved();
  const leagues = leaguesFor(view);
  if (!saved || !leagues.every((k) => saved[k])) return;
  leagues.forEach((k) => (last[k] = saved[k])); // also the fallback if the refresh fails
  render(leagues, leagues.map((k) => saved[k]));
}

function refreshAll() {
  last = {};
  fetchedAt = {};
  busy = new Set();
  shownScores = new Map(); // a new day or tab: nothing to roll from
  main.innerHTML = "";
  shownLayout = null;
  showSaved();
  load();
  schedule();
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
  // Past/future days are otherwise fetched once.
  if (isToday(day) || busy.size) timer = setTimeout(load, busy.size ? LIVE_MS : IDLE_MS);
  // Last night's games are over: keep the finals up a minute, then move on.
  else if (dayRolledOver()) timer = setTimeout(goToday, IDLE_MS);
}

// ---------- wiring ----------
daysRow.onclick = (e) => {
  const b = e.target.closest(".day");
  if (b) go(fromYmd(b.dataset.ymd));
};
$("prev").onclick = () => go(addDays(day, -1));
$("next").onclick = () => go(addDays(day, 1));
todayLink.onclick = () => go(new Date());
nextLink.onclick = () => nextDate && go(nextDate);
// Live: show only games in progress. Close: only live games that are late and
// close. One at a time (Close is a stricter Live). Both only exist today, so
// turning one on from another day jumps to today.
const filterBtns = { live: $("live-btn"), close: $("close-btn") };
function setFilter(f) {
  filter = f;
  for (const [k, b] of Object.entries(filterBtns)) {
    b.classList.toggle("on", k === f);
    b.setAttribute("aria-pressed", String(k === f));
  }
}
for (const [k, b] of Object.entries(filterBtns)) {
  b.onclick = () => {
    setFilter(filter === k ? null : k);
    if (filter && !isToday(day)) go(new Date());
    else refreshAll();
  };
}

viewsTrack.onclick = (e) => {
  const b = e.target.closest(".tab");
  if (b && b.dataset.view !== view) setView(b.dataset.view);
};
document.addEventListener("visibilitychange", async () => {
  if (!document.hidden && dayRolledOver()) {
    // Back after midnight (e.g. the next morning): check whether last night's
    // games are still on; if not, go straight to today.
    if (busy.size) await load();
    if (!busy.size) return goToday();
  } else if (!document.hidden && isToday(day)) load();
  schedule();
});

// Keep bubbles in place when the layout changes size (window resize, fonts loading)
const ro = new ResizeObserver(placeBubbles);
ro.observe(viewsTrack);
ro.observe(daysTrack);
document.fonts.ready.then(placeBubbles);

// iPhone Safari can't pin a background to the screen, so each section header's
// gradient is shifted by hand to wherever the header is on screen right now.
// That keeps it the exact color of the page behind it, pinned or scrolling.
if (CSS.supports("-webkit-touch-callout", "none")) {
  let queued = false;
  const alignHeaders = () => {
    queued = false;
    main.querySelectorAll(".league-title").forEach((h) => {
      h.style.backgroundPosition = `0 ${-h.getBoundingClientRect().top}px`;
    });
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(alignHeaders); } };
  addEventListener("scroll", queue, { passive: true });
  addEventListener("resize", queue);
  new MutationObserver(queue).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  new ResizeObserver(queue).observe(main);
}

renderTabs();
showDay(false);
setView(view, false);
