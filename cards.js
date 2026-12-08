// ESPN events → game objects → card HTML (used by app.js).

const ESPN = "https://site.api.espn.com/apis/site/v2/sports";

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
// Team logos use ESPN's dark-background variants (500-dark) so dark crests
// (Rams, Michigan State, Yankees, Dodgers…) stay visible on the blue cards.
const darkMissing = new Set(); // paths whose /500-dark/ variant 404'd
function smallLogo(url) {
  const m = /^https:\/\/a\.espncdn\.com(\/i\/[^?]+\.png)$/.exec(url || "");
  if (!m) return url || "";
  const darkPath = m[1].replace(/(\/teamlogos\/(?:nba|nfl|mlb|ncaa))\/500\//, "$1/500-dark/");
  const path = darkMissing.has(darkPath) ? m[1] : darkPath;
  return `https://a.espncdn.com/combiner/i?img=${path}&w=96&h=96`;
}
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
const SIDE_SCROLL_SEL = ".gv-scroll, .gv-segbar-scroll, .note";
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
// (dx left out: does it scroll sideways at all)
function ownSideScroll(target, dx) {
  const el = sideScroller(target);
  return dx === undefined ? !!el : sideScrollsToward(el, dx);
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
  const halftime = isHalftimeStatus(event.status, phase, league);
  trackHalftime(event.id, halftime);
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
    status: statusText(event.status, event.date, phase, league),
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
// halftime length, continuing into negatives once halftime runs long.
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
function trackHalftime(id, isHalf) {
  if (!id) return;
  const sid = String(id);
  if (isHalf) {
    if (!halftimeStarts.has(sid)) {
      halftimeStarts.set(sid, Date.now());
      saveHalftimeStarts();
    }
  } else if (halftimeStarts.delete(sid)) {
    saveHalftimeStarts();
  }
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
  return `${neg ? "-" : ""}${m}:${s}`;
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
    ? `Half<span class="when-ext">time</span><span class="ht-cd" data-ht-id="${id}" data-ht-lg="${leagueKey}">${cd}</span>`
    : `Half<span class="when-ext">time</span>`;
}
// Expand "Starting" → "Starting Soon" and "Half" → "Halftime" on cards only when
// there is enough room in .info so it never clips or crowds TV / extras / buttons.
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
  for (const info of infos) info.classList.remove("when-short");
  const tight = infos.map((info) => {
    if (!info.clientWidth) return false;
    const extras = info.querySelector(".extras");
    return info.scrollWidth > info.clientWidth + 1 || (!!extras && extras.scrollWidth > extras.clientWidth + 1);
  });
  for (let i = 0; i < infos.length; i++) if (tight[i]) infos[i].classList.add("when-short");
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
      extras: [i === 0 ? "Main Event" : "", ""],
      note: c.type?.abbreviation || "", // weight class (at the bottom, like NBA Cup Group Play)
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
// Logo, or a gray circle when there isn't one (team not decided yet) or the
// image fails to load.
const LOGO_PH = `<span class="logo-ph" aria-hidden="true"></span>`;
function logoFailed(img) {
  // If a rare team has no 500-dark variant, remember it and fall back to its standard 500 logo first.
  if (img.src.includes("/500-dark/")) {
    const m = /[?&]img=([^&]+)/.exec(img.src);
    if (m) darkMissing.add(decodeURIComponent(m[1]));
    img.src = img.src.replace("/500-dark/", "/500/");
    return;
  }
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
function card(g, idx = 0) {
  const hidden = !!g.spoiled;
  const hasScore = g.kind !== "fight" && (g.phase === "in" || g.phase === "post");
  const showScore = !hidden && hasScore;
  // Upcoming and live: "TV · spread" (fights: "Main event · weight class"). Final / off: nothing,
  // except fights keep the weight class. When spoiler-blocked, hide live football plays/extras.
  const showExtras = !hidden && (g.phase === "pre" || g.phase === "in" || g.kind === "fight");
  // Two parts: TV (or "Main Event") and the detail (spread, the live football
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
    if (!s || !g.live?.redZone || !g.live?.spot) return s;
    const spot = g.live.spot;
    const idx = s.lastIndexOf(spot);
    if (idx < 0) return s;
    return `${s.slice(0, idx)}<span class="rz-spot">${spot}</span>${s.slice(idx + spot.length)}`;
  };
  const topDetHtml = formatDet(topDet);
  const sep = tv && topDet ? `<span class="sep"> · </span>` : "";
  const extras = tv || topDet ? `${tv ? `<span class="tv">${tv}</span>` : ""}${sep}${topDet ? `<span class="det">${topDetHtml}</span>` : ""}` : "";
  const noteDet = topDet;
  const noteSep = noteDet && g.note ? `<span class="sep"> · </span>` : "";
  const note = noteDet || g.note
    ? `<div class="note${g.note ? "" : " only-det"}">${noteDet ? `<span class="note-det">${topDetHtml}</span>` : ""}${noteSep}${g.note || ""}</div>`
    : "";
  const whenHtml = !hidden && g.halftime ? halftimeHtml(g.id, g.leagueKey)
    : g.phase === "pre" && isStartingSoon(g.phase, g.start) ? `Starting<span class="when-ext"> Soon</span>`
    : g.status;
  const team = (t, side) => {
    const canTeam = g.kind !== "fight" && !!t.id;
    const tip = canTeam ? ` title="${(t.fullName || t.abbr).replace(/"/g, "&quot;")} team page"` : "";
    return `
    <div class="team ${!hidden && g.phase === "post" && !t.winner ? "loser" : ""} ${t.fav ? "fav" : ""} ${!hidden && t.poss ? "poss" : ""}" style="--logo-scale: ${logoScale(t.logo)}">
      ${t.logo
        ? `<img${canTeam ? ` class="team-logo-hit" data-team-id="${t.id}"${tip}` : ""} src="${t.logo}" alt="" width="30" height="30" decoding="async"${idx >= 12 ? ' loading="lazy"' : ""}${g.kind === "college" ? ` crossorigin="anonymous"` : ""} onerror="logoFailed(this)">`
        : LOGO_PH}
      <div class="name">
        ${g.kind === "college" ? `<span class="rank">${t.rank || ""}</span>` : ""}
        <span class="abbr"${t.fullName ? ` title="${t.fullName.replace(/"/g, "&quot;")}"` : ""}>${t.abbr}</span>
        <span class="rec">${t.record}</span>
      </div>
      <span class="score"${showScore ? ` data-k="${g.id}:${side}" data-v="${t.score}"` : ""}>${showScore ? t.score : ""}</span>
      ${t === lineTeam ? `<span class="line"><span class="line-team">${spreadParts[1]} </span>${spreadParts[2]}</span>` : ""}
    </div>`;
  };
  return `
    <article class="card ${g.kind} ${g.phase} ${g.alert ? "alert" : ""} ${g.fav ? "followed" : ""} ${g.pinned ? "pinned" : ""} ${hidden ? "spoiled" : ""}" data-id="${g.id}">
      <div class="body">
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
