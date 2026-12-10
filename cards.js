// ESPN events → game objects → card HTML (used by app.js).

const ESPN = "https://site.api.espn.com/apis/site/v2/sports";

// ---------- toggle thumbs: one slide, on the compositor ----------
// The filters' bubble, every segmented thumb and the tabs' underline slide
// from where they are to box { x, y, w } (px in their bar). The size and place
// jump to the end at once (--x / --y / --w); a transform-only animation
// (translate + scaleX from the left edge) carries the thumb there from where
// it was. Transforms run off the main thread, so the redraw that follows a
// pick (a frame later) can't stall the slide the way animating width did.
// from: where it was, when the thumb is a new element (a redraw); a thumb
// caught mid-slide always starts from the spot it's at.
const TOGGLE_SLIDE_MS = 300, TOGGLE_SLIDE_EASE = "cubic-bezier(0.25, 0.8, 0.25, 1)"; // (= --toggle-slide)
const slideReduced = matchMedia("(prefers-reduced-motion: reduce)");
function thumbNow(el) {
  const box = el._box;
  if (!box) return null;
  if (!el._slide) return box;
  const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
  return { x: m.e, y: m.f, w: box.w * m.a };
}
function slideThumb(el, to, animate = true, from = null) {
  const y = to.y ?? 0;
  const at = animate && !slideReduced.matches && !document.hidden ? (thumbNow(el) || from) : null;
  if (el._slide) { el._slide.cancel(); el._slide = null; }
  el._box = { x: to.x, y, w: to.w };
  el.style.setProperty("--x", `${to.x}px`);
  if (to.y !== undefined) el.style.setProperty("--y", `${y}px`);
  el.style.setProperty("--w", `${to.w}px`);
  if (to.h !== undefined) el.style.setProperty("--h", `${to.h}px`);
  if (!at || !to.w || (Math.abs(at.x - to.x) < 0.5 && Math.abs((at.y ?? y) - y) < 0.5 && Math.abs(at.w - to.w) < 0.5)) return;
  const anim = el.animate([
    { transform: `translate3d(${at.x}px, ${at.y ?? y}px, 0) scaleX(${at.w / to.w})` },
    { transform: `translate3d(${to.x}px, ${y}px, 0)` },
  ], { duration: TOGGLE_SLIDE_MS, easing: TOGGLE_SLIDE_EASE });
  el._slide = anim;
  anim.onfinish = () => { if (el._slide === anim) el._slide = null; };
}

// ---------- settings (gear menu): which leagues show, their order, favorite teams ----------
// Saved per browser.
//   leagues:   leagues turned on
//   order:     all leagues in your order (drag in settings) — tab + All section order
//   favorites: [{ league, id }] in your order (drag in settings) — first = shown first.
//              ESPN team ids, since codes repeat in college.
// Defaults: every league on in the standard order; no default favorites.
const LEAGUE_ORDER = ["nba", "nfl", "mlb", "ncaab", "ncaaf", "ufc"];
const DEFAULT_SETTINGS = {
  leagues: [...LEAGUE_ORDER],
  order: [...LEAGUE_ORDER],
  favorites: [],
};
let SETTINGS = loadSettings();
function loadSettings() {
  let s;
  try { s = JSON.parse(localStorage.getItem("settings")); } catch {}
  if (!s || !Array.isArray(s.leagues)) return structuredClone(DEFAULT_SETTINGS);
  // older saves kept favorites per league ({ nba: ["9"] }) — turn into one list
  if (!Array.isArray(s.favorites)) {
    s.favorites = LEAGUE_ORDER.flatMap((k) => (s.favorites?.[k] || []).map((id) => ({ league: k, id })));
  }
  s.leagues = s.leagues.filter((k) => LEAGUE_ORDER.includes(k));
  if (!s.leagues.length) s.leagues = [...LEAGUE_ORDER];
  const order = (Array.isArray(s.order) ? s.order : []).filter((k) => LEAGUE_ORDER.includes(k));
  s.order = [...order, ...LEAGUE_ORDER.filter((k) => !order.includes(k))];
  // Never reordered (still the old default, UFC 4th): use the new default, UFC last
  if (s.order.join() === "nba,nfl,mlb,ufc,ncaab,ncaaf") s.order = [...LEAGUE_ORDER];
  return s;
}
function saveSettings() {
  try { localStorage.setItem("settings", JSON.stringify(SETTINGS)); } catch {}
}
// Position in your favorites list (0 = first), or Infinity if not a favorite
function favoriteRank(leagueKey, teamId) {
  const i = SETTINGS.favorites.findIndex((f) => f.league === leagueKey && f.id === String(teamId));
  return i < 0 ? Infinity : i;
}
const isFavorite = (leagueKey, teamId) => favoriteRank(leagueKey, teamId) !== Infinity;

// periods + periodPrefix: how live periods are labeled ("Q3", "H2"); later ones are OT.
// innings: baseball — use ESPN's own text ("Top 5th", "Final/10").
// top25: only games with at least one ranked team (college) — or a team you follow.
// query: extra scoreboard parameters (college: every Division I / FBS game, so
//   unranked teams you follow can show up; the Top 25 filter happens here).
// fights: UFC — one ESPN event is a fight night with many fights.
const LEAGUES = {
  nba: {
    key: "nba",
    name: "NBA",
    api: `${ESPN}/basketball/nba/scoreboard`,
    // ESPN uses 2–4 letter codes for some NBA teams; normalize to 3.
    abbr: { GS: "GSW", NY: "NYK", NO: "NOP", SA: "SAS", UTAH: "UTA", WSH: "WAS" },
    periods: 4, periodPrefix: "Q",
  },
  nfl: {
    key: "nfl",
    name: "NFL",
    api: `${ESPN}/football/nfl/scoreboard`,
    abbr: { WSH: "WAS" },
    periods: 4, periodPrefix: "Q",
  },
  mlb: {
    key: "mlb",
    name: "MLB",
    api: `${ESPN}/baseball/mlb/scoreboard`,
    abbr: {},
    innings: true,
  },
  ufc: {
    key: "ufc",
    name: "UFC",
    api: `${ESPN}/mma/ufc/scoreboard`,
    fights: true,
  },
  ncaab: {
    key: "ncaab",
    name: "NCAAB",
    title: "Men's College Basketball", // section header in All (the tab says NCAAB)
    api: `${ESPN}/basketball/mens-college-basketball/scoreboard`,
    query: "groups=50&limit=400",
    abbr: {},
    periods: 2, periodPrefix: "H",
    top25: true,
  },
  ncaaf: {
    key: "ncaaf",
    name: "NCAAF",
    title: "Men's College Football",
    api: `${ESPN}/football/college-football/scoreboard`,
    query: "groups=80&limit=300",
    abbr: {},
    periods: 4, periodPrefix: "Q",
    untimedOT: true, // college overtime has no game clock (each team gets a possession)
    top25: true,
  },
};

// ---------- logo sizing ----------
// ESPN logos all fill 92% of their image along the longest side, so round
// logos (Warriors, Nuggets) look big and wide/short ones (Thunder, Pelicans)
// look small. Each logo below is scaled so the box around its visible artwork
// has about the same area as a round logo's, but at most 1.25× the logo slot
// wide and 1.1× tall. Measured from the actual images (alpha > 40) on
// 2026-11-27. CSS transform doesn't affect layout, so team names don't move.
// Teams not listed (and other leagues) are full-size (scale 1).
const LOGO_SCALE = {
  nba: {
    chi: 1.06, cle: 1.08, hou: 1.15, ind: 1.04, lal: 1.28, mem: 1.02, mia: 1.03,
    mil: 1.15, no: 1.36, ny: 1.11, okc: 1.32, orl: 1.17, phi: 1.1, phx: 1.09,
    por: 1.05, sac: 1.07, sa: 1.1, utah: 1.21,
  },
  nfl: {
    ari: 1.03, atl: 1.03, bal: 1.36, buf: 1.22, car: 1.36, cin: 1.19, cle: 1.14,
    dal: 1.03, den: 1.3, det: 1.15, gb: 1.24, hou: 1.05, ind: 1.02, jax: 1.16,
    kc: 1.24, lv: 1.03, lac: 1.35, lar: 1.18, mia: 1.12, min: 1.13, ne: 1.35,
    no: 1.11, nyg: 1.13, nyj: 1.36, phi: 1.21, sf: 1.29, sea: 1.35, tb: 1.06,
    wsh: 1.34,
  },
};
// ESPN's logos are 500px images (~80 KB each) shown at about 30px. ESPN's image
// resizer serves the same logo at 96px (~8 KB), still sharp on a 3× iPhone screen.
// Team logos come in two variants: ESPN's dark-background ones (500-dark), so
// dark crests (Rams, Michigan State, Yankees, Dodgers…) stay visible on dark,
// and the standard ones (500) for light mode. smallLogo picks the variant for
// the current mode; fixLogos switches the logos already on the page (and
// ones rendered from data cached under the other mode) when it changes.
const darkMissing = new Set(); // paths whose /500-dark/ variant 404'd
const LOGO_VARIANT = /(\/teamlogos\/(?:nba|nfl|mlb|ncaa))\/500(?:-dark)?\//;
const lightMode = () => /^(light|dim)$/.test(document.documentElement.dataset.mode); // (Dim is a darker light mode)
function smallLogo(url) {
  const m = /^https:\/\/a\.espncdn\.com(\/i\/[^?]+\.png)$/.exec(url || "");
  if (!m) return url || "";
  const std = m[1].replace(LOGO_VARIANT, "$1/500/");
  const darkPath = std.replace(LOGO_VARIANT, "$1/500-dark/");
  const path = lightMode() || darkMissing.has(darkPath) ? std : darkPath;
  return `https://a.espncdn.com/combiner/i?img=${path}&w=96&h=96`;
}
// The variant a logo should be: dark in dark mode, and in a part that stays
// dark in light mode (.scheme-dark: the phone team page on its team colors)
function fixLogo(img) {
  const src = img.getAttribute("src") || "";
  if (!LOGO_VARIANT.test(src)) return;
  const dark = !lightMode() || !!img.closest(".scheme-dark");
  const std = src.replace(LOGO_VARIANT, "$1/500/");
  const m = /[?&]img=([^&]+)/.exec(std);
  const darkSrc = std.replace(LOGO_VARIANT, "$1/500-dark/");
  const want = dark && !(m && darkMissing.has(decodeURIComponent(m[1]).replace(LOGO_VARIANT, "$1/500-dark/"))) ? darkSrc : std;
  if (want !== src) img.src = want;
}
function fixLogos(root = document) {
  for (const img of root.querySelectorAll('img[src*="/teamlogos/"]')) fixLogo(img);
}
// Anything added later (a re-render from cached data, a team page) gets the
// right variant too: checked as it's added, before it has loaded
new MutationObserver((records) => {
  for (const r of records) for (const n of r.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.tagName === "IMG") fixLogo(n);
    else if (n.firstElementChild) fixLogos(n);
  }
}).observe(document.documentElement, { childList: true, subtree: true });
function logoScale(url) {
  const m = /teamlogos\/(\w+)\/500(?:-dark)?\/scoreboard\/(\w+)\.png/.exec(url || "");
  return (m && LOGO_SCALE[m[1]]?.[m[2]]) || measuredScale.get(url) || 1;
}

// College has hundreds of teams, so instead of a table, each college logo is
// measured in the browser when it loads (same rule as above) and persisted in
// localStorage so later reloads render it at the right size with zero pop.
const measuredScale = new Map(); // logo URL → scale
try {
  const savedScales = JSON.parse(localStorage.getItem("logoScale") || "null");
  if (savedScales && typeof savedScales === "object") {
    for (const [k, v] of Object.entries(savedScales)) if (typeof v === "number") measuredScale.set(k, v);
  }
} catch {}
let scaleSaveTimer = 0;
function saveMeasuredScales() {
  clearTimeout(scaleSaveTimer);
  scaleSaveTimer = setTimeout(() => {
    try { localStorage.setItem("logoScale", JSON.stringify(Object.fromEntries(measuredScale))); } catch {}
  }, 400);
}
let measureCanvas = null, measureCtx = null;
function scaleForArtwork(w, h) { // w, h = visible artwork as a fraction of the image
  const s = Math.sqrt((0.92 * 0.92) / (w * h));
  return Math.max(1, Math.min(s, 1.25 / w, 1.1 / h));
}
function measureLogo(img) {
  let scale = measuredScale.get(img.src);
  if (scale === undefined) {
    try {
      const N = 48; // a 48×48 sample is fast and plenty to find the artwork's edges
      if (!measureCanvas) {
        measureCanvas = document.createElement("canvas");
        measureCanvas.width = measureCanvas.height = N;
        measureCtx = measureCanvas.getContext("2d", { willReadFrequently: true });
      }
      measureCtx.clearRect(0, 0, N, N);
      measureCtx.drawImage(img, 0, 0, N, N);
      const px = measureCtx.getImageData(0, 0, N, N).data;
      let x0 = N, y0 = N, x1 = -1, y1 = -1;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        if (px[(y * N + x) * 4 + 3] > 40) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
      scale = x1 < 0 ? 1 : +scaleForArtwork((x1 - x0 + 1) / N, (y1 - y0 + 1) / N).toFixed(2);
    } catch {
      scale = 1; // image couldn't be read (no CORS) — leave it as is
    }
    measuredScale.set(img.src, scale);
    saveMeasuredScales();
  }
  img.closest(".team")?.style.setProperty("--logo-scale", scale);
}
// Image load events don't bubble, so listen in the capture phase.
document.addEventListener("load", (e) => {
  if (e.target.tagName === "IMG" && e.target.matches(".card.college .team img")) measureLogo(e.target);
}, true);

// Game is off: no score, card dimmed, sorted last.
// A touch on something that scrolls sideways itself (a standings or stats
// table, a long note) that has more to show: a drag the way it can still move
// is its own, not a page swipe (league swipe, sheet swipe, swipe back). The
// page's swipe starts only when the table has nothing left that way:
//  - its first (or last) column is fully showing: no fade at that edge, and
//    the empty gutter the scroll area keeps past the last column doesn't
//    count as more to show (the same rule the fades use), and
//  - it isn't moving: not scrolled in the last 120ms (a table still coasting
//    is caught by the touch, not swiped past).
// A touch on a box score's or standings' fixed names column counts as a touch
// on its table. A swipe right from the table's start goes back / to the
// previous page, one left from its end to the next; then the table doesn't
// move at all. (app, game, team)
// A touch starting within 24px of the screen's side: in the browser (not the
// home-screen app) that's its own back / forward swipe, so our swipes leave it
// alone (else: two layers back at once). (app, game, team)
const browserEdgeSwipe = (x) => Math.min(x, innerWidth - x) < 24 && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches;
const SIDE_SCROLL_SEL = ".gv-scroll, .gv-segbar-scroll";
const SIDE_SPLIT_SEL = ".gv-box-split, .gv-st-split"; // (fixed names beside the table that scrolls)
const SIDE_SETTLE_MS = 120;
const sideScrolledAt = new WeakMap(); // table → when it last scrolled
document.addEventListener("scroll", (e) => {
  const el = e.target;
  if (el?.nodeType === 1 && el.matches?.(SIDE_SCROLL_SEL)) sideScrolledAt.set(el, e.timeStamp);
}, { capture: true, passive: true });
function sideScroller(target) {
  const split = target.closest?.(SIDE_SPLIT_SEL);
  const el = split ? split.querySelector(".gv-scroll") : target.closest?.(SIDE_SCROLL_SEL);
  return el && el.scrollWidth > el.clientWidth + 1 ? el : null;
}
// How far it can still go each way, in px: its content (the first / last
// column) not yet showing. Not counted: the padding at its ends (the gutter
// that lets the last column clear the fade).
function sideRoom(el) {
  const cs = getComputedStyle(el);
  const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
  return { left: el.scrollLeft - padL, right: el.scrollWidth - el.clientWidth - el.scrollLeft - padR };
}
// Does el keep a finger going dx (dx > 0: the finger goes right, so the
// content goes right and needs room on its left)? Yes while it's moving, or
// has columns still out of view that way
function sideScrollsToward(el, dx) {
  if (!el) return false;
  if (performance.now() - (sideScrolledAt.get(el) ?? -Infinity) < SIDE_SETTLE_MS) return true;
  const room = sideRoom(el);
  return (dx > 0 ? room.left : room.right) > 1;
}
// ---------- Trackpad: a two-finger swipe sideways ----------
// A trackpad sends a swipe as wheel events (deltaX), not touches, so this
// turns them into the same drag a finger makes: the page follows the fingers
// one to one, and letting go glides it to the next page (or back), at the
// fingers' speed. Whoever claims the swipe moves the pages: the leagues
// (app.js) or, with a game open beside the side panel, the games (game.js).
// Each swiper: { claim(e, dx) → true to take it, start(), move(dx), end(vx) }
// (dx: how far the fingers went, px, + to the right; vx: px/ms on letting go).
// macOS has no "fingers lifted" event: after they lift it keeps sending the
// swipe's momentum, each a little smaller than the last. The first run of
// shrinking steps is taken as the lift; the rest of the momentum is swallowed
// (the glide carries on for it) until a new swipe shows up as steps that grow.
const wheelSwipers = [];
let wheelSwiped = false;     // a trackpad swipe has been used here (app.js draws the pages beside ahead of time from then on)
const WHEEL_IDLE_MS = 120;   // no steps for this long: the swipe is over (no momentum: a mouse's Shift + wheel, some trackpads)
let wg = null;               // the swipe: { mode: "wait" | "swipe" | "pass" | "tail", … }
let wgTimer = 0;
const wheelPx = (e, d) => d * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerWidth : 1);
function wheelRelease(vx) {
  const { h, dx, last } = wg;
  wg = { mode: "tail", last, rise: 0 };
  h.end(dx, vx);
}
function wheelIdle() {
  if (wg?.mode === "swipe") wheelRelease(0); // (held still, then lifted: no flick)
  wg = null;
}
document.addEventListener("wheel", (e) => {
  if (e.ctrlKey) return; // (a pinch: zoom)
  const x = wheelPx(e, e.deltaX), y = wheelPx(e, e.deltaY), ax = Math.abs(x), ay = Math.abs(y);
  clearTimeout(wgTimer);
  wgTimer = setTimeout(wheelIdle, WHEEL_IDLE_MS);
  if (wg?.mode === "tail") {
    wg.rise = ax > wg.last + 1 ? wg.rise + 1 : 0;
    wg.last = ax;
    if (wg.rise < 2) { if (ax >= ay) e.preventDefault(); return; }
    wg = null; // (growing again: fingers are back on, a new swipe)
  }
  if (wg?.mode === "pass") return; // (a scroll, or a table's own sideways scroll: until it stops)
  if (!wg) wg = { mode: "wait", sx: 0, sy: 0 };
  if (wg.mode === "wait") {
    // The first few px decide, like a finger's: mostly sideways, and nothing
    // under the pointer that scrolls that way itself
    wg.sx += x;
    wg.sy += y;
    if (Math.hypot(wg.sx, wg.sy) < 6) { if (ax > ay) e.preventDefault(); return; }
    const dx = -wg.sx;
    const h = Math.abs(wg.sx) > 1.2 * Math.abs(wg.sy) && !sideScrollsToward(sideScroller(e.target), dx) && wheelSwipers.find((s) => s.claim(e, dx));
    if (!h) return void (wg = { mode: "pass" });
    wheelSwiped = true;
    wg = { mode: "swipe", h, dx, samples: [{ x: dx, t: e.timeStamp }], last: ax, falls: 0 };
    e.preventDefault();
    h.start();
    h.move(dx);
    return;
  }
  e.preventDefault(); // (ours: no scroll, and not the browser's back / forward)
  wg.dx -= x;
  wg.samples.push({ x: wg.dx, t: e.timeStamp });
  if (wg.samples.length > 12) wg.samples.shift();
  wg.falls = ax < wg.last ? wg.falls + 1 : ax > wg.last ? 0 : wg.falls;
  wg.last = ax;
  wg.h.move(wg.dx);
  if (wg.falls >= 4 && ax > 0) {
    // The fingers lifted (the momentum began): their speed over the last ~80ms
    const s = wg.samples, now = s[s.length - 1], then = s.find((p) => now.t - p.t <= 80) || s[0];
    wheelRelease(now.t > then.t ? (now.x - then.x) / (now.t - then.t) : 0);
  }
}, { passive: false });

// (dx left out: does it scroll sideways at all)
function ownSideScroll(target, dx) {
  const el = sideScroller(target);
  return dx === undefined ? !!el : sideScrollsToward(el, dx);
}
// A mouse can't scroll sideways without a tilt wheel or Shift, and the page
// hides its scrollbars. So: while the pointer is over a table that scrolls
// sideways, a thin bar shows under its visible part, with the thumb's place
// and size (what's in view, of all of it); drag it, or click the track. One
// bar for the whole page, floating (it takes no room, so nothing moves when
// it shows). Mouse only: a finger scrolls the table itself. The tables' edge
// fades (game.css) say there's more; this says where.
const hbar = document.createElement("div");
hbar.className = "hbar";
hbar.setAttribute("aria-hidden", "true");
hbar.innerHTML = "<i></i>";
document.body.append(hbar);
const hbarThumb = hbar.firstChild;
const HBAR_INSET = 4; // (from the table's sides)
const HBAR_H = 8;     // (its height: the thumb is half, centered)
let hbarEl = null;    // the table it's for
let hbarRaf = 0;
let hbarDrag = null;  // { grab }: where on the thumb the pointer holds it
function hbarGeometry() {
  const el = hbarEl;
  if (!el?.isConnected) return null;
  const room = el.scrollWidth - el.clientWidth;
  if (room <= 1) return null;
  const r = el.getBoundingClientRect();
  // (a long table: the bar sits at the bottom of what's in view, not of the table)
  const view = el.closest(".gv-body, .tp-body")?.getBoundingClientRect();
  const top = view ? view.top : 0, bottom = view ? view.bottom : innerHeight;
  const y = Math.min(r.bottom, bottom) - HBAR_H - 2;
  if (r.top > bottom - HBAR_H || r.bottom < top + HBAR_H || y < r.top) return null;
  const w = r.width - 2 * HBAR_INSET;
  const thumb = Math.max(24, w * el.clientWidth / el.scrollWidth);
  return { left: r.left + HBAR_INSET, y, w, thumb, room, x: (w - thumb) * (el.scrollLeft / room) };
}
function placeHBar() {
  hbarRaf = 0;
  const g = hbarGeometry();
  hbar.classList.toggle("on", !!g);
  if (!g) return;
  hbar.style.transform = `translate(${g.left}px, ${g.y}px)`;
  hbar.style.width = `${g.w}px`;
  hbarThumb.style.width = `${g.thumb}px`;
  hbarThumb.style.transform = `translateX(${g.x}px)`;
}
const queueHBar = () => { if (!hbarRaf) hbarRaf = requestAnimationFrame(placeHBar); };
function hbarTo(clientX) {
  const g = hbarGeometry();
  if (!g || !hbarDrag) return;
  const x = clientX - g.left - hbarDrag.grab; // (the thumb's left edge now)
  hbarEl.scrollLeft = Math.max(0, Math.min(g.room, x / Math.max(1, g.w - g.thumb) * g.room));
}
document.addEventListener("pointerover", (e) => {
  if (e.pointerType !== "mouse" || hbarDrag) return;
  if (e.target.closest?.(".hbar")) return; // (moving onto the bar: it stays)
  const el = e.target.closest?.(".gv-scroll") || null;
  if (el === hbarEl) return;
  hbarEl = el;
  queueHBar();
}, { passive: true });
document.addEventListener("scroll", () => { if (hbarEl) queueHBar(); }, { capture: true, passive: true });
addEventListener("resize", () => { if (hbarEl) queueHBar(); }, { passive: true });
hbar.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || e.button !== 0) return;
  const g = hbarGeometry();
  if (!g) return;
  const onThumb = e.clientX >= g.left + g.x && e.clientX <= g.left + g.x + g.thumb;
  hbarDrag = { grab: onThumb ? e.clientX - (g.left + g.x) : g.thumb / 2 }; // (the track: its middle under the pointer)
  hbar.setPointerCapture(e.pointerId);
  hbar.classList.add("drag");
  hbarTo(e.clientX);
  e.preventDefault(); // (no text selected along the way)
});
hbar.addEventListener("pointermove", (e) => { if (hbarDrag) hbarTo(e.clientX); });
const endHBarDrag = (e) => {
  if (!hbarDrag) return;
  hbarDrag = null;
  hbar.classList.remove("drag");
  // (where the pointer is now decides whether it stays: over the table or not)
  const under = document.elementFromPoint(e.clientX, e.clientY);
  hbarEl = under?.closest?.(".gv-scroll") || (under?.closest?.(".hbar") ? hbarEl : null);
  queueHBar();
};
hbar.addEventListener("pointerup", endHBarDrag);
hbar.addEventListener("pointercancel", endHBarDrag);

// Drag to scroll, by a table's edges: over the outer EDGE_W of a table that
// scrolls sideways (where its edge fades are), the cursor becomes a hand;
// press and drag to pull the table along. Only the edges, so the middle keeps
// its text selection and links. Mouse only (a finger scrolls it already).
const EDGE_W = 40; // (the edge fades' width: game.css .gv-scroll.fade-l / fade-r)
let edgeEl = null;   // the table whose edge the pointer is over
let edgeDrag = null; // { el, x, left, moved }
function edgeOf(e) {
  const el = e.target.closest?.(".gv-scroll");
  if (!el || el.scrollWidth - el.clientWidth <= 1) return null;
  const r = el.getBoundingClientRect();
  const x = e.clientX - r.left;
  return x < EDGE_W || x > r.width - EDGE_W ? el : null;
}
function setEdge(el) {
  if (el === edgeEl) return;
  edgeEl?.classList.remove("drag-edge");
  edgeEl = el;
  edgeEl?.classList.add("drag-edge");
}
document.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse") return;
  if (edgeDrag) {
    const dx = e.clientX - edgeDrag.x;
    if (Math.abs(dx) > 3) edgeDrag.moved = true;
    edgeDrag.el.scrollLeft = edgeDrag.left - dx;
    return;
  }
  if (!e.buttons) setEdge(edgeOf(e));
}, { passive: true });
document.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || e.button !== 0) return;
  const el = edgeOf(e);
  if (!el) return;
  edgeDrag = { el, x: e.clientX, left: el.scrollLeft, moved: false };
  setEdge(el);
  document.documentElement.classList.add("edge-dragging");
  e.preventDefault(); // (no text selected along the way)
});
const endEdgeDrag = (e) => {
  if (!edgeDrag) return;
  const { moved } = edgeDrag;
  edgeDrag = null;
  document.documentElement.classList.remove("edge-dragging");
  setEdge(e.clientX === undefined ? null : edgeOf(e));
  // (a drag isn't a click: the team or player under where it let go stays shut)
  // (only this release's click: none comes when it lets go off the table, so the guard expires)
  if (moved) {
    const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
    addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", eat, { capture: true }), 0);
  }
};
document.addEventListener("pointerup", endEdgeDrag);
document.addEventListener("pointercancel", endEdgeDrag);

// ---------- team colors, tamed (desktop panels' washes) ----------
// A team's color as a wash behind the text: brought to one muted level
// (OKLCH lightness --wash-l, chroma at most WASH_C), keeping its hue, so every
// team sits at the same weight whatever its colors (a bright yellow, the
// Heat's red, the Nets' black). Near-black / near-white / gray teams come out
// a neutral gray. (game.css .game-view, team.css .team-view)
// The lightness (and a chroma scale) come from the theme: --wash-l / --wash-k
// (scoreboard.css), so the same color works dark (0.36) and light (0.92)
const WASH_C = 0.085, WASH_GRAY = 0.025;
function hexOklch(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const lin = (i) => { const v = parseInt(m[1].slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const r = lin(0), g = lin(2), b = lin(4);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.4285922050 * mm + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * mm - 0.8086757660 * s;
  return { c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}
function tameColor(hex) {
  const o = hexOklch(hex);
  if (!o) return null;
  const c = o.c < WASH_GRAY ? 0 : Math.min(o.c, WASH_C);
  return { c, h: o.h, css: `oklch(var(--wash-l) calc(${c.toFixed(3)} * var(--wash-k)) ${o.h.toFixed(1)})` };
}
const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const alike = (a, b) => a && b && (a.c === 0 && b.c === 0 || a.c > 0 && b.c > 0 && hueGap(a.h, b.h) < 32);
const WASH_NONE = "oklch(var(--wash-l) 0 0)";
// Both sides of a game: when the two colors are alike (two reds, two grays),
// the away side takes its alternate color, if that one tells them apart
function tameMatchup(away, home) {
  let a = tameColor(away?.color);
  const h = tameColor(home?.color);
  if (alike(a, h)) {
    const alt = tameColor(away?.alt);
    if (alt && !alike(alt, h)) a = alt;
  }
  return { away: a?.css || WASH_NONE, home: h?.css || WASH_NONE };
}

const OFF = ["STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_SUSPENDED", "STATUS_FORFEIT"];
// Game is held up: amber status, scores still shown if it already started.
const DELAYED = ["STATUS_DELAYED", "STATUS_RAIN_DELAY"];

const TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const clockTime = (date) => TIME_FMT.format(new Date(date));

// ---------- ESPN events → games ----------
function toGames(events, league) {
  if (league.fights) return (events || []).flatMap(toFights);
  const games = (events || []).map((e) => toGame(e, league));
  return league.top25 ? games.filter((g) => g.away.rank || g.home.rank || g.fav) : games;
}

function toGame(event, league) {
  const comp = event.competitions[0];
  const name = event.status.type.name;
  const phase = OFF.includes(name) ? "off" : event.status.type.state; // pre | in | post | off
  const fix = (a) => league.abbr[a] || a;
  // Live football: who has the ball (the triangle), and the current play
  // ("3rd & 5 · UF 44"). Right after a score ESPN clears possession, so the last
  // play says what's next: touchdown → that team's extra-point try ("AFA PAT",
  // they have the ball); field goal / extra point / 2-pt try → that team kicks
  // off ("FLA Kickoff", nobody has it yet).
  const sit = phase === "in" ? comp.situation : null;
  const codeFor = (id) => {
    const t = comp.competitors.find((x) => String(x.team?.id) === String(id))?.team;
    return t?.abbreviation ? fix(t.abbreviation) : "";
  };
  let possId = sit?.possession || null;
  let play = "";
  if (sit?.shortDownDistanceText && sit?.possessionText) {
    play = `${sit.shortDownDistanceText} · ${sit.possessionText.replace(/^\S+/, fix)}`;
  } else if (sit && !possId && sit.lastPlay) {
    const type = sit.lastPlay.type?.text || "";
    const by = sit.lastPlay.team?.id;
    if (codeFor(by) && /touchdown/i.test(type)) {
      play = `${codeFor(by)} PAT`;
      possId = by;
    } else if (codeFor(by) && /field goal good|extra point|two-point|2pt|conversion/i.test(type)) {
      play = `${codeFor(by)} Kickoff`;
    }
  }
  // Still nothing (timeout, review…)? Keep showing who had it last.
  if (sit) {
    if (possId) lastPossession.set(event.id, possId);
    else if (!play) possId = lastPossession.get(event.id) || null;
  }
  const side = (where) => {
    const c = comp.competitors.find((t) => t.homeAway === where) || {};
    const team = c.team || {};
    const rank = c.curatedRank?.current;
    return {
      // Not decided yet (playoff/bowl/tournament slots): "TBD" + gray circle
      id: team.id ? String(team.id) : "", // (the game page looks up its last 10 games)
      abbr: team.abbreviation ? fix(team.abbreviation) : "TBD",
      fullName: team.displayName || "", // "Missouri Tigers": shown on hover
      color: team.color || "",
      alt: team.alternateColor || "", // (the away side's wash when both teams' colors are alike: tameMatchup)
      logo: smallLogo(team.logo),
      score: c.score,
      record: c.records?.[0]?.summary || "",
      winner: c.winner === true,
      favRank: favoriteRank(league.key, team.id),
      fav: isFavorite(league.key, team.id),
      rank: rank && rank <= 25 ? rank : null, // college only
      poss: !!possId && String(possId) === String(team.id),
    };
  };
  const away = side("away");
  const home = side("home");
  const startDate = new Date(event.date);
  const halfRaw = isHalftimeStatus(event.status, phase, league);
  const halfP = league.periods ? league.periods / 2 : 0;
  const halftime = phase === "in" && trackHalftime(event.id, halfRaw, phase === "post" || (phase === "in" && halfP > 0 && (event.status.period || 0) > halfP), league.key);
  if (phase === "post") trackHalftime(event.id, false, true);
  const startingSoon = isStartingSoon(phase, startDate);
  // Collect broadcasts from both comp.broadcasts and comp.geoBroadcasts (ESPN often
  // puts streaming simulcasts like Disney+, ESPN+, Paramount+ in geoBroadcasts).
  const rawWatch = [
    ...(comp.broadcasts || []).flatMap((b) => (b.names || []).map((n) => ({ name: n, market: String(b.market?.type || b.market || "").toLowerCase() }))),
    ...(comp.geoBroadcasts || []).filter((b) => !isRadioFeed(b)).map((b) => ({ name: b.media?.shortName || b.media?.name || "", market: String(b.market?.type || b.market || "").toLowerCase() })).filter((x) => x.name),
  ];
  return {
    id: event.id,
    leagueKey: league.key,
    period: event.status?.period || 0,
    halftime,
    startingSoon,
    // While it's on: the game situation for its page (game.js). Football: down
    // and distance, ball spot. Baseball: count, outs, runners, pitcher, batter.
    live: sit ? {
      down: sit.shortDownDistanceText || "", spot: sit.possessionText ? sit.possessionText.replace(/^\S+/, fix) : "", redZone: !!sit.isRedZone,
      balls: sit.balls, strikes: sit.strikes, outs: sit.outs,
      bases: [!!sit.onFirst, !!sit.onSecond, !!sit.onThird],
      pitcher: sit.pitcher?.athlete?.shortName || "", batter: sit.batter?.athlete?.shortName || "",
    } : null,
    // Every channel with whose it is (national / home / away), for the game
    // page's "Watch on" line: there the moment the game opens
    watch: rawWatch,
    kind: league.top25 ? "college" : "pro", // also a card class (never "team": that's the row class)
    start: startDate,
    phase,
    alert: phase === "off" || DELAYED.includes(name),
    status: (phase === "in" && halftimeStatus(event.id, halfRaw, halftime, league)) || statusText(event.status, event.date, phase, league),
    // TV, then the spread — or, during a live football game, the current play
    extras: [nationalTV(comp, league), play || spread(comp, fix)],
    // Special info ESPN attaches: "NBA Cup · Group Play", "ACC Championship",
    // playoff rounds, bowls, March Madness.
    note: noteFor(comp, league),
    close: phase === "in" && isClose(league, event.status, Math.abs(Number(away.score) - Number(home.score))),
    fav: away.fav || home.fav,
    favRank: Math.min(away.favRank, home.favRank), // your favorites order: sorts the game first
    away,
    home,
  };
}

// "Close" filter: a live game that's late and still within reach, by sport.
// Overtime always counts as late.
//   NBA, college basketball: last 6 min of the 4th / 2nd half, or OT; within 10
//   NFL, college football:   4th quarter or OT within 10; last 6 min or OT within 8
//   MLB:                     7th inning or later, within 2 runs
//   UFC:                     never (no score)
function isClose(league, status, margin) {
  const final = league.periods;          // last regular period (4 quarters, 2 halves)
  const ot = status.period > final;
  const last6 = ot || (status.period === final && status.clock <= 360); // clock = seconds left
  switch (league.key) {
    case "nba":
    case "ncaab":
      return last6 && margin <= 10;
    case "nfl":
    case "ncaaf":
      return last6 ? margin <= 8 : status.period === final && margin <= 10;
    case "mlb":
      return status.period >= 7 && margin <= 2;
    default:
      return false;
  }
}

// Last known possession per live football game, kept across refreshes so the
// triangle doesn't vanish when ESPN briefly reports nobody (timeouts, reviews).
const lastPossession = new Map();

// Halftime countdown: records when each game entered halftime (persisted so
// refreshes keep the elapsed time) and counts down from the league's standard
// halftime length, then counts up with a "+" once halftime runs long.
const HALF_MIN = { nba: 15, ncaab: 15, nfl: 13, ncaaf: 20 };
const halftimeStarts = new Map();
try {
  const raw = JSON.parse(localStorage.getItem("halftimeStarts") || "{}");
  const cutoff = Date.now() - 6 * 3600e3;
  for (const [id, ts] of Object.entries(raw)) if (typeof ts === "number" && ts > cutoff) halftimeStarts.set(id, ts);
} catch {}
let htSaveTimer = 0;
function saveHalftimeStarts() {
  clearTimeout(htSaveTimer);
  htSaveTimer = setTimeout(() => {
    try { localStorage.setItem("halftimeStarts", JSON.stringify(Object.fromEntries(halftimeStarts))); } catch {}
  }, 400);
}
// isHalf: this update says halftime. past: it says the game is past the half
// (third period or later, or over). Returns whether it's halftime.
// ESPN's feeds don't always agree (one a few seconds staler than the other),
// worst as halftime ends: "3rd 12:00", then "Halftime" again, then "3rd". So
// halftime only moves forward: once it began, a stale "2nd 0.0" doesn't end
// it; once the game was seen past it, a stale "Halftime" doesn't bring it
// back (it would start the clock over), and shows "Start of 3rd" instead
// (halftimeStatus).
const htPast = new Set();
function trackHalftime(id, isHalf, past, leagueKey) {
  if (!id) return isHalf;
  const sid = String(id);
  if (past) {
    htPast.add(sid);
    if (halftimeStarts.delete(sid)) saveHalftimeStarts();
    return false;
  }
  if (htPast.has(sid)) return false;
  if (isHalf && !halftimeStarts.has(sid)) {
    halftimeStarts.set(sid, Date.now()); // (until ESPN's own time arrives)
    saveHalftimeStarts();
    if (leagueKey) fetchHalftimeStart(sid, leagueKey);
  }
  return isHalf || halftimeStarts.has(sid);
}
// The status while trackHalftime has its say: "Halftime"; or, when a feed still
// says halftime but the game was seen past it, "Start of 3rd" ("Start of 2nd"
// in college basketball's halves); otherwise null (the feed's own status).
function halftimeStatus(id, isHalfRaw, halftime, league) {
  if (halftime) return "Halftime";
  if (isHalfRaw && htPast.has(String(id)) && league?.periods) return `Start of ${periodLabel(league.periods / 2 + 1, league)}`;
  return null;
}
// When the half really began: the time of ESPN's "End of the 2nd Quarter" /
// "End of Half" play, not when this app first saw it (opened mid-halftime, the
// clock would start full). One look per game, from its summary.
const htLooked = new Set();
function halftimeStartFromPlays(sid, plays, halfP) {
  if (!halftimeStarts.has(sid) || !halfP || !Array.isArray(plays)) return;
  const end = plays.findLast((p) => p.period?.number === halfP && p.wallclock && /^end/i.test(p.type?.text || p.text || ""));
  const t = end ? Date.parse(end.wallclock) : NaN;
  if (!(t > Date.now() - 2 * 3600e3 && t <= Date.now()) || halftimeStarts.get(sid) === t) return;
  halftimeStarts.set(sid, t);
  saveHalftimeStarts();
}
async function fetchHalftimeStart(sid, leagueKey) {
  const lg = LEAGUES[leagueKey];
  if (!HALF_MIN[leagueKey] || !lg?.periods || htLooked.has(sid)) return;
  htLooked.add(sid);
  try {
    const d = await (await fetch(lg.api.replace(/\/scoreboard$/, "/summary") + `?event=${sid}`)).json();
    halftimeStartFromPlays(sid, d.plays, lg.periods / 2);
  } catch {} // (keeps the first-seen time)
}
function formatHalftimeCountdown(id, leagueKey) {
  const mins = HALF_MIN[leagueKey];
  if (!mins) return "";
  const sid = String(id);
  const start = halftimeStarts.get(sid);
  if (!start) return "";
  const sec = Math.round((mins * 60000 - (Date.now() - start)) / 1000);
  const neg = sec < 0;
  const abs = Math.abs(sec);
  const m = Math.floor(abs / 60);
  const s = String(abs % 60).padStart(2, "0");
  return `${neg ? "+" : ""}${m}:${s}`; // (running long: "+1:30", like soccer's stoppage time)
}
function isHalftimeStatus(s, phase, league) {
  if (phase !== "in" || s?.type?.name !== "STATUS_HALFTIME") return false;
  const halfP = league?.periods ? league.periods / 2 : 0;
  if (halfP && s.period > halfP) return false;
  return true;
}
function isHalftimeEndingSoon(id, leagueKey) {
  const mins = HALF_MIN[leagueKey];
  if (!mins || !id) return false;
  const start = halftimeStarts.get(String(id));
  if (!start) return false;
  return mins * 60000 - (Date.now() - start) <= 60000;
}
function halftimeHtml(id, leagueKey) {
  const cd = formatHalftimeCountdown(id, leagueKey);
  return cd
    ? `<span class="when-half">Half<span class="when-ext">time</span></span><span class="ht-cd" data-ht-id="${id}" data-ht-lg="${leagueKey}">${cd}</span>`
    : `<span class="when-half">Half<span class="when-ext">time</span></span>`;
}
// Expand "Starting" → "Starting Soon" and "Half" → "Halftime" on cards only when
// there is enough room in .info so it never clips or crowds TV / extras / buttons:
// at least WHEN_GAP_MIN between the label and the TV (a small card's row gap is
// only 4px, too close to read as two things).
const WHEN_GAP_MIN = 12;
function fitWhenLabels(root) {
  if (!root) return;
  const infos = [];
  if (root.classList?.contains("info")) {
    if (root.querySelector(".when-ext")) infos.push(root);
  } else {
    for (const ext of root.querySelectorAll(".info .when-ext")) {
      const info = ext.closest(".info");
      if (info && !infos.includes(info)) infos.push(info);
    }
  }
  if (!infos.length) return;
  // Halftime cards read alike: if one has to say "Half", they all do. So
  // whenever one is fitted, all of them are (measured together, decided together).
  if (infos.some((i) => i.querySelector(".ht-cd, .when-half"))) {
    for (const info of document.querySelectorAll(".card .info")) if (info.querySelector(".when-half") && !infos.includes(info)) infos.push(info);
  }
  for (const info of infos) info.classList.remove("when-short");
  const tight = infos.map((info) => {
    if (!info.clientWidth) return false;
    const extras = info.querySelector(".extras"), when = info.querySelector(".when");
    if (info.scrollWidth > info.clientWidth + 1 || (!!extras && extras.scrollWidth > extras.clientWidth + 1)) return true;
    return !!extras && !!when && extras.getBoundingClientRect().left - when.getBoundingClientRect().right < WHEN_GAP_MIN;
  });
  const halves = infos.map((info) => !!info.querySelector(".when-half"));
  const anyHalfTight = tight.some((t, i) => t && halves[i]);
  for (let i = 0; i < infos.length; i++) if (tight[i] || (halves[i] && anyHalfTight)) infos[i].classList.add("when-short");
}
// Live 1-second ticker: only touches .ht-cd text nodes when visible on screen
setInterval(() => {
  if (document.hidden) return;
  const nodes = document.querySelectorAll(".ht-cd[data-ht-id]");
  if (!nodes.length) return;
  for (const el of nodes) {
    const cd = formatHalftimeCountdown(el.dataset.htId, el.dataset.htLg);
    if (cd && el.textContent !== cd) {
      const lenChanged = el.textContent.length !== cd.length;
      el.textContent = cd;
      if (lenChanged) fitWhenLabels(el.closest(".info"));
    }
  }
}, 1000);

// A pre-game event whose scheduled start time has passed (ESPN stays "pre"
// during pregame intros / TV lead-in): show "Starting soon" and surface in Live.
function isStartingSoon(phase, start) {
  if (phase !== "pre" || !start) return false;
  const ms = Date.now() - new Date(start).getTime();
  return ms >= 0 && ms < 3 * 3600e3;
}

function noteFor(comp, league) {
  const text = (comp.notes || []).map((n) => n?.headline || "").find(Boolean) || "";
  if (!text) return "";
  // College: keep conference championships ("ACC Championship", "SEC Championship"),
  // bowl games, College Football Playoff, and March Madness / NCAA Tournament rounds;
  // skip generic November early-season showcase names.
  if (league.top25 && !/playoff|championship|bowl|final four|elite eight|sweet (?:16|sixteen)|march madness|ncaa tournament|first four|round of (?:64|32)|title game|semifinal|quarterfinal/i.test(text)) return "";
  return text.replace(/\s+-\s+/g, " · ");
}

function statusText(s, date, phase, league) {
  const name = s.type.name;
  if (phase === "off") return s.type.description; // Postponed / Canceled / Suspended
  if (DELAYED.includes(name)) return "Delayed";
  if (phase === "pre") return isStartingSoon(phase, date) ? "Starting Soon" : clockTime(date);
  if (league.innings) return s.type.shortDetail || "Final"; // "Top 5th", "Mid 7th", "Final/10"
  if (phase === "post") return s.period > league.periods ? `Final/${periodLabel(s.period, league)}` : "Final";
  // live
  const p = periodLabel(s.period, league);
  if (isHalftimeStatus(s, phase, league)) return "Halftime";
  if (name === "STATUS_END_PERIOD") return `End of ${p}`;
  // No clock to show: college football overtime is untimed (ESPN still sends
  // "0:00", which reads like the game is over), and ESPN sometimes sends none.
  if ((s.period > league.periods && league.untimedOT) || !s.displayClock) return p;
  return `${p} ${s.displayClock}`;
}

// 1st, 2nd, 3rd, 4th (quarters or halves), then OT, 2OT, 3OT…
const ORDINAL = ["", "1st", "2nd", "3rd", "4th"];
function periodLabel(period, league) {
  if (period <= league.periods) return ORDINAL[period] || `${period}th`;
  const n = period - league.periods;
  return n === 1 ? "OT" : `${n}OT`;
}

// ---------- UFC: fight night → fights ----------
// ESPN lists a night's fights earliest first; the main card is the last 5.
// Show those, main event first. Each fighter fills a team slot: country flag
// for the logo, short name ("I. Makhachev") for the code, record as usual.
const MAIN_CARD = 5;
const METHOD = { Decision: "Decision", Kotko: "KO/TKO", Submission: "Sub" };

function toFights(event) {
  const comps = event.competitions || [];
  // the event, where a game's TV goes: "UFC 335", "UFC Fight Night"
  const eventName = (event.shortName || event.name || "").split(":")[0].trim();
  return comps.slice(-MAIN_CARD).reverse().map((c, i) => {
    const s = c.status;
    const phase = OFF.includes(s.type.name) ? "off" : s.type.state;
    const fighter = (order) => {
      const x = c.competitors.find((f) => f.order === order) || c.competitors[order - 1] || {};
      return {
        abbr: x.athlete?.shortName || x.athlete?.displayName || "TBD", // opponent not booked yet
        fullName: x.athlete?.displayName || "", // "Islam Makhachev": shown on hover
        logo: smallLogo(x.athlete?.flag?.href),
        record: x.records?.[0]?.summary || "",
        winner: x.winner === true,
        score: "",
        fav: false,
        rank: null,
      };
    };
    return {
      id: c.id,
      event: event.id, // (its card's id: the fight's page loads the whole card)
      kind: "fight",
      start: new Date(c.date),
      phase,
      alert: phase === "off" || DELAYED.includes(s.type.name),
      status: fightStatus(c, phase),
      main: i === 0,
      extras: [eventName, ""],
      // weight class (at the bottom, like NBA Cup Group Play), the main event's saying so
      note: [i === 0 ? "Main Event" : "", c.type?.abbreviation || ""].filter(Boolean).join(" · "),
      fav: false,
      favRank: Infinity,
      away: fighter(1),
      home: fighter(2),
    };
  });
}

function fightStatus(c, phase) {
  const s = c.status;
  if (phase === "off") return s.type.description;
  if (phase === "pre") return clockTime(c.date);
  const round = `R${s.period} ${s.displayClock}`;
  if (phase === "in") return s.type.name === "STATUS_END_PERIOD" ? `End of R${s.period}` : round;
  // ESPN marks how it ended as "Unofficial Winner Decision / Kotko / Submission"
  const won = (c.details || []).map((d) => d.type?.text || "").find((t) => t.startsWith("Unofficial Winner"));
  const method = won && METHOD[won.replace("Unofficial Winner ", "")];
  if (!method) return "Final";
  return method === "Decision" ? "Decision" : `${method} · ${round}`;
}

// National broadcasts only (ESPN, ABC, NBC, Peacock, Disney+, ESPN+, Prime Video, CBS, FOX…).
// Keep major national streaming platforms (Disney+, ESPN+, Paramount+, Apple TV+), while
// dropping regional/local "+" add-ons (Jazz+, SCHN+) and "Extra"/"App"/"Watch" tags.
const MAJOR_PLUS = /^(Disney\+|ESPN\+|Paramount\+|Apple TV\+)$/i;
const ADD_ON = /\+$|Extra|App$|^Watch$/;
const isDroppedAddon = (n) => ADD_ON.test(n) && !MAJOR_PLUS.test(n);
// ESPN also lists radio feeds ("ERADM") among a game's broadcasts, marked
// type "Radio": not something to watch, so never shown with the TV channels
const isRadioFeed = (b) => /radio/i.test(b?.type?.shortName || b?.type?.name || "");
// ESPN's spelling → how the network brands itself
const TV_NAMES = { Fox: "FOX", NBCSN: "NBCS", "Disney Plus": "Disney+", "ESPN Plus": "ESPN+", "Paramount Plus": "Paramount+", "Apple TV Plus": "Apple TV+" };
// A game on NBC or NBC Sports is always on Peacock too (by contract), though
// ESPN's API only lists the TV channel. True for every league.
const ON_PEACOCK_TOO = /^(NBC|NBCS|NBCSN|NBC Sports)$/;
// The networks, with Peacock added right after NBC / NBC Sports when ESPN
// left it out (also used for the game page's "Watch on" line)
function withPeacock(names) {
  const out = [];
  for (const n of names) {
    out.push(n);
    if (ON_PEACOCK_TOO.test(n) && !names.includes("Peacock")) out.push("Peacock");
  }
  return [...new Set(out)];
}
// One order for networks everywhere (cards, team schedules, the game's
// "Watch on"): streaming, then cable, then over-the-air (antenna) networks.
// "Peacock/NBC", "Disney+/ESPN/ABC", "Prime Video", "Peacock/NBCS".
const STREAMING_NET = /^(Peacock|Prime Video|Disney\+|ESPN\+|Paramount\+|Apple TV\+?|Netflix|YouTube|Max|DAZN)$/i;
const OVER_THE_AIR_NET = /^(ABC|CBS|NBC|FOX|The CW|ION)$/i;
const tvRank = (n) => (STREAMING_NET.test(n) ? 0 : OVER_THE_AIR_NET.test(n) ? 2 : 1);
const orderNetworks = (names) => [...names].sort((a, b) => tvRank(a) - tvRank(b)); // (stable: same kind keeps ESPN's order)
function nationalTV(comp) {
  const fromBroadcasts = (comp.broadcasts || [])
    .filter((b) => String(b.market?.type || b.market || "").toLowerCase() === "national")
    .flatMap((b) => b.names || []);
  const fromGeo = (comp.geoBroadcasts || [])
    .filter((b) => !isRadioFeed(b) && String(b.market?.type || b.market || "").toLowerCase() === "national")
    .map((b) => b.media?.shortName || b.media?.name || "")
    .filter(Boolean);
  const names = [...fromBroadcasts, ...fromGeo]
    .map((n) => TV_NAMES[n] || n)
    .filter((n) => !isDroppedAddon(n));
  return orderNetworks(withPeacock(names)).join("/"); // "Disney+/ESPN/ABC"
}

// e.g. "NY -3.5" → "NYK -3.5". ESPN drops odds after the game ends.
function spread(comp, fix) {
  const details = comp.odds?.[0]?.details;
  if (!details) return "";
  const [team, ...rest] = details.split(" ");
  return rest.length ? `${fix(team)} ${rest.join(" ")}` : details;
}

// ---------- sorting ----------
function sortGames(games) {
  // Order: live (visible → hidden), upcoming (visible → hidden), final (hidden → visible), off.
  const rank = (g) => {
    if (g.phase === "off") return 7;
    if (g.phase === "in") return g.spoiled ? 2 : 0;
    if (g.startingSoon) return g.spoiled ? 4 : 1;
    if (g.phase === "pre") return g.spoiled ? 4 : 3;
    return g.spoiled ? 5 : 6;
  };
  // A fight card on its own keeps its order (main event first), with hidden fights above Final.
  if (games.every((g) => g.kind === "fight")) {
    const fRank = (g) => (g.spoiled ? 1 : g.phase === "post" ? 2 : 0);
    return games.sort((a, b) => fRank(a) - fRank(b));
  }
  // Visible favorites first (in the order you set); hidden games drop out of the
  // favorites priority so they move to the hidden slot for their phase.
  const favOf = (g) => (g.spoiled ? Infinity : g.favRank);
  const byFav = (a, b) => {
    const fa = favOf(a), fb = favOf(b);
    return fa === fb ? 0 : fa < fb ? -1 : 1;
  };
  return games.sort((a, b) =>
    byFav(a, b) ||
    (rank(a) - rank(b)) ||
    (a.start - b.start)
  );
}

// ---------- game → card HTML ----------
// ESPN's text goes onto the page as text, never as markup: "<" or "&" in a
// name or note can't break the card or run anything. (Not called esc: game.js
// has its own, and these files share one scope.)
const escText = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Logo, or a gray circle when there isn't one (team not decided yet) or the
// image fails to load.
const LOGO_PH = `<span class="logo-ph" aria-hidden="true"></span>`;
function logoFailed(img, onGiveUp) {
  // If a rare team has no 500-dark variant, remember it and fall back to its standard 500 logo first.
  if (img.src.includes("/500-dark/")) {
    const m = /[?&]img=([^&]+)/.exec(img.src);
    if (m) darkMissing.add(decodeURIComponent(m[1]));
    img.src = img.src.replace("/500-dark/", "/500/");
    return;
  }
  // If a CORS-mode logo load was rejected (e.g. a stale opaque cache entry), retry once without CORS.
  if (img.hasAttribute("crossorigin") && !img.dataset.logoRetried) {
    const s = img.getAttribute("src");
    img.dataset.logoRetried = "1";
    img.removeAttribute("crossorigin");
    img.removeAttribute("src");
    if (s) img.src = s;
    return;
  }
  if (onGiveUp === "remove") { img.remove(); return; }
  if (onGiveUp === "play") { img.parentNode?.classList.add("empty"); img.remove(); return; }
  if (img.parentNode) img.outerHTML = LOGO_PH;
}
// Pushpin after the time on a game you pinned (tap a card on the All page)
const PIN = `<svg class="pin-mark" viewBox="0 0 24 24" aria-label="Pinned"><g transform="rotate(45 12 12)"><path d="M8.6 3h6.8a1 1 0 0 1 .7 1.7L15 5.8v5.4l2.6 2.6a1 1 0 0 1 .4.8v.9H6v-.9a1 1 0 0 1 .4-.8L9 11.2V5.8L7.9 4.7A1 1 0 0 1 8.6 3z"/><path d="M11.2 15.5h1.6L12 22z"/></g></svg>`;
// Small gold star for your favorite team, drawn in the card padding left of the logo
// After the time: a gold star on your teams' games (their logos also glow),
// or a pin on games you pinned. Same size and spot, so the top row fits either.
const STAR = `<svg class="fav-star" viewBox="0 0 24 24" aria-label="Favorite"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>`;
const FAV_MARK = STAR.replace('class="fav-star"', 'class="pin-mark fav-mark"');
// Eye icons for spoiler-blocked cards and the right-click menu
const EYE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M20 4L4 20"/></svg>`;
// (top: a row over the time, for search's Games to Watch: its league and day)
function card(g, idx = 0, { top = "" } = {}) {
  const hidden = !!g.spoiled;
  const hasScore = g.kind !== "fight" && (g.phase === "in" || g.phase === "post");
  const showScore = !hidden && hasScore;
  // Upcoming and live: "TV · spread" (fights: the event, "UFC 335"). Final / off: nothing,
  // except fights keep theirs. When spoiler-blocked, hide live football plays/extras.
  const showExtras = !hidden && (g.phase === "pre" || g.phase === "in" || g.kind === "fight");
  // Two parts: TV (a fight's event) and the detail (spread, the live football
  // play, or a fight's weight class). On phones (2 columns) the detail moves
  // down to the note row, under the teams; the TV stays beside the clock.
  const [tv, det] = showExtras ? g.extras : [];
  // A spread ("SAS -8.5") goes on the favored team's row, at the right edge
  // where the score will be, before the game only: once it has started the
  // score is there and the spread is dropped. On a wide card it reads
  // "SAS -8.5", on a narrow one (and on phones) just "-8.5".
  const spreadParts = det?.match(/^(\S+) ([-+]?\d+(?:\.\d+)?)$/);
  const lineTeam = spreadParts && !hasScore ? [g.away, g.home].find((t) => t.abbr === spreadParts[1]) : null;
  // Anything else (a live football play, "EVEN", a weight class) stays beside
  // the TV in the top row, or on phones goes down to the note row. (So does
  // a spread whose team we can't find, rather than vanish.)
  const topDet = spreadParts && (lineTeam || hasScore) ? "" : det;
  // In football's red zone, highlight ONLY the yard-line spot ("LAR 15") in red on the card
  const formatDet = (s) => {
    if (!s || !g.live?.redZone || !g.live?.spot) return escText(s);
    const spot = g.live.spot;
    const idx = s.lastIndexOf(spot);
    if (idx < 0) return escText(s);
    return `${escText(s.slice(0, idx))}<span class="rz-spot">${escText(spot)}</span>${escText(s.slice(idx + spot.length))}`;
  };
  const topDetHtml = formatDet(topDet);
  const sep = tv && topDet ? `<span class="sep"> · </span>` : "";
  const extras = tv || topDet ? `${tv ? `<span class="tv">${escText(tv)}</span>` : ""}${sep}${topDet ? `<span class="det">${topDetHtml}</span>` : ""}` : "";
  const noteDet = topDet;
  const noteSep = noteDet && g.note ? `<span class="sep"> · </span>` : "";
  const note = noteDet || g.note
    ? `<div class="note${g.note ? "" : " only-det"}">${noteDet ? `<span class="note-det">${topDetHtml}</span>` : ""}${noteSep}${escText(g.note)}</div>`
    : "";
  const whenHtml = !hidden && g.halftime ? halftimeHtml(g.id, g.leagueKey)
    : g.phase === "pre" && isStartingSoon(g.phase, g.start) ? `Starting<span class="when-ext"> Soon</span>`
    : escText(g.status);
  const team = (t, side) => {
    const canTeam = g.kind !== "fight" && !!t.id;
    const tip = canTeam ? ` title="${escText(t.fullName || t.abbr)} team page"` : "";
    return `
    <div class="team ${!hidden && g.phase === "post" && !t.winner ? "loser" : ""} ${t.fav ? "fav" : ""} ${!hidden && t.poss ? "poss" : ""}" style="--logo-scale: ${logoScale(t.logo)}">
      ${t.logo
        ? `<img${canTeam ? ` class="team-logo-hit" data-team-id="${escText(t.id)}"${tip}` : ""} src="${escText(t.logo)}" alt="" width="30" height="30" decoding="async"${idx >= 12 ? ' loading="lazy"' : ""}${g.kind === "college" ? ` crossorigin="anonymous"` : ""} onerror="logoFailed(this)">`
        : LOGO_PH}
      <div class="name">
        ${g.kind === "college" ? `<span class="rank">${escText(t.rank)}</span>` : ""}
        <span class="abbr"${t.fullName ? ` title="${escText(t.fullName)}"` : ""}>${escText(t.abbr)}</span>
        <span class="rec">${escText(t.record)}</span>
      </div>
      <span class="score"${showScore ? ` data-k="${escText(g.id)}:${side}" data-v="${escText(t.score)}"` : ""}>${showScore ? escText(t.score) : ""}</span>
      ${t === lineTeam ? `<span class="line"><span class="line-team">${escText(spreadParts[1])} </span>${escText(spreadParts[2])}</span>` : ""}
    </div>`;
  };
  return `
    <article class="card ${g.kind} ${g.phase} ${g.alert ? "alert" : ""} ${g.fav ? "followed" : ""} ${g.pinned ? "pinned" : ""} ${hidden ? "spoiled" : ""}" data-id="${escText(g.id)}" data-league="${escText(g.leagueKey)}" tabindex="0">
      <div class="body">
        ${top ? `<div class="card-top">${top}</div>` : ""}
        <div class="info">
          <div class="when">${whenHtml}${g.fav ? FAV_MARK : g.pinned ? PIN : ""}</div>
          ${extras ? `<div class="extras">${extras}</div>` : ""}
          ${hidden ? `<button class="unhide-btn" title="Show Score" aria-label="Show Score"><span class="uh-off">${EYE_OFF}<span>Hidden</span></span><span class="uh-on">${EYE}<span>Show Score</span></span></button>` : ""}
        </div>
        <div class="teams">
          ${team(g.away, "away")}
          ${team(g.home, "home")}
        </div>
        ${note}
      </div>
    </article>`;
}
