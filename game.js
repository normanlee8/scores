// Game page. Click a card and it grows into a large view of that
// game, while the rest of the scoreboard shrinks into a one-column side panel
// beside it (like Mail). Under 870px the game takes the whole screen instead.
// The address stays the same; opening a game adds a step to the browser's
// history, so the back button closes it.
//
// Uses the scoreboard's data and helpers from cards.js / app.js (same page).
// The game's header comes from the scoreboard (refreshed every few seconds
// already); the score by period comes from ESPN's per-game summary, fetched
// when the game opens and every 15s while it's live.
// A hidden score (Hide Score) stays hidden here too.

const mainGameView = $("game-view");
let gameView = mainGameView; // (let: swapped for a neighbor's page while drawing it, renderPeek)
const SUMMARY_LIVE_MS = 15000;
const THESCORE_LEAGUES = new Set(["nba", "nfl", "mlb", "ncaab", "ncaaf"]);
const tsScheduleCache = new Map(); // league → Promise<groups[]>
const tsGroupCache = new Map();    // "league:groupId" → Promise<events[]>
const tsWatchPromise = new Map();  // "league:id" → Promise<string[] | null>
const tsWatchResolved = new Map(); // "league:id" → string[]
const tsWatchDone = new Set();     // "league:id": theScore's lookup finished (found or not)
let watchWaitUntil = 0;            // the open game's "Watch on" shows by then, whatever's still loading
let openId = null;      // the open game's id
let openLeague = null;  // its league key ("nba")
let openSnap = null;    // the game as last seen on the scoreboard (kept if you switch league)
let summary = null;     // ESPN's summary for it ({ id, lines: { away: [...], home: [...] } })
let summaryTimer = null;
let refetchSummary = null; // fetch the open game's summary again now (set by loadSummary)
let summaryAt = 0;         // when it was last fetched
let detailsAt = 0, detailsAtId = null; // when the open game's details last came in (its Last Refreshed)

// ---------- the stack of pages: a game ⇄ a team, any depth ----------
// What's open, bottom first: { kind: "game" | "team", id, league, fromGame }.
// Games and teams alternate (a game links to its teams, a team to its games),
// so the top two always fit the two pages, #game-view and #team-view: the one
// on top changes, and the layer under the new top is drawn again on the way back.
// One history entry per layer ({ ...entry, depth }). Every tap opens a new
// layer; back = one layer down, X / swipe down / the grab bar = all the way out.
let navStack = [];
let gameLayer = 0;     // where the drawn game sits in the stack (past 0: a back arrow)
let navFix = null;     // the entry to write once a go(-n) of ours lands (navReset)
let navGoing = false;  // a back / go of ours on its way (one at a time)
const navState = (e, depth) => e.kind === "game"
  ? { game: e.id, league: e.league, depth }
  : { team: e.id, league: e.league, fromGame: e.fromGame || null, depth };
function navPush(entry) {
  navStack.push(entry);
  history.pushState(navState(entry, navStack.length), "");
}
function navReplaceTop(entry) {
  if (!navStack.length) return navPush(entry);
  navStack[navStack.length - 1] = entry;
  history.replaceState(navState(entry, navStack.length), "");
}
function navBack() {
  if (!navStack.length || navGoing) return;
  navGoing = true;
  history.back(); // → popstate → navPopTo
}
function navCloseAll() {
  if (!navStack.length || navGoing) return;
  const n = navStack.length;
  navGoing = true;
  // Closed now, then the history: its popstate came a frame or more later
  // (Safari: more), and the close started there, late and in a busy frame
  navCloseVisual();
  afterPaint(() => history.go(-n)); // (→ popstate at depth 0: nothing left to close)
}
// A fresh start: the stack becomes this one layer (the caller draws it)
function navReset(entry) {
  const n = navStack.length - 1;
  navStack = [entry];
  if (n < 0) return history.pushState(navState(entry, 1), "");
  if (n === 0) return history.replaceState(navState(entry, 1), "");
  navFix = navState(entry, 1);
  navGoing = true;
  history.go(-n);
}
function navPopTo(depth) {
  if (depth <= 0) return navCloseVisual();
  while (navStack.length > depth + 1) navStack.pop(); // (not reachable by taps: games and teams alternate)
  const top = navStack.pop();
  if (top.kind === "team") popTeamLayer();
  else popGameLayer();
}
function navCloseVisual() {
  const top = navStack[navStack.length - 1];
  navStack = [];
  const teamShown = typeof teamView !== "undefined" && !teamView.hidden;
  if (top?.kind === "game" && teamShown) return closeAllSheets(); // (a game over a team)
  if (typeof isTeamOpen === "function" && isTeamOpen()) return closeTeam({ backToGame: false, fromHistory: true });
  if (openId) closeGame(true);
}
let loadFailed = false;    // the summary couldn't be fetched (and there's none to show yet)
let noDetails = false;     // there's no summary to fetch for this game at all
// What you picked in the live sections (kept while the game refreshes)
let ui = { boxSide: "away", boxSort: null, period: "all", scoringOnly: false, allPlays: false, openDrives: new Set() };

// Desktop big panel open: show the open game's score & clock in the browser tab
const BASE_TITLE = "Norman Scores";
function updatePageTitle() {
  if (!openId || !wideLayout()) {
    if (document.title !== BASE_TITLE) document.title = BASE_TITLE;
    return;
  }
  const g = findGame(openId)[1] || openSnap;
  const s = summary;
  const away = g?.away || s?.away, home = g?.home || s?.home;
  if (!away || !home) return;
  const hidden = spoiled.has(openId);
  const league = LEAGUES[openLeague];
  const phase = g?.phase || s?.phase || "pre";
  const status = g?.status || s?.status || "";
  if (league?.fights) {
    document.title = `${away.abbr} vs ${home.abbr} | ${BASE_TITLE}`;
    return;
  }
  if (!hidden && (phase === "in" || phase === "post") && away.score !== "" && home.score !== "") {
    document.title = `${away.abbr} ${away.score} – ${home.abbr} ${home.score}${status ? ` · ${status}` : ""} | ${BASE_TITLE}`;
  } else {
    document.title = `${away.abbr} @ ${home.abbr}${status && !hidden ? ` · ${status}` : ""} | ${BASE_TITLE}`;
  }
}

// The panel's colors (desktop panel and phone sheet, game.css .game-view):
// the two teams' colors, tamed (cards.js tameMatchup), washing its top, away
// left, home right, over the page's (desktop) or league's sheet (phone) gradient.
// Switching to another game from the side panel, the old wash fades out over
// the new (.game-view::before), so the color changes without a jump. Not when
// it opens (it was empty), while it slides to a neighbor (each page has its
// own), or on a phone.
const WASH_FADE_MS = 220;
let washFadeOff = false; // (the new game slid in already in its colors: finishGoNeighbor)
function setPanelColors(el, league, away, home) {
  el.dataset.league = league;
  const w = tameMatchup(away, home);
  const key = `${w.away}|${w.home}`;
  const was = el.dataset.wash;
  if (was === key) return;
  const fade = !washFadeOff && !!was && el === mainGameView && !isSheet() && !el.hidden && !!el.firstElementChild && !reducedMotion() && !document.hidden;
  if (fade) {
    const [fa, fh] = was.split("|");
    el.style.setProperty("--fade-away", fa);
    el.style.setProperty("--fade-home", fh);
  }
  el.dataset.wash = key;
  el.style.setProperty("--away-wash", w.away);
  el.style.setProperty("--home-wash", w.home);
  if (fade) {
    // The old colors stay on top this frame (.wash-hold) and fade from the
    // next: animating a ::before resolves its style on the spot, which mid-
    // redraw meant restyling the whole panel (~4ms) for it. Next frame, the
    // style is already clean.
    el.classList.add("wash-hold");
    requestAnimationFrame(() => {
      el.animate({ opacity: [1, 0] }, { duration: WASH_FADE_MS, easing: "ease-out", pseudoElement: "::before" });
      el.classList.remove("wash-hold");
    });
  }
}
// (a neighbor's page moved into the main panel, or the main one's into a peek)
function moveColors(from, to) {
  to.dataset.wash = from.dataset.wash || "";
  for (const p of ["--away-wash", "--home-wash"]) to.style.setProperty(p, from.style.getPropertyValue(p));
}

// ---------- finding the game ----------
function findGame(id) {
  for (const [k, games] of Object.entries(last)) {
    const g = Array.isArray(games) && games.find((x) => x.id === id);
    if (g) return [k, g];
  }
  return [null, null];
}
const splitView = matchMedia("(min-width: 700px)"); // 700px+: side panel + big panel (under it: sheet)
const wideLayout = () => splitView.matches;
splitView.addEventListener("change", () => { scheduleAlign(); updatePageTitle(); });

// ---------- open / close ----------
function openGame(id, league, push = true, { keepTeam = false, snap = null } = {}) {
  // (keepTeam: the team page stays, the game is drawn over or under it: team.js)
  const wasTeam = !keepTeam && typeof isTeamOpen === "function" && isTeamOpen();
  // Clicking the open game's card again (in the side panel) closes it
  if (id === openId && !wasTeam) return push ? closeGame() : undefined;
  const [k, found] = findGame(id);
  const g = found || snap || null;
  league = league || k;
  if (!league || !LEAGUES[league]) return;
  if (wasTeam) closeTeam({ backToGame: false, instant: true });
  // A card in the side panel (desktop) while pages are layered (a game over a
  // team page…): the layers go, this game is all that's open
  const layered = !keepTeam && navStack.length > 1;
  if (layered && typeof clearTeamLayers === "function") clearTeamLayers();
  cancelGoNeighbor();
  const wasOpen = !!openId || wasTeam || keepTeam;
  if (keepTeam) sheetAnimUntil = 0; // (never hold a team→game render behind a 560ms slide-up timer)
  // (the game being left: its details kept, to draw it beside the new one)
  if (openId && summary && !summary.fight) preloaded.set(openId, { at: Date.now(), parsed: summary, ready: Promise.resolve() });
  const card = main.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  if (push) {
    // Same address; the game is in the history entry (switching games
    // replaces it, so back still closes rather than stepping through games)
    const entry = { kind: "game", id: String(id), league };
    if (layered) navReset(entry);
    else if (wasOpen) navReplaceTop(entry);
    else navPush(entry);
    gameLayer = navStack.length - 1;
  }
  // Which game is open: set now (its data may arrive before the animation
  // applies the change below)
  openId = id;
  openLeague = league;
  openSnap = g || null;
  summary = openingSummary(id, league, g?.phase); // (preloaded on hover / touch / on screen: the page opens complete)
  loadFailed = noDetails = false;
  // Start theScore lookup BEFORE the first render so watchPending() never
  // shows ESPN-only on frame 1, hides it when theScore starts, then re-shows it
  const watchSrc = g || summary;
  if (watchSrc && (watchSrc.phase || "pre") !== "post") loadTheScoreWatch(id, league, watchSrc);
  watchWaitUntil = Date.now() + 2500;
  setTimeout(() => { if (openId === id && mainGameView.querySelector(".gv-watch-wait")) renderGameSoon(); }, 2600); // (the "Watch on" line, if it was still waiting)
  ui = { boxSide: "away", boxSort: null, period: "all", scoringOnly: false, allPlays: false, openDrives: new Set() };
  tabPick = null;
  segPos.clear();
  const show = () => {
    document.documentElement.classList.add("game-open");
    document.body.classList.add("game-open");
    gameView.hidden = false;
    renderGame();
    markSelected();
    alignTop();
    gvBody()?.scrollTo(0, 0);
  };
  // Warm ±1/±2 neighbors BEFORE show()/peekShells() so preloaded entries exist
  // immediately and renderNeighbors can attach .ready listeners for fast fills
  preloadNeighbors();
  // Switching from the side panel: just swap the game (the card you clicked
  // is already in view; moving the list would flash other cards past)
  if (wasOpen) show();
  else if (isSheet()) { show(); slideSheet(true); } // (phones: build sheet first, then slide & darken on idle frame)
  else morph(() => {
    show();
    // The chosen game in view in the side panel
    if (wideLayout()) main.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
  }, card, "open");
  loadSummary(id, league); // (the animation applies the update a moment later: pass the game itself)
  loadConfStandings(league); // (usually already loaded with the scoreboard)
  if (typeof preloadGameTeams === "function") preloadGameTeams(league, g || summary);
  else if (typeof ensureTeamModule === "function") ensureTeamModule().then(() => typeof preloadGameTeams === "function" && preloadGameTeams(league, g || summary));
  if (!isSheet()) deskNeighborsLater(wasOpen ? 150 : 500); // (once the opening has played)
}

// Closes everything (X, the grab bar, a swipe down, the scrim): through the
// history, so back and X agree; fromHistory: the closing itself
function closeGame(fromHistory = false) {
  if (!openId) return;
  if (!fromHistory) {
    if (navStack.length) return navCloseAll(); // → popstate → navCloseVisual → closeGame(true)
    history.replaceState(null, ""); // (no step of ours to go back over)
  }
  cancelGoNeighbor();
  const id = openId;
  openId = openLeague = openSnap = summary = null;
  clearTabCache();
  updatePageTitle();
  clearTimeout(summaryTimer);
  if (isSheet() && (gameView.classList.contains("sheet-in") || sheetStarting)) return slideSheet(false);
  clearPeeks();
  setSheetOpen(false);
  morph(() => {
    document.documentElement.classList.remove("game-open");
    document.body.classList.remove("game-open", "gv-sliding");
    gameView.hidden = true;
    gameView.innerHTML = "";
    markSelected();
    main.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
  }, null, "close", id);
}

// Back / forward
addEventListener("popstate", (e) => {
  navGoing = false;
  if (navFix) { history.replaceState(navFix, ""); navFix = null; return; }
  const depth = e.state?.depth ?? 0;
  // Forward (to a layer that's gone): undone, back to where we are
  if (depth > navStack.length) { navGoing = true; return history.go(navStack.length - depth); }
  if (depth < navStack.length) navPopTo(depth);
});

// ---------- phones: the game as a sheet ----------
// Under 700px the game slides up as a sheet (like iOS), over a dimmed
// scoreboard, 12px from the top. Drag its grab bar (or the page, once it's
// scrolled to the top) down to close it. The edges of the games before and
// after it show at the sides: swipe left or right to go to them.
const sheetMQ = matchMedia("(max-width: 699.98px)");
const isSheet = () => sheetMQ.matches;
// The sheet's top row: a round close button (left), the grab bar (drag it
// down, or tap it, to close), and the league's logo (right)
// (over a team page: a back arrow in its place, like the team page's)
// Pin Game and Hide Score, as on a card's menu (app.js), in the top row.
// The pin fills while pinned; the eye shows what a tap does, like the menu's
// (crossed out: Hide Score; open: Show Score). A favorite team's game is
// already in Favorites: no pin.
const ACT_PIN = PIN.replace('class="pin-mark" viewBox="0 0 24 24" aria-label="Pinned"', 'viewBox="0 0 24 24" aria-hidden="true"');
function gameActs() {
  const id = openId;
  if (!id) return "";
  const g = findGame(id)[1];
  const pinned = pins.has(id), hid = spoiled.has(id);
  const pin = g?.fav ? "" : `<button class="top-act act-pin${pinned ? " on" : ""}" data-act="pin" aria-pressed="${pinned}" aria-label="${pinned ? "Unpin Game" : "Pin Game"}" title="${pinned ? "Unpin Game" : "Pin Game"}">${ACT_PIN}</button>`;
  return `${pin}<button class="top-act act-hide${hid ? " on" : ""}" data-act="hide" aria-pressed="${hid}" aria-label="${hid ? "Show Score" : "Hide Score"}" title="${hid ? "Show Score" : "Hide Score"}">${hid ? EYE : EYE_OFF}</button>`;
}
const sheetTop = () => `
  <div class="gv-sheet-top">
    ${gameLayer > 0
      ? `<button class="gv-x" data-gv-back aria-label="Back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg></button>`
      : `<button class="gv-x" data-close aria-label="Close the game"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg></button>`}
    <button class="gv-grab" data-close aria-label="Close the game"><i></i></button>
    <span class="top-acts">${gameActs()}<span class="gv-sheet-lg">${leagueIcon(openLeague)}<span>${LEAGUES[openLeague]?.name || ""}</span></span></span>
  </div>`;
// The compact header's date: "Today", else "12/3"
const pinDay = (d) => !d ? "" : sameDay(startOfDay(d), startOfDay(new Date())) ? "Today" : d.toLocaleDateString(undefined, { month: "numeric", day: "numeric" });
const sheetScrim = Object.assign(document.createElement("div"), { className: "gv-scrim" });
let peekPrev = Object.assign(document.createElement("div"), { className: "game-view gv-peek prev", hidden: true });
let peekNext = Object.assign(document.createElement("div"), { className: "game-view gv-peek next", hidden: true });
// Phones: the games two away, drawn ahead of time right under the side pages
// (game.css .far). Landing on a game, the one in its direction becomes the new
// side page as it is, already painted (drawing it then left its edge blank a
// moment on iOS), and the side page left behind becomes the one two away
let farPrev = Object.assign(document.createElement("div"), { className: "game-view gv-peek prev far", hidden: true });
let farNext = Object.assign(document.createElement("div"), { className: "game-view gv-peek next far", hidden: true });
for (const el of [peekPrev, peekNext, farPrev, farNext]) { el.setAttribute("aria-hidden", "true"); el.inert = true; }
document.body.append(sheetScrim, farPrev, farNext, peekPrev, peekNext);
// A side page and the one under it trade places (each keeps what it shows)
function swapFar(peek, far) {
  peek.classList.add("far");
  far.classList.remove("far");
  if (peek === peekNext) { peekNext = far; farNext = peek; }
  else { peekPrev = far; farPrev = peek; }
}
sheetScrim.addEventListener("click", () => {
  if (scrimCaught) return (scrimCaught = false); // (the end of a caught swipe: sheetTouchStart)
  closeGame();
});
$("top")?.addEventListener("click", () => {
  if (document.body.classList.contains("sheet-open")) sheetScrim.click();
});
const sheetPanels = [mainGameView, peekPrev, peekNext, farPrev, farNext];
function setSheetProp(prop, val) {
  for (const el of sheetPanels) el.style.setProperty(prop, val);
}
function clearPeeks() {
  clearFar();
  for (const el of [peekPrev, peekNext]) {
    el.hidden = true;
    el.innerHTML = "";
    el.dataset.key = "";
    el.dataset.gameId = "";
    el._state = null;
  }
}
function clearSheetTransforms() {
  for (const el of sheetPanels) el.style.transition = el.style.transform = "";
}
const SHEET_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
// The sheet's springs, measured from Apple Sports (a 60fps screen recording,
// its sheet's top edge frame by frame): opening, a spring that never
// overshoots, from rest (w 0.019 rad/ms): it moves on its first frame and is
// there in ~320ms, with no long crawl at the end. Closing: a softer one
// (0.0167) aimed a quarter of the screen past the bottom, so the sheet is
// still going at speed when it leaves the screen instead of creeping off it.
// (app.js springCurve; game.css / team.css --sheet-in-*, --sheet-out-*)
const SHEET_W = 0.019, SHEET_OUT_W = 0.0167, SHEET_OUT_PAST = 0.25;
let SHEET_MS = 780;         // opening, all of it (game.css .sheet-in)
let SHEET_SETTLE_MS = 780;  // opening, until it's all but there (work waits for it)
let SHEET_CLOSE_MS = 560;   // closing, until it's off the screen
const sheetRestTop = () => parseFloat(getComputedStyle(mainGameView).top) || 0;
// The sheet leaving: from y px below its place, going down at v px/ms
// (a finger's). gone: when its top is below the screen (it's taken down then).
function sheetExit(y = 0, v = 0) {
  const H = innerHeight, target = Math.round(H * (1 + SHEET_OUT_PAST));
  if (reducedMotion()) return { y: target, tr: "none", gone: 0 };
  if (!springEase) return { y: target, tr: `transform 440ms ${SHEET_EASE}`, gone: 330 };
  const dist = Math.max(1, target - y);
  const sp = springCurve(dist, Math.max(0, v), SHEET_OUT_W);
  const out = H - sheetRestTop() - y;
  let gone = 0;
  while (gone < sp.ms && dist * sp.at(gone) < out) gone += 4;
  return { y: target, tr: `transform ${sp.ms}ms ${sp.ease}`, gone };
}
function syncSheetSprings() {
  if (!springEase) return;
  const dist = innerHeight + 40; // (from below the screen: game.css)
  const o = springCurve(dist, 0, SHEET_W), c = springCurve(dist, 0, SHEET_OUT_W);
  const r = document.documentElement.style;
  r.setProperty("--sheet-in-ms", `${o.ms}ms`);
  r.setProperty("--sheet-in-ease", o.ease);
  r.setProperty("--sheet-out-ms", `${c.ms}ms`);
  r.setProperty("--sheet-out-ease", c.ease);
  SHEET_MS = o.ms;
  let t = 0;
  while (t < o.ms && o.at(t) < 0.985) t += 4;
  SHEET_SETTLE_MS = t;
  SHEET_CLOSE_MS = sheetExit().gone;
}
syncSheetSprings();
addEventListener("resize", () => { clearTimeout(syncSheetSprings.t); syncSheetSprings.t = setTimeout(syncSheetSprings, 150); });
let sheetSeq = 0, sheetStarting = false; // (an opening slide waiting for its frame)
let sheetTimer = 0, sheetDimTimer = 0;
let sheetAnimUntil = 0;
let sheetFlyUntil = 0; // a swipe down let go: the sheet's on its way down already (flySheetOut)
const underTeam = () => typeof teamView !== "undefined" && !teamView.hidden;
// A swipe down let go: the sheet carries on down at the finger's speed right
// away (the history step that closes it comes a beat later). When a game sits
// over a team page, both move together as one unified sheet.
function flySheetOut(dy, vy) {
  const { y, tr, gone } = sheetExit(dy, vy); // (on at the finger's speed, off the screen at speed)
  const W = (mainGameView.getBoundingClientRect().width || innerWidth - 32) + 8;
  mainGameView.style.transition = tr;
  mainGameView.style.transform = `translate3d(0px, ${y}px, 0)`;
  if (underTeam()) {
    teamView.style.transition = tr;
    teamView.style.transform = `translate3d(0px, ${y}px, 0)`;
  }
  for (const el of [peekPrev, farPrev]) if (!el.hidden) { el.style.transition = tr; el.style.transform = `translate3d(${-W}px, ${y}px, 0)`; }
  for (const el of [peekNext, farNext]) if (!el.hidden) { el.style.transition = tr; el.style.transform = `translate3d(${W}px, ${y}px, 0)`; }
  sheetFlyUntil = performance.now() + gone;
}
function slideSheet(open) {
  clearTimeout(sheetTimer);
  clearTimeout(sheetDimTimer);
  const flyLeft = open ? 0 : sheetFlyUntil - performance.now();
  const flying = flyLeft > 0;
  sheetFlyUntil = 0;
  sheetSeq++;
  sheetStarting = false;
  if (!flying) clearSheetTransforms();
  setSheetProp("--sheet-dx", "0px");
  setSheetProp("--sheet-dy", "0px");
  sheetScrim.style.opacity = "";
  if (open) {
    sheetAnimUntil = reducedMotion() ? 0 : performance.now() + SHEET_SETTLE_MS + 50;
    // The games either side slide up with it as empty sheets (only their 8px
    // edges show, which look the same empty or full) and are filled in once
    // the slide is under way: drawing them here held the slide back ~2 frames
    peekShells();
    setSheetOpen(true);
    // The sheet just built is laid out here, in the tap, and drawn in the
    // next frame below the screen; the slide starts in the frame after that.
    // Safari starts a slide's clock before the frame it's drawn in is ready:
    // started with the page still to lay out and draw, its first frame came
    // ~150ms in, two thirds of the way up (a jump, then a long crawl)
    void gameView.offsetHeight;
    const seq = sheetSeq;
    sheetStarting = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (seq !== sheetSeq) return;
      sheetStarting = false;
      if (!openId || !isSheet()) return;
      sheetAnimUntil = reducedMotion() ? 0 : performance.now() + SHEET_SETTLE_MS;
      for (const el of sheetPanels) el.classList.add("sheet-in");
    }));
    return;
  }
  sheetAnimUntil = 0;
  document.body.classList.remove("sheet-drag", "gv-sliding");
  for (const el of sheetPanels) el.classList.remove("sheet-in");
  // Off the screen at speed (sheetExit), each page from where it is (the
  // games either side keep to their sides)
  let ms = reducedMotion() ? 0 : flying ? flyLeft : SHEET_CLOSE_MS;
  if (!flying && ms) {
    const e = sheetExit();
    const W = (mainGameView.getBoundingClientRect().width || innerWidth - 32) + 8;
    for (const [el, x] of [[mainGameView, 0], [peekPrev, -W], [farPrev, -W], [peekNext, W], [farNext, W]]) {
      if (el.hidden) continue;
      el.style.transition = e.tr;
      el.style.transform = `translate3d(${x}px, ${e.y}px, 0)`;
    }
    ms = e.gone;
  }
  // While it slides down, the scoreboard lightens back (the scrim, the header
  // and iOS's status bar together: sheet-open) as the sheet goes, like an iOS
  // sheet; once it's off the screen it's taken down
  const gone = () => !openId && !(typeof openTeamId !== "undefined" && openTeamId);
  sheetDimTimer = setTimeout(() => { if (gone()) setSheetOpen(false); }, Math.round(ms * 0.2));
  sheetTimer = setTimeout(() => {
    if (!gone()) return;
    clearPeeks();
    clearSheetTransforms();
    document.documentElement.classList.remove("game-open");
    document.body.classList.remove("game-open");
    gameView.hidden = true;
    gameView.innerHTML = "";
    setSheetOpen(false);
    markSelected();
  }, ms + 30);
}
// The games in the scoreboard's order (each once; collapsed sections left out)
function gameOrder() {
  const seen = new Set();
  return [...main.querySelectorAll(".card[data-id]")]
    .filter((c) => !c.closest(".league.collapsed") && !seen.has(c.dataset.id) && seen.add(c.dataset.id))
    .map((c) => c.dataset.id);
}
function sheetNeighbors() {
  if (navStack.length > 1) return { prev: null, next: null }; // (over a team page: no other games beside it)
  const ids = gameOrder(), i = ids.indexOf(openId);
  return { prev: i > 0 ? ids[i - 1] : null, next: i >= 0 && i < ids.length - 1 ? ids[i + 1] : null };
}
// The games before and after, drawn in full (from their preloaded details):
// On phones, their edges show at the sides so they're pre-rendered. On desktop,
// they're invisible at rest so we keep them hidden and render only the target
// neighbor lazily inside goNeighbor() right before sliding (saving 3x DOM/layout).
let renderingPeek = false, neighborsQueued = false, neighborsSoon = false, neighborsWaitTimer = 0;
// Runs fn once the next frame has been drawn (so work done in it never holds
// a frame back, or the start of an animation just set off)
const afterPaint = (fn) => requestAnimationFrame(() => setTimeout(fn, 0));
// Opening: put the neighbors' sheets in place with their team colors painted on
// frame 0, so the 8px side edges never flash blank gray. Only the sheet's own
// background shows in those edges (its content starts 16px in), so what's on
// them is drawn once the sheet has all but arrived (queueNeighbors, one per
// frame): drawing both here held the tap's slide back ~25ms, and drawing them
// as it slid kept the page busy through the slide.
function peekShells() {
  const { prev, next } = openId ? sheetNeighbors() : {};
  let needQueue = false;
  for (const [el, id] of [[peekPrev, prev], [peekNext, next]]) {
    if (!id) { el.hidden = true; el.dataset.key = ""; el.dataset.gameId = ""; el._state = null; continue; }
    el.hidden = false;
    if (el.dataset.gameId !== String(id)) {
      const [lg, g] = findGame(id);
      el.replaceChildren();
      el.dataset.key = "";
      el.dataset.gameId = "";
      el._state = null;
      if (lg) setPanelColors(el, lg, g?.away, g?.home);
    }
    needQueue = true;
  }
  if (needQueue) queueNeighbors();
  scheduleFar();
}
// Draws both neighbors right after the opening frame paints (never aborted by
// a touchstart, and never stalled behind sheetAnimUntil when soon = true).
function queueNeighbors(soon = false) {
  if (renderingPeek || !isSheet()) return;
  if (soon) neighborsSoon = true;
  if (neighborsQueued) {
    if (soon && neighborsWaitTimer) {
      clearTimeout(neighborsWaitTimer);
      neighborsWaitTimer = 0;
      afterPaint(runNeighbors);
    }
    return;
  }
  neighborsQueued = true;
  afterPaint(runNeighbors);
}
function runNeighbors() {
  neighborsQueued = false;
  neighborsWaitTimer = 0;
  const runSoon = neighborsSoon;
  neighborsSoon = false;
  if (!openId) return;
  if (goPending) { // (mid-glide: drawn once it lands, never dropped)
    neighborsSoon = neighborsSoon || runSoon;
    neighborsQueued = true;
    neighborsWaitTimer = setTimeout(runNeighbors, 120);
    return;
  }
  const wait = sheetAnimUntil - performance.now();
  if (wait > 12 && !runSoon) {
    neighborsQueued = true;
    neighborsWaitTimer = setTimeout(runNeighbors, wait);
    return;
  }
  // (one a frame: the next game's first, the way a swipe usually goes)
  renderNeighbors(1);
  if (openId) afterPaint(() => { if (!renderingPeek) renderNeighbors(-1); });
  scheduleFar();
}
// The games two away (farPrev / farNext), drawn one at a time while nothing's
// moving and the page is idle, so they're ready long before the next swipe
let farTimer = 0;
function scheduleFar(wait = 0) {
  if (farTimer) return;
  farTimer = setTimeout(() => (window.requestIdleCallback || setTimeout)(renderFar, { timeout: 400 }), wait);
}
function clearFar() {
  for (const el of [farPrev, farNext]) {
    el.hidden = true;
    el.replaceChildren();
    el.dataset.key = "";
    el.dataset.gameId = "";
    el._state = null;
  }
}
function renderFar() {
  farTimer = 0;
  if (!openId || !isSheet() || navStack.length > 1) return clearFar();
  if (renderingPeek || goPending || sg?.mode || touching || scrollingNow() || performance.now() < sheetAnimUntil) return scheduleFar(150);
  const ids = gameOrder(), i = ids.indexOf(openId);
  const w = Math.round(mainGameView.offsetWidth);
  for (const [el, id] of [[farNext, i >= 0 && ids[i + 2]], [farPrev, i >= 2 && ids[i - 2]]]) {
    if (!id) { el.hidden = true; el.dataset.key = ""; el.dataset.gameId = ""; el._state = null; continue; }
    el.hidden = false;
    const key = peekKeyFor(id, true, w);
    if (el.dataset.key === key && el.dataset.gameId === String(id)) continue;
    el.dataset.key = key;
    el.dataset.gameId = String(id);
    renderPeek(el, id);
    const e = preloaded.get(id);
    if (e && (!e.at || !(e.data || e.parsed) || e.stale)) refillWhenReady(el, id, e);
    return scheduleFar(); // (the other one in the next idle moment)
  }
}
function peekKeyFor(id, sheet, w) {
  const e = preloaded.get(id);
  const lg = findGame(id)[0] || "";
  return `${id}|${e?.v ?? e?.at ?? 0}|${!!(e?.data || e?.parsed)}|${tsWatchDone.has(`${lg}:${id}`)}|${spoiled.has(id)}|${pins.has(id)}|${sheet}|${w}`;
}
function renderNeighbors(onlyDir = 0) {
  if (renderingPeek) return;
  if (navStack.length > 1) { clearPeeks(); return; }
  if (!isSheet() && !onlyDir) { clearPeeks(); return; }
  const { prev, next } = openId ? sheetNeighbors() : {};
  const w = Math.round(gameView.offsetWidth);
  const sheet = isSheet();
  const list = onlyDir === -1 ? [[peekPrev, prev]] : onlyDir === 1 ? [[peekNext, next]] : [[peekPrev, prev], [peekNext, next]];
  for (const [el, id] of list) {
    if (!id) { el.hidden = true; el.dataset.key = ""; el.dataset.gameId = ""; el._state = null; continue; }
    el.hidden = false;
    const e = preloaded.get(id);
    const key = peekKeyFor(id, sheet, w);
    if (el.dataset.key === key && el.dataset.gameId === String(id)) continue;
    el.dataset.key = key;
    el.dataset.gameId = String(id);
    renderPeek(el, id);
    if (sheet && e && (!e.at || !(e.data || e.parsed) || e.stale)) refillWhenReady(el, id, e); // (fill immediately when details arrive)
  }
}
// Desktop: the games before and after are drawn ahead too, one per idle
// moment, so a swipe or ← / → starts moving on its first frame (drawing the
// game coming in then held that frame back ~30ms). They wait beside the
// panel, clipped to nothing (game.css .gv-peek), until a slide brings them in.
let deskNbTimer = 0;
const deskWaited = new Set(); // (games whose details were waited for once)
function deskNeighborsLater(wait = 200) {
  clearTimeout(deskNbTimer);
  deskNbTimer = setTimeout(() => (window.requestIdleCallback || setTimeout)(drawDeskNeighbor, { timeout: 800 }), wait);
}
function drawDeskNeighbor() {
  deskNbTimer = 0;
  if (!openId || isSheet() || navStack.length > 1 || renderingPeek) return;
  if (goPending || gw || document.body.classList.contains("gv-sliding") || scrollingNow()) return deskNeighborsLater(200);
  const n = sheetNeighbors(), w = Math.round(gameView.offsetWidth);
  for (const [el, id, dir] of [[peekNext, n.next, 1], [peekPrev, n.prev, -1]]) {
    if (!id || (el.dataset.gameId === String(id) && el.dataset.key === peekKeyFor(id, false, w))) continue;
    const e = preloaded.get(id);
    if (e && !(e.data || e.parsed) && e.ready && !deskWaited.has(id)) { // (its details first, so it's drawn once, complete)
      deskWaited.add(id);
      const again = () => deskNeighborsLater(50);
      e.ready.then(again, again);
      continue;
    }
    renderNeighbors(dir);
    return deskNeighborsLater(50); // (the other one in the next idle moment)
  }
}
// A side page drawn before its game's preload finished: drawn again once it's
// all in (details, and an upcoming game's last 10, which its key doesn't see)
function refillWhenReady(el, id, e) {
  e.ready?.then(() => {
    const n = preloaded.get(id);
    if (n && (n.data || n.parsed) && !n.stale && el.dataset.gameId === String(id)) el.dataset.key = "";
    queueNeighbors(true);
  });
}
// Draws game `id` into `el` with the page's own renderer: the open game's
// state is set aside, the neighbor's put in its place, then it's all put back
function renderPeek(el, id) {
  const [league, g] = findGame(id);
  if (!league) return;
  const saved = { gameView, openId, openLeague, openSnap, summary, loadFailed, noDetails, ui, tabPick, pin, lastRenderedId, lastRenderedTab, fullSig, lastHeadHtml, lastPinHtml, lastScores, wpData, wpScrub, toTabStart, animateSeg, seg: new Map(segPos) };
  renderingPeek = true;
  try {
    gameView = el;
    openId = id; openLeague = league; openSnap = g;
    summary = peekSummary(id, league);
    loadFailed = noDetails = false;
    ui = { boxSide: "away", boxSort: null, period: "all", scoringOnly: false, allPlays: false, openDrives: new Set() };
    tabPick = null;
    pin = { head: false, tabs: false };
    lastRenderedId = null; lastRenderedTab = null; fullSig = ""; lastHeadHtml = ""; lastPinHtml = ""; lastScores = new Map(); toTabStart = false; animateSeg = false;
    wpData = { n: 0, tips: [] }; wpScrub = null;
    segPos.clear();
    renderGame();
    el.querySelector(".gv-body")?.scrollTo(0, 0);
    // Snapshot rendered state so landing from a swipe swaps DOM in place with zero rebuild
    el._state = { lastRenderedTab, fullSig, lastHeadHtml, lastPinHtml, lastScores, wpData, seg: new Map(segPos) };
  } catch (err) {
    console.error("Game page (neighbor):", err);
  } finally {
    ({ gameView, openId, openLeague, openSnap, summary, loadFailed, noDetails, ui, tabPick, pin, lastRenderedId, lastRenderedTab, fullSig, lastHeadHtml, lastPinHtml, lastScores, wpData, wpScrub, toTabStart, animateSeg } = saved);
    segPos.clear();
    saved.seg.forEach((v, k) => segPos.set(k, v));
    renderingPeek = false;
  }
}
// Recent finger velocity (px/ms) over the last ~80ms for crisp flick detection
function sheetReleaseSpeed(samples, axis = "x") {
  const now = samples[samples.length - 1];
  const then = samples.find((p) => now.t - p.t <= 80) || samples[0];
  return now.t > then.t ? (now[axis] - then[axis]) / (now.t - then.t) : 0;
}
// Going to the game before / after: velocity-matched GPU glide, then on mobile
// the neighbor's already-rendered DOM moves straight into mainGameView (and the
// old game moves into the opposite peek) with zero HTML rebuild or layout hitch.
// Starting a new touch mid-glide lands the in-flight swipe immediately.
let goBusy = false, goTimer = 0, goPending = null, snapTimer = 0;
function cancelGoNeighbor() {
  if (goPending) {
    clearTimeout(goTimer);
    goTimer = 0;
    mainGameView.removeEventListener("transitionend", goPending.onEnd);
    goPending = null;
  }
  clearTimeout(snapTimer);
  snapTimer = 0;
  // (a sheet let go of, on its way off the screen, keeps going: clearing it
  // here restarted the slide from a standstill part way down)
  if (performance.now() >= sheetFlyUntil) clearSheetTransforms();
  document.body.classList.remove("gv-sliding", "sheet-drag", "gv-drag");
  goBusy = false;
}
function finishGoNeighbor() {
  if (!goPending) return;
  const { id, dir, sheet, prop, onEnd } = goPending;
  goPending = null;
  clearTimeout(goTimer);
  goTimer = 0;
  mainGameView.removeEventListener("transitionend", onEnd);
  try {
    if (!openId) return;
    if (sheet) {
      const targetPeek = dir === 1 ? peekNext : peekPrev;
      let backPeek = dir === 1 ? peekPrev : peekNext;
      const [league, g] = findGame(id);
      // (its details landed mid-glide: drawn complete now, before it's swapped in)
      if (league && !targetPeek.hidden && targetPeek.dataset.gameId === String(id) && targetPeek.dataset.key !== peekKeyFor(id, true, Math.round(mainGameView.offsetWidth))) renderNeighbors(dir);
      const canSwap = league && !targetPeek.hidden && targetPeek.dataset.gameId === String(id) && targetPeek.childElementCount > 0 && targetPeek._state;
      if (canSwap) {
        // Save leaving game into preloaded + move its live DOM into backPeek (zero rebuild!)
        const prevId = openId, prevLeague = openLeague;
        if (summary && !summary.fight) preloaded.set(prevId, { at: Date.now(), parsed: summary, ready: Promise.resolve() });
        const prevW = Math.round(mainGameView.offsetWidth);
        const prevNodes = [...mainGameView.childNodes];
        const prevState = { lastRenderedTab, fullSig, lastHeadHtml, lastPinHtml, lastScores, wpData, seg: new Map(segPos) };
        const nextNodes = [...targetPeek.childNodes];
        const nextState = targetPeek._state;
        const nextLeague = targetPeek.dataset.league || league;

        // Swap DOM in place with transitions suppressed for this atomic frame
        document.body.classList.add("sheet-drag");
        for (const el of sheetPanels) {
          el.style.transition = "none";
          el.style.transform = "";
        }
        setSheetProp("--sheet-dx", "0px");
        setSheetProp("--sheet-dy", "0px");

        const mainWash = { away: mainGameView.style.getPropertyValue("--away-wash"), home: mainGameView.style.getPropertyValue("--home-wash"), key: mainGameView.dataset.wash };
        mainGameView.replaceChildren(...nextNodes);
        mainGameView.dataset.league = nextLeague;
        moveColors(targetPeek, mainGameView);
        mainGameView.classList.remove("head-pinned", "tabs-pinned");
        const ph = mainGameView.querySelector(".gv-pin-head");
        if (ph) ph.hidden = true;

        // The game before is now two away: its side page goes under (as it
        // is), and the one that was under takes the game being left
        const backFar = dir === 1 ? farPrev : farNext;
        swapFar(backPeek, backFar);
        backPeek = backFar;
        backPeek.replaceChildren(...prevNodes);
        backPeek.hidden = false;
        backPeek.dataset.league = prevLeague || "";
        backPeek.dataset.wash = mainWash.key || "";
        backPeek.style.setProperty("--away-wash", mainWash.away);
        backPeek.style.setProperty("--home-wash", mainWash.home);
        backPeek.dataset.gameId = String(prevId);
        backPeek.dataset.key = peekKeyFor(prevId, true, prevW);
        backPeek._state = prevState;
        backPeek.classList.remove("head-pinned", "tabs-pinned");
        const bph = backPeek.querySelector(".gv-pin-head");
        if (bph) bph.hidden = true;
        backPeek.querySelector(".gv-body")?.scrollTo(0, 0);

        targetPeek.dataset.key = "";
        targetPeek.dataset.gameId = "";
        targetPeek._state = null;
        // The game after it, drawn under ahead of time, comes up as its side
        // page already painted; the emptied page goes under for the next one
        swapFar(targetPeek, dir === 1 ? farNext : farPrev);
        // (emptied: hidden until renderFar draws the game two away into it.
        // Left showing, at the first or last game, with no side page over it,
        // its edge flashed in at the side until then)
        targetPeek.hidden = true;

        // Sync open-game state cleanly
        navReplaceTop({ kind: "game", id: String(id), league });
        gameLayer = navStack.length - 1;
        openId = id;
        openLeague = league;
        openSnap = g || null;
        summary = openingSummary(id, league);
        loadFailed = noDetails = false;
        watchWaitUntil = Date.now() + 2500;
        ui = { boxSide: "away", boxSort: null, period: "all", scoringOnly: false, allPlays: false, openDrives: new Set() };
        tabPick = null;
        pin = { head: false, tabs: false };
        pinM = null;
        lastRenderedId = id;
        ({ lastRenderedTab, fullSig, lastHeadHtml, lastPinHtml, lastScores, wpData } = nextState);
        clearTabCache();
        const swappedPanels = mainGameView.querySelectorAll(".gv-tabpanels > .gv-tabpanel");
        if (swappedPanels.length) {
          tabCache.id = id;
          tabCache.tabKeys = [...mainGameView.querySelectorAll(".gv-tabs [data-tab]")].map((b) => b.dataset.tab).join("|");
          swappedPanels.forEach((el) => { if (el.dataset.panel) tabCache.panels.set(el.dataset.panel, el); });
        }
        wpScrub = null;
        segPos.clear();
        nextState.seg.forEach((v, k) => segPos.set(k, v));

        // Start preloading the new ±1/±2 neighbors BEFORE rendering the new side
        // peek so preloaded.get(id) exists and triggers immediate refill on arrival
        preloadNeighbors();
        // (only if it wasn't drawn ahead: then in the same frame, so its edge never blinks out)
        renderNeighbors(dir);
        scheduleFar();
        // Commit zero-offset transforms while transition: none is active so CSS never animates the snap backwards
        void mainGameView.offsetWidth;
        for (const el of sheetPanels) el.style.transition = "";
        document.body.classList.remove("sheet-drag", "gv-sliding");
        markSelected();
        loadSummary(id, league);
        loadConfStandings(league);
        if (typeof preloadGameTeams === "function") preloadGameTeams(league, g || summary);
        return true;
      }
    }
    clearSheetTransforms();
    washFadeOff = true; // (it slid in already in its colors: no fade back from the old ones)
    try { openGame(id); } finally { washFadeOff = false; }
    // (no transition for the jump back: added after openGame, whose
    // cancelGoNeighbor takes it off, which slid the side page, showing the
    // game just landed on, back out beside it: the "same page leaving")
    document.body.classList.add(sheet ? "sheet-drag" : "gv-drag");
    setSheetProp(prop, "0px");
    void gameView.offsetWidth;
    document.body.classList.remove("sheet-drag", "gv-drag", "gv-sliding");
    if (!sheet) deskNeighborsLater(); // (the side pages stay, clipped away: the new game's drawn next)
  } finally {
    goBusy = false;
  }
}
function goNeighbor(id, dir, vx = 0, curDx = 0) {
  if (goPending) finishGoNeighbor();
  if (goBusy) return;
  goBusy = true;
  clearTimeout(snapTimer);
  const sheet = isSheet();
  preloadGame(id);
  // Preload the next two games beyond `id` immediately so consecutive swipes never wait
  const ids = gameOrder(), idx = ids.indexOf(id);
  if (idx >= 0 && ids[idx + dir]) preloadGame(ids[idx + dir]);
  if (idx >= 0 && ids[idx + 2 * dir]) preloadGame(ids[idx + 2 * dir]);
  if (!sheet) {
    renderNeighbors(dir);
    document.body.classList.add("gv-sliding");
    void gameView.offsetWidth;
    document.body.classList.remove("gv-drag");
    const prop = "--gv-dx";
    const W = gameView.offsetWidth + 12;
    // The same spring as a game swiped over on a phone (below): from a
    // trackpad swipe, on at the fingers' speed; from ← / →, from rest
    const { ms, ease } = glideTiming(Math.max(0, W - Math.abs(curDx)), Math.abs(vx) * (Math.sign(vx) === -dir ? 1 : 0), 380, 560);
    const tr = ms ? `transform ${ms}ms ${ease}, clip-path ${ms}ms ${ease}` : "none";
    for (const el of sheetPanels) el.style.transition = tr;
    setSheetProp(prop, `${-dir * W}px`);
    const onEnd = (e) => { if (e.target === mainGameView && e.propertyName === "transform") finishGoNeighbor(); };
    mainGameView.addEventListener("transitionend", onEnd);
    goPending = { id, dir, sheet: false, prop, onEnd };
    goTimer = setTimeout(finishGoNeighbor, ms + 40);
    return;
  }
  const W = (mainGameView.getBoundingClientRect().width || innerWidth - 32) + 8;
  const rest = Math.max(0, W - Math.abs(curDx));
  const { ms, ease } = glideTiming(rest, Math.abs(vx) * (Math.sign(vx) === -dir ? 1 : 0), 380, 560);
  document.body.classList.remove("sheet-drag");
  document.body.classList.add("gv-sliding");
  const tr = ms ? `transform ${ms}ms ${ease}` : "none";
  mainGameView.style.transition = tr;
  mainGameView.style.transform = `translate3d(${-dir * W}px, 0, 0)`;
  if (!peekPrev.hidden) {
    peekPrev.style.transition = tr;
    peekPrev.style.transform = `translate3d(${-W - dir * W}px, 0, 0)`;
  }
  if (!peekNext.hidden) {
    peekNext.style.transition = tr;
    peekNext.style.transform = `translate3d(${W - dir * W}px, 0, 0)`;
  }
  // The games two away: the one behind moves with its side page (so the gap
  // between pages never shows it); the one ahead slides in to be the new side
  // page, from a page further out (put there first if no drag put it there)
  const trail = dir === 1 ? farPrev : farNext, lead = dir === 1 ? farNext : farPrev;
  if (!trail.hidden) {
    trail.style.transition = tr;
    trail.style.transform = `translate3d(${-dir * 2 * W}px, 0, 0)`;
  }
  if (!lead.hidden) {
    if (!lead.style.transform) {
      lead.style.transition = "none";
      lead.style.transform = `translate3d(${dir * 2 * W}px, 0, 0)`;
      void lead.offsetWidth;
    }
    lead.style.transition = tr;
    lead.style.transform = `translate3d(${dir * W}px, 0, 0)`;
  }
  const onEnd = (e) => { if (e.target === mainGameView && e.propertyName === "transform") finishGoNeighbor(); };
  mainGameView.addEventListener("transitionend", onEnd);
  goPending = { id, dir, sheet: true, prop: "--sheet-dx", onEnd };
  goTimer = setTimeout(finishGoNeighbor, ms + 50);
}
// dist / v: how far it has to come back and how fast the finger was going that way
function snapSheetBack(dist = 0, v = 0) {
  clearTimeout(snapTimer);
  const { ms: dur, ease } = glideTiming(dist, v, 200, 340);
  const tr = dur ? `transform ${dur}ms ${ease}` : "none";
  const W = (mainGameView.getBoundingClientRect().width || innerWidth - 32) + 8;
  mainGameView.style.transition = tr;
  mainGameView.style.transform = "translate3d(0px, 0px, 0)";
  if (underTeam()) {
    teamView.style.transition = tr;
    teamView.style.transform = "translate3d(0px, 0px, 0)";
  }
  for (const el of [peekPrev, farPrev]) if (!el.hidden) { el.style.transition = tr; el.style.transform = `translate3d(${-W}px, 0px, 0)`; }
  for (const el of [peekNext, farNext]) if (!el.hidden) { el.style.transition = tr; el.style.transform = `translate3d(${W}px, 0px, 0)`; }
  setSheetProp("--sheet-dx", "0px");
  setSheetProp("--sheet-dy", "0px");
  if (underTeam()) teamView.style.setProperty("--sheet-dy", "0px");
  snapTimer = setTimeout(() => {
    snapTimer = 0;
    clearSheetTransforms();
    if (typeof teamView !== "undefined") teamView.style.transition = teamView.style.transform = "";
  }, dur + 40);
}
// Gestures. The first few pixels decide: sideways (not inside something that
// scrolls sideways) = another game; down, from the grab bar or with the page
// at its top = close; anything else = a normal scroll or tap.
let sg = null;
// Rapid consecutive swipes: a game still gliding into place is caught where
// it is, like a page on iOS: it becomes the open game, drawn right there
// under the finger (or fingers), and the swipe carries on moving it (no
// snap). Returns where it was caught, px.
function catchSheetGlide() {
  let base = 0;
  if (goPending) {
    const target = goPending.dir === 1 ? peekNext : peekPrev;
    const x = goPending.sheet && !target.hidden ? shownX(target) : 0;
    if (finishGoNeighbor() === true) base = Math.round(x);
  }
  if (snapTimer) {
    const m = new DOMMatrixReadOnly(getComputedStyle(mainGameView).transform);
    clearTimeout(snapTimer); snapTimer = 0; clearSheetTransforms();
    if (Math.abs(m.m42) < 1) base = Math.round(m.m41);
  }
  return base;
}
// (a swipe from the screen's very edge: the browser's, cards.js browserEdgeSwipe)
function sheetTouchStart(e) {
  if (!isSheet() || !openId || e.touches.length !== 1) return (sg = null);
  // Preload team page immediately when finger lands on a team block in the header
  const teamTap = e.target.closest?.(".gv-team-tap[data-team-id], .gv-logo-btn[data-team-id]");
  if (teamTap) {
    const tid = teamTap.dataset.teamId, lg = openLeague;
    if (typeof preloadTeamData === "function") preloadTeamData(lg, tid);
    else if (typeof ensureTeamModule === "function") ensureTeamModule().then(() => typeof preloadTeamData === "function" && preloadTeamData(lg, tid));
  }
  const base = catchSheetGlide();
  const t = e.touches[0];
  const rect = gameView.getBoundingClientRect();
  sg = { x: t.clientX, y: t.clientY, t: e.timeStamp, mode: null, base: 0, grab: !!e.target.closest?.(".gv-grab"), edge: browserEdgeSwipe(t.clientX),
    w: rect.width || gameView.offsetWidth, h: rect.height || gameView.offsetHeight,
    samples: [{ x: t.clientX, y: t.clientY, t: e.timeStamp }],
    scroller: sideScroller(e.target), // (a table that scrolls sideways: its drag while it can still go that way)
    fixed: !!e.target.closest?.("[data-wp], .gv-segbar, .gv-segs") }; // (these never start a swipe)
  if (Math.abs(base) >= 1 && navStack.length <= 1) {
    Object.assign(sg, { mode: "side", n: sheetNeighbors(), base });
    document.body.classList.add("sheet-drag");
    placeSide(sideX(0));
  }
}
gameView.addEventListener("touchstart", sheetTouchStart, { passive: true });
// Mid-glide, a finger often lands on the game sliding in (which ignores
// touches) and so on the scrim under it: that catches the glide too, and
// its tap doesn't count as a tap on the scrim (which closes the game)
let scrimCaught = false;
sheetScrim.addEventListener("touchstart", (e) => {
  scrimCaught = false;
  if (!goPending && !snapTimer) return;
  sheetTouchStart(e);
  if (sg?.mode) scrimCaught = true;
  else sg = null;
}, { passive: true });
// Side to side: where the open game is drawn for a drag of dx (past the
// first / last game it doesn't move at all: app.js moveSlide)
function sideX(dx) {
  const W = sg.w + 8;
  // (base: a game caught mid-glide, where it was)
  const base = sg.base && !(sg.base < 0 ? sg.n.next : sg.n.prev) ? 0 : sg.base;
  const total = base + dx;
  const can = total < 0 ? sg.n.next : sg.n.prev;
  sg.f = total;
  return can ? Math.max(-W, Math.min(W, total)) : 0;
}
function placeSide(x) {
  const W = sg.w + 8;
  sg.clamped = x;
  mainGameView.style.transform = `translate3d(${x}px, 0px, 0)`;
  if (!peekPrev.hidden) peekPrev.style.transform = `translate3d(${x - W}px, 0px, 0)`;
  if (!peekNext.hidden) peekNext.style.transform = `translate3d(${x + W}px, 0px, 0)`;
  // The games two away, like the rest of a carousel: the one ahead comes in
  // from its side a page further out (it waits under its side page, so the
  // jump there doesn't show); the one behind stays under its side page
  farPrev.style.transform = x < 0 ? `translate3d(${x - W}px, 0px, 0)` : x > 0 ? `translate3d(${x - 2 * W}px, 0px, 0)` : "";
  farNext.style.transform = x > 0 ? `translate3d(${x + W}px, 0px, 0)` : x < 0 ? `translate3d(${x + 2 * W}px, 0px, 0)` : "";
}
function sheetTouchMove(e) {
  if (!sg) return;
  const t = e.touches[0], dx = t.clientX - sg.x, dy = t.clientY - sg.y;
  if (!sg.mode) {
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
    const body = gvBody();
    if (sg.grab || (dy > 0 && Math.abs(dy) > Math.abs(dx) && (!body || body.scrollTop <= 0))) sg.mode = "down";
    else if (sg.edge && Math.abs(dx) > Math.abs(dy)) return (sg = null); // (the browser's back)
    else if (!sg.fixed && !sideScrollsToward(sg.scroller, dx) && Math.abs(dx) > Math.abs(dy) && navStack.length > 1) {
      if (dx < 0) return (sg = null);
      sg.mode = "back"; // (over a team page: swipe right to go back to it)
    }
    else if (!sg.fixed && !sideScrollsToward(sg.scroller, dx) && Math.abs(dx) > Math.abs(dy)) {
      sg.mode = "side";
      sg.n = sheetNeighbors();
      // Guarantee both side peeks are populated before the first sideways drag frame
      if ((!peekNext.hidden && !peekNext.childElementCount) || (!peekPrev.hidden && !peekPrev.childElementCount)) renderNeighbors();
    }
    else return (sg = null); // (a scroll)
    document.body.classList.add("sheet-drag");
  }
  if (e.cancelable) e.preventDefault();
  sg.samples.push({ x: t.clientX, y: t.clientY, t: e.timeStamp });
  if (sg.samples.length > 12) sg.samples.shift();
  const W = sg.w + 8;
  if (sg.mode === "down") {
    const d = Math.max(0, dy);
    mainGameView.style.transform = `translate3d(0px, ${d}px, 0)`;
    if (underTeam()) teamView.style.transform = `translate3d(0px, ${d}px, 0)`;
    for (const el of [peekPrev, farPrev]) if (!el.hidden) el.style.transform = `translate3d(${-W}px, ${d}px, 0)`;
    for (const el of [peekNext, farNext]) if (!el.hidden) el.style.transform = `translate3d(${W}px, ${d}px, 0)`;
  } else if (sg.mode === "back") {
    mainGameView.style.transform = `translate3d(${Math.max(0, dx)}px, 0px, 0)`;
  } else placeSide(sideX(dx));
}
gameView.addEventListener("touchmove", sheetTouchMove, { passive: false });
sheetScrim.addEventListener("touchmove", sheetTouchMove, { passive: false });
const endSheetGesture = (e) => {
  if (!sg?.mode) return (sg = null);
  const t = e.changedTouches[0], dx = t.clientX - sg.x, dy = t.clientY - sg.y;
  sg.samples.push({ x: t.clientX, y: t.clientY, t: e.timeStamp });
  const vx = sheetReleaseSpeed(sg.samples, "x");
  const vy = sheetReleaseSpeed(sg.samples, "y");
  const { mode, n, w, clamped = 0, base = 0, f } = sg;
  sg = null;
  document.body.classList.remove("sheet-drag");
  if (mode === "down") {
    if (dy > 100 || (dy > 18 && vy > 0.38)) {
      flySheetOut(Math.max(0, dy), vy);
      return closeGame();
    }
    snapSheetBack(Math.max(0, dy), Math.max(0, -vy));
    return;
  }
  if (mode === "back") {
    if (dx > w * 0.24 || (dx > 14 && vx > 0.2)) {
      const rest = Math.max(0, w + 16 - Math.max(0, dx));
      const { ms, ease } = glideTiming(rest, vx, 220, 360);
      mainGameView.style.transition = ms ? `transform ${ms}ms ${ease}` : "none";
      mainGameView.style.transform = `translate3d(${w + 16}px, 0px, 0)`;
      setSheetProp("--sheet-dx", `${w + 16}px`); // (signals popGameLayer that it was swiped)
      return navBack();
    }
    return snapSheetBack(Math.max(0, dx), Math.max(0, -vx));
  }
  releaseSide({ n, w, clamped, base, f }, dx, vx);
};
// A sideways swipe let go of (a finger's, or a trackpad's two): on to the
// game before / after past a fifth of the way or on a flick, else back
function releaseSide({ n, w, clamped = 0, base = 0, f }, dx, vx) {
  const total = f ?? base + dx; // (base: a page caught mid-glide)
  const id = total < 0 ? n.next : n.prev;
  const flick = Math.abs(vx) > 0.18 && Math.sign(vx) === Math.sign(total) && Math.abs(dx) > 12;
  if (id && (Math.abs(total) > w * (base ? 0.5 : 0.22) || flick)) return goNeighbor(id, total < 0 ? 1 : -1, vx, clamped);
  const pageV = id ? Math.abs(vx) : 0;
  snapSheetBack(Math.abs(clamped), pageV * (Math.sign(vx) === -Math.sign(clamped) ? 1 : 0));
}
// Trackpad, the phone layout (a narrow window): two fingers sideways move
// the sheet to the game before / after, as a finger does (cards.js turns
// the wheel steps into a drag)
wheelSwipers.push({
  claim: (e) => isSheet() && !!openId && navStack.length <= 1 && !(typeof isTeamOpen === "function" && isTeamOpen())
    && performance.now() >= sheetFlyUntil && !document.body.classList.contains("sheet-drag")
    && !!e.target.closest?.(".game-view:not(.gv-peek), .gv-scrim") && !e.target.closest?.("[data-wp], .gv-segbar, .gv-segs"),
  start() {
    const base = catchSheetGlide();
    const rect = mainGameView.getBoundingClientRect();
    sg = { mode: "side", wheel: true, n: sheetNeighbors(), base, w: rect.width || mainGameView.offsetWidth, h: rect.height || mainGameView.offsetHeight, samples: [] };
    if ((!peekNext.hidden && !peekNext.childElementCount) || (!peekPrev.hidden && !peekPrev.childElementCount)) renderNeighbors();
    document.body.classList.add("sheet-drag");
    placeSide(sideX(0));
  },
  move(dx) {
    if (sg?.wheel) placeSide(sideX(dx));
  },
  end(dx, vx) {
    if (!sg?.wheel) return;
    const s = sg;
    sg = null;
    document.body.classList.remove("sheet-drag");
    releaseSide(s, dx, vx);
  },
});
gameView.addEventListener("touchend", endSheetGesture);
sheetScrim.addEventListener("touchend", endSheetGesture);
sheetScrim.addEventListener("touchcancel", endSheetGesture);
let grabDrag = null, swallowClick = false;
gameView.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || e.button !== 0 || !isSheet() || !e.target.closest?.(".gv-grab")) return;
  grabDrag = { y: e.clientY, t: e.timeStamp, h: gameView.offsetHeight || 1, moved: false };
  e.preventDefault(); // (no text selection while it's dragged down)
  e.target.closest(".gv-grab").setPointerCapture(e.pointerId);
});
gameView.addEventListener("pointermove", (e) => {
  if (!grabDrag) return;
  const dy = Math.max(0, e.clientY - grabDrag.y);
  if (!grabDrag.moved && dy < 4) return;
  grabDrag.moved = true;
  document.body.classList.add("sheet-drag");
  setSheetProp("--sheet-dy", `${dy}px`);
  if (underTeam()) teamView.style.setProperty("--sheet-dy", `${dy}px`);
});
const endGrabDrag = (e) => {
  if (!grabDrag) return;
  const { y, t, moved } = grabDrag;
  grabDrag = null;
  if (!moved) return; // (a click: closes it, through its data-close)
  swallowClick = true; // (the click this release makes isn't a tap)
  setTimeout(() => (swallowClick = false), 0);
  const dy = Math.max(0, e.clientY - y), v = dy / Math.max(1, e.timeStamp - t);
  document.body.classList.remove("sheet-drag");
  if (dy > 120 || (dy > 20 && v > 0.5)) {
    flySheetOut(dy, v);
    return closeGame();
  }
  setSheetProp("--sheet-dy", "0px");
  if (typeof teamView !== "undefined") teamView.style.setProperty("--sheet-dy", "0px");
};
gameView.addEventListener("pointerup", endGrabDrag);
gameView.addEventListener("pointercancel", endGrabDrag);
gameView.addEventListener("touchcancel", endSheetGesture);
// Leaving the phone layout with the sheet open: back to the regular page
sheetMQ.addEventListener("change", () => {
  if (!openId) return;
  setSheetOpen(isSheet());
  document.body.classList.remove("sheet-drag");
  for (const el of sheetPanels) el.classList.toggle("sheet-in", isSheet());
  for (const el of [peekPrev, peekNext]) el.dataset.key = ""; // (redrawn for the new size)
  if (isSheet()) for (const el of [farPrev, farNext]) el.dataset.key = "";
  else clearFar();
  queueNeighbors();
});

// ---------- open / close animation (desktop & tablet split view) ----------
// Hero morph: only the clicked card expands into the game panel (and shrinks
// back into its card on close). Other cards and the header stay calm so
// translucent layers don't fly across each other.
function morph(update, heroCard, direction, closingId) {
  if (!document.startViewTransition || reducedMotion() || document.hidden) return update();
  // (on the search page the scoreboard's cards are under it: no card to grow
  // from or shrink back into, just the fade)
  if (typeof searchIsOpen === "function" && searchIsOpen()) heroCard = closingId = null;
  const clear = () => {
    gameView.style.viewTransitionName = "";
    if (heroCard) heroCard.style.viewTransitionName = "";
    main.querySelectorAll(".card[data-id]").forEach((c) => (c.style.viewTransitionName = ""));
  };
  if (direction === "open" && heroCard) heroCard.style.viewTransitionName = "game-panel";
  if (direction === "close") gameView.style.viewTransitionName = "game-panel";
  const t = document.startViewTransition(() => {
    if (direction === "open" && heroCard) heroCard.style.viewTransitionName = "";
    if (direction === "close") gameView.style.viewTransitionName = "";
    update();
    if (direction === "open") gameView.style.viewTransitionName = "game-panel";
    if (direction === "close" && closingId) {
      const back = main.querySelector(`.card[data-id="${CSS.escape(closingId)}"]`);
      if (back) back.style.viewTransitionName = "game-panel";
    }
  });
  t.ready.catch(() => {});
  t.finished.catch(() => {}).finally(clear);
}

// The open game's card, marked in the side panel. A style rule rather than a
// class, so it survives the scoreboard redrawing its cards.
const selectedStyle = document.createElement("style");
document.head.append(selectedStyle);
let wasOpenLayout = false;
let lastSelectedId = undefined;
function markSelected() {
  if (!!openId !== wasOpenLayout) { // (the header just moved onto / off the side panel: the bubble jumps with it)
    wasOpenLayout = !!openId;
    if (wideLayout()) requestAnimationFrame(() => { renderDateTitle(); placeBubble(true); });
  }
  if (openId !== lastSelectedId) {
    lastSelectedId = openId;
    selectedStyle.textContent = openId
      ? `.card[data-id="${CSS.escape(openId)}"] { border-color: var(--card-open); }`
      : "";
  }
}
// The split layout, measured from the page's content box:
//   the big panel: at most PANEL_MAX wide (all it needs: a 14-column box
//   score), the side panel: the rest, from a phone card (174.5px) up to two
//   columns of cards; if there's still room, the two are centered together.
const PANEL_MAX = 1100, CARD_MIN = 174.5, SIDE_COL_MAX = 236;
// (the side panel menu's icons: a window with the side panel at the left / right)
const SIDE_ICON = [[4.5, 6.5, 5, 11], [14.5, 6.5, 5, 11]].map(([x, y, w, h]) => `<svg class="lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="currentColor" stroke="none"/></svg>`);
let sideCollapsed = false;
try { sideCollapsed = localStorage.getItem("sideCollapsed") === "1"; } catch {}
document.body.classList.toggle("side-collapsed", sideCollapsed);
const sideHandle = document.createElement("button");
sideHandle.className = "gv-side-handle";
sideHandle.type = "button";
sideHandle.setAttribute("data-toggle-side", "");
sideHandle.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="4.5" y1="7" x2="19.5" y2="7"/><line x1="4.5" y1="12" x2="19.5" y2="12"/><line x1="4.5" y1="17" x2="19.5" y2="17"/></svg>`;
sideHandle.addEventListener("click", (e) => {
  if (sideHeld) { sideHeld = false; return e.preventDefault(); } // (the click that ends a long press)
  toggleSidePanel();
});
document.body.appendChild(sideHandle);

// Which side the side panel is on: right-click (or long press) the handle
// for a small menu, Left / Right. Kept on the device.
const SIDE_POS = ["left", "right"];
let sidePos = "left";
try { sidePos = localStorage.getItem("sidePos") || (localStorage.getItem("sideRight") === "1" ? "right" : "left"); } catch {}
if (!SIDE_POS.includes(sidePos)) sidePos = "left";
let sideRight = sidePos === "right";
function syncSidePosClasses() {
  document.body.classList.toggle("side-right", sidePos === "right");
}
syncSidePosClasses();
const sideMenu = document.createElement("div");
sideMenu.className = "side-menu";
sideMenu.setAttribute("role", "menu");
sideMenu.setAttribute("aria-label", "Side panel");
document.body.appendChild(sideMenu);
let sideHeld = false, sideHoldTimer = 0, sideHoldAt = null;
const sideMenuOpen = () => sideMenu.classList.contains("is-open");
function openSideMenu() {
  const item = (pos, i) => `<button class="lg-item" role="menuitemradio" aria-checked="${sidePos === pos}" data-side-pos="${pos}"${sidePos === pos ? ' aria-current="true"' : ""}>${SIDE_ICON[i]}<span>${pos[0].toUpperCase() + pos.slice(1)}</span></button>`;
  sideMenu.innerHTML = `<div class="lg-top"><span class="lg-title">Side Panel</span></div><div class="lg-list">${SIDE_POS.map(item).join("")}</div>`;
  // (beside the handle, over the big panel: it grows out of the handle)
  const r = sideHandle.getBoundingClientRect(), W = document.documentElement.clientWidth;
  const s = sideMenu.style;
  sideMenu.classList.toggle("from-right", sideRight);
  s.top = `${Math.round(r.top)}px`;
  s.left = sideRight ? "" : `${Math.round(r.right + 8)}px`;
  s.right = sideRight ? `${Math.round(W - r.left + 8)}px` : "";
  sideMenu.classList.add("is-open");
  sideMenu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}
function closeSideMenu() {
  if (!sideMenuOpen()) return;
  sideMenu.classList.remove("is-open");
  if (sideMenu.contains(document.activeElement)) sideHandle.focus({ preventScroll: true });
}
function setSidePos(pos) {
  closeSideMenu();
  if (pos === sidePos || !SIDE_POS.includes(pos)) return;
  sidePos = pos;
  sideRight = pos === "right";
  try { localStorage.setItem("sidePos", pos); } catch {}
  syncSidePosClasses();
  alignTop();
  if (openId) main.querySelector(`.card[data-id="${CSS.escape(openId)}"]`)?.scrollIntoView({ block: "nearest", inline: "center" }); // (the open game's card in view, in its new place)
}
sideHandle.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (sideHeld) return; // (Android fires this on a long press too: already open)
  sideMenuOpen() ? closeSideMenu() : openSideMenu();
});
// A finger: hold it (iPad Safari never fires contextmenu for a long press)
sideHandle.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse") return;
  sideHeld = false;
  sideHoldAt = [e.clientX, e.clientY];
  clearTimeout(sideHoldTimer);
  sideHoldTimer = setTimeout(() => { sideHeld = true; openSideMenu(); }, 450);
});
sideHandle.addEventListener("pointermove", (e) => {
  if (sideHoldAt && Math.hypot(e.clientX - sideHoldAt[0], e.clientY - sideHoldAt[1]) > 8) { clearTimeout(sideHoldTimer); sideHoldAt = null; }
});
for (const ev of ["pointerup", "pointercancel"]) sideHandle.addEventListener(ev, () => { clearTimeout(sideHoldTimer); sideHoldAt = null; });
sideMenu.addEventListener("click", (e) => {
  const b = e.target.closest("[data-side-pos]");
  if (b) setSidePos(b.dataset.sidePos);
});
// Away: a tap or click anywhere else, Esc, or the side panel's layout going
document.addEventListener("pointerdown", (e) => { if (sideMenuOpen() && !sideMenu.contains(e.target) && !sideHandle.contains(e.target)) closeSideMenu(); }, true);
// (on window: before the game's own Esc, on document, so one press only closes the menu)
addEventListener("keydown", (e) => { if (e.key === "Escape" && sideMenuOpen()) { e.stopPropagation(); closeSideMenu(); } }, true);
addEventListener("resize", closeSideMenu);
let sideAnimTimer = 0;
function syncSideToggleBtns() {
  const label = sideCollapsed ? "Show side panel" : "Hide side panel";
  sideHandle.setAttribute("aria-label", label);
  sideHandle.setAttribute("title", `${label} ([)`);
  sideHandle.setAttribute("aria-pressed", String(!sideCollapsed));
}
syncSideToggleBtns();
function toggleSidePanel() {
  if (isSheet()) return;
  sideCollapsed = !sideCollapsed;
  try { localStorage.setItem("sideCollapsed", sideCollapsed ? "1" : "0"); } catch {}
  clearTimeout(sideAnimTimer);
  if (!reducedMotion()) document.body.classList.add("side-anim");
  document.body.classList.toggle("side-collapsed", sideCollapsed);
  syncSideToggleBtns();
  alignTop();
  sideAnimTimer = setTimeout(() => {
    sideAnimTimer = 0;
    document.body.classList.remove("side-anim");
    if (openId) {
      const box = mainGameView.querySelector(".gv-pack");
      if (box && String(packCount()) !== box.dataset.maxCols) {
        for (const k of tabCache.panels.keys()) tabCache.dirty.add(k);
        return renderGame();
      }
      syncStandings();
      fitNames();
      syncSegBars(false);
      updatePins(true);
      scrollFadesAll(mainGameView.querySelectorAll(".gv-scroll"));
    }
  }, reducedMotion() ? 0 : 280);
}
let alignRaf = 0;
function scheduleAlign() {
  if (alignRaf) return;
  alignRaf = requestAnimationFrame(() => { alignRaf = 0; alignTop(); });
}
// The page's gradient (scoreboard.css --page-bg): its top color's share at
// each stop, by height. Where the panels' wash ends (game.css --wash-h, past
// the panel's top), the wash fades into the page's color at that height.
const PAGE_STOPS = [[0, 100], [24, 74], [52, 42], [78, 16], [100, 0]];
const WASH_H = 340; // (game.css --wash-h)
function washMix(gap) {
  const f = Math.min(100, ((gap + 1 + WASH_H) / Math.max(1, innerHeight)) * 100);
  for (let i = 1; i < PAGE_STOPS.length; i++) {
    const [f0, w0] = PAGE_STOPS[i - 1], [f1, w1] = PAGE_STOPS[i];
    if (f <= f1) return w0 + ((f - f0) / (f1 - f0)) * (w1 - w0);
  }
  return 0;
}
function alignTop() {
  const root = document.documentElement, css = getComputedStyle(root);
  const W = root.clientWidth;
  const pad = parseFloat(css.getPropertyValue("--pad")) || 16;
  // (more on the notch's side: an iPhone held sideways, scoreboard.css --pad-l / --pad-r)
  const padL = parseFloat(css.getPropertyValue("--pad-l")) || pad;
  const padR = parseFloat(css.getPropertyValue("--pad-r")) || pad;
  const gap = parseFloat(css.getPropertyValue("--gap")) || 12;
  const page = parseFloat(css.getPropertyValue("--page")) || 1600;
  const room = W - padL - padR;
  const content = Math.min(room, page - 2 * pad);
  const left = padL + (room - content) / 2;
  const minSide = Math.min(200, Math.max(CARD_MIN, W - 524));
  const rawSide = Math.max(minSide, content - PANEL_MAX - gap);
  const sideCols = rawSide >= 2 * CARD_MIN + gap ? 2 : 1;
  const side = Math.min(rawSide, sideCols === 2 ? 2 * SIDE_COL_MAX + gap : SIDE_COL_MAX);
  const splitPanel = Math.min(PANEL_MAX, content - side - gap);
  const x0 = left + (content - side - gap - splitPanel) / 2; // (both centered if there's room to spare)
  // (the side panel at the left, the big panel after it; or the other way round)
  const sideX = sideRight ? x0 + splitPanel + gap : x0;
  // (side panel put away, or on the search page: the big panel alone, centered)
  const alone = sideCollapsed || document.body.classList.contains("search-open");
  const panel = alone ? Math.min(PANEL_MAX, content) : splitPanel;
  const gvLeft = alone ? left + (content - panel) / 2 : sideRight ? x0 : x0 + side + gap;
  const b = document.body.style;
  b.setProperty("--edge-l", `${Math.round(sideX)}px`); // (where the side panel starts)
  b.setProperty("--edge-r", `${Math.round(W - left - content)}px`);
  b.setProperty("--side", `${Math.round(side)}px`);
  b.setProperty("--side-cols", sideCols);
  b.setProperty("--gv-left", `${Math.round(gvLeft)}px`);
  b.setProperty("--gv-width", `${Math.round(panel)}px`);
  root.style.setProperty("--wash-mix", `${washMix(gap).toFixed(1)}%`);
  // Align the left-border side handle vertically with the sticky league section header
  const topEl = document.querySelector(".top");
  if (topEl && document.body.classList.contains("game-open")) {
    const topH = topEl.offsetHeight;
    const titleEl = document.querySelector("main .league-title");
    const titleH = titleEl?.offsetHeight || 28;
    if (topH > 0) b.setProperty("--gv-side-y", `${Math.round(topH + titleH / 2)}px`);
  }
  // A narrow side panel: the filters as icons, the weekday short ("Wed, Dec 2")
  const narrow = side < 320; // (below this, the full date's fixed width + the arrows + the league don't fit)
  if (document.body.classList.contains("side-narrow") !== narrow) {
    document.body.classList.toggle("side-narrow", narrow);
    window.renderDateTitle?.();
  }
}
addEventListener("resize", scheduleAlign, { passive: true });
alignTop();

// ---------- data ----------
// Preload: a pointer resting on a card (or a finger landing on it) fetches
// that game's details right away, so the page opens complete instead of
// showing placeholders while they load. Kept 20s; used once.
const PRELOAD_MS = 20000;
const PRELOAD_MAX = 32; // (games kept: the oldest go first)
const preloaded = new Map(); // game id → { at, data (once it's in), parsed, stale }
const summaryUrl = (id, league) => LEAGUES[league].api.replace(/\/scoreboard$/, "/summary") + `?event=${id}`;
// How long a game's preloaded details count as fresh: a finished game's don't
// change, an upcoming one's barely; a live one's are fetched again after 20s
function preloadTtl(id, phaseHint) {
  const phase = findGame(id)[1]?.phase || phaseHint || preloaded.get(id)?.parsed?.phase;
  return phase === "post" ? 10 * 60000 : phase === "pre" ? 2 * 60000 : PRELOAD_MS;
}
function preloadGame(id, { low = false, league: hintLeague = null, snap = null } = {}) {
  const [foundLeague, foundGame] = findGame(id);
  const league = foundLeague || hintLeague;
  const g = foundGame || snap;
  if (!league || !LEAGUES[league] || LEAGUES[league].fights || id === openId) return;
  if (g && g.phase !== "post") loadTheScoreWatch(id, league, g); // (warm TV channels in parallel so "Watch on" renders complete on frame 0)
  const had = preloaded.get(id);
  if (had && !had.failed && (!had.at || Date.now() - had.at < preloadTtl(id, g?.phase))) return; // (fresh, or on its way)
  // Refreshing: what was there stays usable (stale) until the new details land,
  // so a page drawn meanwhile never drops back to placeholders
  // (v: which details these are, for peekKeyFor: unchanged until new ones land)
  const entry = { at: 0, v: had ? had.v ?? had.at : 0, data: null, parsed: had?.parsed || null, stale: !!had?.parsed };
  preloaded.delete(id); // (to the end: the most recent)
  preloaded.set(id, entry);
  for (const k of preloaded.keys()) {
    if (preloaded.size <= PRELOAD_MAX) break;
    if (k !== openId) preloaded.delete(k);
  }
  entry.ready = Promise.all([
    fetch(summaryUrl(id, league), { cache: "no-store", priority: low ? "low" : "high", signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        Object.assign(entry, { data: d, parsed: null, stale: false, v: Date.now() });
        parseWhenIdle(id, league); // (so opening it doesn't have to)
      })
      .catch(() => {}),
    ...(g?.phase === "pre" && g.away?.id && g.home?.id ? [loadForm(league, g.away.id), loadForm(league, g.home.id)] : []),
  ]).finally(() => {
    entry.at = Date.now();
    entry.failed = entry.stale || !entry.parsed && !entry.data; // (tried again next time it's wanted)
  });
  loadConfStandings(league);
}
// A preloaded game's details read ahead of time, while nothing's moving
function parseWhenIdle(id, league) {
  const run = () => {
    if (scrollingNow() || touching || sg?.mode || goPending) return void setTimeout(run, 250);
    if (preloaded.get(id)?.data) peekSummary(id, league);
  };
  (window.requestIdleCallback || setTimeout)(run, { timeout: 1500 });
}
// The games either side of the open one, preloaded as soon as it opens (and
// kept fresh while it's open), so stepping to them is instant: arrow keys,
// a swipe, the next card in the side panel. Quietly warms ±2 neighbors too
// so consecutive swipes never hit a loading skeleton.
let farPreloadTimer = 0;
function preloadNeighbors() {
  if (!openId) return;
  const curId = openId;
  const ids = gameOrder(), i = ids.indexOf(curId);
  // Warm ±1 and ±2 immediately at full priority so the next sheet on either
  // edge is already loaded before you swipe to it, and ±3 right after (full
  // priority too: one swipe on, it's the game after next)
  for (const id of [ids[i - 1], ids[i + 1], ids[i - 2], ids[i + 2]]) if (id) preloadGame(id);
  clearTimeout(farPreloadTimer);
  farPreloadTimer = setTimeout(() => {
    if (openId !== curId) return;
    for (const id of [ids[i - 3], ids[i + 3]]) if (id) preloadGame(id);
  }, 80);
}

// The games on screen, preloaded quickly (four at a time, once the page is
// still), so tapping any game already has it AND its left/right neighbors ready
let visTimer = 0, visQueue = [], visBusy = 0;
function preloadVisibleSoon(wait = 150) {
  clearTimeout(visTimer);
  visTimer = setTimeout(() => (window.requestIdleCallback || setTimeout)(preloadVisible, { timeout: 300 }), wait);
}
function preloadVisible() {
  if (document.hidden || navigator.connection?.saveData) return;
  if (openId && !isSheet()) return; // (desktop with a game open: the side list, its neighbors are preloaded)
  const vh = innerHeight, ids = [];
  for (const c of main.querySelectorAll(".card[data-id]")) {
    const r = c.getBoundingClientRect();
    if (r.bottom < -vh * 0.25) continue;
    if (r.top > vh * 1.25) break;
    if (r.height && !c.closest(".league.collapsed")) ids.push(c.dataset.id);
    if (ids.length >= 16) break;
  }
  // (a live game's older details are good enough here: shown at once on
  // opening while fresh ones load, so the background never refetches every 20s)
  visQueue = ids.filter((id) => { const e = preloaded.get(id); return !(e && !e.failed && (!e.at || Date.now() - e.at < Math.max(2 * 60000, preloadTtl(id)))); });
  for (let n = visBusy; n < 4; n++) nextVisible();
}
function nextVisible() {
  if (!visQueue.length) return;
  visBusy++;
  const go = () => {
    if (scrollingNow() || touching) return void setTimeout(go, 200); // (never mid-scroll or mid-swipe)
    const id = visQueue.shift();
    if (!id) return void visBusy--;
    preloadGame(id, { low: true });
    (preloaded.get(id)?.ready || Promise.resolve()).finally(() => { visBusy--; nextVisible(); });
  };
  go();
}
addEventListener("scroll", () => preloadVisibleSoon(250), { passive: true });

// Wait (at most `ms`) for a game's preload that's on its way: stepping to a
// neighbor the moment the page opens shouldn't start the fetch over
function whenPreloaded(id, ms = 1500) {
  const e = preloaded.get(id);
  if (!e || e.data || (e.parsed && !e.stale)) return Promise.resolve();
  return Promise.race([e.ready, new Promise((r) => setTimeout(r, ms))]);
}

// The preloaded details for a game being opened, if they're in and fresh
// (and, for an upcoming game, its teams' last 10 too, so nothing changes after).
// stale: also older ones (shown at once, while fresh ones are fetched)
function takePreloaded(id, league, { stale = false, phase = null } = {}) {
  const e = preloaded.get(id);
  if (!(e?.data || e?.parsed)) return null;
  if (!stale && (e.stale || !e.at || Date.now() - e.at > preloadTtl(id, phase))) return null;
  return peekSummary(id, league);
}
// A game's details for opening it: fresh ones, else older ones to show at once
// (summaryStale: loadSummary fetches it again right away)
let summaryStale = false;
function openingSummary(id, league, phase = null) {
  const fresh = takePreloaded(id, league, { phase });
  if (fresh) { summaryStale = false; return fresh; }
  const old = takePreloaded(id, league, { stale: true, phase });
  summaryStale = !!old;
  return old;
}
// A preloaded game's details (parsed once, kept for drawing it beside; the
// raw JSON is let go once parsed)
function peekSummary(id, league) {
  const e = preloaded.get(id);
  if (!e) return null;
  if (e.data) {
    try { e.parsed = readSummary(e.data, league); } catch { return e.parsed || null; }
    e.data = null;
  }
  return e.parsed || null;
}
let hoverTimer = 0;
main.addEventListener("pointerover", (e) => {
  if (e.pointerType !== "mouse") return;
  const card = e.target.closest?.(".card[data-id]");
  clearTimeout(hoverTimer);
  if (card) hoverTimer = setTimeout(() => preloadGame(card.dataset.id), 120); // (resting on it, not passing over)
});
main.addEventListener("touchstart", (e) => {
  const card = e.target.closest?.(".card[data-id]");
  if (!card) return;
  const id = card.dataset.id;
  preloadGame(id);
  // Warm ±1/±2 neighbors on touchstart (~100ms head start before open). Full
  // priority: a fetch already on its way can't be raised once the game opens
  if (isSheet()) {
    const ids = gameOrder(), i = ids.indexOf(id);
    if (i >= 0) for (const n of [ids[i + 1], ids[i - 1], ids[i + 2], ids[i - 2]]) if (n) preloadGame(n);
  }
}, { passive: true });

async function loadSummary(id, league) {
  clearTimeout(summaryTimer);
  if (!id) return;
  // UFC: a fight's data comes with its whole card, from ESPN's fight center
  const fights = LEAGUES[league].fights;
  const eventId = fights ? findGame(id)[1]?.event || openSnap?.event : null;
  if (fights && !eventId) { noDetails = true; return renderGame(); }
  const url = fights
    ? `https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/fightcenter/${eventId}`
    : summaryUrl(id, league);
  // Upcoming: each team's last 10 games, alongside the game's data (never blocks
  // showing the game itself — updates the Recent Form tile quietly once ready)
  const snap = findGame(id)[1] || openSnap;
  const needForm = !fights && (snap?.phase === "pre" || summary?.phase === "pre");
  const awayId = snap?.away?.id || summary?.away?.id;
  const homeId = snap?.home?.id || summary?.home?.id;
  if (needForm && awayId && homeId && !(formResolved.has(`${league}:${awayId}`) && formResolved.has(`${league}:${homeId}`))) {
    Promise.all([loadForm(league, awayId), loadForm(league, homeId)]).then(() => {
      if (openId === id && summary) renderGameSoon();
    });
  }
  const fetchIt = async () => {
    summaryAt = Date.now();
    try {
      // (gives up after 8s, like the scoreboard's requests: a hung request
      // would otherwise leave the page loading forever)
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (openId !== id) return; // closed or switched meanwhile
      summary = fights ? readFight(data, id) : readSummary(data, league);
      detailsAt = Date.now();
      detailsAtId = id;
      loadFailed = false;
      if (!fights && summary.phase === "pre" && summary.away?.id && summary.home?.id &&
          !(formResolved.has(`${league}:${summary.away.id}`) && formResolved.has(`${league}:${summary.home.id}`))) {
        Promise.all([loadForm(league, summary.away.id), loadForm(league, summary.home.id)]).then(() => {
          if (openId === id && summary) renderGameSoon();
        });
      }
      const apply = () => { if (openId === id) renderGameSoon(); };
      const wait = isSheet() ? sheetAnimUntil - performance.now() : 0;
      if (wait > 12) setTimeout(apply, wait);
      else apply();
    } catch (err) {
      if (openId !== id) return;
      console.error("Game page:", err); // keep what's shown; the next try may work
      if (!summary && !loadFailed) { loadFailed = true; renderGame(); } // nothing to show: say so
    }
  };
  refetchSummary = fetchIt;
  if (openSnap) loadTheScoreWatch(id, league, openSnap);
  if (!summary || summaryStale) {
    summaryStale = false;
    // Reuse an in-flight preload instead of starting a duplicate fetch from 0ms
    const inflight = !summary ? preloaded.get(id) : null;
    if (inflight && !inflight.at && inflight.ready) {
      await inflight.ready;
      if (openId !== id) return;
      const ready = peekSummary(id, league);
      if (ready) {
        summary = ready;
        loadFailed = false;
        const apply = () => { if (openId === id) renderGameSoon(); };
        const wait = isSheet() ? sheetAnimUntil - performance.now() : 0;
        if (wait > 12) setTimeout(apply, wait);
        else apply();
      } else {
        await fetchIt();
      }
    } else {
      await fetchIt();
    }
  }
  if (openId !== id) return;
  if (summary) loadTheScoreWatch(id, league, openSnap || summary);
  // Live: keep it fresh. Not loaded yet: keep trying (then stop, unless live).
  const live = () => summary?.phase === "in" || openSnap?.phase === "in";
  if (live() || !summary) {
    const scheduleSummary = () => {
      const fastHalf = (summary?.halftime || openSnap?.halftime) && isHalftimeEndingSoon(id, league);
      summaryTimer = setTimeout(async () => {
        if (openId !== id) return;
        if (!document.hidden) await fetchIt();
        if (openId === id && (live() || !summary)) scheduleSummary();
      }, fastHalf ? 5000 : SUMMARY_LIVE_MS);
    };
    scheduleSummary();
  }
}

// Supplement ESPN's incomplete local broadcasts with theScore's US TV listings
// (free, CORS-open, cached per schedule group and per game). Silently falls
// back to ESPN if anything fails or doesn't match.
function loadTheScoreWatch(id, league, game) {
  if (!THESCORE_LEAGUES.has(league) || !game?.start || !game?.away || !game?.home) return;
  const key = `${league}:${id}`;
  if (tsWatchPromise.has(key)) return;
  const p = (async () => {
    try {
      const groups = await getTheScoreSchedule(league);
      const t = game.start.getTime();
      const pad = 12 * 3600e3; // covers UTC vs US-day boundaries
      const hits = groups.filter((g) => {
        const s = Date.parse(g.start_date), e = Date.parse(g.end_date);
        return s && e && t >= s - pad && t <= e + pad;
      });
      if (!hits.length) return null;
      const fix = (a) => (a && LEAGUES[league].abbr?.[a]) || a || "";
      const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const sameTeam = (tsTeam, side) => {
        if (!tsTeam || !side) return false;
        const tsAbbr = fix(tsTeam.abbreviation);
        if (tsAbbr && side.abbr && tsAbbr === side.abbr) return true;
        const a = norm(tsTeam.full_name || tsTeam.name), b = norm(side.fullName);
        return !!(a && b && (a === b || a.includes(b) || b.includes(a)));
      };
      for (const g of hits) {
        const events = await getTheScoreGroup(league, g);
        const ev = events.find((e) => {
          const et = Date.parse(e.game_date);
          if (!et || Math.abs(et - t) > 4 * 3600e3) return false;
          return sameTeam(e.away_team, game.away) && sameTeam(e.home_team, game.home);
        });
        if (ev) {
          const us = (ev.tv_listings_by_country_code?.us || [])
            .map((x) => x.short_name || x.long_name)
            .filter(Boolean);
          if (us.length) {
            tsWatchResolved.set(key, us);
            return us;
          }
          return null;
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      // Mark done BEFORE rendering so watchPending() is false on the exact
      // render that brings in the resolved channels (never hides then re-shows)
      tsWatchDone.add(key);
      if (openId === id) renderGameSoon();
      else if (isSheet() && [peekPrev, peekNext, farPrev, farNext].some((el) => el.dataset.gameId === String(id))) { for (const el of [farPrev, farNext]) if (el.dataset.gameId === String(id)) el.dataset.key = ""; queueNeighbors(true); }
    }
  })();
  tsWatchPromise.set(key, p);
}

// Every game on the scoreboard: look up its channels on
// theScore now (once per game; a request per league and per day of games,
// cached), so the game page has them the moment it opens
// (when the browser is idle, so it never competes with drawing; finished
// games are skipped: their "Watch on" line isn't shown)
let prefetchQueued = false;
function prefetchWatch() {
  if (prefetchQueued || document.hidden || !window.__firstLoadDone) return;
  prefetchQueued = true;
  (window.requestIdleCallback || ((f) => setTimeout(f, 200)))(() => {
    prefetchQueued = false;
    for (const [league, games] of Object.entries(last)) {
      if (Array.isArray(games) && games.length) loadConfStandings(league);
      if (!THESCORE_LEAGUES.has(league) || !Array.isArray(games)) continue;
      for (const g of games) if (g?.id && g.phase !== "post") loadTheScoreWatch(g.id, league, g);
    }
  }, { timeout: 2000 });
}

function getTheScoreSchedule(league) {
  if (!tsScheduleCache.has(league)) {
    const p = fetch(`https://api.thescore.com/${league}/schedule`, { priority: "low", signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.current_season || [])
      .catch(() => []);
    tsScheduleCache.set(league, p);
  }
  return tsScheduleCache.get(league);
}

function getTheScoreGroup(league, group) {
  const key = `${league}:${group.id}`;
  if (!tsGroupCache.has(key)) {
    const ids = group.event_ids || [];
    const chunks = [];
    for (let i = 0; i < ids.length; i += 60) chunks.push(ids.slice(i, i + 60));
    const p = Promise.all(
      chunks.map((c) =>
        fetch(`https://api.thescore.com/${league}/events?id.in=${c.join(",")}`, { priority: "low", signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => [])
      )
    ).then((parts) => parts.flat());
    tsGroupCache.set(key, p);
  }
  return tsGroupCache.get(key);
}

// What the game page uses from ESPN's summary. Every part is optional: a
// section with nothing to show just isn't drawn.
function readSummary(data, league) {
  const comp = data.header?.competitions?.[0];
  if (!comp) return null;
  const fix = (a) => (a && LEAGUES[league].abbr?.[a]) || a || "";
  const side = (where) => {
    const c = comp.competitors?.find((t) => t.homeAway === where) || {};
    const t = c.team || {};
    return {
      id: String(t.id || ""),
      abbr: t.abbreviation ? fix(t.abbreviation) : "TBD",
      fullName: t.displayName || "",
      color: t.color || "",
      alt: t.alternateColor || "",
      // the version made for dark backgrounds (the default one can vanish on ours)
      logo: t.logos?.find((l) => l.rel?.includes("dark"))?.href || t.logos?.[0]?.href || t.logo || "",
      record: c.record?.[0]?.summary || "",
      score: c.score ?? "",
      winner: !!c.winner,
      rank: c.rank && c.rank <= 25 ? c.rank : "",
      lines: (c.linescores || []).map((l) => l.displayValue ?? String(l.value ?? "")),
      hits: c.hits ?? "", errors: c.errors ?? "", // baseball
      // basketball: in the bonus ("BONUS"), double bonus ("DOUBLE_BONUS"), or not;
      // timeouts used / left (football too)
      bonus: c.fouls?.bonusState && c.fouls.bonusState !== "NONE" ? c.fouls.bonusState : "",
      timeoutsUsed: c.timeoutsUsed ?? null, timeoutsLeft: c.timeoutsRemaining ?? null,
      // baseball: the starting pitcher (before the game), with W-L and ERA
      probable: c.probables?.[0]?.athlete ? {
        name: c.probables[0].athlete.displayName || c.probables[0].athlete.shortName || "",
        line: (() => {
          // (a list on the scoreboard; here nested in splits.categories)
          const raw = c.probables[0].statistics;
          const list = Array.isArray(raw) ? raw : raw?.splits?.categories || [];
          const st = Object.fromEntries(list.map((x) => [x.abbreviation, x.displayValue]));
          return [st.W != null && st.L != null ? `${st.W}-${st.L}` : "", st.ERA ? `${st.ERA} ERA` : ""].filter(Boolean).join(" · ");
        })(),
      } : null,
    };
  };
  const away = side("away"), home = side("home");
  const abbrById = { [away.id]: away.abbr, [home.id]: home.abbr };

  // Odds: one sportsbook (ESPN's pick, DraftKings), opening and current lines
  let odds = null;
  const pc = data.pickcenter?.[0];
  if (pc) {
    const ps = pc.pointSpread || {}, ml = pc.moneyline || {}, tt = pc.total || {};
    const line = (o, k) => ({ line: o?.[k]?.line ?? "", odds: o?.[k]?.odds ?? "" });
    odds = {
      book: (pc.provider?.name || "").replace("Draft Kings", "DraftKings"),
      now: {
        away: { spread: line(ps.away, "close"), ml: ml.away?.close?.odds ?? pc.awayTeamOdds?.moneyLine ?? "" },
        home: { spread: line(ps.home, "close"), ml: ml.home?.close?.odds ?? pc.homeTeamOdds?.moneyLine ?? "" },
        over: line(tt.over, "close"),
        under: line(tt.under, "close"),
      },
      open: {
        away: { spread: line(ps.away, "open"), ml: ml.away?.open?.odds ?? "" },
        home: { spread: line(ps.home, "open"), ml: ml.home?.open?.odds ?? "" },
        over: line(tt.over, "open"),
        under: line(tt.under, "open"),
      },
      details: pc.details || "",
      total: pc.overUnder ?? "",
    };
  }

  // Where to watch: national, then each team's local channels; TV and streaming
  // Include geoBroadcasts so streaming platforms like Disney+, ESPN+, Paramount+ show up.
  const rawWatch = comp.broadcasts?.length ? comp.broadcasts : data.broadcasts || [];
  const watch = [
    ...rawWatch.filter((b) => !isRadioFeed(b)).flatMap((b) => {
      const market = String(typeof b.market === "string" ? b.market : b.market?.type || (b.isNational ? "national" : "")).toLowerCase();
      const kind = b.type?.shortName || ""; // TV / Streaming / Radio
      const names = b.names?.length ? b.names : [b.media?.shortName || b.station || b.media?.callLetters || ""];
      return names.filter(Boolean).map((name) => ({ name, kind, market }));
    }),
    ...(comp.geoBroadcasts || []).filter((b) => !isRadioFeed(b)).map((b) => ({
      name: b.media?.shortName || b.media?.name || "",
      kind: b.type?.shortName || "",
      market: String(b.market?.type || b.market || "").toLowerCase(),
    })).filter((x) => x.name),
  ];

  const gi = data.gameInfo || {};
  const info = {
    venue: gi.venue?.fullName || "",
    place: [gi.venue?.address?.city, gi.venue?.address?.state].filter(Boolean).join(", "),
    officials: (gi.officials || []).map((o) => o.displayName || o.fullName).filter(Boolean),
    attendance: gi.attendance || 0,
    weather: weatherText(gi.weather),
  };

  const injuries = (data.injuries || []).map((t) => ({
    abbr: fix(t.team?.abbreviation),
    list: (t.injuries || []).map((i) => ({
      id: i.athlete?.id || "",
      short: i.athlete?.shortName || "",
      pos: i.athlete?.position?.abbreviation || "",
      name: i.athlete?.displayName || "",
      status: (i.status || i.type?.description || "").replace(/^Day-To-Day$/i, "Day-to-Day"),
      what: i.details?.type || i.details?.detail || "",
    })).filter((i) => i.name),
  }));

  // Standings: each team's division / conference table
  const stat = (e, k) => e.stats?.find((x) => x.abbreviation === k)?.displayValue ?? "";
  // (college: no W / L / PCT, just the overall record and the conference one,
  // named differently by sport: basketball "Season" / "VS CONF", football
  // "overall" / "CONF". W / L / PCT come from the overall)
  const pctOf = (w, l) => (Number(w) + Number(l) > 0 ? (Number(w) / (Number(w) + Number(l))).toFixed(3).replace(/^0/, "") : "");
  const standings = (data.standings?.groups || []).map((g) => ({
    title: (g.header || "").replace(/^\d{4}(-\d{2})?\s+/, "").replace(/\s+Standings$/, ""),
    short: g.shortDivisionHeader || "", // (college: "SEC", "ACC")
    rows: (g.standings?.entries || []).map((e) => {
      const [ow = "", ol = ""] = (stat(e, "Season") || stat(e, "overall")).split("-");
      const w = stat(e, "W") || ow, l = stat(e, "L") || ol;
      return {
        id: String(e.id || ""), team: e.team || "", logo: darkLogo(e.logo),
        w, l, pct: stat(e, "PCT") || pctOf(w, l), gb: stat(e, "GB"), strk: stat(e, "STRK"), conf: stat(e, "VS CONF") || stat(e, "CONF"),
      };
    }),
  })).filter((g) => g.rows.length);

  // Season series (this season's meetings) and each team's last 5 games
  const ss = data.seasonseries?.[0];
  const seriesNatTv = (ev) => {
    const raw = [];
    if (Array.isArray(ev.broadcasts)) {
      for (const b of ev.broadcasts) {
        const m = String(typeof b.market === "string" ? b.market : b.market?.type || (b.isNational ? "national" : "")).toLowerCase();
        const names = b.names?.length ? b.names : [b.media?.shortName || b.station || ""];
        for (const n of names) if (n && (m === "national" || NATIONAL_NET.test(NETWORK_NAMES[n] || n))) raw.push(n);
      }
    } else if (ev.broadcast) {
      for (const n of String(ev.broadcast).split("/")) {
        const clean = NETWORK_NAMES[n.trim()] || n.trim();
        if (NATIONAL_NET.test(clean)) raw.push(clean);
      }
    }
    return raw.length ? cleanWatchNames(raw).filter((n) => NATIONAL_NET.test(n)).join("/") : "";
  };
  const series = ss ? {
    label: ss.seriesLabel || ss.title || "Season Series",
    summary: ss.summary || "",
    games: (ss.events || []).map((ev) => ({
      date: ev.date ? new Date(ev.date) : null,
      state: ev.statusType?.state || ev.status || "",
      tv: seriesNatTv(ev),
      teams: (ev.competitors || []).map((c) => ({ abbr: fix(c.team?.abbreviation), score: c.score, winner: !!c.winner })),
    })),
  } : null;
  const form = (data.lastFiveGames || []).map((t) => ({
    abbr: fix(t.team?.abbreviation),
    games: (t.events || []).map((e) => ({
      result: e.gameResult || "", score: e.score || "", at: e.atVs || "",
      opp: fix(e.opponent?.abbreviation), date: e.gameDate ? new Date(e.gameDate) : null,
    })),
  })).filter((t) => t.games.length);

  // Box score: per team, its stat groups (basketball: one; football: passing,
  // rushing…; baseball: batting, pitching), each a table of players
  const sideOf = (teamId) => (String(teamId) === away.id ? "away" : String(teamId) === home.id ? "home" : "");
  const shortPlayer = (raw) => {
    const s = String(raw || "").trim();
    const i = s.indexOf(" ");
    if (i < 0 || s.slice(0, i).includes(".")) return s;
    return `${s[0]}. ${s.slice(i + 1)}`;
  };
  const box = {};
  for (const t of data.boxscore?.players || []) {
    const where = sideOf(t.team?.id);
    if (!where) continue;
    box[where] = (t.statistics || []).map((grp) => ({
      title: grp.text || grp.name || grp.type || "",
      name: grp.name || "", // (football: passing, rushing…)
      labels: grp.labels || [],
      keys: grp.keys || [], // (what each column is: fantasy points read them)
      players: (grp.athletes || []).map((x) => ({
        id: x.athlete?.id || "",
        name: shortPlayer(x.athlete?.shortName || x.athlete?.displayName || ""),
        full: x.athlete?.displayName || "", // (as scoring plays name them)
        pos: x.athlete?.position?.abbreviation || "",
        jersey: x.athlete?.jersey || "",
        starter: !!x.starter,
        on: !!x.active, // live: on the court (ice, field) right now
        out: !!x.didNotPlay || !(x.stats || []).length,
        reason: x.reason || "",
        stats: x.stats || [],
      })).filter((x) => x.name),
      totals: grp.totals || [],
    })).filter((grp) => grp.players.length);
  }
  // Team stats side by side (same order for both teams). Most sports list
  // them flat; baseball in groups (batting, pitching…)
  const teamStats = {};
  for (const t of data.boxscore?.teams || []) {
    const where = sideOf(t.team?.id);
    if (!where) continue;
    const list = t.statistics || [];
    const row = (x) => ({ label: x.label || x.displayName || x.abbreviation || x.name, value: x.displayValue ?? "" });
    teamStats[where] = list.some((x) => Array.isArray(x.stats))
      ? list.filter((g) => Array.isArray(g.stats) && ["batting", "pitching"].includes(g.name))
          .map((g) => ({ title: g.name, rows: g.stats.map(row).filter((r) => !/games/i.test(r.label)) })) // (not "Games Played: 1")
      : [{ title: "", rows: list.map(row) }];
  }
  // Plays: basketball / hockey / baseball list them; football inside drives
  const rawPlays = data.plays?.length ? data.plays
    : [...(data.drives?.previous || []), ...(data.drives?.current ? [data.drives.current] : [])].flatMap((d) => d.plays || []);
  const seen = new Set();
  const plays = rawPlays.filter((p) => p.text && !seen.has(p.id) && seen.add(p.id)).map((p) => ({
    id: p.id,
    text: cleanPlay(p.text),
    period: p.period?.number || 0,
    half: p.period?.type === "Top" ? "T" : p.period?.type === "Bottom" ? "B" : "", // baseball
    clock: p.clock?.displayValue || "",
    scoring: !!p.scoringPlay,
    away: p.awayScore, home: p.homeScore,
    side: sideOf(p.team?.id),
  }));
  const clockSec = (c) => {
    if (!c) return null;
    const m = String(c).match(/^(\d+):(\d+(?:\.\d+)?)$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : /^\d+(?:\.\d+)?$/.test(c) ? Number(c) : null;
  };
  const playById = new Map(plays.map((p) => [p.id, p]));
  const wpRaw = (data.winprobability || []).filter((w) => typeof w.homeWinPercentage === "number");
  let lastKey = [0, 0, -Infinity];
  const wp = wpRaw.map((w, idx) => {
    const p = playById.get(w.playId);
    let key;
    if (p && p.period) {
      const half = p.half === "B" ? 1 : 0;
      const sec = clockSec(p.clock);
      key = [p.period, half, sec != null ? -sec : -Infinity];
      lastKey = key;
    } else {
      key = lastKey;
    }
    return { w, idx, key };
  }).sort((a, b) => (a.key[0] - b.key[0]) || (a.key[1] - b.key[1]) || (a.key[2] - b.key[2]) || (a.idx - b.idx))
    .map((x) => x.w);
  const winProb = wp.map((w) => w.homeWinPercentage);
  const winProbPlay = wp.map((w) => w.playId); // (which play each point came after: the scrub's label)
  // Football: every score (type, who, how) and every drive
  const scoring = (data.scoringPlays || []).map((x) => ({
    period: x.period?.number || 0, clock: x.clock?.displayValue || "",
    type: x.type?.text || "", text: x.text || "", side: sideOf(x.team?.id), away: x.awayScore, home: x.homeScore,
  }));
  // Football: every drive, deduplicated (CFB often duplicates End of Half in
  // previous + current), with nested plays, ending score, and defensive TD attribution.
  const rawDrives = [...(data.drives?.previous || []), ...(data.drives?.current ? [data.drives.current] : [])];
  const seenDriveIds = new Set(), seenDriveSig = new Set();
  const drives = [];
  for (let idx = 0; idx < rawDrives.length; idx++) {
    const d = rawDrives[idx];
    const desc = d.description || "";
    const rawRes = d.displayResult || d.result || "";
    const possSide = sideOf(d.team?.id);
    const period = d.start?.period?.number || 0;
    const from = d.start?.text || "";
    if (!desc && !rawRes) continue;
    if (d.id && seenDriveIds.has(String(d.id))) continue;
    const sig = `${period}|${possSide}|${rawRes.toLowerCase()}|${desc.toLowerCase()}|${from.toLowerCase()}`;
    if (seenDriveSig.has(sig)) continue;
    if (d.id) seenDriveIds.add(String(d.id));
    seenDriveSig.add(sig);
    const dPlays = (d.plays || []).filter((p) => p.text).map((p) => ({
      id: p.id || "",
      text: cleanPlay(p.text),
      period: p.period?.number || period,
      clock: p.clock?.displayValue || "",
      scoring: !!p.scoringPlay,
      away: p.awayScore,
      home: p.homeScore,
      side: sideOf(p.team?.id),
      type: p.type?.text || "",
    }));
    const firstP = dPlays[0];
    const lastP = dPlays[dPlays.length - 1];
    const sp = [...dPlays].reverse().find((p) => p.scoring) || null;
    const endAway = sp?.away ?? lastP?.away ?? null;
    const endHome = sp?.home ?? lastP?.home ?? null;
    // Detect opponent defensive/return scores (e.g. Texas possessed the ball, Georgia returned INT/fumble for TD)
    const startAway = firstP?.away ?? null, startHome = firstP?.home ?? null;
    const awayScored = endAway != null && startAway != null && Number(endAway) > Number(startAway);
    const homeScored = endHome != null && startHome != null && Number(endHome) > Number(startHome);
    let scoreSide = sp?.side || possSide;
    if (awayScored && !homeScored) scoreSide = "away";
    else if (homeScored && !awayScored) scoreSide = "home";
    const defScore = !!d.isScore && !!scoreSide && !!possSide && scoreSide !== possSide;
    let result = rawRes.replace(/^punt\s+touchdown$/i, "Punt Return Touchdown").replace(/^kickoff\s+touchdown$/i, "Kickoff Return Touchdown");
    if (defScore) {
      const hint = `${rawRes} ${sp?.type || ""} ${sp?.text || ""}`;
      if (/interception|pick/i.test(hint)) result = "Interception Return TD";
      else if (/fumble/i.test(hint)) result = "Fumble Return TD";
      else if (/blocked.*punt/i.test(hint)) result = "Blocked Punt TD";
      else if (/punt/i.test(hint)) result = "Punt Return Touchdown";
      else if (/kickoff/i.test(hint)) result = "Kickoff Return Touchdown";
      else if (/safety/i.test(hint)) result = "Safety";
      else if (/^touchdown$/i.test(result.trim())) result = "Defensive TD";
    }
    drives.push({
      id: String(d.id || idx),
      side: defScore ? scoreSide : possSide,
      possSide,
      defScore,
      result,
      desc,
      period,
      from,
      score: !!d.isScore,
      away: endAway,
      home: endHome,
      plays: dPlays,
    });
  }

  const lg = LEAGUES[league];
  const halfPeriod = lg?.periods ? lg.periods / 2 : 0;
  const statusPeriod = comp.status?.period || 0;
  const lastPlay = plays[plays.length - 1];
  const playPeriod = lastPlay?.period || 0;
  const period = Math.max(statusPeriod, playPeriod);
  const statusName = comp.status?.type?.name || "";
  const phase = comp.status?.type?.state || "pre";
  const halfRaw = isHalftimeStatus(comp.status, phase, lg) && !(halfPeriod && playPeriod > halfPeriod);
  const cid = comp.id || data.header?.id;
  const past = phase === "post" || (halfPeriod > 0 && period > halfPeriod);
  // (a summary saying halftime while the scoreboard says it isn't is stale: no new start from it)
  const halftime = phase !== "in" && !past ? false
    : !openSnap || String(openSnap.id) !== String(cid) || openSnap.halftime || !halfRaw || past
      ? trackHalftime(cid, halfRaw, past, league)
      : halfRaw && !htPast.has(String(cid));
  if (cid) halftimeStartFromPlays(String(cid), data.plays, halfPeriod); // (ESPN's own time the half began)
  const status = phase === "in" && halftimeStatus(cid, halfRaw, halftime, lg) || (!halftime && statusName === "STATUS_HALFTIME" && halfPeriod && playPeriod > halfPeriod
    ? `${periodLabel(playPeriod, lg)}${lastPlay?.clock ? ` ${lastPlay.clock}` : ""}`
    : comp.status?.type && comp.date
      ? statusText(comp.status, comp.date, OFF.includes(statusName) ? "off" : phase, lg)
      : comp.status?.type?.shortDetail || "");
  return {
    phase,
    period,
    statusName,
    halftime,
    // Written like the scoreboard's (cards.js statusText): a game not on the
    // scoreboard (opened from a team's schedule) shows "4:30 PM" in your time,
    // not ESPN's "12/12 - 7:30 PM EST"
    status,
    start: comp.date ? new Date(comp.date) : null,
    away, home, abbrById, odds, watch, info, injuries, standings, series, form,
    box, teamStats, plays, winProb, winProbPlay, scoring, drives,
  };
}

// UFC: the one fight out of its card. Fighter order 1 is the card's "away"
// side (left), 2 "home" (right), as on the scoreboard.
function readFight(data, id) {
  const comp = Object.values(data.cards || {}).flatMap((c) => (c.competitions || []).map((x) => ({ ...x, segment: c.displayName || "" })))
    .find((x) => String(x.id) === String(id));
  if (!comp) return null;
  const fighter = (order) => {
    const f = comp.competitors?.find((x) => x.order === order) || comp.competitors?.[order - 1] || {};
    const at = f.athlete || {};
    return {
      name: at.displayName || "", record: f.displayRecord || "", winner: f.winner === true,
      age: at.age || "", height: at.displayHeight || "", reach: at.displayReach || "",
      weight: at.displayWeight || "", stance: at.stance?.text || "", country: at.country || "",
      stats: Object.fromEntries((f.stats || []).map((x) => [x.name, x.displayValue])),
    };
  };
  const res = comp.status?.result;
  return {
    fight: true,
    phase: comp.status?.type?.state || "pre",
    away: fighter(1), home: fighter(2),
    result: res ? {
      method: res.displayName || "", detail: res.displayDescription || res.description || "",
      round: comp.status?.period || "", time: comp.status?.displayClock || "",
    } : null,
    note: comp.note || comp.type?.text || "",
    segment: comp.segment,
    officials: (comp.officials || []).map((o) => o.displayName || o.fullName).filter(Boolean),
    info: { venue: data.venue?.fullName || "", place: [data.venue?.address?.city, data.venue?.address?.state || data.venue?.address?.country].filter(Boolean).join(", ") },
  };
}

// UFC sections: the result, the fight's stats, the tale of the tape, info
function fightTiles(f, phase, hidden) {
  const rows = (pairs) => pairs.filter(([, a, b]) => a || b).map(([label, a, b]) =>
    `<tr><td>${esc(a)}</td><th scope="row">${label}</th><td>${esc(b)}</td></tr>`).join("");
  const head = `<thead><tr><th>${esc(f.away.name)}</th><th></th><th>${esc(f.home.name)}</th></tr></thead>`;
  const out = [];
  const shown = phase !== "pre" && !hidden;
  if (shown && phase === "post" && f.result) {
    const winner = f.away.winner ? f.away : f.home.winner ? f.home : null;
    out.push(tile("Result", `
      <p class="gv-result">${winner ? `<b>${esc(winner.name)}</b> wins by ` : ""}${esc(f.result.method)}${f.result.detail && f.result.detail !== f.result.method ? ` (${esc(f.result.detail)})` : ""}</p>
      <p class="gv-note">Round ${esc(f.result.round)} · ${esc(f.result.time)}</p>`, "gv-span"));
  }
  if (shown && Object.keys(f.away.stats).length) {
    const st = (k) => [f.away.stats[k], f.home.stats[k]];
    out.push(tile("Fight Stats", `<table class="gv-table gv-teamstats">${head}<tbody>${rows([
      ["Knockdowns", ...st("knockDowns")],
      ["Sig. strikes", ...st("sigStrikes")],
      ["Total strikes", ...st("totalStrikes")],
      ["Head", ...st("headStrikes")],
      ["Body", ...st("bodyStrikes")],
      ["Legs", ...st("legStrikes")],
      ["Takedowns", ...st("takedowns")],
      ["Control time", ...st("timeInControl")],
      ["Submission tries", ...st("submissions")],
    ])}</tbody></table>`, "gv-tile-table gv-tile-stats"));
  }
  out.push(tile("Tale of the Tape", `<table class="gv-table gv-teamstats">${head}<tbody>${rows([
    ["Record", hidden && phase === "post" ? "" : f.away.record, hidden && phase === "post" ? "" : f.home.record],
    ["Age", f.away.age, f.home.age],
    ["Height", f.away.height, f.home.height],
    ["Reach", f.away.reach, f.home.reach],
    ["Weight", f.away.weight, f.home.weight],
    ["Stance", f.away.stance, f.home.stance],
    ["Country", f.away.country, f.home.country],
  ])}</tbody></table>`, "gv-tile-table gv-tile-stats"));
  const info = [["Fight", f.note], ["Card", f.segment], ["Location", venueAndPlace(f.info.venue, f.info.place)], ["Officials", f.officials.join(", ")]].filter(([, v]) => v);
  if (info.length) out.push(tile("Fight Information", `<dl class="gv-list gv-pairs">${info.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`));
  return out;
}

// A redraw from a refresh (new data, not a tap): it waits while a finger is
// on the game's page or it's still scrolling (a coasting flick), so it never
// stops a scroll dead or pulls the page back to where it was. Scores catch
// up the moment it comes to rest.
let gvTouching = false, gvHeldTimer = 0, gvHeldFull = false;
mainGameView.addEventListener("touchstart", () => (gvTouching = true), { passive: true, capture: true });
for (const t of ["touchend", "touchcancel"]) mainGameView.addEventListener(t, (e) => { if (!e.touches.length) gvTouching = false; }, { passive: true, capture: true });
function renderGameSoon(headOnly = false) {
  if (!headOnly) gvHeldFull = true;
  if (gvHeldTimer) return;
  const run = () => {
    if (gvTouching || scrollingNow() || goPending || sg?.mode) return (gvHeldTimer = setTimeout(run, 90));
    gvHeldTimer = 0;
    const full = gvHeldFull;
    gvHeldFull = false;
    renderGame(!full);
  };
  run();
}
// Keep the view current when the scoreboard refreshes (app.js calls this)
function refreshGameView() {
  prefetchWatch();
  if (!openId) return;
  const [, g] = findGame(openId);
  if (g) openSnap = g;
  // The scoreboard (every 5s) saw a new score before the summary (every 15s):
  // fetch the summary now, so the score by period, box score and plays catch
  // up with the header instead of lagging behind it
  if (g && summary && !summary.fight && (
      String(g.away.score) !== String(summary.away.score) ||
      String(g.home.score) !== String(summary.home.score) ||
      g.halftime !== summary.halftime ||
      (g.period && summary.period && g.period !== summary.period)
    ) && Date.now() - summaryAt > 3000) refetchSummary?.();
  renderGameSoon(true); // (just the header, unless the score or state changed)
  if (isSheet()) queueNeighbors();
  preloadNeighbors(); // (refreshed once they're 20s old)
  markSelected();
}

// ---------- drawing ----------
// The header across the top; under it the compact sections packed into
// columns (packTiles), then the wide ones (box score, plays) across the panel.
// headOnly: from a scoreboard refresh (every 5s while live). If the score and
// the game's state are the same as the last full draw, only the header is
// redrawn (the clock), and only if it changed; the rest stays as it is.
let fullSig = "", lastHeadHtml = "", lastPinHtml = "";
function renderGame(headOnly = false) {
  if (!openId) return;
  const g = openSnap;
  const s = summary;
  const league = LEAGUES[openLeague];
  const hidden = spoiled.has(openId);
  // The scoreboard's logos (already picked to show on our dark background)
  // everywhere, header included: the same image on every draw, so none reloads
  if (s && g && !s.fight) for (const w of ["away", "home"]) if (g[w]?.logo && s[w]) s[w].logo = g[w].logo;
  // The scoreboard's game is the freshest for the header; the summary fills in
  // when the scoreboard doesn't have it
  const phase = g?.phase || s?.phase || "pre";
  const started = phase !== "pre";
  // A hidden score hides anything the result could show through: once the game
  // is over, the records, standings, series and form include it
  const resultHidden = hidden && started;
  const team = (where) => {
    const t = g?.[where] || s?.[where];
    if (!t) return `<div class="gv-team ${where}"></div>`;
    const fav = !!(t.fav || (t.id && isFavorite(openLeague, t.id)));
    const lost = !hidden && phase === "post" && !t.winner;
    const canTeam = !league.fights && !!t.id;
    const logoInner = `${t.logo ? `<img src="${t.logo}" alt="" width="64" height="64" onerror="logoFailed(this,'remove')">${fav ? STAR : ""}` : ""}`;
    const logoWrap = t.logo
      ? canTeam
        ? `<button type="button" class="gv-logo-wrap gv-logo-btn" data-team-id="${esc(t.id)}" aria-label="${esc(t.fullName || t.abbr)} team page" title="${esc(t.fullName || t.abbr)} team page">${logoInner}</button>`
        : `<div class="gv-logo-wrap">${logoInner}</div>`
      : "";
    return `
      <div class="gv-team ${where}${lost ? " lost" : ""}${fav ? " fav" : ""}${canTeam ? " gv-team-tap" : ""}"${canTeam ? ` data-team-id="${esc(t.id)}"` : ""}>
        ${logoWrap}
        <div class="gv-name${canTeam ? " gv-team-link" : ""}"${canTeam ? ` data-team-id="${esc(t.id)}" role="button" tabindex="0" aria-label="${esc(t.fullName || t.abbr)} team page"` : ""}>${t.rank ? `<span class="gv-rank">${t.rank}</span>⁠` : ""}${esc(t.fullName || t.abbr)}</div>
        <div class="gv-rec">${resultHidden && phase === "post" ? "&nbsp;" : esc(t.record || "")}</div>
      </div>`;
  };
  const away = g?.away || s?.away, home = g?.home || s?.home;
  setPanelColors(gameView, openLeague, away, home);
  const hasScore = started && !league.fights;
  const halfPeriod = league?.periods ? league.periods / 2 : 0;
  const gPastHalf = g?.phase === "in" && !g.halftime && (!halfPeriod || (g.period || 0) > halfPeriod);
  const sPastHalf = s?.phase === "in" && !s.halftime && s.statusName !== "STATUS_HALFTIME" && (!halfPeriod || (s.period || 0) > halfPeriod);
  const useSummaryStatus = !g?.status || (g.halftime && sPastHalf) || (s?.period && g?.period && s.period > g.period);
  const status = (useSummaryStatus ? s?.status : g?.status) || s?.status || g?.status || "";
  const isHalf = phase === "in" && !gPastHalf && !sPastHalf && !htPast.has(String(openId)) && (g?.halftime || s?.halftime);
  const isBreak = isHalf || s?.statusName === "STATUS_END_PERIOD" || /^end of/i.test(status);
  const statusHtml = !hidden && isHalf ? halftimeHtml(openId, openLeague) : esc(status);
  const start = g?.start || s?.start;
  // Like the date at the top of the page: "Today, Dec 2", "Thursday, Dec 3";
  // another year: "December 1, 2025", no weekday
  const startDay = !start ? ""
    : sameDay(startOfDay(start), startOfDay(new Date())) ? `Today, ${start.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
    : start.toLocaleDateString(undefined, start.getFullYear() === new Date().getFullYear()
      ? { weekday: "long", month: "short", day: "numeric" } : { month: "long", day: "numeric", year: "numeric" });
  const lostCls = (t, other) => (phase === "post" && other?.winner && !t?.winner ? " lost" : "");
  // Football: the team with the ball gets a small triangle beside its score,
  // on the clock's side, pointing at the score
  const possCls = (t) => (!hidden && phase === "in" && t?.poss ? " poss" : "");
  const d3 = /basketball/.test(league.api) ? " d3" : "";
  let headBody, headCls = d3;
  if (hidden && started) { // (a fight too: its status says how it ended)
    headCls += " gv-head-hidden";
    headBody = `
      <div class="gv-head-banner">
        <button class="gv-unhide" data-unhide>${EYE_OFF}<span>${league.fights ? "Result" : "Score"} Hidden · Show</span></button>
      </div>
      ${team("away")}
      <div class="gv-head-spacer"></div>
      ${team("home")}`;
  } else if (hasScore) {
    // Scores sit above their respective teams; clock/Final centered between scores;
    // live timeouts under each score (above logos), bonus under the clock.
    headCls += " gv-head-scored";
    const awayTos = phase === "in" ? timeouts(s?.away, openLeague, "away") : "";
    const homeTos = phase === "in" ? timeouts(s?.home, openLeague, "home") : "";
    // Hide basketball bonus during halftime and period breaks (ESPN leaves fouls set until next period starts)
    const bonus = phase === "in" && !isBreak ? bonusLine(s) : "";
    const metaRow = awayTos || bonus || homeTos
      ? `<div class="gv-head-meta away">${awayTos}</div><div class="gv-head-meta mid">${bonus}</div><div class="gv-head-meta home">${homeTos}</div>` : "";
    if (metaRow) headCls += " gv-head-has-meta";
    const sit = phase === "in" ? situation(g, league) : "";
    headBody = `
      <span class="gv-num gv-head-score${lostCls(away, home)}${possCls(away)}" data-side="away"${possCls(away) ? ` title="Has the ball"` : ""}>${away?.score ?? ""}</span>
      <span class="gv-clock${phase === "in" ? " live" : ""}">${statusHtml}</span>
      <span class="gv-num gv-head-score${lostCls(home, away)}${possCls(home)}" data-side="home"${possCls(home) ? ` title="Has the ball"` : ""}>${home?.score ?? ""}</span>
      ${metaRow}
      ${team("away")}
      <div class="gv-head-spacer"></div>
      ${team("home")}
      ${sit}`;
  } else {
    // Upcoming team games & UFC fights: date above status/time, centered with team logos or fighters
    // (centered on the logos, or on a fight's flags: upcoming games, and any
    // fight, whose result sits in the same place with its date above)
    const logoUpcoming = startDay && (league.fights || phase === "pre");
    const middle = startDay
      ? `<div class="gv-start gv-upcoming"><span class="gv-status">${startDay}</span>${status}</div>`
      : `<div class="gv-start">${status}</div>`;
    if (startDay) headCls += " gv-head-upcoming";
    headBody = `
      ${team("away")}
      <div class="gv-mid${logoUpcoming ? " upcoming" : ""}">
        ${middle}
      </div>
      ${team("home")}`;
  }
  const headTile = `
    <section class="gv-tile gv-span gv-head-tile">
      ${g?.note && !league.fights ? `<p class="gv-head-note">${esc(g.note)}</p>` : ""}
      <header class="gv-head${headCls}">
        ${headBody}
      </header>
      ${s && hasScore && !hidden ? `<div class="gv-head-lines">${linesTable(s, league, g)}</div>` : ""}
      ${phase === "post" ? "" : watchLine(s, openId, openLeague)}
    </section>`;
  // The compact header. Desktop: always at the top, "‹ Back" and the league at
  // the sides; once the score has scrolled under it the game (logos, score,
  // clock) slides in, the league fades and "Back" folds to its chevron
  // (.head-pinned, game.css). Phone: just the game, in the sheet's top row.
  const miniLogo = (t) => (t?.logo ? `<img src="${smallLogo(t.logo)}" alt="" width="28" height="28" decoding="async" onerror="logoFailed(this,'remove')">` : `<span></span>`);
  // (before the game: each team's code where its score will be)
  const codes = !started && !league.fights && away?.abbr && home?.abbr;
  const miniNum = (side, t, other) => hasScore && !hidden
    ? `<span class="gv-num${lostCls(t, other)}${possCls(t)}" data-side="${side}">${t?.score ?? ""}</span>`
    : codes ? `<span class="gv-pin-code">${esc(t.abbr)}</span>` : `<span></span>`;
  const pinHead = `
    <div class="gv-pin-head${/basketball/.test(league.api) ? " d3" : ""}"${pin.head ? "" : " hidden"}>
      <button class="gv-close" data-close aria-label="Back to scores"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 6 8 12l6 6"/></svg><span>Back</span></button>
      <div class="gv-pin-score"${codes ? ` style="--code: ${Math.max(away.abbr.length, home.abbr.length)}"` : ""}>
        ${miniLogo(away)}${miniNum("away", away, home)}
        <span class="gv-pin-mid">${phase === "in" ? "" : `<small>${pinDay(start)}</small>`}<span class="gv-clock${phase === "in" ? " live" : phase === "pre" ? " now" : ""}">${hidden && started ? "Hidden" : started ? statusHtml : esc(start ? start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : status)}</span></span>
        ${miniNum("home", home, away)}${miniLogo(home)}
      </div>
      <span class="top-acts">${gameActs()}<span class="gv-league">${leagueIcon(openLeague)}${league.title || league.name}</span></span>
    </div>`;
  const sig = `${openId}|${g?.away?.score}|${g?.home?.score}|${phase}|${hidden}|${!!s}`;
  const oldHead = headOnly && sig === fullSig && gvBody()?.querySelector(".gv-head-tile");
  if (oldHead) {
    if (headTile === lastHeadHtml && pinHead === lastPinHtml) return; // (nothing changed)
    const oldLinesScroll = oldHead.querySelector(".gv-head-lines .gv-scroll")?.scrollLeft || 0;
    const oldPin = gameView.querySelector(".gv-pin-head");
    oldHead.outerHTML = headTile;
    if (oldPin) oldPin.outerHTML = pinHead;
    lastHeadHtml = headTile;
    lastPinHtml = pinHead;
    const newLinesScroll = gvBody()?.querySelector(".gv-head-lines .gv-scroll");
    if (newLinesScroll) { newLinesScroll.scrollLeft = oldLinesScroll; scrollFades(newLinesScroll); }
    syncPins();
    fitNames();
    updatePins(true);
    if (!renderingPeek) updatePageTitle();
    return;
  }
  fullSig = sig;
  // (what's on the page now, for the in-place path below to compare against)
  const shownHead = lastHeadHtml, shownPin = lastPinHtml;
  lastHeadHtml = headTile;
  lastPinHtml = pinHead;
  const live = hasScore && !hidden; // the game's own sections (none while its score is hidden)
  if (s?.fight) {
    // (same layout as a team game: the header in the scrolling body, the
    // compact one pinned on top once it has scrolled up; no tabs)
    const sameFight = lastRenderedId === openId;
    const prevTop = sameFight ? gvBody()?.scrollTop || 0 : 0;
    pin = sameFight ? { head: pin.head, tabs: false, sub: false } : { head: false, tabs: false, sub: false };
    lastRenderedId = openId;
    lastRenderedTab = null;
    gameView.innerHTML = `${sheetTop()}<div class="gv-pinned">${pinHead}</div><div class="gv-body">${headTile}<div class="gv-pack"></div><footer class="gv-credit">Data by ESPN</footer></div>`;
    syncPins();
    packTiles(gameView.querySelector(".gv-pack"), fightTiles(s, phase, hidden));
    fitNames();
    gvBody().scrollTop = prevTop;
    updatePins(true);
    if (!renderingPeek) updatePageTitle();
    return;
  }
  // Two parts, so as much as possible is in view without scrolling:
  //   the summary: the header, then the score by period and win probability
  //   (baseball's line score across the top);
  //   then tabs for the tall parts, one at a time: Box Score · Plays · Team
  //   Stats · Matchup (odds, injuries, form & series, standings, game info).
  // Before the game (or with its score hidden) there's only Matchup: no tabs.
  //   The summary row: score by period, win probability, season series
  //   (with each team's form before the game) and odds; before the game,
  //   probable pitchers and injuries too (there's no box score to hold them).
  //   Tabs: Box Score (starters, bench, injuries) · Plays · Team Stats ·
  //   Standings. Before the game (or with its score hidden): no tabs, the
  //   standings under the summary. Game info at the bottom of every game.
  let top = [];
  const glance = [], tabs = [], back = [], end = [];
  if (s) {
    const standings = resultHidden && phase === "post" ? [] : standingsTiles(s);
    const hasBox = live && !!(s.box.away?.length || s.box.home?.length);
    const hasPlays = live && !!(s.scoring.length || s.drives.length || s.plays.length);
    const hasStatsData = live && !!(
      s.teamStats.away?.some((grp) => grp.rows.length) ||
      s.odds ||
      s.winProb.length >= 2 ||
      (!resultHidden && (s.form.length || s.series?.games?.length)) ||
      standings.length
    );
    glance.push(...[
      !started ? pitchersTile(s) : "",
      !live ? oddsTile(s, resultHidden) : "",
      !live && !resultHidden ? recentFormTile(s) : "",
      !live && !resultHidden ? seasonSeriesTile(s) : "",
    ].filter(Boolean));
    const injTile = hasBox ? "" : injuriesTile(s);
    if (live) {
      if (hasBox) tabs.push({ key: "box", label: "Box Score", short: "Box Score", build: () => [boxTile(s)].filter(Boolean) });
      if (hasPlays) tabs.push({ key: "plays", label: "Play-By-Play", short: "Plays", build: () => [scoringTile(s, league), drivesTile(s, league), playsTile(s, league)].filter(Boolean) });
      if (hasStatsData) {
        tabs.push({
          key: "stats", label: "Statistics", short: "Stats",
          build: () => {
            const statsLeft = teamStatsTile(s);
            const statsRight = [oddsTile(s, resultHidden), winProbTile(s), resultHidden ? "" : recentFormTile(s), resultHidden ? "" : seasonSeriesTile(s)].filter(Boolean);
            const split = statsLeft || statsRight.length
              ? `<div class="gv-tile gv-span gv-split${statsLeft && statsRight.length && packCount() > 1 ? "" : " one"}">${statsLeft ? `<div class="gv-split-col">${statsLeft}</div>` : ""}${statsRight.length ? `<div class="gv-split-col">${statsRight.join("")}</div>` : ""}</div>` : "";
            return [split, ...standings].filter(Boolean);
          },
        });
      }
    } else back.push(...[injTile, ...standings].filter(Boolean));
    const info = infoTile(s, start, phase === "post" ? watchNames(s, openId, openLeague) : []);
    if (info) {
      if (!started) top.push(info);
      else end.push(info);
    }
  }
  // The tab picked for this game; else Box Score
  const cur = tabs.find((t) => t.key === tabPick) || tabs.find((t) => t.key === "box") || tabs[0];
  const sameGame = lastRenderedId === openId;
  const sameTab = sameGame && lastRenderedTab === cur?.key;
  const tabbed = tabs.length > 1;
  const tabKeys = tabs.map((t) => t.key).join("|");
  // (when this game's details came in: fetched while it was open, else ahead of time)
  // (until its own details come in: the scores' fetch, where its score is from)
  const credAt = (!renderingPeek && detailsAtId === openId ? detailsAt : preloaded.get(openId)?.at) || fetchedAt[openLeague] || (isToday(day) ? savedAt[openLeague] : 0);
  const creditHtml = `Data by ESPN${s?.odds?.book ? ` · Odds by ${s.odds.book}` : ""}${credAt ? ` · ${`Last Refreshed: ${refreshTime(credAt)}`.replace(/\s/g, "\u00a0")}` : ""}`; // (it wraps whole, never "PM" alone)
  const buildPanelEl = (tab) => {
    const tiles = tab.build();
    const lone = tiles.length === 1;
    const wide = lone ? tiles : tiles.filter((t) => /class="gv-tile gv-span/.test(t));
    const pk = tiles.filter((t) => !wide.includes(t));
    const el = document.createElement("div");
    el.className = `gv-tabpanel${tabbed ? " tabbed" : ""}${lone ? " single" : ""}`;
    el.dataset.panel = tab.key;
    el.setAttribute("role", tabbed ? "tabpanel" : "region");
    el.innerHTML = `${wide.length ? `<div class="gv-grid">${wide.join("")}</div>` : ""}<div class="gv-pack" data-zone="tab-${tab.key}"></div>`;
    return { el, pk };
  };

  // In-place fast path: same game with mounted header/tabs shell — never nuke
  // gameView.innerHTML on tab switches or live refreshes!
  const panelsHost = !renderingPeek && sameGame && tabbed && cur && tabCache.id === openId && tabCache.tabKeys === tabKeys
    ? gvBody()?.querySelector(".gv-tabpanels")
    : null;
  if (panelsHost) {
    // (the page can't get shorter under you while the panel is swapped: no
    // jump, and its scroll position is only written if it really moved)
    const keepPlace = holdScrollHeight(gvBody());
    // 1. Patch header & pinned header ONLY if their HTML actually changed
    const headChanged = headTile !== shownHead;
    if (headChanged) {
      const oldHead = gvBody()?.querySelector(".gv-head-tile");
      const oldLinesScroll = oldHead?.querySelector(".gv-head-lines .gv-scroll")?.scrollLeft || 0;
      if (oldHead) oldHead.outerHTML = headTile;
      lastHeadHtml = headTile;
      const newLinesScroll = gvBody()?.querySelector(".gv-head-lines .gv-scroll");
      if (newLinesScroll) { newLinesScroll.scrollLeft = oldLinesScroll; scrollFades(newLinesScroll); }
    }
    if (pinHead !== shownPin) {
      const oldPin = gameView.querySelector(".gv-pin-head");
      if (oldPin) oldPin.outerHTML = pinHead;
      lastPinHtml = pinHead;
    }
    // 2. Sync active tab button state in place
    const tabsEl = gvBody()?.querySelector(".gv-tabs");
    if (tabsEl) {
      tabsEl.querySelectorAll(".gv-tab").forEach((btn) => {
        const isOn = btn.dataset.tab === cur.key;
        btn.classList.toggle("on", isOn);
        btn.setAttribute("aria-selected", String(isOn));
      });
    }
    // 3. Patch active panel (or reveal cached panel if clean during tab switch)
    const isTabSwitch = !sameTab;
    const prevTab = lastRenderedTab; // (the tab being left: which way the new one slides in)
    if (!isTabSwitch) {
      // Data refresh: mark inactive cached panels dirty so switching later rebuilds fresh
      for (const k of tabCache.panels.keys()) if (k !== cur.key) tabCache.dirty.add(k);
    }
    let activeEl = tabCache.panels.get(cur.key);
    if (!activeEl || !activeEl.isConnected || !isTabSwitch || tabCache.dirty.has(cur.key)) {
      const prevLefts = activeEl ? [...activeEl.querySelectorAll(".gv-scroll")].map((el) => el.scrollLeft) : [];
      const { el, pk } = buildPanelEl(cur);
      if (activeEl && activeEl.isConnected) activeEl.replaceWith(el);
      else panelsHost.append(el);
      const tabPack = el.querySelector(".gv-pack");
      if (tabPack) packTiles(tabPack, pk);
      activeEl = el;
      tabCache.panels.set(cur.key, activeEl);
      tabCache.dirty.delete(cur.key);
      if (!isTabSwitch && prevLefts.length) {
        [...activeEl.querySelectorAll(".gv-scroll")].forEach((sc, i) => { sc.scrollLeft = prevLefts[i] || 0; });
      }
    }
    for (const [k, el] of tabCache.panels) el.hidden = (k !== cur.key);
    // 4. Patch footer credit if changed
    const creditEl = gvBody()?.querySelector(".gv-credit");
    if (creditEl && creditEl.textContent !== creditHtml) creditEl.textContent = creditHtml;
    lastRenderedTab = cur.key;
    syncStandings();
    syncPins();
    if (headChanged) fitNames();
    else if (cur.key === "box") fitBoxNames();
    keepPlace();
    if (isTabSwitch) fadeIn(activeEl, tabSlideDx(prevTab, cur.key), TAB_SLIDE_MS);
    let measured = false;
    if (toTabStart) { toTabStart = false; measured = scrollToTabs(); }
    updatePins(!measured);
    syncSegBars(animateSeg);
    animateSeg = false;
    scrollFadesAll(activeEl.querySelectorAll(".gv-scroll"));
    rollChanged(hidden);
    updatePageTitle();
    return;
  }

  // Full shell render (new game, peek card, or pregame/non-tabbed state)
  const curBuilt = cur ? buildPanelEl(cur) : null;
  // Before the game (or with its score hidden): the matchup in fixed rows, so
  // every game reads the same way: Odds · Recent Form · Season Series, then
  // Injuries · Standings (two columns wide). Not packed by height (which put
  // each in a different place from game to game).
  const matchup = s && !live ? [...glance, ...back] : [];
  const desiredCols = glance.length === 3 ? 3 : glance.length >= 2 ? 2 : 1;
  const matchupCols = matchup.length ? Math.min(packCount(), desiredCols) : 1;
  if (matchup.length) { glance.length = 0; back.length = 0; }
  const packed = glance;
  let msg = "";
  if (!s && loadFailed) msg = `<div class="gv-msg"><p>Couldn't load this game's details. Trying again…</p><button class="gv-more" data-retry>Try Now</button></div>`;
  else if (!s && noDetails) msg = `<div class="gv-msg"><p>No details for this ${league.fights ? "fight" : "game"}</p></div>`;
  else if (!s) packed.push(...skeletonTiles());
  else if (!tabs.length && !glance.length && !top.length && !back.length && !end.length) msg = `<div class="gv-msg"><p>${started ? "No details for this game" : "More details closer to game time"}</p></div>`;
  const prevTop = sameGame ? gvBody()?.scrollTop || 0 : 0;
  if (!sameGame) pin = { head: false, tabs: false };
  const prevLefts = sameTab ? [...gameView.querySelectorAll(".gv-scroll")].map((el) => el.scrollLeft) : [];
  lastRenderedId = openId;
  lastRenderedTab = cur?.key;
  if (!tabbed) pin.tabs = false;
  // (an underline that slides from tab to tab: syncSegBars; the pinned copy keeps its own place)
  const tabText = (t) => t.short && t.short !== t.label
    ? `<span class="gv-tab-full">${t.label}</span><span class="gv-tab-short">${t.short}</span>`
    : t.label;
  const tabsBar = (key) => tabbed ? `<div class="gv-tabs" role="tablist" data-segkey="${key}"><i class="gv-tab-thumb" aria-hidden="true"></i>${tabs.map((t) => `<button class="gv-tab${t === cur ? " on" : ""}" role="tab" aria-selected="${t === cur}" data-tab="${t.key}">${tabText(t)}</button>`).join("")}</div>` : "";
  gameView.innerHTML = `
    ${sheetTop()}
    <div class="gv-pinned">
      ${pinHead}
    </div>
    <div class="gv-body">
    ${headTile}
    ${top.length ? `<div class="gv-grid">${top.join("")}</div>` : ""}
    ${msg}
    <div class="gv-pack" data-zone="main"></div>
    ${matchup.length ? `<div class="gv-matchup" data-cols="${matchupCols}">${matchup.join("")}</div>` : ""}
    ${tabbed ? `<div class="gv-tabs-anchor" aria-hidden="true"></div>${tabsBar("tabs")}` : ""}
    ${cur ? `<div class="gv-tabpanels"></div>` : ""}
    ${back.length ? `<div class="gv-pack" data-zone="back"></div>` : ""}
    ${end.length ? `<div class="gv-grid gv-end">${end.join("")}</div>` : ""}
    <footer class="gv-credit">${creditHtml}</footer>
    </div>`;
  packTiles(gameView.querySelector('.gv-pack[data-zone="main"]'), packed);
  if (curBuilt) {
    const host = gameView.querySelector(".gv-tabpanels");
    host.append(curBuilt.el);
    const tabPack = curBuilt.el.querySelector(".gv-pack");
    if (tabPack) packTiles(tabPack, curBuilt.pk);
    if (!renderingPeek) {
      tabCache.id = openId;
      tabCache.tabKeys = tabKeys;
      tabCache.panels = new Map([[cur.key, curBuilt.el]]);
      tabCache.dirty.clear();
    }
  } else if (!renderingPeek) {
    clearTabCache();
  }
  for (const [zone, list] of [["back", back]]) {
    const box = gameView.querySelector(`.gv-pack[data-zone="${zone}"]`);
    if (box) packTiles(box, list);
  }
  syncStandings();
  syncPins();
  fitNames();
  if (gvBody()) gvBody().scrollTop = prevTop;
  let measured = false;
  if (toTabStart) { toTabStart = false; measured = scrollToTabs(); }
  updatePins(!measured);
  syncSegBars(animateSeg);
  animateSeg = false;
  const scrollers = [...gameView.querySelectorAll(".gv-scroll")];
  scrollers.forEach((el, i) => { el.scrollLeft = prevLefts[i] || 0; });
  scrollFadesAll(scrollers);
  rollChanged(hidden);
  if (!renderingPeek) {
    updatePageTitle();
    if (!sameGame) queueNeighbors();
  }
}

let lastRenderedId = null;
const tabCache = { id: null, tabKeys: "", panels: new Map(), dirty: new Set() };
function clearTabCache() {
  playStreamId++;
  tabCache.id = null;
  tabCache.tabKeys = "";
  tabCache.panels.clear();
  tabCache.dirty.clear();
}
// Box Score · Plays · Stats: the new tab's content slides in from its side
// (a tab to the right comes in from the right), fading in as it comes
const TAB_SLIDE = 32, TAB_SLIDE_MS = 280;
function tabSlideDx(from, to) {
  const keys = [...(gvBody()?.querySelectorAll(".gv-tabs [data-tab]") || [])].map((b) => b.dataset.tab);
  const a = keys.indexOf(from), b = keys.indexOf(to);
  return a < 0 || b < 0 || a === b ? 0 : b > a ? TAB_SLIDE : -TAB_SLIDE;
}
function switchTabFast(key) {
  if (tabCache.id !== openId || tabCache.dirty.has(key)) return false;
  const activeEl = tabCache.panels.get(key);
  if (!activeEl || !activeEl.isConnected) return false;
  const prevTab = lastRenderedTab;
  tabPick = key;
  lastRenderedTab = key;
  const tabsEl = gvBody()?.querySelector(".gv-tabs");
  if (tabsEl) {
    tabsEl.querySelectorAll(".gv-tab").forEach((btn) => {
      const isOn = btn.dataset.tab === key;
      btn.classList.toggle("on", isOn);
      btn.setAttribute("aria-selected", String(isOn));
    });
    syncSegBars(true, tabsEl.parentElement || gameView);
  }
  // The underline starts sliding this frame; the panel is swapped the next,
  // so the slide never waits on it (as the segmented picks do)
  const id = openId;
  afterPaint(() => {
    if (openId !== id || lastRenderedTab !== key || !activeEl.isConnected) return; // (picked again, or redrawn, meanwhile)
    const keepPlace = holdScrollHeight(gvBody()); // (a shorter tab: no jump up)
    for (const [k, el] of tabCache.panels) el.hidden = (k !== key);
    const measured = pin.tabs ? scrollToTabs() : false;
    keepPlace();
    updatePins(!measured);
    fadeIn(activeEl, tabSlideDx(prevTab, key), TAB_SLIDE_MS);
    syncStandings();
    fitBoxNames();
    syncSegBars(false, activeEl);
    scrollFadesAll(activeEl.querySelectorAll(".gv-scroll"));
  });
  return true;
}
// The panel: a pinned strip on top (empty at first) and the body under it,
// which scrolls. Scroll down and the full header scrolls up with everything
// else; as it's about to leave, a compact one (logos, score, clock) fades in
// on the strip. Further down, the tabs reach the top and stay there, under it.
const gvBody = () => gameView.querySelector(".gv-body");
let pin = { head: false, tabs: false };
let toTabStart = false; // (after picking a tab while they're pinned: show its start)
const segPos = new Map(); // segkey → { x, w } for animated sliding thumb
let animateSeg = false;
function syncSegBars(animate, root = gameView) {
  const next = new Map();
  const bars = [...root.querySelectorAll(".gv-segbar[data-segkey], .gv-tabs[data-segkey]")].filter((el) => !el.closest("[hidden]"));
  if (!bars.length) return;
  // Pass 1: set full team names on all bars that use responsive labels
  const labelSets = bars.map((bar) => {
    const labels = [...bar.querySelectorAll(".gv-seg-label[data-full]")];
    labels.forEach((el) => { el.textContent = el.dataset.full; });
    return labels;
  });
  // Pass 2: measure overflow and switch to abbreviations where needed
  bars.forEach((bar, bi) => {
    const labels = labelSets[bi];
    if (!labels.length) return;
    const btns = [...bar.querySelectorAll(".gv-seg")];
    if (btns.some((b) => b.scrollWidth > b.clientWidth + 0.5)) {
      labels.forEach((el) => { el.textContent = el.dataset.abbr; });
    }
  });
  // Pass 3: read active geometry across all bars before writing thumb styles
  const items = bars.map((bar) => {
    const on = bar.querySelector(".gv-seg.on, .gv-tab.on"), thumb = bar.querySelector(".gv-seg-thumb, .gv-tab-thumb");
    if (!on || !thumb || !on.offsetWidth) return null;
    return { key: bar.dataset.segkey, thumb, x: on.offsetLeft, w: on.offsetWidth };
  }).filter(Boolean);
  // (a thumb drawn fresh by a redraw slides from where the last one was)
  for (const { key, thumb, x, w } of items) slideThumb(thumb, { x, w }, animate, segPos.get(key));
  for (const { key, x, w } of items) next.set(key, { x, w });
  for (const [k, v] of next) segPos.set(k, v);
}
// The pinned parts shown or hidden to match pin (it may have just been reset
// for a new game after they were drawn)
function syncPins() {
  gameView.classList.toggle("head-pinned", !!pin.head);
  gameView.classList.toggle("tabs-pinned", !!pin.tabs);
  const ph = gameView.querySelector(".gv-pin-head");
  if (ph) ph.hidden = !pin.head;
}
// Cached layout measurements for updatePins(). .gv-tabs itself is natively
// position: sticky inside .gv-body (pinned on the compositor thread with zero
// overshoot/bounce); .gv-tabs-anchor is a zero-height static sentinel right
// above it so tabsAt stays exact even while .gv-tabs is stuck.
let pinM = null;
function measurePins() {
  if (gameView !== mainGameView) return null;
  const b = gvBody();
  if (!b) return (pinM = null);
  const ph = gameView.querySelector(".gv-pin-head");
  const head = b.querySelector(".gv-head-tile");
  const anchor = b.querySelector(".gv-tabs-anchor");
  const tabs = b.querySelector(".gv-tabs");
  const phWas = ph?.hidden;
  if (ph) ph.hidden = false;
  const hHead = ph && getComputedStyle(ph).position !== "absolute" ? ph.offsetHeight : 0;
  const hTabs = tabs ? tabs.offsetHeight : 0;
  const bRectTop = b.getBoundingClientRect().top;
  const topInBody = (el) => el.getBoundingClientRect().top - bRectTop + b.scrollTop;
  const scoreEl = head?.querySelector(".gv-head-score") || head?.querySelector(".gv-start") || head?.querySelector(".gv-unhide");
  // The compact header pins once the score's bottom edge has scrolled under it
  // (desktop: its 54px; phone: the sheet's top row)
  const headAt = (scoreEl ? topInBody(scoreEl) + scoreEl.offsetHeight : (head ? topInBody(head) + head.offsetHeight : Infinity)) - hHead;
  const tabsAt = anchor ? topInBody(anchor) - hHead : Infinity;
  if (ph) ph.hidden = phWas;
  b.style.setProperty("--pin-head-h", `${hHead}px`);
  b.style.setProperty("--pin-h", `${hHead + hTabs}px`);
  const subs = [...b.querySelectorAll(".gv-sticky-sub")].filter((el) => !el.closest("[hidden]"));
  // Measure each sticky subbar's true unscrolled offset once here so 120Hz scroll
  // frames do pure arithmetic (y >= subAt) with ZERO getBoundingClientRect() calls.
  let subEntries = [];
  if (subs.length) {
    const needStatic = b.scrollTop > 0;
    if (needStatic) for (const el of subs) el.style.position = "static";
    subEntries = subs.map((el) => [el, topInBody(el) - hHead - hTabs]);
    if (needStatic) for (const el of subs) el.style.position = "";
  }
  return (pinM = { b, ph, hHead, hTabs, headAt, tabsAt, subs: subEntries });
}
function updatePins(remeasure = false) {
  if (gameView !== mainGameView) return;
  const curBody = gvBody();
  if (!curBody) return;
  const m = remeasure || !pinM || pinM.b !== curBody ? measurePins() : pinM;
  if (!m) return;
  const { b, ph, headAt, tabsAt, subs } = m;
  const y = b.scrollTop;
  const wantTabs = Number.isFinite(tabsAt) && y >= tabsAt - 1;
  const wantHead = y >= headAt || wantTabs; // (the moment the score's bottom edge is gone)
  if (ph && pin.head !== wantHead) {
    ph.hidden = !wantHead;
    if (wantHead) placePoss(); // (it couldn't be measured while hidden)
    pin.head = wantHead;
    gameView.classList.toggle("head-pinned", wantHead);
  }
  if (pin.tabs !== wantTabs) {
    pin.tabs = wantTabs;
    gameView.classList.toggle("tabs-pinned", wantTabs);
  }
  if (subs && subs.length) {
    for (const [el, subAt] of subs) {
      const stuck = wantTabs && y >= subAt - 1;
      if (el.classList.contains("is-stuck") !== stuck) el.classList.toggle("is-stuck", stuck);
    }
  }
}
// Picking a tab while the tabs are pinned: jump to the start of the tab panel
function scrollToTabs() {
  const b = gvBody();
  if (!b || !pin.tabs) return false;
  const m = measurePins();
  if (m && Number.isFinite(m.tabsAt)) b.scrollTop = Math.max(0, m.tabsAt);
  return !!m;
}
let pinRaf = 0;
mainGameView.addEventListener("scroll", (e) => {
  if (!e.target.classList?.contains("gv-body") || pinRaf) return;
  pinRaf = requestAnimationFrame(() => { pinRaf = 0; updatePins(); });
}, { capture: true, passive: true });
let lastRenderedTab = null;
let tabPick = null; // the tab picked for the open game ("stats", "plays", "standings"); resets on new game


// A table wider than its section scrolls sideways: a fade on the right while
// there's more to the right, on the left once scrolled away from the start
// A fade at an edge = more columns out of view that way (sideRoom: cards.js).
// The same rule decides whether a swipe there is the table's or the page's.
function scrollFades(el) {
  const room = sideRoom(el);
  el.classList.toggle("fade-r", room.right > 1);
  el.classList.toggle("fade-l", room.left > 1);
}
function scrollFadesAll(els) {
  const arr = [...els];
  const rooms = arr.map(sideRoom);
  arr.forEach((el, i) => {
    el.classList.toggle("fade-r", rooms[i].right > 1);
    el.classList.toggle("fade-l", rooms[i].left > 1);
  });
}
const pendingFades = new Set();
let fadeRaf = 0;
mainGameView.addEventListener("scroll", (e) => {
  if (!e.target.classList?.contains("gv-scroll")) return;
  pendingFades.add(e.target);
  if (!fadeRaf) fadeRaf = requestAnimationFrame(() => { fadeRaf = 0; pendingFades.forEach(scrollFades); pendingFades.clear(); });
}, { capture: true, passive: true });

// A team name wraps between words only. On a narrow header a long word
// ("Timberwolves") can be wider than its column: shrink that name until it
// fits, and the other team's name to the same size, so the two match.
// Football box score: players' full names when the widest one fits beside
// the stat columns; otherwise every name goes to "J. Smith" together. The
// name column is one width across all of the team's tables, so they line up.
function fitBoxNames() {
  const tables = [...gameView.querySelectorAll(".gv-box-names.gv-box-even")].filter((t) => !t.closest("[hidden]"));
  const spans = tables.flatMap((t) => [...t.querySelectorAll(".gv-pname")]);
  if (!spans.length) return;
  const tile = tables[0].closest(".gv-tile");
  tile.style.removeProperty("--name-w");
  spans.forEach((el) => { el.textContent = el.dataset.full; });
  const room = tables[0].parentElement.clientWidth;
  const em = parseFloat(getComputedStyle(tables[0]).fontSize);
  const statW = Math.max(...[...tile.querySelectorAll(".gv-box-stats")].map((t) => Number(t.style.getPropertyValue("--n")) || 0)) * 4.2 * em;
  const need = Math.max(...spans.map((el) => {
    const small = el.nextElementSibling;
    return el.offsetWidth + (small ? small.offsetWidth + 6 : 0) + 8;
  }));
  if (need <= room - statW) tile.style.setProperty("--name-w", `${Math.max(9.5 * em, Math.ceil(need))}px`);
  else spans.forEach((el) => { el.textContent = el.dataset.short; });
}
function fitNames() {
  fitBoxNames();
  const names = [...gameView.querySelectorAll(".gv-name")];
  names.forEach((n) => {
    n.style.fontSize = "";
    n.style.minHeight = "";
    if (n.dataset.rawHtml) n.innerHTML = n.dataset.rawHtml;
    else n.dataset.rawHtml = n.innerHTML;
  });
  let smallest = Infinity;
  for (const n of names) {
    let size = parseFloat(getComputedStyle(n).fontSize);
    if (n.scrollWidth > n.clientWidth + 0.5 && n.clientWidth > 0) {
      // Jump straight to the proportional estimate in 1 layout instead of 10-15 steps
      size = Math.max(8, Math.floor(size * (n.clientWidth / n.scrollWidth) * 2) / 2);
      n.style.fontSize = `${size}px`;
      while (n.scrollWidth > n.clientWidth + 0.5 && size > 8) n.style.fontSize = `${(size -= 0.5)}px`;
    }
    smallest = Math.min(smallest, size);
  }
  if (names.some((n) => n.style.fontSize)) names.forEach((n) => (n.style.fontSize = `${smallest}px`));
  // Symmetrical lines: if one team wraps to 2+ lines and the other fits on 1,
  // break the 1-line team onto 2 lines too so both sides match.
  if (names.length === 2) {
    const lh = (el) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2;
    const lines = names.map((n) => Math.round(n.getBoundingClientRect().height / lh(n)));
    if (Math.max(...lines) >= 2 && Math.min(...lines) === 1) {
      const single = names[lines.indexOf(1)];
      const txtNode = [...single.childNodes].reverse().find((c) => c.nodeType === 3 && c.textContent.trim().includes(" "));
      if (txtNode) {
        const s = txtNode.textContent;
        const mid = s.length / 2;
        let best = -1;
        for (let i = 0; i < s.length; i++) if (s[i] === " " && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
        if (best > 0) {
          const frag = document.createDocumentFragment();
          frag.append(s.slice(0, best), document.createElement("br"), s.slice(best + 1));
          txtNode.replaceWith(frag);
        }
      }
      const maxH = Math.max(...names.map((n) => n.getBoundingClientRect().height));
      names.forEach((n) => (n.style.minHeight = `${maxH}px`));
    }
  }  placePoss();
}

// Football possession: the triangle sits halfway between the score's digits
// and the clock's text. Their boxes are wider than what they show (fixed
// slots keep the clock centered), so CSS alone can't find the middle: measure
// the text itself and hand the spot to CSS as --poss-x (from the score box's
// left edge, in its own px, so a scaled sheet mid-animation measures right).
// Measured again whenever the score, the clock or the header they're in
// changes size (resizing the window, the side panel opening, the fonts that
// scale with the panel's width): a ResizeObserver runs after layout and
// before paint, so the triangle never shows a frame out of place.
const possRO = typeof ResizeObserver === "function" ? new ResizeObserver((entries) => {
  const roots = new Set(entries.map((e) => e.target.closest(".game-view")).filter(Boolean));
  roots.forEach((r) => placePoss(r, false));
}) : null;
const possWatched = new Set();
function placePoss(root = gameView, watch = true) {
  const textRect = (node) => { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect(); };
  if (watch && possRO) {
    for (const el of possWatched) if (!el.isConnected) { possRO.unobserve(el); possWatched.delete(el); }
    root.querySelectorAll(".gv-num.poss").forEach((el) => {
      for (const t of [el, el.parentElement.querySelector(".gv-clock"), el.closest(".gv-head, .gv-pin-score")]) {
        if (t && !possWatched.has(t)) { possRO.observe(t); possWatched.add(t); }
      }
    });
  }
  root.querySelectorAll(".gv-num.poss").forEach((el) => {
    const clock = el.parentElement.querySelector(".gv-clock");
    const box = el.getBoundingClientRect();
    if (!clock || !box.width || !el.offsetWidth) return; // (hidden: placed when it shows)
    // mid-roll the score holds old and new digits: measure only the new ones
    const digits = el.classList.contains("rolling") ? [...el.querySelectorAll(".digit > span:first-child")].map((d) => d.getBoundingClientRect()) : [textRect(el)];
    const left = Math.min(...digits.map((r) => r.left)), right = Math.max(...digits.map((r) => r.right));
    const c = textRect(clock);
    const mid = el.dataset.side === "away" ? (right + c.left) / 2 : (left + c.right) / 2;
    el.style.setProperty("--poss-x", `${((mid - box.left) * el.offsetWidth) / box.width}px`);
  });
}

// Masonry: as many columns as fit (275px+ each), each section going under the
// shortest column so far, in order of importance, so a tall section never
// leaves a hole beside it. Where each one went is kept while the same
// sections stay in the same columns, so a live refresh doesn't shuffle them.
const PACK_MIN = 275, PACK_GAP = 28;
const packMemo = new Map(); // band → { key, where }
const packCount = () => { const b = gvBody() || gameView; return Math.max(1, Math.floor((b.clientWidth - padX(b) + PACK_GAP) / (PACK_MIN + PACK_GAP))); };
const padX = (el) => { const cs = getComputedStyle(el); return parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight); };
function packTiles(box, html) {
  const n = packCount();
  box.dataset.maxCols = String(n);
  if (!html.length) { box.style.setProperty("--cols", n); return; }
  const tmp = document.createElement("div");
  tmp.innerHTML = html.join("");
  const tiles = [...tmp.children];
  const used = Math.min(n, tiles.length);
  box.style.setProperty("--cols", used);
  const cols = Array.from({ length: used }, () => box.appendChild(Object.assign(document.createElement("div"), { className: "gv-col" })));
  const zoneKey = `${openId}|${box.dataset.zone}`;
  const key = `${used}|${tiles.map((t) => t.querySelector("h3")?.textContent || t.className).join("|")}`;
  const memo = packMemo.get(zoneKey);
  if (key === memo?.key) return tiles.forEach((t, i) => cols[memo.where[i]].append(t));
  // Every column is the same width, so each tile's height is measured in the
  // first one, all in one layout (reading each after placing the last cost a
  // full layout per tile), then the tiles are dealt out
  cols[0].append(...tiles);
  const heights = tiles.map((t) => t.offsetHeight);
  const h = cols.map(() => 0), where = [];
  tiles.forEach((t, k) => {
    const i = h.indexOf(Math.min(...h)); // (a tie: the leftmost)
    if (i) cols[i].append(t);
    h[i] += heights[k];
    where.push(i);
  });
  if (!renderingPeek) packMemo.set(zoneKey, { key, where });
}
// A different number of columns fits (the window or side panel resized): redraw.
// Otherwise re-fit. Both in the observer itself (after layout, before paint),
// so the columns, names, switch thumbs and pinned headers never trail the new
// width by a frame.
let lastGvW = 0;
new ResizeObserver(() => {
  if (!openId) return;
  const w = mainGameView.clientWidth;
  if (!w || w === lastGvW) return;
  lastGvW = w;
  const box = mainGameView.querySelector(".gv-pack");
  // (mid-slide of the side panel: the columns are dealt again once, when it's
  // over, not each time the width passes a column's edge on the way)
  if (box && String(packCount()) !== box.dataset.maxCols && !sideAnimTimer) {
    for (const k of tabCache.panels.keys()) tabCache.dirty.add(k);
    renderGame();
    return;
  }
  syncStandings();
  fitNames();
  syncSegBars(false);
  updatePins(true);
  scrollFadesAll(mainGameView.querySelectorAll(".gv-scroll"));
}).observe(mainGameView);

// While the game's details load: gray placeholder sections
function skeletonTiles() {
  const bars = (n) => Array.from({ length: n }, (_, i) => `<i style="width:${[92, 70, 84, 60, 78][i % 5]}%"></i>`).join("");
  return [3, 4, 5].map((n) => `<section class="gv-tile gv-skel" aria-hidden="true"><h3><i></i></h3>${bars(n)}</section>`);
}

// A score that changed since it was last drawn rolls to the new number, like
// the cards' (app.js roll()). Remembered per game, as values (not read back
// from the page, which mid-roll holds both the old and new digits).
let lastScores = { id: null };
function rollChanged(hidden) {
  const now = { id: openId };
  gameView.querySelectorAll(".gv-num[data-side]").forEach((el) => {
    const side = el.dataset.side, score = el.dataset.v ?? el.textContent; // (mid-roll: the score it's rolling to, not its mixed digits)
    now[side] = score;
    const before = lastScores.id === openId ? lastScores[side] : undefined;
    if (!hidden && before !== undefined && before !== score && score && !reducedMotion()) roll(el, before, score);
  });
  lastScores = now;
}

const tile = (title, body, cls = "") => `
  <section class="gv-tile${cls ? " " + cls : ""}">
    ${title ? `<h3>${title}</h3>` : ""}
    ${body}
  </section>`;
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const shortDate = (d) => d?.toLocaleDateString(undefined, { month: "short", day: "numeric" }) || "";

// Score by period: Team | 1 2 3 4 (OT…) | T
// (Totals from the scoreboard's game g when there is one, like the header:
// ESPN's per-game data can trail its scoreboard by a few seconds.)
// (in the header, centered under the score: it's the score, period by period)
function linesTable(s, league, g) {
  // Every regular period gets a column from the start (a "-" until it's
  // played), plus any overtime / extra innings
  const played = Math.max(s.away.lines.length, s.home.lines.length);
  const n = Math.max(played, league.innings ? 9 : league.periods || 4);
  const regular = league.innings ? Infinity : league.periods || n;
  const label = (i) => (i < regular ? String(i + 1) : i === regular ? "OT" : `${i - regular + 1}OT`);
  const row = (t) => `
    <tr${t.winner && s.phase === "post" ? ' class="won"' : ""}>
      <th scope="row">${t.logo ? `<img class="gv-mini" src="${smallLogo(t.logo)}" alt="" width="20" height="20" decoding="async" onerror="logoFailed(this,'remove')">` : ""}${esc(t.abbr)}</th>
      ${Array.from({ length: n }, (_, i) => `<td${t.lines[i] == null ? ' class="gv-tbd"' : ""}>${t.lines[i] ?? "-"}</td>`).join("")}
      <td class="gv-total">${g?.[t === s.away ? "away" : "home"]?.score ?? t.score}</td>
      ${league.innings ? `<td>${esc(t.hits)}</td><td>${esc(t.errors)}</td>` : ""}
    </tr>`;
  const decided = s.phase === "post" && (s.away.winner || s.home.winner);
  return `
    <div class="gv-scroll">
      <table class="gv-table gv-lines${decided ? " gv-lines-decided" : ""}" style="--cols:${n + (league.innings ? 3 : 1)}">
        <thead><tr><th></th>${Array.from({ length: n }, (_, i) => `<th>${label(i)}</th>`).join("")}<th class="gv-total">${league.innings ? "R" : "T"}</th>${league.innings ? "<th>H</th><th>E</th>" : ""}</tr></thead>
        <tbody>${row(s.away)}${row(s.home)}</tbody>
      </table>
    </div>`;
}

// Odds: spread, moneyline, total for each team; the opening line under it.
// With the score hidden during or after the game, only the opening line (the
// current one moves with the score).
function oddsTile(s, resultHidden) {
  const o = s.odds;
  if (!o) return "";
  const pick = resultHidden ? o.open : o.now;
  const has = (x) => x !== "" && x != null;
  if (![pick.away.spread.line, pick.away.ml, pick.over.line].some(has)) return "";
  const cell = (main, sub) => `<td>${esc(main)}${has(sub) ? `<small>${esc(sub)}</small>` : ""}</td>`;
  const row = (t, side, tot) => `
    <tr>
      <th scope="row">${teamLabel(t)}</th>
      ${cell(pick[side].spread.line, pick[side].spread.odds)}
      ${cell(tot.line, tot.odds)}
      ${cell(pick[side].ml, "")}
    </tr>`;
  const openNote = !resultHidden && has(o.open.home.spread.line)
    ? `<p class="gv-note">Opened: ${esc(s.home.abbr)} ${esc(o.open.home.spread.line)} · ML ${esc(o.open.away.ml)} / ${esc(o.open.home.ml)} · ${esc(o.open.over.line.replace(/^o/, "O/U "))}</p>`
    : "";
  return tile(resultHidden ? "Betting Odds · Opening Line" : "Betting Odds", `
    <table class="gv-table gv-odds">
      <thead><tr><th>Team</th><th>Spread</th><th>Total</th><th>Moneyline</th></tr></thead>
      <tbody>${row(s.away, "away", pick.over)}${row(s.home, "home", pick.under)}</tbody>
    </table>
    ${openNote}`, openNote ? "" : "gv-tile-table");
}


// ESPN's weather (a forecast, before outdoor games): the temperature, the sky in
// words (its condition code is AccuWeather's icon number, e.g. 36), and the
// chance of rain or snow when it's 30%+: "66° · Intermittent clouds · 47% chance of rain"
const SKY = {
  1: "Sunny", 2: "Mostly sunny", 3: "Partly sunny", 4: "Intermittent clouds", 5: "Hazy sunshine", 6: "Mostly cloudy",
  7: "Cloudy", 8: "Overcast", 11: "Fog", 12: "Showers", 13: "Mostly cloudy with showers", 14: "Partly sunny with showers",
  15: "Thunderstorms", 16: "Mostly cloudy with thunderstorms", 17: "Partly sunny with thunderstorms", 18: "Rain",
  19: "Flurries", 20: "Mostly cloudy with flurries", 21: "Partly sunny with flurries", 22: "Snow", 23: "Mostly cloudy with snow",
  24: "Ice", 25: "Sleet", 26: "Freezing rain", 29: "Rain and snow", 30: "Hot", 31: "Cold", 32: "Windy",
  33: "Clear", 34: "Mostly clear", 35: "Partly cloudy", 36: "Intermittent clouds", 37: "Hazy", 38: "Mostly cloudy",
  39: "Partly cloudy with showers", 40: "Mostly cloudy with showers", 41: "Partly cloudy with thunderstorms",
  42: "Mostly cloudy with thunderstorms", 43: "Mostly cloudy with flurries", 44: "Mostly cloudy with snow",
};
function weatherText(w) {
  if (!w) return "";
  const t = w.temperature;
  const sky = w.displayValue || SKY[Number(w.conditionId)] || "";
  const wet = Number(w.precipitation) >= 30 ? `${w.precipitation}% chance of ${t != null && t <= 32 ? "snow" : "rain"}` : "";
  return [t != null ? `${t}°` : "", sky, wet].filter(Boolean).join(" · ");
}

// Game info: where, when, who's officiating (and the crowd / weather once known)
// "Tuesday, Dec 1 at 8:00 PM"; another year: "December 1, 2025 at 8:00 PM"
function startText(d) {
  if (!d) return "";
  const date = d.getFullYear() === new Date().getFullYear()
    ? d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })
    : d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
  return `${date} at ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
// "Portland, OR" → "Portland, Oregon" (US states and Canadian provinces)
const REGIONS = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico",
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador",
  NS: "Nova Scotia", ON: "Ontario", PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan",
};
const placeName = (p) => (p || "").replace(/, ([A-Z]{2})$/, (m, st) => (st === "DC" ? ", D.C." : `, ${REGIONS[st] || st}`));
// "Moda Center · Portland, Oregon"
const venueAndPlace = (venue, place) => [venue, placeName(place)].filter(Boolean).join(" · ");

function infoTile(s, start, coverage = []) {
  const i = s.info;
  const rows = [
    ["Location", venueAndPlace(i.venue, i.place)],
    ["Start", startText(start)],
    ["Coverage", coverage.join(", ")], // (a finished game: where it was on. Before and during, the header's "Watch on")
    ["Officials", i.officials.join(", ")],
    ["Attendance", i.attendance ? i.attendance.toLocaleString() : ""],
    ["Weather", i.weather],
  ].filter(([, v]) => v);
  if (!rows.length) return "";
  // (across the bottom of the page: one item per row, label then value)
  return tile("Game Information", `<dl class="gv-info">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`, "gv-tile-info");
}

// Injuries: each team's list (player, status, what)
function injuriesTile(s) {
  if (!s.injuries.length) return "";
  const any = s.injuries.some((t) => t.list.length);
  // Each team with its logo, away first (left, like the header)
  const teamOf = (t) => [s.away, s.home].find((x) => x.abbr === t.abbr) || t;
  const rank = (t) => (t.abbr === s.away.abbr ? 0 : 1);
  return tile("Injuries", any ? `
    <div class="gv-cols">
      ${[...s.injuries].sort((x, y) => rank(x) - rank(y)).map((t) => `
        <div>
          <h4>${teamLabel(teamOf(t))}</h4>
          ${t.list.length ? `<ul class="gv-inj">${t.list.map((p) => `<li><span>${esc(p.name)}</span><small>${esc(p.status)}${p.what ? ` · ${esc(p.what)}` : ""}</small></li>`).join("")}</ul>` : `<p class="gv-empty">None reported</p>`}
        </div>`).join("")}
    </div>` : `<p class="gv-empty">None reported</p>`, any ? "gv-span gv-tile-inj" : "gv-span");
}

// Standings: each team's division / conference, both teams highlighted
// A team's logo for our dark background: ESPN's dark version when it has one
const darkLogo = (logos) => {
  const l = (logos || []).find((x) => x.rel?.includes("dark")) || (logos || [])[0];
  return l?.href ? smallLogo(l.href) : "";
};

// Pro leagues: every team, from ESPN's standings feed, both ways: by division
// and by conference (NBA East / West, NFL AFC / NFC, MLB AL / NL). Loaded in
// the background as soon as the scoreboard is (prefetchWatch), kept 10 minutes.
// Other leagues (college): the game's own standings, already by conference.
const CONF_STANDINGS = { nba: "basketball/nba", nfl: "football/nfl", mlb: "baseball/mlb" };
// Which view a game opens on, and the switcher's two choices (the default
// first): Playoffs (the conference by seed, with the cutoff lines: who's in,
// who's chasing) in every league, then Division. The pick holds for the
// league until reload.
const STANDINGS_VIEWS = {
  nba: [["conf", "Playoffs"], ["div", "Division"]],
  nfl: [["conf", "Playoffs"], ["div", "Division"]],
  mlb: [["conf", "Playoffs"], ["div", "Division"]],
};
const standingsView = {}; // league → "div" | "conf", once picked
// The columns after the basic ones (they scroll sideways beside the team
// names, like the box score; not in the phone scoreboard's standings, which
// fit the screen: .st-more in style.css): [label, row key]
const STANDINGS_MORE = {
  nba: [["HOME", "home"], ["AWAY", "road"], ["L10", "l10"], ["STRK", "strk"], ["DIV", "vsdiv"], ["CONF", "vsconf"], ["PPG", "ppg"], ["OPP PPG", "oppg"], ["DIFF", "adiff"]],
  nfl: [["HOME", "home"], ["AWAY", "road"], ["STRK", "strk"], ["DIV", "vsdiv"], ["CONF", "vsconf"], ["PF", "pf"], ["PA", "pa"], ["DIFF", "diff"]],
  mlb: [["HOME", "home"], ["AWAY", "road"], ["L10", "l10"], ["STRK", "strk"], ["RS", "pf"], ["RA", "pa"], ["DIFF", "diff"]],
};
// The Playoffs view: each conference by seed, with a brighter line under the
// last seed of each group (NFL / MLB: division leaders, then wild cards; NBA:
// playoffs, then play-in), like Apple Sports' wild card view
const PLAYOFF_CUTS = { nba: [6, 10], nfl: [4, 7], mlb: [3, 6] };
// ESPN's clinch codes (once the season gets there): x a playoff spot, y the
// division, z / * a bye or the best record, w a wild card; e eliminated
const CLINCHED = new Set(["x", "y", "z", "w", "*"]);
const confStandings = new Map(); // league → { at, groups (divisions), confs, loading }
// The last standings seen are kept on this device, so a league's page shows
// them at once (even on a fresh visit), refreshed behind the scenes when stale
const STANDINGS_SAVE = "standings:";
for (const league of Object.keys(CONF_STANDINGS)) {
  try {
    const s = JSON.parse(localStorage.getItem(STANDINGS_SAVE + league) || "null");
    if (s?.confs?.length && Date.now() - s.at < 3 * 864e5) confStandings.set(league, { at: s.at, groups: s.groups, confs: s.confs, loading: false });
  } catch {}
}
function loadConfStandings(league) {
  const path = CONF_STANDINGS[league];
  if (!path) return;
  const c = confStandings.get(league);
  if (c && (c.loading || Date.now() - c.at < 10 * 60e3)) return;
  const entry = { at: Date.now(), groups: c?.groups || null, confs: c?.confs || null, loading: true };
  confStandings.set(league, entry);
  // (level=3 splits each conference / league into its divisions; GB is then
  // games behind the division leader, so the conference's is worked out here)
  fetch(`https://site.api.espn.com/apis/v2/sports/${path}/standings?level=3`, { signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS), priority: "low" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d) return;
      const num = (v) => (v === "" || v == null ? NaN : Number(v));
      // Best first: by seed where every team has one, else by win %
      const best = (rows) => {
        const seeded = rows.every((r) => r.seed > 0);
        return rows.sort((x, y) => (seeded ? x.seed - y.seed : 0) || num(y.pct) - num(x.pct) || num(y.w) - num(x.w));
      };
      const rowsOf = (ch) => (ch.standings?.entries || []).map((e) => {
        const st = (k) => e.stats?.find((x) => x.abbreviation === k)?.displayValue ?? "";
        const by = (n) => e.stats?.find((x) => x.type === n)?.displayValue ?? ""; // (by ESPN's stat type)
        return {
          id: String(e.team?.id || ""), place: e.team?.location || "", name: e.team?.name || "",
          full: e.team?.displayName || "",
          // (the columns a wide table adds: see STANDINGS_MORE)
          home: by("home"), road: by("road"), l10: by("lasttengames"), vsdiv: by("vsdiv"), vsconf: by("vsconf"),
          pf: by("pointsfor"), pa: by("pointsagainst"), diff: by("pointdifferential"),
          ppg: by("avgpointsfor"), oppg: by("avgpointsagainst"), adiff: by("differential"),
          logo: darkLogo(e.team?.logos),
          w: st("W"), l: st("L"), t: st("T"), pct: st("PCT"), gb: st("GB"), strk: st("STRK"), seed: num(st("SEED")),
          clinch: String(st("CLINCH")).trim().toLowerCase(),
        };
      });
      const divs = [], confs = [];
      for (const ch of d.children || []) {
        const parts = ch.children?.length ? ch.children : [ch];
        const mine = parts.map((dv) => ({
          // ("Atlantic" → "Atlantic Division"; the NFL's "AFC West" and MLB's
          // "American League East" already say what they are)
          title: league === "nba" && dv.name && !/division/i.test(dv.name) ? `${dv.name} Division` : dv.name || "",
          conf: ch.name || "", // (its conference / league, for the league list's one card per conference)
          rows: best(rowsOf(dv)),
        })).filter((g) => g.rows.length);
        divs.push(...mine);
        const rows = best(mine.flatMap((g) => g.rows));
        // Games behind the conference's best record ("-" for the leader)
        const lead = rows.reduce((a, r) => (a && num(a.w) - num(a.l) >= num(r.w) - num(r.l) ? a : r), null);
        rows.forEach((r) => {
          const g = lead ? (num(lead.w) - num(r.w) + num(r.l) - num(lead.l)) / 2 : NaN;
          r.cgb = !Number.isFinite(g) ? "" : g <= 0 ? "-" : String(g);
        });
        if (rows.length) confs.push({ title: ch.name || "", rows });
      }
      entry.groups = divs;
      entry.confs = confs;
      // A city with two teams anywhere in the league (New York, Los Angeles,
      // Chicago…; "LA" counts as Los Angeles): those two with their names,
      // "New York Jets", "LA Clippers"; everyone else by city
      const city = (r) => (r.place === "LA" ? "Los Angeles" : r.place);
      const count = {};
      divs.forEach((g) => g.rows.forEach((r) => (count[city(r)] = (count[city(r)] || 0) + 1)));
      divs.forEach((g) => g.rows.forEach((r) => (r.team = count[city(r)] > 1 ? `${r.place} ${r.name}` : r.place || r.name)));
      try { localStorage.setItem(STANDINGS_SAVE + league, JSON.stringify({ at: Date.now(), groups: divs, confs })); } catch {}
      if (openLeague === league) renderGameSoon();
      window.onTeamStandingsLoaded?.(league);
      window.onLeagueStandingsLoaded?.(league);
    })
    .catch(() => {})
    .finally(() => {
      entry.loading = false;
      entry.at = Date.now();
    });
}
// Both tables side by side whenever both fit without scrolling; otherwise
// stacked one above the other. Checked synchronously on render and every resize
// frame so resizing down never fades/scrolls first and resizing up snaps back.
function standingsOverflow() {
  const grid = gameView.querySelector(".gv-standings-grid");
  if (!grid || grid.classList.contains("one")) return false;
  return [...grid.querySelectorAll(":scope > .gv-tile")].some((t) => {
    const scroll = t.querySelector(".gv-scroll"), table = scroll?.querySelector("table");
    return scroll && table && table.getBoundingClientRect().width > scroll.clientWidth + 0.5;
  });
}
// Every name column in a set of standings (a game's, or a league's list) as
// wide as the widest, so the numbers line up from card to card
// (again whenever a set changes size: names turn full or short with the
// table's width, e.g. while the game panel opens)
function alignNamesIn(set) {
  const tables = [...set.querySelectorAll(".gv-st-names")];
  if (tables.length < 2) return;
  tables.forEach((t) => (t.style.width = ""));
  const w = Math.max(...tables.map((t) => t.getBoundingClientRect().width));
  tables.forEach((t) => (t.style.width = `${Math.ceil(w)}px`));
}
const standingsRO = typeof ResizeObserver === "function" ? new ResizeObserver((es) => es.forEach((e) => alignNamesIn(e.target))) : null;
const watchedSets = new Set();
function alignStandingsNames(root) {
  // (stop watching sets a redraw replaced, so they can be freed)
  for (const set of watchedSets) if (!set.isConnected) { standingsRO?.unobserve(set); watchedSets.delete(set); }
  root.querySelectorAll(".lg-standings, .gv-standings-grid").forEach((set) => {
    alignNamesIn(set);
    if (standingsRO && !watchedSets.has(set)) { standingsRO.observe(set); watchedSets.add(set); }
  });
}
function syncStandings() {
  const grid = gameView.querySelector(".gv-standings-grid");
  if (!grid || grid.closest("[hidden]")) return;
  alignStandingsNames(gameView);
  const panelW = gvBody()?.clientWidth || gameView.clientWidth || 0;
  if (panelW < 620 || grid.querySelectorAll(":scope > .gv-tile").length < 2) return grid.classList.add("one");
  grid.classList.remove("one");
  if (standingsOverflow()) grid.classList.add("one");
}
// One standings table (a division, a conference or a college conference):
// `ours` lights up those teams (a game's two). Teams you follow get a star
// after the name, everywhere.
function standingsTable(league, grp, view, ours) {
  // College: conference record, then overall ("1-0", "10-0"), like ESPN and
  // Apple Sports, in ESPN's order (conference record first, then overall).
  // Two record columns instead of W, L, PCT leave room for most full school
  // names at 350px; the few longer ones ("Southeast Missouri State") wrap to a
  // second line beside their logo instead of being cut off.
  // NBA: by team name ("Thunder": what fans say, unique in the league, short
  // enough beside the numbers on a phone), no streak
  // NFL: by team name too, with ties (a tie is half a win, so 9-3 and 9-3-1
  // differ) and no games back or streak (neither means much over 17 games)
  // MLB: by team name, and games back (baseball's most-watched number) but no
  // streak: the same columns as the NBA
  // Playoffs view (every pro league): the conference by seed with brighter
  // lines at the cutoffs (PLAYOFF_CUTS), and games back from the conference's
  // best record. Clinch marks (when ESPN has them) in both views.
  const nba = league === "nba", nfl = league === "nfl", mlb = league === "mlb";
  const gb = nba || mlb; // (W L PCT GB, no streak)
  const college = grp.rows.some((r) => r.conf) && !grp.rows.some((r) => r.strk);
  const rows = grp.rows;
  // (Playoffs view: the rank of the last team above each line; only when
  // every team has a seed, so the lines mean something)
  const cuts = new Set(view === "conf" && rows.every((r) => r.seed > 0) ? (PLAYOFF_CUTS[league] || []).filter((n) => n < rows.length) : []);
  const cls = (r, n) => [ours.has(r.id) && "ours", cuts.has(n) && "cut", r.clinch === "e" && "out"].filter(Boolean).join(" ");
  // (clinched: a check after the name; eliminated: faded row + subtle × indicator)
  const mark = (r) => (CLINCHED.has(r.clinch)
    ? `<span class="gv-clinch" role="img" aria-label="${r.clinch === "y" ? "Won the division" : "Clinched a playoff spot"}" title="${r.clinch === "y" ? "Won the division" : "Clinched a playoff spot"}">✓</span>`
    : r.clinch === "e" ? `<span class="gv-elim" role="img" aria-label="Eliminated from playoffs" title="Eliminated from playoffs">✕</span>` : "");
  const extra = gb ? "<th>GB</th>" : nfl ? "" : "<th>GB</th><th>STRK</th>";
  const gbOf = (r) => (view === "conf" ? r.cgb : r.gb);
  const extraRow = (r) => (gb ? `<td>${gbOf(r)}</td>` : nfl ? "" : `<td>${r.gb}</td><td>${r.strk}</td>`);
  const more = college ? [] : STANDINGS_MORE[league] || [];
  const head = college ? "<th>CONF</th><th>OVR</th>" : `<th>W</th><th>L</th>${nfl ? "<th>T</th>" : ""}<th>PCT</th>${extra}${more.map(([label]) => `<th class="st-more">${label}</th>`).join("")}`;
  const cells = (r) => (college
    ? `<td>${esc(r.conf)}</td><td>${r.w !== "" && r.l !== "" ? `${r.w}-${r.l}` : ""}</td>`
    : `<td>${r.w}</td><td>${r.l}</td>${nfl ? `<td>${r.t || "0"}</td>` : ""}<td>${r.pct}</td>${extraRow(r)}${more.map(([, k]) => `<td class="st-more">${esc(r[k] ?? "")}</td>`).join("")}`);
  // (pro teams: the short name, and the full one for a wide table)
  const nameOf = (r) => ((nba || nfl || mlb) && r.name
    ? `<span class="st-short">${esc(r.name)}</span>${r.full ? `<span class="st-full">${esc(r.full)}</span>` : ""}`
    : esc(r.team));
  const trOpen = (r, i) => `<tr${cls(r, i + 1) ? ` class="${cls(r, i + 1)}"` : ""}>`;
  const nameCell = (r, i) => `<th scope="row"><span class="gv-st-cell"><span class="gv-rank-n">${i + 1}</span>${r.logo ? `<img class="gv-mini" src="${r.logo}" alt="" width="20" height="20" decoding="async" loading="lazy" onerror="logoFailed(this,'remove')">` : ""}<span class="gv-st-team">${nameOf(r)}</span>${mark(r)}${isFavorite(league, r.id) ? STAR.replace('class="fav-star"', 'class="gv-st-star"') : ""}</span></th>`;
  // College (two short columns): one table
  if (college) return `
    <div class="gv-scroll"><table class="gv-table gv-standings college">
      <thead><tr><th></th>${head}</tr></thead>
      <tbody>${rows.map((r, i) => `${trOpen(r, i)}${nameCell(r, i)}${cells(r)}</tr>`).join("")}</tbody>
    </table></div>`;
  // Pro: the names stay put and the numbers scroll sideways, like the box
  // score: two tables side by side, every row the same height in both.
  // `grp.secs` (a league's Division view): one table per conference, each
  // division under its own label, ranks counting from 1 in each.
  const parts = grp.secs || [{ title: "", rows }];
  const cols = (head.match(/<th/g) || []).length;
  return `
    <div class="gv-st-split">
      <table class="gv-table gv-standings gv-st-names">
        <thead><tr><th>&nbsp;</th></tr></thead>
        <tbody>${parts.map((pt) => `${pt.title ? `<tr class="gv-st-sec"><th scope="rowgroup"><span>${esc(pt.title)}</span>&nbsp;</th></tr>` : ""}${pt.rows.map((r, i) => `${trOpen(r, i)}${nameCell(r, i)}</tr>`).join("")}`).join("")}</tbody>
      </table>
      <div class="gv-scroll gv-st-scroll"><table class="gv-table gv-standings gv-st-stats">
        <thead><tr>${head}</tr></thead>
        <tbody>${parts.map((pt) => `${pt.title ? `<tr class="gv-st-sec"><td colspan="${cols}">&nbsp;</td></tr>` : ""}${pt.rows.map((r, i) => `${trOpen(r, i)}${cells(r)}</tr>`).join("")}`).join("")}</tbody>
      </table></div>
    </div>`;
}
// The Division / Playoffs switcher (`segkey`: its own sliding thumb)
const standingsBar = (league, view, segkey) => `<div class="gv-subbar gv-span"><div class="gv-segbar gv-segbar-fill" data-segkey="${segkey}"><i class="gv-seg-thumb" aria-hidden="true"></i>${STANDINGS_VIEWS[league].map(([k, label]) => `<button class="gv-seg${k === view ? " on" : ""}" data-standings="${k}">${label}</button>`).join("")}</div></div>`;
function standingsTiles(s) {
  const ours = new Set([s.away.id, s.home.id]);
  const views = STANDINGS_VIEWS[openLeague];
  const view = views ? standingsView[openLeague] || views[0][0] : null;
  const st = views ? confStandings.get(openLeague) : null;
  let groups = views ? (view === "conf" ? st?.confs : st?.groups) || [] : s.standings;
  // Just the two teams' divisions / conferences (one, if they share it), away first
  if (views) {
    const of = (id) => groups.find((g) => g.rows.some((r) => r.id === String(id)));
    groups = [...new Set([of(s.away.id), of(s.home.id)].filter(Boolean))];
  }
  if (!groups.length) return [];
  // (the switcher across the top, then the tables: side by side when both fit)
  const bar = views ? standingsBar(openLeague, view, "standings") : "";
  const inner = groups.map((grp) => tile(esc(grp.title), standingsTable(openLeague, grp, view, ours), "gv-tile-table gv-tile-standings")).join("");
  return [`<section class="gv-tile gv-span gv-standings-grid${groups.length < 2 ? " one" : ""}">${bar}${inner}</section>`];
}
// A pro league's page (app.js): the whole league's standings under its games,
// with the same switcher (and the same pick) as a game's. Your teams get a star.
function leagueStandingsGroups(league) {
  const views = STANDINGS_VIEWS[league];
  if (!views) return { views: null, view: null, groups: [] };
  loadConfStandings(league); // (no-op while fresh)
  const st = confStandings.get(league);
  const view = standingsView[league] || views[0][0];
  const groups = view === "conf" ? st?.confs || []
    : (st?.confs || []).map((c) => {
      const secs = (st.groups || []).filter((d) => d.conf === c.title);
      return { title: c.title, rows: secs.flatMap((d) => d.rows), secs };
    }).filter((g) => g.rows.length);
  return { views, view, groups };
}
function leagueStandingsGridHtml(league) {
  const { view, groups } = leagueStandingsGroups(league);
  if (!groups.length) return "";
  const ours = new Set();
  return groups.map((grp) => tile(esc(grp.title), standingsTable(league, grp, view, ours))).join("");
}
function leagueStandingsHtml(league) {
  const { view, groups } = leagueStandingsGroups(league);
  if (!groups.length) return "";
  return `
    <section class="lg-standings" data-league="${league}">
      <h2 class="lg-standings-title">Standings</h2>
      ${standingsBar(league, view, "lg-standings")}
      <div class="lg-standings-grid">${leagueStandingsGridHtml(league)}</div>
    </section>`;
}


// Team stats side by side (baseball: batting, then pitching, the first 10
// of each). Better value in primary text, worse in secondary, ties both primary.
const LOWER_BETTER = /^(?:(?:total |team )?turnovers|fumbles(?: lost)?|interceptions thrown|(?:personal |technical |flagrant )?fouls|penalt(?:y|ies).*|pim|sacks(?:-yards)?(?: lost| allowed)|errors|giveaways|era|whip|earned runs|runs allowed|walks allowed)$/i;
function statTuple(raw, label) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const pct = s.match(/·\s*(-?\d+(?:\.\d+)?)%/);
  if (pct) {
    const made = s.match(/^(-?\d+(?:\.\d+)?)/);
    return [Number(pct[1]), made ? Number(made[1]) : 0];
  }
  const clock = s.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (clock) return [Number(clock[1]) * 60 + Number(clock[2]), 0];
  const pair = s.match(/^(-?\d+(?:\.\d+)?)\s*[-/]\s*(-?\d+(?:\.\d+)?)$/);
  if (pair) {
    const a = Number(pair[1]), b = Number(pair[2]);
    return /eff|conv/i.test(label) ? [b > 0 ? a / b : 0, a] : [a, b];
  }
  const num = s.replace(/,/g, "").match(/^-?\d+(?:\.\d+)?/);
  return num ? [Number(num[0]), 0] : null;
}
function teamStatsTile(s) {
  const A = s.teamStats.away || [], H = s.teamStats.home || [];
  if (!A.some((grp) => grp.rows.length)) return "";
  const cmp = (a, h, label) => {
    const ta = statTuple(a, label), th = statTuple(h, label);
    if (!ta || !th) return 0;
    const d = ta[0] !== th[0] ? ta[0] - th[0] : ta[1] - th[1];
    if (!d) return 0;
    return LOWER_BETTER.test(label) ? -d : d; // >0: away better, <0: home better
  };
  const fmtVal = (v) => {
    const m = String(v).match(/^(\d+-\d+)\s*·\s*(\d+(?:\.\d+)?%)$/);
    return m ? `${esc(m[1])}<span class="gv-stat-pct"><span class="gv-stat-dot"> · </span>${esc(m[2])}</span>` : esc(v);
  };
  const body = A.map((grp, gi) => {
    const pairs = compactStats(grp.rows, H[gi]?.rows || []);
    const rows = grp.title ? pairs.slice(0, 10) : pairs;
    return `${grp.title ? `<tr class="gv-sub"><th colspan="3">${esc(grp.title)}</th></tr>` : ""}${rows.map((x) => {
      const c = cmp(x.a, x.h, x.label);
      return `<tr><td${c < 0 ? ' class="lose"' : ""}>${fmtVal(x.a)}</td><th scope="row">${esc(x.label)}</th><td${c > 0 ? ' class="lose"' : ""}>${fmtVal(x.h)}</td></tr>`;
    }).join("")}`;
  }).join("");
  return tile("Team Stats", `
    <table class="gv-table gv-teamstats">
      <thead><tr><th>${teamLabel(s.away)}</th><th></th><th>${teamLabel(s.home)}</th></tr></thead>
      <tbody>${body}</tbody>
    </table>`, "gv-span gv-tile-table gv-tile-stats");
}

// Fewer, shorter rows: "26-61 · 43%" on one row (made-attempted, then its
// percentage), duplicates (Turnovers / Team / Total Turnovers) once, and the
// rarely-not-zero rows (technicals, flagrants) only when one isn't zero
const STAT_SKIP = /^(Team Turnovers|Total Technical Fouls|Percent Led|Points Conceded Off Turnovers)$/i;
const STAT_IF_ANY = /Technical|Flagrant|Ejections/i;
const STAT_LABELS = { "Total Turnovers": "Turnovers" };
function compactStats(A, H) {
  const hasTotalTO = A.some((x) => /^Total Turnovers$/i.test(x.label));
  const out = [];
  A.forEach((x, i) => {
    const h = H[i]?.value ?? "";
    if (STAT_SKIP.test(x.label) || (hasTotalTO && /^Turnovers$/i.test(x.label))) return;
    if (STAT_IF_ANY.test(x.label) && !Number(x.value) && !Number(h)) return;
    const prev = out[out.length - 1];
    if (/%$/.test(x.label) && prev && /^\d+-\d+$/.test(prev.a)) { // (the made-attempted row before it)
      prev.a += ` · ${x.value}%`; prev.h += ` · ${h}%`;
      return;
    }
    out.push({ label: STAT_LABELS[x.label] || x.label, a: x.value, h });
  });
  return out;
}

// Win probability: the home team's chance, play by play. Above the middle
// line: home ahead; below: away. The latest number on the right.
function winProbTile(s) {
  const w = s.winProb;
  if (w.length < 2) return "";
  const n = w.length - 1;
  // (above the middle: the away team ahead; below: home, like every other
  // section's away-on-top, home-on-the-bottom order. v = home's chance.)
  const pts = w.map((v, i) => `${((i / n) * 100).toFixed(2)},${(v * 100).toFixed(2)}`).join(" ");
  const last = w[n];
  const lead = last >= 0.5 ? s.home : s.away;
  const pct = Math.round((last >= 0.5 ? last : 1 - last) * 1000) / 10;
  // For the scrubber: each point's chance and the play it came after
  const league = LEAGUES[openLeague];
  const regular = league.innings ? Infinity : league.periods || 4;
  const byId = new Map(s.plays.map((p) => [p.id, p]));
  const periodLabel = (p) => (league.innings ? String(p) : p <= regular ? (league.periodPrefix === "H" ? `${p}H` : `Q${p}`) : p === regular + 1 ? "OT" : `${p - regular}OT`);
  wpData = {
    n,
    tips: w.map((v, i) => {
      const lead = v >= 0.5 ? s.home : s.away;
      const play = byId.get(s.winProbPlay?.[i]);
      const when = !play ? "" : play.half ? `${play.half === "T" ? "Top" : "Bot"} ${play.period}`
        : `${periodLabel(play.period)} ${play.clock}`;
      return {
        v,
        logo: lead.logo || "",
        head: `${lead.abbr} ${Math.round((v >= 0.5 ? v : 1 - v) * 1000) / 10}%`,
        sub: play ? `${when.trim()} · ${play.away}–${play.home}` : "",
      };
    }),
  };
  if (wpScrub != null && wpScrub > n) wpScrub = null;
  // Where each period starts (a line from the 2nd on; each labeled under the graph)
  const marks = [];
  let prevP = 0;
  w.forEach((_, i) => {
    const p = byId.get(s.winProbPlay?.[i])?.period;
    if (p && p > prevP) { marks.push({ x: (i / n) * 100, label: periodLabel(p) }); prevP = p; }
  });
  if (marks[0]) marks[0].x = 0; // (the first starts at the left edge)
  // On extra-inning MLB games, skip x-axis labels too close to the previous one
  const labelMarks = [];
  for (const m of marks) {
    if (!labelMarks.length || m.x - labelMarks[labelMarks.length - 1].x >= 7) labelMarks.push(m);
  }
  const final = s.phase === "post";
  const winner = final ? (s.home.winner ? s.home : s.away.winner ? s.away : null) : null;
  const endLogo = winner?.logo
    ? `<img class="gv-wp-end ${winner === s.home ? "home" : "away"}" src="${winner.logo}" alt="${esc(winner.abbr)}" onerror="logoFailed(this,'remove')">` : "";
  return tile("Win Probability", `
    <div class="gv-wp${endLogo ? " final" : ""}${labelMarks.length ? " gv-wp-has-qs" : ""}">
      <div class="gv-wp-labels${marks.length ? " q" : ""}"><span>${teamLabel(s.away)}</span><span>${teamLabel(s.home)}</span></div>
      <div class="gv-wp-plot${wpScrub != null ? " on" : ""}" data-wp>
        <div class="gv-wp-graph">
          <svg class="gv-wp-chart" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Win probability over the game">
            <line x1="0" y1="50" x2="100" y2="50" class="mid" vector-effect="non-scaling-stroke"/>
            ${marks.map((m) => `<line x1="${m.x.toFixed(2)}" y1="0" x2="${m.x.toFixed(2)}" y2="100" class="q" vector-effect="non-scaling-stroke"/>`).join("")}
            ${final ? `<line x1="100" y1="0" x2="100" y2="100" class="q" vector-effect="non-scaling-stroke"/>` : ""}
            <polyline points="${pts}" vector-effect="non-scaling-stroke"/>
          </svg>
          ${endLogo}
          ${wpScrub != null ? scrubMarks(wpScrub) : ""}
        </div>
        ${labelMarks.length ? `<div class="gv-wp-qs">${labelMarks.map((m) => `<span style="left:${m.x}%">${m.label}</span>`).join("")}</div>` : ""}
      </div>
      ${endLogo ? "" : `<div class="gv-wp-now ${lead === s.home ? "home" : "away"}"><b>${lead.logo ? `<img src="${lead.logo}" alt="${esc(lead.abbr)}" onerror="logoFailed(this,'remove')">` : esc(lead.abbr) + " "}${pct}%</b></div>`}
    </div>`);
}

// Win probability scrubber: hover (mouse) or press and hold, then drag
// (touch) along the graph to see the chance at any point, with the play and
// score then. Kept through a live redraw (wpScrub), so it doesn't vanish.
let wpData = { n: 0, tips: [] };
let wpScrub = null;  // the point being looked at (index), or null
let wpTouch = null;  // a touch on the graph: { id, x, y, timer, on }
let wpPlotRect = null, wpPlotEl = null;
function scrubMarks(i) {
  const t = wpData.tips[i];
  if (!t) return "";
  const x = (i / wpData.n) * 100;
  return `<i class="gv-wp-line" style="left:${x}%"></i><i class="gv-wp-dot" style="left:${x}%;top:${t.v * 100}%"></i>
    <div class="gv-wp-tip" style="--x:${x}"><b>${t.logo ? `<img src="${esc(t.logo)}" alt="" onerror="logoFailed(this,'remove')">` : ""}<span class="gv-wp-head">${esc(t.head)}</span></b><span class="gv-wp-sub">${esc(t.sub)}</span></div>`;
}
function scrubAt(plot, clientX) {
  if (!plot || !wpData.n) return;
  const r = wpPlotEl === plot && wpPlotRect ? wpPlotRect : (wpPlotEl = plot, wpPlotRect = plot.getBoundingClientRect());
  if (!r.width) return;
  const i = Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * wpData.n);
  if (i === wpScrub && plot.classList.contains("on")) return;
  wpScrub = i;
  const t = wpData.tips[i];
  const graph = plot.querySelector(".gv-wp-graph");
  if (!t || !graph) return;
  const x = (i / wpData.n) * 100;
  let line = graph.querySelector(".gv-wp-line");
  if (!line) {
    graph.insertAdjacentHTML("beforeend", scrubMarks(i));
  } else {
    const dot = graph.querySelector(".gv-wp-dot");
    const tip = graph.querySelector(".gv-wp-tip");
    line.style.left = `${x}%`;
    if (dot) { dot.style.left = `${x}%`; dot.style.top = `${t.v * 100}%`; }
    if (tip) {
      tip.style.setProperty("--x", x);
      const b = tip.querySelector("b");
      let img = b?.querySelector("img");
      if (t.logo) {
        if (!img && b) { img = document.createElement("img"); img.alt = ""; img.onerror = () => logoFailed(img, "remove"); b.prepend(img); }
        if (img && img.getAttribute("src") !== t.logo) img.src = t.logo;
      } else img?.remove();
      const headEl = tip.querySelector(".gv-wp-head");
      if (headEl) headEl.textContent = t.head;
      const subEl = tip.querySelector(".gv-wp-sub");
      if (subEl) { subEl.textContent = t.sub; subEl.hidden = !t.sub; }
    }
  }
  plot.classList.add("on");
}
function scrubOff() {
  wpScrub = null;
  wpPlotRect = null;
  wpPlotEl = null;
  const plot = gameView.querySelector("[data-wp]");
  plot?.classList.remove("on");
}
gameView.addEventListener("pointermove", (e) => {
  const plot = e.target.closest?.("[data-wp]");
  if (e.pointerType === "mouse") return plot ? scrubAt(plot, e.clientX) : wpScrub != null && scrubOff();
  if (!wpTouch || e.pointerId !== wpTouch.id) return;
  if (wpTouch.on) return scrubAt(gameView.querySelector("[data-wp]"), e.clientX);
  // Moved before the hold: a scroll, not a scrub
  if (Math.hypot(e.clientX - wpTouch.x, e.clientY - wpTouch.y) > 8) { clearTimeout(wpTouch.timer); wpTouch = null; }
});
gameView.addEventListener("pointerout", (e) => {
  if (e.pointerType === "mouse" && e.target.closest?.("[data-wp]") && !e.relatedTarget?.closest?.("[data-wp]")) scrubOff();
});
gameView.addEventListener("pointerdown", (e) => {
  const plot = e.target.closest?.("[data-wp]");
  if (!plot || e.pointerType === "mouse") return;
  const x = e.clientX;
  wpTouch = { id: e.pointerId, x, y: e.clientY, on: false };
  wpTouch.timer = setTimeout(() => { if (wpTouch) { wpTouch.on = true; scrubAt(gameView.querySelector("[data-wp]"), x); } }, 250);
});
for (const type of ["pointerup", "pointercancel"]) {
  gameView.addEventListener(type, (e) => {
    if (!wpTouch || e.pointerId !== wpTouch.id) return;
    clearTimeout(wpTouch.timer);
    if (wpTouch.on) scrubOff();
    wpTouch = null;
  });
}
// While scrubbing, a drag moves along the graph instead of scrolling the page
gameView.addEventListener("touchmove", (e) => { if (wpTouch?.on) e.preventDefault(); }, { passive: false });

// Box score: one team at a time (switch above), each stat group a table;
// starters, then the bench, then who didn't play; the team's totals last
// ---------- Fantasy points: the user's Yahoo leagues (points, fractional) ----------
// NBA: an FP column, last in the box score. NFL: a player's points come from
// several tables (passing, rushing…), so a Fantasy table after them, best
// first, with the team's D/ST. Not counted (not in ESPN's data): blocked kicks,
// extra points returned, offensive fumble-return TDs.
const FP_NBA = { points: 1, rebounds: 1.2, assists: 1.5, steals: 3, blocks: 3, turnovers: -1 };
const fpNum = (v) => parseFloat(String(v ?? "").split(/[-/]/)[0]) || 0; // ("2-5" sacks, "5/5" XP: the first)
const statOf = (grp, key, arr) => { const i = grp.keys.indexOf(key); return i < 0 ? 0 : fpNum(arr[i]); };
function nbaFantasy(grp) {
  if (!grp.keys.length) return grp;
  const fp = (arr) => Object.entries(FP_NBA).reduce((sum, [k, w]) => sum + w * statOf(grp, k, arr), 0).toFixed(1);
  return {
    ...grp,
    keys: [...grp.keys, "fantasyPoints"],
    labels: [...grp.labels, "FP"],
    players: grp.players.map((p) => (p.stats.length ? { ...p, stats: [...p.stats, fp(p.stats)] } : p)),
    totals: grp.totals.length ? [...grp.totals, fp(grp.totals)] : grp.totals,
  };
}
function nflFantasy(s, side, groups) {
  const opp = side === "away" ? "home" : "away";
  const byName = (list, name) => list?.find((g) => g.name === name);
  const players = new Map(); // id → { p, fp }
  const add = (p, pts) => {
    const e = players.get(p.id || p.name) || { p, fp: 0 };
    e.fp += pts;
    players.set(p.id || p.name, e);
  };
  const W = {
    passing: { passingYards: 1 / 25, passingTouchdowns: 4, interceptions: -2, "sacks-sackYardsLost": -1 },
    rushing: { rushingYards: 1 / 10, rushingTouchdowns: 6 },
    receiving: { receptions: 0.5, receivingYards: 1 / 10, receivingTouchdowns: 6 },
    fumbles: { fumblesLost: -2 },
    kickReturns: { kickReturnTouchdowns: 6 },
    puntReturns: { puntReturnTouchdowns: 6 },
  };
  for (const grp of groups) {
    const w = W[grp.name];
    if (w) for (const p of grp.players) if (p.stats.length) add(p, Object.entries(w).reduce((sum, [k, x]) => sum + x * statOf(grp, k, p.stats), 0));
    if (grp.name === "kicking") for (const p of grp.players) {
      if (!p.stats.length) continue;
      // PATs: +1 made, -1 missed; field goals: a point per 10 yards (each made kick's distance)
      const [made, att] = String(p.stats[grp.keys.indexOf("extraPointsMade/extraPointAttempts")] || "0/0").split("/").map(Number);
      const fgYds = s.scoring.filter((x) => /field goal/i.test(x.type) && !/miss|block/i.test(x.type) && p.full && x.text.startsWith(p.full))
        .reduce((sum, x) => sum + (Number(x.text.match(/(\d+) Yd Field Goal/i)?.[1]) || 0), 0);
      add(p, (made || 0) - ((att || 0) - (made || 0)) + fgYds / 10);
    }
  }
  // Two-point conversions (passer and scorer both): from the scoring plays
  for (const x of s.scoring) {
    const conv = x.text.match(/\(([^()]*Two-Point[^()]*)\)/i)?.[1];
    if (!conv || /fail/i.test(conv)) continue;
    for (const e of players.values()) if (e.p.full && conv.includes(e.p.full)) e.fp += 2;
  }
  // D/ST: sacks, takeaways, touchdowns, safeties, and points allowed
  const tot = (list, name, key) => { const g = byName(list, name); return g ? statOf(g, key, g.totals) : 0; };
  const ints = byName(groups, "interceptions") ? tot(groups, "interceptions", "interceptions") : tot(s.box[opp], "passing", "interceptions");
  const tds = tot(groups, "defensive", "defensiveTouchdowns") + tot(groups, "kickReturns", "kickReturnTouchdowns") + tot(groups, "puntReturns", "puntReturnTouchdowns");
  const safeties = s.scoring.filter((x) => x.side === side && /safety/i.test(x.type)).length;
  const allowed = Number(s[opp]?.score) || 0;
  const pa = allowed === 0 ? 10 : allowed <= 6 ? 7 : allowed <= 13 ? 4 : allowed <= 20 ? 1 : allowed <= 27 ? 0 : allowed <= 34 ? -1 : -4;
  const dst = tot(groups, "defensive", "sacks") + 2 * ints + 2 * tot(s.box[opp], "fumbles", "fumblesLost") + 6 * tds + 2 * safeties + pa;
  const rows = [...players.values()].sort((a, b) => b.fp - a.fp)
    .map(({ p, fp }) => ({ ...p, starter: false, out: false, stats: [fp.toFixed(2)] }));
  rows.push({ id: "dst", name: `${s[side].abbr} D/ST`, pos: "", starter: false, out: false, on: false, stats: [dst.toFixed(2)] });
  return [...groups, { title: "Fantasy", name: "fantasy", labels: ["FP"], keys: ["fantasyPoints"], players: rows, totals: [] }];
}
function withFantasy(s, side, groups) {
  if (!groups?.length) return groups;
  if (openLeague === "nba") return groups.map(nbaFantasy);
  if (openLeague === "nfl") return nflFantasy(s, side, groups);
  return groups;
}

// Parse box score cell strings into comparable numbers for column sorting
// (handles plain ints/floats, "+/-", "8-15" FG splits, "22/31" passing, "34:12" MIN).
function statSortVal(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s === "--" || s === "-" || s === "N/A") return -Infinity;
  const mmss = s.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (mmss) return Number(mmss[1]) * 60 + Number(mmss[2]);
  const split = s.match(/^(-?\d+(?:\.\d+)?)\s*[-/]\s*(\d+(?:\.\d+)?)$/);
  if (split) {
    const made = Number(split[1]), att = Number(split[2]);
    return made + (att > 0 ? (made / att) * 0.001 : 0);
  }
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : -Infinity;
}

function boxTile(s) {
  const isFootball = /football/.test(LEAGUES[openLeague]?.api);
  const availSides = ["away", "home"].filter((x) => s.box[x]?.length);
  if (!availSides.length) return "";
  const reorderGroup = (grp) => {
    if (!/basketball/.test(LEAGUES[openLeague]?.api)) return grp;
    const L = grp.labels;
    const shooting = new Set(["FG", "3PT", "FT"]);
    const picked = new Set();
    const order = [];
    const push = (i) => { if (i >= 0 && !picked.has(i)) { picked.add(i); order.push(i); } };
    ["MIN", "PTS", "REB", "AST"].forEach((k) => push(L.indexOf(k)));
    const blkIdx = L.indexOf("BLK");
    L.forEach((l, i) => {
      if (picked.has(i) || shooting.has(l) || /^[OD]REB$/.test(l)) return;
      if (blkIdx >= 0 && i <= blkIdx) push(i);
    });
    push(blkIdx);
    ["FG", "3PT", "FT"].forEach((k) => push(L.indexOf(k)));
    L.forEach((_, i) => push(i));
    const remap = (arr) => (arr.length === L.length ? order.map((i) => arr[i]) : arr);
    return {
      ...grp,
      labels: order.map((i) => L[i]),
      players: grp.players.map((p) => ({ ...p, stats: remap(p.stats) })),
      totals: remap(grp.totals),
    };
  };
  const renderSide = (side, showTeamHead) => {
    const groups = withFantasy(s, side, s.box[side]);
    if (!groups?.length) return "";
    const injured = (s.injuries.find((t) => t.abbr === s[side].abbr)?.list) || [];
    const injuredIds = new Set(injured.map((p) => p.id).filter(Boolean));
    const injuryRows = (cols) => injured.length ? [
      { cls: "gv-sub", th: "Injuries" },
      ...injured.map((p) => ({ cls: "gv-dnp", th: `${esc(p.short || p.name)}${p.pos ? `<small>${esc(p.pos)}</small>` : ""}`,
        tds: `<td colspan="${cols}">${esc(p.status)}${p.what ? ` · ${esc(p.what)}` : ""}</td>` })),
    ] : [];
    const trCls = (r) => (r.cls ? ` class="${r.cls}"` : "");
    const nameRows = (rows) => rows.map((r) => `<tr${trCls(r)}><th scope="row">${r.th}</th></tr>`).join("");
    const statRows = (rows, cols) => rows.map((r) => `<tr${trCls(r)}>${r.cls === "gv-sub" ? `<td colspan="${cols}">&nbsp;</td>` : r.tds}</tr>`).join("");
    const table = (rawGrp, gIdx) => {
      const grp = reorderGroup(rawGrp);
      const sortKey = `${side}:${gIdx}`;
      const activeSort = ui.boxSort && ui.boxSort.key === sortKey ? ui.boxSort : null;
      let played = grp.players.filter((p) => !p.out);
      if (activeSort) {
        const { col, dir } = activeSort;
        played = [...played].sort((a, b) => {
          const av = statSortVal(a.stats[col]), bv = statSortVal(b.stats[col]);
          if (av === bv) return 0;
          if (av === -Infinity) return 1;
          if (bv === -Infinity) return -1;
          return dir === "asc" ? av - bv : bv - av;
        });
      }
      const starters = activeSort ? [] : played.filter((p) => p.starter);
      // Basketball starters: PG → SG → SF → PF → C (and G → F → C for college)
      if (!activeSort && starters.length && /basketball/.test(LEAGUES[openLeague]?.api)) {
        const BSK_POS = { PG: 0, SG: 1, G: 2, GF: 3, SF: 4, PF: 5, F: 6, FC: 7, C: 8 };
        starters.sort((a, b) => (BSK_POS[a.pos] ?? 9) - (BSK_POS[b.pos] ?? 9));
      }
      const bench = activeSort ? [] : played.filter((p) => !p.starter);
      const out = grp.players.filter((p) => p.out && !injuredIds.has(p.id));
      const onMarks = s.phase === "in" && grp.players.some((p) => p.on);
      const dot = (p) => (onMarks && p.on ? `<i class="gv-on" title="On the court"></i>` : "");
      const high = {};
      grp.labels.forEach((l, i) => {
        if (!/^(PTS|REB|AST)$/.test(l)) return;
        const best = Math.max(...played.map((p) => Number(p.stats[i]) || 0));
        if (best > 0) high[i] = best;
      });
      const cell = (v, i) => `<td${high[i] != null && Number(v) === high[i] ? ' class="high"' : ""}>${esc(v)}</td>`;
      const football = groups.length > 1 && isFootball;
      const pname = (p) => (football && p.full && p.full !== p.name
        ? `<span class="gv-pname" data-full="${esc(p.full)}" data-short="${esc(p.name)}">${esc(p.full)}</span>` : esc(p.name));
      // Show jersey number (#23) instead of position when available
      const tag = (p) => (p.jersey ? `<small class="gv-jersey">#${esc(p.jersey)}</small>` : p.pos ? `<small>${esc(p.pos)}</small>` : "");
      const nameCell = (p) => `${dot(p)}${pname(p)}${tag(p)}`;
      const row = (p) => ({ th: nameCell(p), tds: p.stats.map(cell).join("") });
      const split = !activeSort && starters.length && bench.length;
      const n = grp.labels.length, even = groups.length > 1;
      const rows = [
        ...(starters.length ? starters : played).map(row),
        ...(split ? [{ cls: "gv-sub", th: "Bench" }, ...bench.map(row)] : []),
        ...out.map((p) => ({ cls: "gv-dnp", th: nameCell(p), tds: `<td colspan="${n}">${esc(p.reason || "Did not play")}</td>` })),
        ...(grp.totals.some((v) => v !== "") ? [{ cls: "gv-totals", th: "Team", tds: grp.totals.map((v) => `<td>${esc(v)}</td>`).join("") }] : []),
        ...(groups.length === 1 ? injuryRows(n) : []),
      ];
      const thCols = grp.labels.map((l, ci) => {
        const label = l === "MIN" ? "MINS" : l;
        const isSorted = activeSort && activeSort.col === ci;
        const arrow = isSorted ? `<span class="gv-sort-ic" aria-hidden="true">${activeSort.dir === "asc" ? "▴" : "▾"}</span>` : "";
        return `<th class="gv-sortable${isSorted ? " sorted" : ""}" data-box-sort="${sortKey}:${ci}" aria-sort="${isSorted ? (activeSort.dir === "asc" ? "ascending" : "descending") : "none"}">${esc(label)}${arrow}</th>`;
      }).join("");
      return `
        ${even && grp.title ? `<h4 class="gv-box-sec">${esc(grp.title)}</h4>` : ""}
        <div class="gv-box-split">
          <table class="gv-table gv-box gv-box-names${even ? " gv-box-even" : ""}">
            <thead><tr><th class="gv-box-head">${split ? "Starters" : activeSort ? "Players" : "&nbsp;"}</th></tr></thead>
            <tbody>${nameRows(rows)}</tbody>
          </table>
          <div class="gv-scroll gv-box-scroll">
            <table class="gv-table gv-box gv-box-stats${even ? " gv-box-even" : ""}" style="--n:${n}">
              <thead><tr>${thCols}</tr></thead>
              <tbody>${statRows(rows, n)}</tbody>
            </table>
          </div>
        </div>`;
    };
    const injuries = injuryRows(1);
    if (injuries[0]) injuries[0].cls = "gv-sub gv-first";
    const extra = groups.length > 1 && injured.length
      ? `<div class="gv-scroll gv-box-scroll"><table class="gv-table gv-box"><tbody>${injuries.map((r) => `<tr${trCls(r)}><th scope="row"${r.tds ? "" : ' colspan="2"'}>${r.th}</th>${r.tds || ""}</tr>`).join("")}</tbody></table></div>` : "";
    const teamHead = showTeamHead
      ? `<div class="gv-box-team-head">${s[side].logo ? `<img class="gv-mini" src="${smallLogo(s[side].logo)}" alt="" width="20" height="20" decoding="async" onerror="logoFailed(this,'remove')">` : ""}<span>${esc(s[side].fullName || s[side].abbr)}</span></div>`
      : "";
    return tile("", `${teamHead}${groups.map(table).join("")}${extra}`, "gv-span gv-box-card gv-tile-table");
  };
  // Basketball & Baseball: stack Away on top and Home below (no toggle needed!)
  if (!isFootball) {
    return `<div class="gv-box-wrap gv-span">${availSides.map((x) => renderSide(x, true)).join("")}</div>`;
  }
  // Football (8-10 stat groups per team): instant Away/Home toggle
  const side = s.box[ui.boxSide]?.length ? ui.boxSide : availSides[0];
  const segTeam = (t) => `${t.logo ? `<img class="gv-mini" src="${smallLogo(t.logo)}" alt="" width="16" height="16" decoding="async" onerror="logoFailed(this,'remove')">` : ""}<span class="gv-seg-label" data-full="${esc(t.fullName || t.abbr)}" data-abbr="${esc(t.abbr)}">${esc(t.fullName || t.abbr)}</span>`;
  const switcher = availSides.map((x) =>
    `<button class="gv-seg${x === side ? " on" : ""}" data-box="${x}">${segTeam(s[x])}</button>`).join("");
  return `<div class="gv-box-wrap gv-box-has-sub gv-span"><div class="gv-subbar gv-sticky-sub gv-box-sub gv-span"><div class="gv-segbar gv-segbar-fill" data-segkey="box"><i class="gv-seg-thumb" aria-hidden="true"></i>${switcher}</div></div><div class="gv-box-body">${renderSide(side, false)}</div></div>`;
}

// Play-by-play: newest first. Filter by period, or only the scoring plays;
// the latest 15 unless you ask for all. Large "Show All" lists stream in
// rAF chunks so expanding 450+ plays never drops a 120Hz frame.
let playStreamId = 0;
function filteredPlays(s) {
  let list = [...s.plays].reverse();
  if (ui.period !== "all") list = list.filter((p) => String(p.period) === ui.period);
  if (ui.scoringOnly) list = list.filter((p) => p.scoring);
  return list;
}
function renderPlayRows(s, league, list, start, end) {
  const regular = league.innings ? Infinity : league.periods || 4;
  const ord = (n) => n + (["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th");
  const pLabel = (n) => league.innings ? ord(n) : n <= regular ? ord(n) : n === regular + 1 ? "OT" : `${n - regular}OT`;
  const startLabel = (p) => {
    if (league.innings) return `Start of ${ord(p)} Inning`;
    if (p > regular) return p === regular + 1 ? "Start of Overtime" : `Start of ${ord(p - regular)} Overtime`;
    if (league.periodPrefix === "H") return `Start of ${ord(p)} Half`;
    if (regular === 3) return `Start of ${ord(p)} Period`;
    return `Start of ${ord(p)} Quarter`;
  };
  const showPeriod = ui.period === "all";
  let out = "";
  for (let i = start; i < end; i++) {
    const p = list[i];
    const when = p.half
      ? (showPeriod ? `${p.half}${p.period}` : p.half === "T" ? "Top" : p.half === "B" ? "Bot" : p.half)
      : (showPeriod ? `${pLabel(p.period)} ${esc(p.clock)}` : esc(p.clock));
    out += `<li${p.scoring ? ' class="scoring"' : ""}><span class="gv-when">${when}</span>${playLogo(s, p.side)}<span class="gv-what">${esc(p.text)}</span><span class="gv-at">${p.scoring ? scoreAfter(p) : ""}</span></li>`;
    const next = list[i + 1];
    if (showPeriod && next && p.period && next.period && p.period !== next.period) {
      out += `<li class="gv-play-div" aria-hidden="true"><span>${startLabel(p.period)}</span></li>`;
    } else if (showPeriod && !next && end === list.length && p.period === 1) {
      out += `<li class="gv-play-div" aria-hidden="true"><span>${startLabel(1)}</span></li>`;
    }
  }
  return out;
}
function streamRemainingPlays(ol, s, league, list, fromIdx) {
  const token = ++playStreamId;
  let idx = fromIdx;
  const CHUNK = 75;
  const step = () => {
    if (token !== playStreamId || !ol.isConnected) return;
    const end = Math.min(list.length, idx + CHUNK);
    ol.insertAdjacentHTML("beforeend", renderPlayRows(s, league, list, idx, end));
    idx = end;
    if (idx < list.length) requestAnimationFrame(step);
  };
  if (idx < list.length) requestAnimationFrame(step);
}
function playsTile(s, league) {
  if (!s.plays.length) return "";
  const regular = league.innings ? Infinity : league.periods || 4;
  const ord = (n) => n + (["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th");
  const pLabel = (n) => league.innings ? ord(n) : n <= regular ? ord(n) : n === regular + 1 ? "OT" : `${n - regular}OT`;
  const periods = [...new Set(s.plays.map((p) => p.period))].filter(Boolean);
  const list = filteredPlays(s);
  const limit = ui.allPlays ? list.length : Math.min(list.length, 15);
  const rows = renderPlayRows(s, league, list, 0, limit);
  return `
    <div class="gv-subbar gv-sticky-sub gv-plays-bar gv-span">
      <div class="gv-segbar-scroll">
        <div class="gv-segbar gv-segbar-compact" data-segkey="period">
          <i class="gv-seg-thumb" aria-hidden="true"></i>
          <button class="gv-seg${ui.period === "all" ? " on" : ""}" data-period="all">All</button>
          ${periods.map((n) => `<button class="gv-seg${ui.period === String(n) ? " on" : ""}" data-period="${n}">${pLabel(n)}</button>`).join("")}
        </div>
      </div>
      <button class="gv-score-toggle${ui.scoringOnly ? " on" : ""}" data-scoring>Scoring Plays</button>
    </div>${tile("Play-by-Play", `
    ${limit ? `<ol class="gv-plays">${rows}</ol>` : `<p class="gv-empty">No plays</p>`}
    ${list.length > 15 ? `<div class="gv-more-wrap">${list.length > limit
      ? `<button class="gv-more" data-allplays>Show All ${list.length} Plays</button>`
      : `<button class="gv-more" data-hideplays>Hide Plays</button>`}</div>` : ""}`, `gv-span${limit ? " gv-tile-plays" : ""}${list.length > 15 ? " gv-has-more" : ""}`)}`;
}

// The live situation under the score. Football: down & distance and where
// the ball is. Baseball: the bases, the count and outs, pitcher vs batter.
function situation(g, league) {
  const sit = g?.live;
  if (!sit) return "";
  if (league.innings) {
    const [on1, on2, on3] = sit.bases || [];
    const base = (on, x, y) => `<rect x="${x}" y="${y}" width="9" height="9" transform="rotate(45 ${x + 4.5} ${y + 4.5})" class="${on ? "on" : ""}"/>`;
    const count = sit.balls != null ? `${sit.balls}-${sit.strikes}` : "";
    return `
      <div class="gv-sit gv-sit-mlb">
        <svg viewBox="0 0 34 26" class="gv-diamond" aria-label="Runners: ${[on1 && "1st", on2 && "2nd", on3 && "3rd"].filter(Boolean).join(", ") || "none"}">
          ${base(on2, 12.5, 1)}${base(on3, 3, 10.5)}${base(on1, 22, 10.5)}
        </svg>
        <span>${count ? `${count} · ` : ""}${sit.outs ?? 0} out${sit.outs === 1 ? "" : "s"}</span>
        ${sit.pitcher || sit.batter ? `<small>${sit.pitcher ? `P: ${esc(sit.pitcher)}` : ""}${sit.pitcher && sit.batter ? " · " : ""}${sit.batter ? `AB: ${esc(sit.batter)}` : ""}</small>` : ""}
      </div>`;
  }
  if (sit.down || sit.spot) {
    // In the red zone only the spot ("LAR 15") turns red; the down stays white
    const spot = sit.spot ? `<b class="gv-spot${sit.redZone ? " red" : ""}">${esc(sit.spot)}</b>` : "";
    return `<div class="gv-sit"><span>${[sit.down ? esc(sit.down) : "", spot].filter(Boolean).join(" · ")}</span></div>`;
  }
  return "";
}

// Basketball, live: "Bonus" under the clock, a triangle pointing to each team
// in the bonus (left: away, right: home); a plus with it for the double bonus
// (college: from a team's 10th foul in a half, every foul is two shots)
function bonusLine(s) {
  if (!s || !(s.away.bonus || s.home.bonus)) return "";
  const mark = (t, dir) => t.bonus ? `<span class="gv-bonus-mark ${dir}">${t.bonus === "DOUBLE_BONUS" ? `<b>+</b>` : ""}<i></i></span>` : `<span class="gv-bonus-mark"></span>`;
  return `<div class="gv-bonus" aria-label="In the bonus: ${[s.away.bonus && s.away.abbr, s.home.bonus && s.home.abbr].filter(Boolean).join(", ")}">${mark(s.away, "left")}<span>Bonus</span>${mark(s.home, "right")}</div>`;
}

// Live: a team's timeouts as dashes, the ones it can still call lit, the
// rest grayed out further. NBA: 7 dashes. Elsewhere: used + left.
// (Lit = ESPN's "left", not 7 − "used": its "used" stays 0 mid-game, and
// "left" also drops for the late-game limits, which is what can be called.)
function timeouts(t, league, where) {
  if (!t || t.timeoutsLeft == null) return "";
  const left = t.timeoutsLeft, used = t.timeoutsUsed ?? 0;
  const total = league === "nba" ? 7 : Math.max(used + left, left, 1);
  const lit = Math.min(left, total);
  return `<div class="gv-tos ${where}" aria-label="${lit} timeouts left">${Array.from({ length: total }, (_, i) => `<i${i >= lit ? ' class="used"' : ""}></i>`).join("")}</div>`;
}

// Drop local "+" add-ons (Jazz+, SCHN+) & junk tags, while keeping major
// national streaming platforms (Disney+, ESPN+, Paramount+, Apple TV+).
const WATCH_ADD_ON = /\+$|Extra|App$|^Watch$|^(?:PCK|Prime)-[A-Z]{2,4}$/;
const isWatchAddOn = (n) => WATCH_ADD_ON.test(n) && !(typeof MAJOR_PLUS !== "undefined" && MAJOR_PLUS.test(n));
// Standardize abbreviated call letters / regional codes into readable network names
const NETWORK_NAMES = {
  ...TV_NAMES,
  // National & college
  NBCS: "NBC Sports", NBCSN: "NBC Sports",
  "Amazon Prime Video": "Prime Video",
  "Fox Sports 1": "FS1", "Fox Sports 2": "FS2",
  CBSSN: "CBS Sports Network",
  BTN: "Big Ten Network", ACCN: "ACC Network", SECN: "SEC Network",
  NBATV: "NBA TV", NFLN: "NFL Network", MLBN: "MLB Network",
  CW: "The CW",
  // NBA local / regional
  "NBCS-BA": "NBC Sports Bay Area", NBCSBA: "NBC Sports Bay Area",
  "NBCS-BOS": "NBC Sports Boston", NBCSBO: "NBC Sports Boston",
  "NBCS-CA": "NBC Sports California", NBCSCA: "NBC Sports California",
  "NBCS-PH": "NBC Sports Philadelphia", NBCSPH: "NBC Sports Philadelphia",
  ALT: "Altitude Sports", KTVD: "Altitude Sports",
  AZFamily: "Arizona's Family", "Arizona's Family 3TV": "Arizona's Family",
  CHSN: "Chicago Sports Network",
  MNMT: "Monumental Sports Network", MNMT2: "Monumental Sports Network",
  SCHN: "Space City Home Network",
  KUNP: "Rip City TV Network", "KUNP 16": "Rip City TV Network", KATU: "Rip City TV Network", BlazerVision: "Rip City TV Network",
  KFAA: "MavsTV", WFAA: "MavsTV",
  WVUE: "Gulf Coast Sports",
  "KJZZ-TV": "KJZZ",
  WPLG: "Local 10",
  WANF: "Peachtree TV",
  KSBI: "Oklahoma's Own", KWTV: "Oklahoma's Own",
  MSG: "MSG Network", "DAZN-MSG": "MSG Network",
  YES: "YES Network", "DAZN-YES": "YES Network",
  "DAZN-CHA": "DAZN Charlotte", "DAZN CHA": "DAZN Charlotte",
  "DAZN-CLE": "DAZN Cleveland", "DAZN CLE": "DAZN Cleveland",
  "DAZN-DET": "DAZN Detroit", "DAZN DET": "DAZN Detroit",
  "DAZN-IND": "DAZN Indiana", "DAZN IND": "DAZN Indiana",
  "DAZN-MEM": "DAZN Memphis", "DAZN MEM": "DAZN Memphis",
  "DAZN-MIN": "DAZN Minnesota", "DAZN MIN": "DAZN Minnesota",
  "DAZN-ORL": "DAZN Orlando", "DAZN ORL": "DAZN Orlando",
  "DAZN-SAS": "DAZN San Antonio", "DAZN SAS": "DAZN San Antonio",
  // MLB local / regional
  MARQ: "Marquee Sports Network",
  SNET: "Sportsnet",
  "SportsNet PT": "SportsNet Pittsburgh",
  BravesVsn: "BravesVision",
  ARID: "DBacks.TV", SDPA: "Padres.TV", COLR: "Rockies.TV", CLEG: "Guards.TV",
  MNNT: "Twins.TV", BREW: "Brewers.TV", CARD: "Cardinals.TV", CINR: "Reds.TV",
  MIAM: "Marlins.TV", RAYS: "Rays.TV", ROYL: "Royals.TV", NATS: "Nationals.TV",
  SEAM: "ROOT Sports", RSN: "Rangers Sports Network",
};
const NATIONAL_NET = /^(ABC|CBS|NBC|NBC Sports|FOX|ESPN|ESPN2|ESPNU|ESPNews|ESPN\+|Disney\+|Paramount\+|TNT|TBS|truTV|NBA TV|NFL Network|MLB Network|FS1|FS2|CBS Sports Network|Big Ten Network|ACC Network|SEC Network|Peacock|Prime Video|Apple TV\+?|Netflix|YouTube|Max|USA|The CW|ION)$/i;

// Regional networks whose names don't include the team's city/name (fallback when market isn't tagged)
const NET_TEAM = {
  "NBC Sports Bay Area": ["GSW", "GS", "SF"],
  "NBC Sports California": ["SAC", "ATH", "OAK"],
  "Altitude Sports": ["DEN", "COL"],
  "Arizona's Family": ["PHX"],
  "Monumental Sports Network": ["WSH", "WAS"],
  "Space City Home Network": ["HOU"],
  "Rip City TV Network": ["POR"],
  "MavsTV": ["DAL"],
  "Gulf Coast Sports": ["NOP", "NO"],
  "KJZZ": ["UTA", "UTAH"],
  "Peachtree TV": ["ATL"],
  "Local 10": ["MIA"],
  "MSG Network": ["NYK", "NYR", "NYI", "NJD"],
  "YES Network": ["BKN", "NYY"],
  "Spectrum SportsNet": ["LAL"],
  "Marquee Sports Network": ["CHC"],
  "ROOT Sports": ["SEA"],
  "NESN": ["BOS"],
  "SNY": ["NYM"],
  "Rangers Sports Network": ["TEX"],
};

// marketOf: network name → "national" / "away" / "home" (ESPN says, per channel);
// fallback matches team city/name/abbr or NET_TEAM for channels only theScore lists.
function cleanWatchNames(raw, marketOf = new Map(), s = null) {
  const split = raw.flatMap((n) => String(n).split("/")).map((n) => n.trim()).filter(Boolean);
  const primary = split.filter((n) => !isWatchAddOn(n));
  const kept = [...new Set((primary.length ? primary : split).map((n) => NETWORK_NAMES[n] || n))];
  const awayT = s?.away || openSnap?.away, homeT = s?.home || openSnap?.home;
  const teamRe = (t) => {
    if (!t) return null;
    const words = [t.fullName, t.name, t.abbr]
      .filter(Boolean)
      .flatMap((w) => String(w).split(/\s+/))
      .filter((w) => w.length >= 3 && !/^(the|los|new|san|las|bay|city|state|red|blue|white|black|gold)$/i.test(w))
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return words.length ? new RegExp(`\\b(?:${words.join("|")})`, "i") : null;
  };
  const awayRe = teamRe(awayT), homeRe = teamRe(homeT);
  const isTeamNet = (n, t) => !!(t?.abbr && NET_TEAM[n]?.includes(t.abbr));
  const rank = (n) => {
    const m = marketOf.get(n);
    if (m === "national" || NATIONAL_NET.test(n)) return 0;
    if (m === "away") return 1;
    if (m === "home") return 2;
    if (isTeamNet(n, awayT) || awayRe?.test(n)) return 1;
    if (isTeamNet(n, homeT) || homeRe?.test(n)) return 2;
    return 3;
  };
  // National first (streaming, cable, then over-the-air: cards.js
  // orderNetworks), then the away team's channels, then the home team's
  const byRank = (a, b) => rank(a) - rank(b) || (rank(a) === 0 ? tvRank(a) - tvRank(b) : 0);
  return withPeacock([...kept].sort(byRank)).sort(byRank);
}

// "Watch on NBC, Peacock, DAZN Minnesota, Rip City TV Network": national
// first, then the away team's channels, then the home team's
// There the moment the game opens: ESPN's channels come with the scoreboard
// (already loaded), theScore's are looked up in the background as soon as the
// scoreboard is (prefetchWatch), so both are usually in hand before the click.
// Shown once, in its final order: until the game's own details and theScore's
// list are both in (each can add channels or reorder them), an empty line
// holds its place. At most 2.5s after opening, it shows with what's there.
function watchPending(s, id, league) {
  if (Date.now() > watchWaitUntil) return false;
  if (!s && !loadFailed && !noDetails) return true;
  const key = `${league}:${id}`;
  return THESCORE_LEAGUES.has(league) && !tsWatchDone.has(key) && (tsWatchPromise.has(key) || !s);
}
function watchLine(s, id, league) {
  if (watchPending(s, id, league)) return `<p class="gv-watchline gv-watch-wait" aria-hidden="true">Watch on</p>`;
  const names = watchNames(s, id, league);
  if (!names.length) return "";
  return `<p class="gv-watchline">Watch on ${names.map(esc).join(", ")}</p>`;
}
// The game's channels, in order (watchLine). Kept on the device as they're
// seen (WATCH_SEEN), because once a game is over ESPN lists none: a finished
// game's Game Information still says where it was on ("Coverage").
const WATCH_SEEN = "watchSeen";
let watchSeen = null;
function seenWatch(id) {
  if (!watchSeen) try { watchSeen = JSON.parse(localStorage.getItem(WATCH_SEEN) || "{}"); } catch { watchSeen = {}; }
  return watchSeen[id] || null;
}
function rememberWatch(id, names) {
  if (!id || !names.length || seenWatch(id)?.join("|") === names.join("|")) return;
  watchSeen[id] = names;
  const ids = Object.keys(watchSeen);
  if (ids.length > 300) for (const k of ids.slice(0, ids.length - 300)) delete watchSeen[k]; // (the oldest)
  try { localStorage.setItem(WATCH_SEEN, JSON.stringify(watchSeen)); } catch {}
}
function watchNames(s, id, league) {
  const allEspn = [...(s?.watch || []), ...(openSnap?.watch || [])];
  // One order whichever list it is: national, then the away team's, then
  // the home team's (left to right, like the header)
  const marketOf = new Map();
  for (const b of allEspn) {
    const m = String(b.market?.type || b.market || "").toLowerCase();
    if (!m) continue;
    for (const n of cleanWatchNames([b.name])) if (!marketOf.has(n)) marketOf.set(n, m);
  }
  const espn = openSnap?.watch?.length ? openSnap.watch : s?.watch || [];
  const ts = id && league ? tsWatchResolved.get(`${league}:${id}`) : null;
  const raw = ts?.length ? ts : espn.map((b) => b.name);
  const names = raw.length ? cleanWatchNames(raw, marketOf, s) : [];
  if (names.length) rememberWatch(id, names);
  return names.length ? names : seenWatch(id) || [];
}

// ESPN's raw lines, like "(03:14) [Timberwolves] REF-INITIATED REVIEW (CALL
// STANDS)" → "Ref-initiated review (call stands)": no clock or team prefix
// (each play shows both), and not shouting
function cleanPlay(t) {
  t = t.replace(/^\(\d+:\d+\)\s*/, "").replace(/^\[[^\]]+\]\s*/, "").trim();
  // Mid-line "[Timberwolves] charged with…" → "· Timberwolves charged with…"
  t = t.replace(/\s*\[([^\]]+)\]\s*/g, " · $1 ");
  // A shouted opening ("COACH'S CHALLENGE (REPLAY SUPPORTS CALL)") in sentence case
  const shout = t.match(/^[^a-z]*[A-Z]{3}[^a-z]*(?=\s·|$)/);
  if (shout) t = shout[0].charAt(0) + shout[0].slice(1).toLowerCase() + t.slice(shout[0].length);
  return t.trim();
}

// The score after a scoring play, "105–95": the team that scored in primary
// text, the other secondary
function scoreAfter(p) {
  if (p.away == null || p.home == null) return "";
  const n = (side, v) => (p.side === side ? `<b>${esc(v)}</b>` : esc(v));
  return `${n("away", p.away)} – ${n("home", p.home)}`;
}

const playLogo = (s, side) => (side && s[side]?.logo
  ? `<span class="gv-play-logo"><img class="gv-mini" src="${smallLogo(s[side].logo)}" alt="" width="24" height="24" decoding="async" loading="lazy" onerror="logoFailed(this,'play')"></span>`
  : `<span class="gv-play-logo empty" aria-hidden="true"></span>`);

const ordPeriod = (n, regular) => {
  if (n > regular) return n === regular + 1 ? "OT" : `${n - regular}OT`;
  return n + (["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th");
};

// Football: every score, in order: when, who, what kind, how, the score after
function scoringTile(s, league) {
  if (!s.scoring.length) return "";
  const regular = league.periods || 4;
  return tile("Scoring Summary", `
    <ol class="gv-plays gv-scoring">
      ${s.scoring.map((x) => `
        <li class="scoring">
          <span class="gv-when">${ordPeriod(x.period, regular)} ${esc(x.clock)}</span>
          ${playLogo(s, x.side)}
          <span class="gv-what"><b>${esc(x.type)}</b>${esc(x.text)}</span>
          <span class="gv-at">${scoreAfter(x)}</span>
        </li>`).join("")}
    </ol>`, "gv-span gv-tile-plays");
}

// Football: each drive (newest first): result bold on the left, drive summary
// details below, ending score on the right, and expandable to inspect its plays.
function drivesTile(s, league) {
  if (!s.drives.length) return "";
  const regular = league.periods || 4;
  const chev = `<svg class="gv-dr-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>`;
  return tile("Drives", `
    <ol class="gv-plays gv-drives">
      ${[...s.drives].reverse().map((d) => {
        const hasPlays = d.plays && d.plays.length > 0;
        const open = hasPlays && ui.openDrives.has(d.id);
        const subParts = [
          d.defScore && d.possSide && s[d.possSide]?.abbr ? esc(`${s[d.possSide].abbr} drive`) : "",
          d.desc ? esc(d.desc) : "",
          d.from ? `<strong class="gv-dr-from">from ${esc(d.from)}</strong>` : "",
        ].filter(Boolean).join(" · ");
        const scoreStr = d.away != null && d.home != null ? scoreAfter({ away: d.away, home: d.home, side: d.score ? d.side : "" }) : "";
        // Most recent play in the drive on top (matches Play-by-Play order)
        const playsHtml = hasPlays ? `
          <div class="gv-dr-plays-wrap"><ol class="gv-dr-plays">
            ${[...d.plays].reverse().map((p) => `
              <li${p.scoring ? ' class="scoring"' : ""}>
                <span class="gv-dr-clk">${esc(p.clock || ordPeriod(p.period, regular))}</span>
                <span class="gv-dr-txt">${esc(p.text)}</span>
                ${p.scoring ? `<span class="gv-dr-sc">${scoreAfter(p)}</span>` : ""}
              </li>`).join("")}
          </ol></div>` : "";
        return `
        <li class="gv-drive-item${d.score ? " scoring" : ""}${hasPlays ? " has-plays" : ""}${open ? " open" : ""}" data-drive-id="${esc(d.id)}">
          <button class="gv-drive-btn" type="button"${hasPlays ? ` data-drive="${esc(d.id)}" aria-expanded="${open}"` : " disabled"}>
            <span class="gv-when">${ordPeriod(d.period, regular)}</span>
            ${playLogo(s, d.side)}
            <span class="gv-what">
              <b>${esc(d.result || "Drive")}</b>
              ${subParts ? `<small>${subParts}</small>` : ""}
            </span>
            <span class="gv-at">${scoreStr}${hasPlays ? chev : ""}</span>
          </button>
          ${playsHtml}
        </li>`;
      }).join("")}
    </ol>`, "gv-span gv-tile-plays");
}

// Baseball, before the game: the probable starting pitchers
function pitchersTile(s) {
  if (!s.away.probable && !s.home.probable) return "";
  const p = (t) => t.probable ? `<span>${esc(t.probable.name)}</span><small>${esc(t.probable.line)}</small>` : `<span class="gv-empty">TBD</span>`;
  return tile("Probable Pitchers", `
    <div class="gv-cols gv-pitchers">
      <div><h4>${teamLabel(s.away)}</h4>${p(s.away)}</div>
      <div><h4>${teamLabel(s.home)}</h4>${p(s.home)}</div>
    </div>`);
}

const teamLabel = (t) => `${t.logo ? `<img class="gv-mini" src="${smallLogo(t.logo)}" alt="" width="20" height="20" decoding="async" onerror="logoFailed(this,'remove')">` : ""}${esc(t.abbr)}`;

// Recent form (last 5 games) and this season's series (titled by what's
// there: ESPN has no last-5 for some leagues, the NBA's included)
// Each team's last 10 games before this one (upcoming games), from ESPN's
// team schedule (the game's own data only has 5). Looked up as the game
// opens, alongside its data, so the form shows once, complete.
const formCache = new Map();    // "league:teamId" → Promise<games[] | null>
const formResolved = new Map(); // "league:teamId" → games[]
function loadForm(league, teamId) {
  const key = `${league}:${teamId}`;
  if (!formCache.has(key)) {
    const fix = (x) => LEAGUES[league].abbr?.[x] || x || "";
    formCache.set(key, fetch(LEAGUES[league].api.replace(/\/scoreboard$/, `/teams/${teamId}/schedule`), { signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return null;
        const games = (d.events || []).filter((e) => e.competitions?.[0]?.status?.type?.completed).map((e) => {
          const c = e.competitions[0];
          const me = c.competitors.find((x) => String(x.team?.id) === String(teamId));
          const opp = c.competitors.find((x) => x !== me);
          return {
            date: new Date(e.date),
            result: me?.winner ? "W" : opp?.winner ? "L" : "T",
            score: `${me?.score?.displayValue ?? ""}-${opp?.score?.displayValue ?? ""}`,
            at: me?.homeAway === "away" ? "@" : "vs",
            opp: fix(opp?.team?.abbreviation),
          };
        }).sort((x, y) => x.date - y.date);
        formResolved.set(key, games);
        return games;
      })
      .catch(() => null));
  }
  return formCache.get(key);
}

// A team's last games, oldest to newest, as plain letters (W primary, L
// secondary; split 5 + 5), then the record and the current streak: "6-4 · L2".
// Hover a letter: "W 115–97 vs LAC · Nov 25".
function formBars(t, cols = t.games.length) {
  const games = [...t.games].sort((x, y) => (x.date || 0) - (y.date || 0));
  const wins = games.filter((x) => x.result === "W").length;
  const losses = games.filter((x) => x.result === "L").length;
  const lastRes = games[games.length - 1]?.result;
  let streak = 0;
  for (let i = games.length - 1; i >= 0 && games[i].result === lastRes; i--) streak++;
  const pad = Math.max(0, cols - games.length);
  return `
    <span class="gv-form-letters">${`<span class="empty" aria-hidden="true"></span>`.repeat(pad)}${games.map((x) => {
      const tip = `${x.result} ${String(x.score).replace("-", "–")} ${x.at} ${x.opp}${x.date ? ` · ${shortDate(x.date)}` : ""}`;
      return `<span class="${x.result === "W" ? "w" : ""}" title="${esc(tip)}">${esc(x.result)}</span>`;
    }).join("")}</span>
    <span class="gv-form-rec">${wins}-${losses}</span>
    <span class="gv-form-streak">${lastRes && streak ? `${esc(lastRes)}${streak}` : ""}</span>`;
}

// (each team with its logo, away first: top, like the header's left)
function recentFormTile(s) {
  // Before the game: the last 10 from each team's schedule (else ESPN's 5)
  const start = openSnap?.start || summary?.start;
  if (s.phase === "pre" && start) {
    const ten = ["away", "home"].map((w) => {
      const list = formResolved.get(`${openLeague}:${s[w].id}`);
      return list ? { abbr: s[w].abbr, games: list.filter((x) => x.date < start).slice(-10) } : null;
    });
    if (ten.every((t) => t?.games.length)) s = { ...s, form: ten };
  }
  if (!s.form.length) return "";
  const lookup = (t) => [s.away, s.home].find((x) => x.abbr === t.abbr) || t;
  const rows = [...s.form].sort((x, y) => (x.abbr === s.away.abbr ? 0 : 1) - (y.abbr === s.away.abbr ? 0 : 1));
  const cols = Math.max(...rows.map((t) => t.games.length));
  return tile("Recent Form", `
    <div class="gv-form">
      ${rows.map((t) => `
        <div class="gv-form-row">
          <span class="gv-form-team">${teamLabel(lookup(t))}</span>
          ${formBars(t, cols)}
        </div>`).join("")}
    </div>`);
}

function seasonSeriesTile(s) {
  if (!s.series?.games.length) return "";
  const lookup = (t) => [s.away, s.home].find((x) => x.abbr === t.abbr) || t;
  const sideHtml = (t, rev, post, other) => {
    const team = lookup(t);
    const logo = team.logo ? `<img class="gv-mini" src="${team.logo}" alt="" onerror="logoFailed(this,'remove')">` : "";
    const abbr = `<span>${esc(team.abbr)}</span>`;
    const sc = post ? `<b>${esc(t.score)}</b>` : "";
    return `<span class="gv-series-side${rev ? " home" : " away"}${t.winner ? " won" : post && other?.winner ? " lost" : ""}">${rev ? `${sc}${abbr}${logo}` : `${logo}${abbr}${sc}`}</span>`;
  };
  // (the open game's row: its date in primary text, a dot before it)
  const gameStart = openSnap?.start || summary?.start;
  const gameDay = gameStart ? startOfDay(gameStart) : null;
  const openNatTv = cleanWatchNames(
    [...(s.watch || []), ...(openSnap?.watch || [])]
      .filter((b) => String(b.market?.type || b.market || "").toLowerCase() === "national" || NATIONAL_NET.test(NETWORK_NAMES[b.name] || b.name))
      .map((b) => b.name)
  ).filter((n) => NATIONAL_NET.test(n)).join("/");
  return tile("Season Series", `
    <div class="gv-series-head">
      <h4>${esc(s.series.label)}</h4>
      ${s.series.summary ? `<span class="gv-series-sum">${esc(s.series.summary)}</span>` : ""}
    </div>
    <ul class="gv-series">
      ${s.series.games.map((x) => {
        const cur = x.date && gameDay && sameDay(startOfDay(x.date), gameDay);
        const post = x.state === "post";
        const [t0, t1] = x.teams;
        const time = !post && x.date ? x.date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
        const tv = !post ? (x.tv || (cur ? openNatTv : "")) : "";
        const meta = [time, tv].filter(Boolean).join(" · ");
        return `<li${cur ? ' class="current" title="This game"' : ""}>
          <span class="gv-series-date">${shortDate(x.date)}${meta ? `<small>${esc(meta)}</small>` : ""}</span>
          ${t0 ? sideHtml(t0, false, post, t1) : "<span></span>"}
          <span class="gv-series-sep">${post ? "–" : "vs"}</span>
          ${t1 ? sideHtml(t1, true, post, t0) : "<span></span>"}
        </li>`;
      }).join("")}
    </ul>`);
}

// ---------- clicks + keys ----------
gameView.addEventListener("click", (e) => {
  if (swallowClick) { swallowClick = false; return e.stopPropagation(); }
  if (e.target.closest("[data-gv-back]")) return navBack();
  if (e.target.closest("[data-toggle-side]")) return toggleSidePanel();
  if (e.target.closest("[data-close]")) return closeGame();
  if (e.target.closest("[data-retry]")) return refetchSummary?.();
  // (the whole block: logo, name and record, one target: .gv-team-tap)
  const teamTrigger = e.target.closest(".gv-team-tap[data-team-id], .gv-logo-btn[data-team-id], .gv-team-link[data-team-id]");
  if (teamTrigger) {
    const tid = teamTrigger.dataset.teamId, lg = openLeague;
    const teamBox = teamTrigger.closest(".gv-team");
    const opts = {
      sourceGame: openSnap || summary,
      sourceLogo: teamBox?.querySelector(".gv-logo-btn img") || teamTrigger.querySelector("img"),
    };
    if (typeof navOpenTeam === "function") return navOpenTeam(tid, lg, opts);
    if (typeof ensureTeamModule === "function") return ensureTeamModule().then(() => typeof navOpenTeam === "function" && navOpenTeam(tid, lg, opts));
  }
  // Expand / collapse a football drive's plays completely in place (0ms hitch)
  const driveBtn = e.target.closest("[data-drive]");
  if (driveBtn) {
    const id = driveBtn.dataset.drive;
    const item = driveBtn.closest(".gv-drive-item");
    if (item) {
      const open = item.classList.toggle("open");
      driveBtn.setAttribute("aria-expanded", String(open));
      open ? ui.openDrives.add(id) : ui.openDrives.delete(id);
      requestAnimationFrame(() => updatePins(true));
      setTimeout(() => updatePins(true), 220);
    }
    return;
  }
  // Sortable box score column header: patch ONLY the box score wrapper in place
  const sortTh = e.target.closest("[data-box-sort]");
  if (sortTh && summary) {
    const raw = sortTh.dataset.boxSort;
    const lastColon = raw.lastIndexOf(":");
    const key = raw.slice(0, lastColon), col = Number(raw.slice(lastColon + 1));
    if (ui.boxSort && ui.boxSort.key === key && ui.boxSort.col === col) {
      ui.boxSort = ui.boxSort.dir === "desc" ? { key, col, dir: "asc" } : null;
    } else {
      ui.boxSort = { key, col, dir: "desc" };
    }
    const wrap = gameView.querySelector(".gv-box-wrap");
    if (wrap) {
      const lefts = [...wrap.querySelectorAll(".gv-scroll")].map((el) => el.scrollLeft);
      wrap.outerHTML = boxTile(summary);
      const nextWrap = gameView.querySelector(".gv-box-wrap");
      if (nextWrap) {
        fitBoxNames();
        syncSegBars(false, nextWrap);
        const scrollers = [...nextWrap.querySelectorAll(".gv-scroll")];
        scrollers.forEach((el, i) => { el.scrollLeft = lefts[i] || 0; });
        scrollFadesAll(scrollers);
      }
      return;
    }
    return renderGame();
  }
  const tabBtn = e.target.closest("[data-tab]");
  if (tabBtn) {
    const key = tabBtn.dataset.tab;
    if (tabPick === key || (!tabPick && tabBtn.classList.contains("on"))) return;
    if (switchTabFast(key)) return;
    tabPick = key;
    toTabStart = pin.tabs;
    animateSeg = true;
    return renderGame();
  }
  const b = e.target.closest("[data-box], [data-period], [data-scoring], [data-allplays], [data-hideplays], [data-standings]");
  if (b) {
    // The thumb starts sliding this frame; what it picked is drawn the next,
    // so the slide never waits on the redraw (it starts the moment you tap)
    const segBar = b.closest(".gv-segbar");
    if (segBar && b.classList.contains("gv-seg")) {
      segBar.querySelectorAll(".gv-seg").forEach((btn) => btn.classList.toggle("on", btn === b));
      syncSegBars(true, segBar.parentElement || gameView);
      const id = openId;
      return afterPaint(() => { if (openId === id) applySegChoice(b); });
    }
    return applySegChoice(b);
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act && openId) {
    const id = openId;
    if (act === "pin") {
      pins.has(id) ? (pins.delete(id), heldPins.delete(id)) : pins.add(id);
      savePins();
      // (Favorites opens, as pinning on a card does: the game is there when you go back)
      if (pins.has(id) && collapsed.delete("favorites")) try { localStorage.setItem("collapsed", JSON.stringify([...collapsed])); } catch {}
    } else {
      spoiled.has(id) ? spoiled.delete(id) : spoiled.add(id);
      saveSpoiled();
    }
    const on = act === "pin" ? pins.has(id) : spoiled.has(id);
    const label = act === "pin" ? (on ? "Unpin Game" : "Pin Game") : on ? "Show Score" : "Hide Score";
    for (const b of gameView.querySelectorAll(`[data-act="${act}"]`)) {
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on);
      b.setAttribute("aria-label", label);
      b.title = label;
      if (act === "hide") b.innerHTML = on ? EYE : EYE_OFF;
    }
    rerenderInPlace(main.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.closest(".league") || null);
    if (act === "hide") renderGame();
    return;
  }
  if (e.target.closest("[data-unhide]")) {
    spoiled.delete(openId);
    saveSpoiled();
    const card = main.querySelector(`.card[data-id="${openId}"]`);
    if (card) rerenderInPlace(card.closest(".league"));
    renderGame();
  }
});
// (Capture: checked before those menus' own Esc handlers close them, so one
// press never closes a menu and the game together.)
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !openId) return;
  if (typeof isTeamOpen === "function" && isTeamOpen()) return; // (the team page on top: team.js)
  // Something open on top (a menu, the calendar, Settings) closes first
  if (leagueMenuOpen() || !cardMenu.hidden || settingsWanted || cal.classList.contains("open")) return;
  if (navStack.length > 1) return navBack(); // (over a team page: back to it)
  closeGame();
}, true);

// Moving between games: the arrow keys, and a sideways swipe of a finger on
// a phone (not a trackpad's two fingers). ← / → slide the pages over to the game
// before / after; ↑ / ↓ just switch (the side panel's order: each game once,
// collapsed sections skipped).
function stepGame(dir, slide) {
  const ids = gameOrder(), i = ids.indexOf(openId);
  const id = ids[i < 0 ? 0 : i + dir];
  if (!id) return false;
  if (slide || isSheet()) goNeighbor(id, dir);
  else openGame(id);
  if (!isSheet()) main.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  return true;
}
document.addEventListener("keydown", (e) => {
  if (!openId || !/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return;
  if (typeof isTeamOpen === "function" && isTeamOpen()) return;
  if (navStack.length > 1) return; // (over a team page: no stepping to other games)
  if (isSheet() && (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  if (leagueMenuOpen() || !cardMenu.hidden || settingsWanted || cal.classList.contains("open")) return;
  e.preventDefault(); // (not a scroll of the page, nor a change of day)
  if (goBusy) return;
  stepGame(e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1, e.key === "ArrowLeft" || e.key === "ArrowRight");
});

// Trackpad (700px and up, a game open beside the side panel): a two-finger
// swipe sideways moves the open game over and the one before / after in
// beside it, following the fingers (cards.js turns the wheel steps into a
// drag); let go past a fifth of the way, or flick, and it glides on to it,
// else back. Past the first / last game it only stretches a little.
let gw = null; // the swipe: { n: neighbors, w, dir, x }
const gwX = (dx) => {
  const id = dx < 0 ? gw.n.next : gw.n.prev;
  return id ? Math.max(-gw.w, Math.min(gw.w, dx)) : 0; // (no game there: it stays put)
};
wheelSwipers.push({
  claim: (e) => !!openId && !isSheet() && navStack.length <= 1 && !(typeof isTeamOpen === "function" && isTeamOpen())
    && !leagueMenuOpen() && cardMenu.hidden && !settingsWanted && !cal.classList.contains("open")
    && !e.target.closest?.(".settings, .cal, .league-menu, .card-menu"),
  start() {
    if (goPending) finishGoNeighbor(); // (still gliding from the last one: it lands)
    clearTimeout(snapTimer);
    snapTimer = 0;
    clearSheetTransforms();
    gw = { n: sheetNeighbors(), w: gameView.offsetWidth + 12, dir: 0, x: 0 };
    document.body.classList.add("gv-sliding", "gv-drag");
  },
  move(dx) {
    if (!gw) return;
    const dir = dx < 0 ? 1 : -1, id = dir === 1 ? gw.n.next : gw.n.prev;
    if (dir !== gw.dir) {
      gw.dir = dir;
      if (id) { preloadGame(id); renderNeighbors(dir); } // (the game coming in, drawn beside)
    }
    gw.x = gwX(dx);
    setSheetProp("--gv-dx", `${gw.x}px`);
  },
  end(dx, vx) {
    const s = gw;
    gw = null;
    if (!s) return;
    const dir = dx < 0 ? 1 : -1, id = dir === 1 ? s.n.next : s.n.prev;
    const flick = Math.abs(vx) > 0.18 && Math.sign(vx) === Math.sign(dx) && Math.abs(dx) > 12;
    if (id && openId && (Math.abs(dx) > (s.w - 12) * 0.22 || flick)) {
      goNeighbor(id, dir, vx, s.x);
      main.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
      return;
    }
    // Back into place, at the fingers' speed if they were going that way
    const pageV = id ? Math.abs(vx) : 0;
    const { ms, ease } = glideTiming(Math.abs(s.x), pageV * (Math.sign(vx) === -Math.sign(s.x) ? 1 : 0), 200, 340);
    const tr = ms ? `transform ${ms}ms ${ease}, clip-path ${ms}ms ${ease}` : "none";
    for (const el of sheetPanels) el.style.transition = tr;
    document.body.classList.remove("gv-drag");
    setSheetProp("--gv-dx", "0px");
    snapTimer = setTimeout(() => {
      snapTimer = 0;
      clearSheetTransforms();
      document.body.classList.remove("gv-sliding");
      if (!isSheet()) deskNeighborsLater(); // (the side pages stay, clipped away, for the next swipe)
    }, ms + 40);
  },
});

document.addEventListener("keydown", (e) => {
  if (!openId || e.key !== "[" || isSheet()) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  e.preventDefault();
  toggleSidePanel();
});

// A fresh page starts with no game open: drop a game left in this history
// entry by a reload, and an old address with ?game=… in it (from before)
if (history.state?.game || location.search.includes("game=")) history.replaceState(null, "", location.pathname);

// Motion is on (not "reduce motion", page showing)
const canAnimate = () => !reducedMotion() && !document.hidden;
// A list opening or closing: its height eases from `from` to `to` (its
// height now, by default), so what's under it moves smoothly instead of
// jumping. Returns the animation, or null when there's nothing to move.
function easeHeight(el, from, to = el.offsetHeight, ms = 340) {
  if (!canAnimate() || Math.abs(to - from) < 2) return null;
  el.style.overflow = "hidden";
  const anim = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: ms, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  const done = () => { el.style.overflow = ""; };
  anim.finished.then(done, done);
  return anim;
}
// A segmented control's (or a plays button's) pick: only the part it changes
// is redrawn, in place, when it can be (no full-page rebuild)
function applySegChoice(b) {
  if (b.dataset.box) {
    if (ui.boxSide === b.dataset.box) return;
    ui.boxSide = b.dataset.box;
    const wrap = gameView.querySelector(".gv-box-wrap");
    const bodyBox = wrap?.querySelector(".gv-box-body");
    if (bodyBox && summary) {
      const tmp = document.createElement("div");
      tmp.innerHTML = boxTile(summary);
      const freshBody = tmp.querySelector(".gv-box-body");
      if (freshBody) {
        bodyBox.innerHTML = freshBody.innerHTML;
        fitBoxNames();
        fadeIn(bodyBox); // (like Playoffs / Division: the new team's box fades in)
        scrollFadesAll(bodyBox.querySelectorAll(".gv-scroll"));
        return;
      }
    }
    animateSeg = false;
    return renderGame();
  }
  if (b.dataset.standings) {
    if (standingsView[openLeague] === b.dataset.standings) return;
    standingsView[openLeague] = b.dataset.standings;
    // (the scoreboard's standings for this league follow: just its tables,
    // swapped in place; nothing else behind the game is redrawn)
    window.standingsViewChanged?.(openLeague);
    const grid = b.closest(".gv-standings-grid");
    if (grid && summary) {
      const tmp = document.createElement("div");
      tmp.innerHTML = standingsTiles(summary).join("");
      const freshTiles = [...tmp.querySelectorAll(".gv-standings-grid > .gv-tile")];
      if (freshTiles.length) {
        // Division is much shorter than Playoffs: room is held under it, so
        // the page stays exactly where it is instead of jumping up
        const done = holdScrollHeight(gvBody());
        grid.querySelectorAll(":scope > .gv-tile").forEach((el) => el.remove());
        grid.classList.toggle("one", freshTiles.length < 2);
        grid.append(...freshTiles);
        syncStandings();
        scrollFadesAll(grid.querySelectorAll(".gv-scroll"));
        done();
        updatePins(true);
        freshTiles.forEach((t) => fadeIn(t));
        return;
      }
    }
    animateSeg = false;
    return renderGame();
  }
  if (b.dataset.period) { ui.period = b.dataset.period; ui.allPlays = false; }
  if ("scoring" in b.dataset) {
    ui.scoringOnly = !ui.scoringOnly;
    b.classList.toggle("on", ui.scoringOnly);
  }
  if ("allplays" in b.dataset) ui.allPlays = true;
  if ("hideplays" in b.dataset) ui.allPlays = false;
  // Patch ONLY the Play-By-Play tile in place so the sticky header & bar stay locked
  const playsCard = b.closest(".gv-tile") || b.closest(".gv-plays-bar")?.nextElementSibling;
  if (playsCard && summary && (b.dataset.period || "scoring" in b.dataset || "allplays" in b.dataset || "hideplays" in b.dataset)) {
    playStreamId++; // cancel any in-flight chunked append
    const league = LEAGUES[openLeague];
    const list = filteredPlays(summary);
    const curBody = playsCard.querySelector(".gv-plays, .gv-empty");
    if (curBody) {
      const FIRST_BATCH = ui.allPlays ? Math.min(list.length, 60) : Math.min(list.length, 15);
      const growing = "allplays" in b.dataset, shrinking = "hideplays" in b.dataset;
      const fromH = curBody.offsetHeight;
      let nextBody;
      if (FIRST_BATCH) {
        nextBody = document.createElement("ol");
        nextBody.className = "gv-plays";
        nextBody.innerHTML = renderPlayRows(summary, league, list, 0, FIRST_BATCH);
      } else {
        nextBody = document.createElement("p");
        nextBody.className = "gv-empty";
        nextBody.textContent = "No plays";
      }
      // Hide Plays: the long list keeps its rows while it shrinks to the
      // first ones (the same rows), then the short list takes its place
      // A very long list (more than a screen and a half to close) would race
      // past: instead the Hide Plays button stays under your finger and the
      // short list fades in around it
      let shrinkOld = shrinking && curBody.tagName === "OL" && nextBody.tagName === "OL" && canAnimate();
      if (shrinkOld) {
        curBody.after(nextBody);
        const toH = nextBody.offsetHeight;
        nextBody.remove();
        if (fromH - toH > innerHeight * 1.5) shrinkOld = false;
        else {
          const sid = playStreamId;
          const anim = easeHeight(curBody, fromH, toH);
          const swap = () => { if (playStreamId === sid && curBody.isConnected) { curBody.replaceWith(nextBody); updatePins(true); } };
          anim ? anim.finished.then(swap, () => {}) : swap();
        }
      }
      if (!shrinkOld) {
        const btn = shrinking ? playsCard.querySelector(".gv-more-wrap") : null;
        const btnTop = btn?.getBoundingClientRect().top;
        curBody.replaceWith(nextBody);
        const body = gvBody();
        if (btn && body && btnTop > 0 && btnTop < innerHeight) body.scrollTop += btn.getBoundingClientRect().top - btnTop;
        if (shrinking) fadeIn(nextBody);
      }
      const curMore = playsCard.querySelector(".gv-more-wrap");
      if (list.length > 15) {
        const btnHtml = ui.allPlays
          ? `<button class="gv-more" data-hideplays>Hide Plays</button>`
          : `<button class="gv-more" data-allplays>Show All ${list.length} Plays</button>`;
        if (curMore) curMore.innerHTML = btnHtml;
        else {
          const wrap = document.createElement("div");
          wrap.className = "gv-more-wrap";
          wrap.innerHTML = btnHtml;
          nextBody.after(wrap);
        }
      } else if (curMore) {
        curMore.remove();
      }
      playsCard.classList.toggle("gv-tile-plays", FIRST_BATCH > 0);
      playsCard.classList.toggle("gv-has-more", list.length > 15);
      // Show All Plays: the list grows open (the rest stream in once it has)
      const grow = growing ? easeHeight(nextBody, fromH) : null;
      if (!growing && !shrinking) fadeIn(nextBody); // (another period, scoring only: fades in, like Playoffs / Division)
      if (ui.allPlays && FIRST_BATCH < list.length) {
        const sid = playStreamId;
        const stream = () => { if (playStreamId === sid) streamRemainingPlays(nextBody, summary, league, list, FIRST_BATCH); };
        grow ? grow.finished.then(stream, stream) : stream();
      }
      updatePins(true);
      return;
    }
  }
  animateSeg = false;
  return renderGame();
}

// The games on screen once this module is in (then after each redraw: app.js)
preloadVisibleSoon(50);
