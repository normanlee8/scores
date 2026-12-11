// Search (search.js): a page of its own, opened from the magnifier at the top
// of the league menu (or ← from Home). Its bar: the search field (a pill,
// with an × that clears it and a → that opens the top result) and Exit. The page suggests: your leagues and favorite teams (big,
// in circles) and today's games worth watching. Typing finds leagues, teams,
// and matchups ("warriors lakers", "warriors vs lakers") as rows in a list
// the field grows into, like any search engine's.
//
// A team or game picked here opens right on the search page, under its bar,
// as the big panel alone (no scoreboard beside it); its Back returns to the
// search. Click the field again to see the results. A league (from the results
// or the league button) leaves search for its scores. Esc closes the list,
// then the page, then search.

const searchView = $("search-view");
const searchBar = $("search-bar");
const searchInput = $("search-input");
const searchResults = $("search-results");
let searchOpen = false;
let searchTimer = 0;
const searchIsOpen = () => searchOpen;
// A game or team page is open (game.js navStack: loaded with the first one)
const pageOpen = () => typeof navStack !== "undefined" && navStack.length > 0;

// ---------- finding ----------
// Every team, its name, nickname and code made easy to compare, once. Plus
// what fans call some of them ("niners"): found by it, shown by its name.
const TEAM_ALIASES = { "nfl:sf": ["niners"] };
let teamIndex = null;
function allTeams() {
  if (!teamsReady()) return [];
  return (teamIndex ||= Object.entries(TEAMS).flatMap(([k, list]) =>
    LEAGUES[k] && !LEAGUES[k].fights
      ? list.map(([id, code, name, short]) => ({ k, id, code: code.toLowerCase(), name, short: short || name, n: normSearch(name), s: normSearch(short || name), a: TEAM_ALIASES[`${k}:${code.toLowerCase()}`] || [] }))
      : []));
}
const leagueRank = (k) => { const i = SETTINGS.order.indexOf(k); return i < 0 ? 99 : i; };
// How well q names a team, best first (-1: not at all): its code, name or
// nickname exactly ("gsw", "lakers"), the start of its name or nickname
// ("golden", "warr"), the start of a word in it ("state"), the start of its
// code ("gs"), anywhere ("arrio")
function teamScore(q, t) {
  if (t.code === q || t.s === q || t.n === q || t.a.includes(q)) return 0; // (exactly: "michigan" before "michigan state")
  if (t.n.startsWith(q) || t.s.startsWith(q) || t.a.some((a) => a.startsWith(q))) return 1;
  if ((" " + t.n).includes(" " + q)) return 2;
  if (t.code.startsWith(q)) return 3;
  return t.n.includes(q) ? 4 : -1;
}
function findTeams(q, worst = 4) {
  const hits = [];
  for (const t of allTeams()) {
    const r = teamScore(q, t);
    if (r >= 0 && r <= worst) hits.push({ t, r });
  }
  return hits.sort((a, b) => a.r - b.r || leagueRank(a.t.k) - leagueRank(b.t.k));
}
// Two teams of one league. "warriors vs lakers" (or v, versus, at, @) splits
// at the word; "warriors lakers" is tried split at each space, each side
// having to clearly name a team (so "golden state" stays one team)
const MATCH_SEP = /\s+(?:vs\.?|v\.?|versus|at)\s+|\s*@\s*/;
function findMatchups(q) {
  const parts = q.split(MATCH_SEP).filter(Boolean);
  let splits, worst;
  if (parts.length === 2) {
    splits = [parts];
    worst = 4;
  } else {
    const words = q.split(" ");
    if (parts.length > 2 || words.length < 2 || findTeams(q, 2).length) return [];
    splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
    worst = 2;
  }
  const best = new Map();
  for (const [a, b] of splits) {
    const as = findTeams(a, worst), bs = findTeams(b, worst);
    for (const x of as) {
      for (const y of bs) {
        if (x.t.k !== y.t.k || x.t.id === y.t.id) continue;
        const key = `${x.t.k}:${x.t.id}:${y.t.id}`;
        const r = x.r + y.r;
        if (!best.has(key) || best.get(key).r > r) best.set(key, { a: x.t, b: y.t, r });
      }
    }
  }
  return [...best.values()].sort((x, y) => x.r - y.r || leagueRank(x.a.k) - leagueRank(y.a.k)).slice(0, 8);
}
// Your leagues, by their short name ("NBA") or full one ("College Football")
function findLeagues(q) {
  return enabledLeagues().filter((k) => {
    const L = LEAGUES[k];
    return normSearch(L.name).startsWith(q) || (" " + normSearch(L.title || "")).includes(" " + q);
  });
}
// ---------- coming up: the next week's games, and UFC's events ----------
// Fetched when search opens (and again after an hour): every league's
// scoreboard for today and the 13 days after (ESPN's scoreboards take one day
// at a time), and UFC's events from a month back to four months ahead (one
// request: its scoreboard takes a range).
const AHEAD_DAYS = 14;
let weekGames = []; // { g, k } for every game in the week
let ufcEvents = []; // { id, name, short, start, fights: [game…] } (each fight: its main card's)
let upcomingAt = 0;
const searchSnaps = new Map(); // a game's id → its game (to open one not on the scoreboard)
let upcomingReady = false; // (all of it here: Games to Watch from it, not the saved list)
// Fetched ahead of time (app.js: once the scores are up, when nothing else is
// loading), so the search page has it the moment it opens: quietly (low
// priority, six at a time), the nearest days first
function loadUpcoming() {
  if (Date.now() - upcomingAt < 3600e3) return upcomingP;
  upcomingAt = Date.now();
  return (upcomingP = fetchUpcoming());
}
let upcomingP = null;
async function fetchUpcoming() {
  const today = startOfDay(new Date());
  const jobs = [], days = [];
  for (const k of enabledLeagues()) {
    const L = LEAGUES[k];
    if (L.fights) {
      const from = yyyymmdd(addDays(today, -30)), to = yyyymmdd(addDays(today, 120));
      jobs.push(() => fetch(`${L.api}?dates=${from}-${to}`, { priority: "low" }).then((r) => r.json()).then((data) => {
        ufcEvents = (data.events || []).map((ev) => ({
          id: ev.id, name: ev.name || "", short: ev.shortName || ev.name || "", start: new Date(ev.date),
          n: normSearch(ev.name || ""), fights: toFights(ev),
        })).filter((ev) => ev.fights.length);
      }).catch(() => {}));
      continue;
    }
    for (let i = 0; i < AHEAD_DAYS; i++) {
      const d = yyyymmdd(addDays(today, i));
      days.push([i, () => fetch(`${L.api}?dates=${d}${L.query ? `&${L.query}` : ""}`, { priority: "low" }).then((r) => r.json())
        .then((data) => toGames(data.events, L).map((g) => ({ g, k }))).catch(() => [])]);
    }
  }
  jobs.push(...days.sort((a, b) => a[0] - b[0]).map(([, job]) => job)); // (day by day, every league's)
  const lists = [];
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < jobs.length) { const j = next++; lists[j] = await jobs[j](); }
  }));
  weekGames = lists.filter(Array.isArray).flat();
  upcomingReady = true;
  try { localStorage.setItem(WATCH_KEY, JSON.stringify({ at: Date.now(), picks: gamesToWatch() })); } catch {}
  if ((searchOpen || svPrepped) && !searchQuery()) renderSuggestions();
}
// The last Games to Watch, kept (a few hours), so the list is there at once
// on a new visit while the fresh one loads
const WATCH_KEY = "svWatch";
function savedWatch() {
  try {
    const x = JSON.parse(localStorage.getItem(WATCH_KEY) || "null");
    if (!x || Date.now() - x.at > 6 * 3600e3) return [];
    return x.picks.map((p) => ({ ...p, g: { ...p.g, start: new Date(p.g.start) } })).filter((p) => p.g.start > Date.now() - 4 * 3600e3);
  } catch { return []; }
}

// ---------- games to watch ----------
// The week's games most worth watching, by what's at stake, who's playing,
// and what they mean to each other. Points for:
//   a title on the line (a championship, a final, Super Bowl, World Series)  6
//   other stakes (playoffs, a bowl, a tournament round, a cup knockout)      4
//   the top teams: pro, both winning 65%+ (4) or 55%+ (2), or one 75%+ (1);
//     college, both ranked (4, top 10 both: 5), or a top-5 team (1)
//   a rivalry (the list below)                                                3
//   close and late, on now                                                    4
//   your team                                                                 2
//   national TV                                                               1
//   UFC: a numbered event's main event (5); a Fight Night's (2)
// A game needs 4 to count (one strong reason, or two smaller ones). The best
// twelve in the next two weeks, then shown soonest first. Finished games never.
const RIVALS = {
  nfl: [["Rams", "49ers"], ["49ers", "Seahawks"], ["49ers", "Cowboys"], ["Packers", "Bears"], ["Cowboys", "Eagles"], ["Cowboys", "Commanders"], ["Cowboys", "Giants"], ["Giants", "Eagles"], ["Steelers", "Ravens"], ["Steelers", "Browns"], ["Chiefs", "Raiders"], ["Chiefs", "Broncos"], ["Patriots", "Jets"], ["Bears", "Vikings"], ["Packers", "Vikings"]],
  nba: [["Celtics", "Lakers"], ["Lakers", "Clippers"], ["Warriors", "Lakers"], ["Celtics", "76ers"], ["Celtics", "Knicks"], ["Knicks", "Nets"], ["Celtics", "Heat"], ["Bulls", "Pistons"], ["Warriors", "Cavaliers"], ["Knicks", "Pacers"]],
  mlb: [["Yankees", "Red Sox"], ["Dodgers", "Giants"], ["Cubs", "Cardinals"], ["Cubs", "White Sox"], ["Yankees", "Mets"], ["Dodgers", "Padres"]],
  ncaab: [["Duke Blue Devils", "North Carolina Tar Heels"], ["Kentucky Wildcats", "Louisville Cardinals"], ["Indiana Hoosiers", "Purdue Boilermakers"], ["Kansas Jayhawks", "Missouri Tigers"], ["Michigan Wolverines", "Michigan State Spartans"], ["UCLA Bruins", "USC Trojans"]],
  ncaaf: [["Michigan Wolverines", "Ohio State Buckeyes"], ["Alabama Crimson Tide", "Auburn Tigers"], ["Army Black Knights", "Navy Midshipmen"], ["Texas Longhorns", "Oklahoma Sooners"], ["Florida Gators", "Georgia Bulldogs"], ["USC Trojans", "Notre Dame Fighting Irish"], ["USC Trojans", "UCLA Bruins"], ["Oregon Ducks", "Washington Huskies"], ["Clemson Tigers", "South Carolina Gamecocks"], ["Florida State Seminoles", "Florida Gators"]],
};
const isTeam = (t, name) => t.fullName === name || t.fullName.endsWith(` ${name}`);
const rivals = (k, g) => (RIVALS[k] || []).some(([a, b]) =>
  (isTeam(g.away, a) && isTeam(g.home, b)) || (isTeam(g.away, b) && isTeam(g.home, a)));
function winPct(record) {
  const [w, l, t = 0] = String(record || "").split("-").map(Number);
  const n = w + l + t;
  return n >= 5 ? (w + t / 2) / n : null; // (too early in the season: not yet)
}
// Its points, and why, in words: the reasons, most points first (the card
// shows the top two when ESPN gave it no note of its own)
function watchScore({ g, k }) {
  if (g.kind === "fight") {
    if (!g.main) return { score: 0, why: [] };
    return /^UFC \d/.test(g.eventName || "") ? { score: 5, why: ["Main Event"] } : { score: 2, why: ["Main Event"] };
  }
  const why = []; // [points, words]
  const note = g.note || "";
  if (/championship|\bfinals?\b|super bowl|world series|title game|final four/i.test(note)) why.push([6, "Title Game"]);
  else if (/playoff|wild card|divisional|bowl|tournament|semifinal|quarterfinal|knockout|elite eight|sweet 16|round of/i.test(note)) why.push([4, "Playoffs"]);
  if (g.kind === "college") {
    const ra = g.away.rank, rh = g.home.rank;
    if (ra && rh) why.push(ra <= 10 && rh <= 10 ? [5, "Top 10 Matchup"] : [4, "Top 25 Matchup"]);
    else if ((ra && ra <= 5) || (rh && rh <= 5)) why.push([1, "Top 5 Team"]);
  } else {
    const pa = winPct(g.away.record), ph = winPct(g.home.record);
    if (pa != null && ph != null) {
      if (pa >= 0.65 && ph >= 0.65) why.push([4, "Top Teams"]);
      else if (pa >= 0.55 && ph >= 0.55) why.push([2, "Winning Teams"]);
      else if (Math.max(pa, ph) >= 0.75) why.push([1, "Top Team"]);
    }
  }
  if (rivals(k, g)) why.push([3, "Rivalry"]);
  if (g.close) why.push([4, "Close Game"]);
  if (g.fav) why.push([2, "Your Team"]);
  if (g.extras?.[0]) why.push([1, "National TV"]);
  why.sort((a, b) => b[0] - a[0]);
  return { score: why.reduce((n, [p]) => n + p, 0), why: why.map(([, w]) => w) };
}
function gamesToWatch() {
  if (!upcomingReady) { const saved = savedWatch(); if (saved.length) return saved; }
  const now = Date.now();
  const pool = new Map();
  for (const x of weekGames) pool.set(x.g.id, x);
  // (today's scoreboard: the freshest, live and close included)
  if (isToday(day)) for (const k of enabledLeagues()) for (const g of Array.isArray(last[k]) && !LEAGUES[k].fights ? last[k] : []) pool.set(g.id, { g, k });
  for (const ev of ufcEvents) {
    if (ev.start < now - 12 * 3600e3 || ev.start - now > AHEAD_DAYS * 86400e3) continue;
    const g = ev.fights[0]; // (the main event)
    if (g) pool.set(g.id, { g: { ...g, eventName: ev.name }, k: "ufc" });
  }
  const ahead = [...pool.values()].filter(({ g }) => g.phase === "pre" || g.phase === "in");
  // Your teams' next games (the next two weeks), above the rest, soonest first
  const mine = [];
  for (const { league: k, id } of SETTINGS.favorites) {
    const next = ahead.filter((x) => x.k === k && (x.g.away.id === id || x.g.home.id === id)).sort((a, b) => a.g.start - b.g.start)[0];
    if (!next || mine.some((x) => x.g.id === next.g.id)) continue;
    const short = teamById(k, id)?.[3] || teamById(k, id)?.[2] || "";
    mine.push({ ...next, ...watchScore(next), yours: short ? `Next ${short} Game` : "" });
  }
  mine.sort((a, b) => a.g.start - b.g.start);
  // Then the best of the rest
  const best = ahead
    .filter((x) => !mine.some((m) => m.g.id === x.g.id))
    .map((x) => ({ ...x, ...watchScore(x) }))
    .filter((x) => x.score >= 4)
    .sort((a, b) => b.score - a.score || a.g.start - b.g.start)
    .slice(0, 12) // (the best twelve: then in date order, the soonest first)
    .sort((a, b) => a.g.start - b.g.start);
  return [...mine, ...best];
}
// UFC: events by name ("ufc 335", "fight night"), fights by a fighter's name
// ("oliveira"): the next ones first, then the latest ones
function findUfc(q) {
  if (!enabledLeagues().includes("ufc") || !q) return [];
  const now = Date.now();
  const order = (a, b) => ((a.start < now) - (b.start < now)) || (a.start < now ? b.start - a.start : a.start - b.start);
  const words = (n) => (" " + n).includes(" " + q);
  const events = ufcEvents.filter((ev) => words(ev.n)).sort(order).slice(0, 4);
  const fights = [];
  for (const ev of [...ufcEvents].sort(order)) {
    for (const f of ev.fights) {
      if ([f.away, f.home].some((x) => words(normSearch(x.fullName || x.abbr)))) fights.push({ ev, f });
    }
  }
  return [...events.map((ev) => ({ ev, f: ev.fights[0], event: true })), ...fights.slice(0, 6)];
}

// ---------- the page ----------
// What's shown, as sections of items. On the page (nothing typed): your
// leagues and teams, big, in circles, and today's games worth watching, as
// cards. In the list under the field (typing): every match as a row.
const logoImg = (src, size = 32) => `<img class="sv-logo" src="${src}" alt="" width="${size}" height="${size}" onerror="logoFailed(this)">`;
const nameSpan = (full, short) => `<span class="sv-name" data-full="${escText(full)}" data-short="${escText(short)}">${escText(full)}</span>`;
const leagueItem = (k) => ({ attrs: `data-league="${k}"`, icon: leagueIcon(k), full: LEAGUES[k].title || LEAGUES[k].name, short: LEAGUES[k].name, tag: "League" });
const teamItem = (t, tag = true) => ({ attrs: `data-team="${t.k}:${escText(t.id)}"`, icon: logoImg(teamLogo(t.k, t.id)), full: t.name, short: t.short, tag: tag ? LEAGUES[t.k].name : "", follow: t });
const matchupItem = ({ a, b }) => ({
  attrs: `data-team="${a.k}:${escText(a.id)}" data-vs="${escText(b.id)}"`,
  icon: `<span class="sv-pair">${logoImg(teamLogo(a.k, a.id))}${logoImg(teamLogo(b.k, b.id))}</span>`,
  full: `${a.name} vs ${b.name}`, short: `${a.short} vs ${b.short}`, tag: LEAGUES[a.k].name,
});
const gameItem = ({ g, k, why, yours }) => {
  searchSnaps.set(String(g.id), g);
  return { attrs: `data-game="${escText(g.id)}" data-league="${k}"`, g, k, why, yours };
};
const SHORT_DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const ufcItem = ({ ev, f, event }) => {
  searchSnaps.set(String(f.id), f);
  const flags = `<span class="sv-pair">${[f.away, f.home].map((x) => (x.logo ? logoImg(x.logo) : `<span class="sv-logo logo-ph" aria-hidden="true"></span>`)).join("")}</span>`;
  const vs = `${f.away.fullName || f.away.abbr} vs ${f.home.fullName || f.home.abbr}`;
  return {
    attrs: `data-game="${escText(f.id)}" data-league="ufc"`,
    icon: event ? leagueIcon("ufc") : flags,
    full: event ? ev.name : vs, short: event ? ev.short : vs,
    tag: `${event ? "UFC" : ev.short} · ${SHORT_DAY.format(ev.start)}`,
  };
};
function suggestionSections() {
  const favs = SETTINGS.favorites
    .map(({ league: k, id }) => allTeams().find((t) => t.k === k && t.id === id))
    .filter(Boolean);
  return [
    { title: "Leagues", look: "circles", edit: "leagues", items: (editing === "leagues" ? SETTINGS.order : enabledLeagues()).map(leagueItem) },
    { title: "Your Teams", look: "circles", edit: "teams", items: favs.map((t) => teamItem(t, false)) },
    { title: "Games to Watch", look: "games", items: gamesToWatch().map(gameItem) },
  ].filter((sec) => sec.items.length || sec.edit === "teams");
}
const searchQuery = () => normSearch(searchInput.value).trim().replace(/\s+/g, " ");
// A matchup's games, every one this season, past and to come, in date order:
// from the first team's schedule (team.js loads it, once; the list is drawn
// again when it's here)
function matchupGames({ a, b }) {
  const entry = typeof teamCache !== "undefined" ? teamCache.get(`${a.k}:${a.id}`) : null;
  if (!entry) {
    const q = searchQuery();
    ensureTeamModule().then(() => loadTeamData(a.k, a.id)).then((d) => { if (d && searchOpen && searchQuery() === q) renderList(); });
    return [];
  }
  return (entry.events || []).filter((ev) => ev.opp.id === b.id).map((ev) => {
    const side = (t) => ({ ...t, fav: !!(t.id && isFavorite(a.k, t.id)) });
    const snap = {
      id: ev.id, leagueKey: a.k, start: ev.date, phase: ev.phase,
      status: ev.phase === "pre" ? TIME_FMT.format(ev.date) : ev.status,
      extras: [ev.tv || "", ev.spread || ""], away: side(ev.away), home: side(ev.home),
    };
    searchSnaps.set(String(ev.id), snap);
    const nm = (t) => t.fullName || t.shortName || t.abbr;
    return {
      attrs: `data-game="${escText(ev.id)}" data-league="${a.k}"`,
      icon: `<span class="sv-pair">${[ev.away, ev.home].map((t) => (t.logo ? logoImg(t.logo) : `<span class="sv-logo logo-ph" aria-hidden="true"></span>`)).join("")}</span>`,
      full: `${nm(ev.away)} @ ${nm(ev.home)}`, short: `${ev.away.shortName || ev.away.abbr} @ ${ev.home.shortName || ev.home.abbr}`,
      tag: `${LEAGUES[a.k].name} · ${isToday(startOfDay(ev.date)) ? "Today" : SHORT_DAY.format(ev.date)}`,
    };
  });
}
function resultItems(raw) {
  // (still typing "warriors vs": the teams so far)
  const q = raw.replace(/\s+(?:vs\.?|v\.?|versus|at)$|\s*@$/, "");
  const matchups = findMatchups(raw);
  return [
    // each matchup (its page), then its games (the best three matchups')
    ...matchups.flatMap((m, i) => [matchupItem(m), ...(i < 3 ? matchupGames(m) : [])]),
    ...findLeagues(q).map(leagueItem),
    ...findTeams(q).slice(0, 12).map(({ t }) => teamItem(t)),
    ...findUfc(q).map(ufcItem),
  ];
}
// Big: a logo in a circle with its name under it
const circleHtml = (it) => `<button class="sv-pick sv-circle" ${it.attrs}><span class="sv-disc">${it.icon}</span><span class="sv-circle-name">${escText(it.full)}</span></button>`;
// A game: the scoreboard's own card (records, spread, TV, note), with a row
// above for its day and league
// (reasons that count, but aren't worth saying on the card)
const QUIET_WHY = new Set(["Winning Teams", "Your Team", "National TV"]);
function gameHtml(it) {
  const { g, k, why = [], yours = "" } = it;
  const when = isToday(startOfDay(g.start)) ? "Today" : SHORT_DAY.format(g.start); // (isToday: a day's start)
  const top = `<span class="sv-card-day">${escText(when)}</span><span class="sv-card-lg">${leagueIcon(k)}<span>${escText(LEAGUES[k].name)}</span></span>`;
  // (no note from ESPN, "NBA Cup Championship" or a weight class: why it's
  // here, in words: its best reasons, then "Next Warriors Game" for yours)
  const words = [...why.filter((w) => !QUIET_WHY.has(w)), yours].filter(Boolean).slice(0, 2);
  const shown = g.note ? g : { ...g, note: words.join(" · ") };
  return `<div class="sv-pick sv-watch" role="button" tabindex="0" ${it.attrs}>${card(shown, 99, { top })}</div>`;
}
// A row in the list: logo, full name, what it is (a team: and a star, to
// follow it or not)
const SV_STAR = STAR.replace('class="fav-star" viewBox="0 0 24 24" aria-label="Favorite"', 'viewBox="0 0 24 24" aria-hidden="true"');
function followHtml(t) {
  const on = isFavorite(t.k, t.id);
  const what = `${on ? "Unfollow" : "Follow"} ${escText(t.name)}`;
  return `<span class="sv-follow${on ? " on" : ""}" data-follow="${t.k}:${escText(t.id)}" role="button" aria-label="${what}" title="${what}">${SV_STAR}</span>`;
}
const rowHtml = (it, i) => `<button class="sv-pick sv-row" role="option" id="sv-opt-${i}" ${it.attrs} tabindex="-1">${it.icon}${nameSpan(it.full, it.short)}${it.tag ? `<small>${it.tag}</small>` : ""}${it.follow ? followHtml(it.follow) : ""}</button>`;
const searchBox = $("search-box");
const searchList = $("search-list");
const searchClear = $("search-clear");
const searchGo = $("search-go");
let listIndex = 0; // the highlighted row (↑ / ↓; Return opens it)
// ---------- editing your leagues and teams, right here ----------
// Edit beside "Leagues" or "Your Teams" (Done to stop). Leagues: all of them,
// a click shows or hides one (− / +), drag to reorder. Your teams: a click
// unfollows one (−), drag to reorder, + finds one to add (the field: each
// team in the results has a star to follow it). The same settings as
// Settings' (saved, and the scoreboard redrawn, at each change).
let editing = null; // "leagues" | "teams" | null
const SV_MINUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6.5 12h11"/></svg>`;
const SV_PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6.5 12h11M12 6.5v11"/></svg>`;
function editCircleHtml(it, sec) {
  if (sec.edit === "leagues") {
    const k = it.attrs.match(/data-league="([^"]+)"/)[1];
    const on = SETTINGS.leagues.includes(k);
    return `<button class="sv-circle sv-editing${on ? "" : " off"}" data-key="${k}" data-toggle-league="${k}" aria-pressed="${on}" title="${on ? "Hide" : "Show"} ${escText(it.full)}"><span class="sv-disc">${it.icon}<span class="sv-badge">${on ? SV_MINUS : SV_PLUS}</span></span><span class="sv-circle-name">${escText(it.full)}</span></button>`;
  }
  const key = it.attrs.match(/data-team="([^"]+)"/)[1];
  return `<button class="sv-circle sv-editing" data-key="${key}" data-remove-team="${key}" title="Unfollow ${escText(it.full)}"><span class="sv-disc">${it.icon}<span class="sv-badge">${SV_MINUS}</span></span><span class="sv-circle-name">${escText(it.full)}</span></button>`;
}
const addTeamHtml = `<button class="sv-circle sv-add" data-add-team><span class="sv-disc">${SV_PLUS}</span><span class="sv-circle-name">Add Team</span></button>`;
const EDIT_HINT = {
  leagues: "Click a league to show or hide it. Drag to reorder.",
  teams: "Click a team to unfollow it. Drag to reorder. To add one, find it above and click its star.",
};
function sectionHtml(sec) {
  const on = sec.edit && editing === sec.edit;
  const head = `<h2 class="sv-head"><span>${sec.title}</span>${sec.edit ? `<button class="sv-edit" type="button" data-edit="${sec.edit}" aria-pressed="${on}">${on ? "Done" : "Edit"}</button>` : ""}</h2>`;
  let tiles = sec.items.map((it) => (on ? editCircleHtml(it, sec) : sec.look === "circles" ? circleHtml(it) : gameHtml(it))).join("");
  if (sec.edit === "teams" && (on || !sec.items.length)) tiles += addTeamHtml;
  return `<section class="sv-section">${head}${on ? `<p class="sv-hint">${EDIT_HINT[sec.edit]}</p>` : ""}<div class="sv-grid sv-${sec.look}${sec.look === "games" ? " grid" : ""}"${on ? ` data-sort="${sec.edit}"` : ""}>${tiles}</div></section>`;
}
function renderSuggestions() {
  searchResults.innerHTML = suggestionSections().map(sectionHtml).join("");
  // (drag to reorder: Settings' own, app.js sortable)
  const grid = searchResults.querySelector("[data-sort]");
  if (grid) sortable(grid, (keys) => {
    if (grid.dataset.sort === "leagues") SETTINGS.order = keys;
    else SETTINGS.favorites = keys.map((x) => { const [league, id] = x.split(":"); return { league, id }; });
    savedHere();
  });
  fitShortNames(searchResults);
  // Games to Watch: the scoreboard's grid, its columns too (Settings → Card Size)
  const games = searchResults.querySelector(".sv-games");
  const cols = main.style.getPropertyValue("--size-cols");
  if (games && cols) games.style.setProperty("--size-cols", cols);
  if (games && typeof fitWhenLabels === "function") requestAnimationFrame(() => fitWhenLabels(games));
}
// A change made here: saved and shown everywhere (Settings' own: app.js)
function savedHere() {
  settingsChanged();
  renderSuggestions();
  if (searchQuery()) renderList();
}
function toggleFollow(key) {
  const [k, id] = key.split(":");
  if (isFavorite(k, id)) SETTINGS.favorites = SETTINGS.favorites.filter((f) => !(f.league === k && f.id === id));
  else SETTINGS.favorites.push({ league: k, id });
  savedHere();
}
searchResults.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.edit) {
    editing = editing === b.dataset.edit ? null : b.dataset.edit;
    return renderSuggestions();
  }
  if (justDragged) return; // (the click that ends a drag)
  if (b.dataset.toggleLeague) {
    const k = b.dataset.toggleLeague;
    const on = SETTINGS.leagues.includes(k);
    if (on && SETTINGS.leagues.length === 1) return; // (one league at least)
    SETTINGS.leagues = on ? SETTINGS.leagues.filter((x) => x !== k) : [...SETTINGS.leagues, k];
    savedHere();
  } else if (b.dataset.removeTeam) {
    toggleFollow(b.dataset.removeTeam);
  } else if ("addTeam" in b.dataset) {
    searchInput.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
  }
});
function renderSearch() {
  renderSuggestions();
  renderList();
}
// The list, from what's typed (each key: just this, not the page under it)
function renderList() {
  if (!teamsReady()) loadTeams().then(() => { if (teamsReady() && searchOpen) renderList(); });
  const raw = searchQuery();
  searchClear.hidden = !searchInput.value;
  if (searchInput.value && !searchBar.classList.contains("sv-typing")) measureExit(); // (typed before it was measured: openSearch)
  searchBar.classList.toggle("sv-typing", !!searchInput.value); // (phones: the field takes Exit's room)
  searchGo.disabled = !raw;
  const items = raw ? resultItems(raw) : [];
  listIndex = 0;
  searchList.innerHTML = raw
    ? items.map(rowHtml).join("") || `<p class="sv-empty">${teamsReady() ? "No results" : "Loading teams…"}</p>`
    : "";
  markRow();
  showList(!!raw && document.activeElement === searchInput);
}
// The list: open while you type in the field (closed by a pick, a click
// elsewhere, or Esc; open again by clicking the field)
function showList(on) {
  on = on && !!searchList.firstChild;
  searchList.hidden = !on;
  searchBox.classList.toggle("open", on);
  searchInput.setAttribute("aria-expanded", String(on));
  if (on) fitShortNames(searchList);
}
function markRow() {
  const rows = searchList.querySelectorAll(".sv-row");
  rows.forEach((r, i) => r.classList.toggle("on", i === listIndex));
  const on = rows[listIndex];
  if (on) {
    searchInput.setAttribute("aria-activedescendant", on.id);
    on.scrollIntoView({ block: "nearest" });
    if (typeof warmIntent === "function") warmIntent(on); // (Enter next: loading already)
  } else searchInput.removeAttribute("aria-activedescendant");
}
searchInput.addEventListener("input", renderList);
searchInput.addEventListener("focus", () => showList(!!searchQuery()));
searchInput.addEventListener("pointerdown", () => showList(!!searchQuery())); // (focused already: clicking it opens the list again)
document.addEventListener("pointerdown", (e) => { if (!searchBox.contains(e.target)) showList(false); });
searchList.addEventListener("pointerdown", (e) => e.preventDefault()); // (the field keeps its focus)
searchList.addEventListener("pointermove", (e) => {
  const row = e.target.closest(".sv-row");
  const i = row ? [...searchList.querySelectorAll(".sv-row")].indexOf(row) : -1;
  if (i >= 0 && i !== listIndex) { listIndex = i; markRow(); }
});
// ↑ / ↓ move through the rows, Return opens the highlighted one
searchInput.addEventListener("keydown", (e) => {
  const rows = searchList.querySelectorAll(".sv-row");
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length) {
    e.preventDefault();
    if (searchList.hidden) return showList(true);
    listIndex = (listIndex + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    markRow();
  } else if (e.key === "Enter" && rows.length) {
    e.preventDefault();
    rows[listIndex]?.click();
  }
});
new ResizeObserver(() => fitShortNames(searchResults)).observe(searchResults);
// →: opens the highlighted result (the same as Return)
searchGo.addEventListener("click", () => searchList.querySelectorAll(".sv-row")[listIndex]?.click());
// Exit: back to the scores you came from
$("search-exit").addEventListener("click", () => exitSearch());
// The ×: empties the field, ready to type again
searchClear.addEventListener("click", () => {
  searchInput.value = "";
  renderList();
  searchInput.focus({ preventScroll: true });
});
function pickResult(e) {
  const star = e.target.closest("[data-follow]");
  if (star) return toggleFollow(star.dataset.follow); // (the list stays open: the field keeps its focus)
  const b = e.target.closest(".sv-pick");
  if (!b) return;
  showList(false);
  searchInput.blur();
  if (b.dataset.game) {
    const { game: id, league: k } = b.dataset;
    const snap = searchSnaps.get(id) || null; // (a game on another day, or a fight: not on the scoreboard)
    return ensureGameModule().then(() => typeof openGame === "function" && openGame(id, k, true, { snap }));
  }
  if (b.dataset.league) return leaveSearchFor(b.dataset.league);
  const [k, id] = b.dataset.team.split(":");
  ensureTeamModule().then(() => typeof openTeamRoot === "function" && openTeamRoot(id, k, { vs: b.dataset.vs || null }));
}
searchResults.addEventListener("click", pickResult);
searchResults.addEventListener("keydown", (e) => { // (a game's card: Return or Space opens it)
  if ((e.key === "Enter" || e.key === " ") && e.target.matches(".sv-watch")) { e.preventDefault(); e.target.click(); }
});
searchList.addEventListener("click", pickResult);

// ---------- in and out ----------
let svSeq = 0; // (each open / exit: a later one cancels what an earlier one still had to do)
// The open page's top: a gap under the bar (game.css / team.css, search-open)
function placePanels() {
  if (!searchOpen) return;
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gap")) || 12;
  document.body.style.setProperty("--sv-panel-top", `${Math.round(searchBar.getBoundingClientRect().bottom + gap)}px`);
  if (typeof alignTop === "function") alignTop();
}
addEventListener("resize", placePanels, { passive: true });
// The page fades in, the field ready to type in. A game or team page left
// open on the scoreboard closes (search has its own).
function openSearch({ focus = false } = {}) {
  if (!searchOpen) {
    clearTimeout(searchTimer);
    if (cardMenuOpen()) closeCardMenu();
    if (settingsWanted) closeSettings();
    if (pageOpen()) navCloseAll();
    searchOpen = true;
    // (waiting off screen, built ahead: prepSearch. Opened by a tap, it
    // still fades in: made clear first, with no fade out)
    const ready = svPrepped && Date.now() - svPrepAt < SV_FRESH_MS;
    if (svPrepped) {
      svPrepped = false;
      for (const el of [searchView, searchBar]) { el.style.transition = "none"; el.classList.remove("sv-in"); }
      getComputedStyle(searchView).opacity; // (clear now, before the fade is back on)
    }
    const peeked = searchView.classList.contains("sv-peek") && searchView.classList.contains("sv-in"); // (swiped in: here already)
    // (waiting, it was out of reach: prepSearch. Swiped in, made reachable
    // in a task of its own, ~4ms, not in the frame the swipe settles)
    const reach = () => { if (searchOpen) searchView.inert = searchBar.inert = false; };
    if (peeked) setTimeout(reach); else reach();
    for (const el of [searchView, searchBar]) {
      el.classList.remove("sv-peek");
      el.style.transform = el.style.transition = "";
    }
    searchBar.hidden = searchView.hidden = false;
    if (!peeked && !ready) renderSearch();
    loadUpcoming();
    // (the scoreboard's page, if any, closes under the search page first;
    // else now, in the same frame as the rest, not a restyle of its own)
    const later = pageOpen();
    const panelsUp = () => document.body.classList.add("search-open");
    if (later) searchTimer = setTimeout(panelsUp, 320);
    else panelsUp();
    // The fade starts two frames on, the page built, laid out and drawn
    // (still clear) by then: started in the tap, the page's first frame
    // (~40ms on a phone) held its clock back and it began part way in, a
    // few frames skipped. Measuring waits till it's in and the page is quiet
    // (each measure, the page just built, was ~14ms of layout in the tap).
    const seq = ++svSeq;
    if (!peeked) {
      void searchView.offsetHeight; // (its layout now, in the tap: the frames after only draw)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!searchOpen || seq !== svSeq) return;
        searchBar.classList.add("sv-in");
        searchView.classList.add("sv-in");
      }));
    }
    setTimeout(() => {
      if (!searchOpen || seq !== svSeq) return;
      measureExit();
      placePanels();
    }, later ? 400 : 280);
    // phones: the Home page to push in with a swipe, ready (and kept current)
    clearInterval(homeGhostTimer);
    if (phoneMQ.matches) {
      setTimeout(() => searchOpen && !svSwipe && buildHomeGhost(), 450);
      homeGhostTimer = setInterval(() => { if (searchOpen && !svSwipe && !pageOpen()) buildHomeGhost(); }, 15000);
    }
  }
  if (focus) searchInput.focus({ preventScroll: true });
}
// Swiping right past Home (a finger, or two on a trackpad), the search page comes in with it
// (app.js moveSlide / endPeek): drawn, at full strength, off to the left,
// moved by the swipe; then opened (openSearch: already in, no fade) or put
// away again
function peekSearch() {
  if (searchOpen) return [];
  if (searchView.hidden || svPrepped) {
    clearTimeout(searchTimer);
    const ready = svPrepped && Date.now() - svPrepAt < SV_FRESH_MS; // (built ahead: only moved now)
    svPrepped = false;
    for (const el of [searchView, searchBar]) el.classList.add("sv-peek", "sv-in"); // (inert till it opens: openSearch)
    searchBar.hidden = searchView.hidden = false;
    if (!ready) {
      searchView.scrollTop = 0; // (a new visit: from the top)
      renderSearch();
      loadUpcoming();
    }
  }
  return [searchView, searchBar];
}
function unpeekSearch() {
  if (searchOpen) return;
  for (const el of [searchView, searchBar]) el.style.transform = el.style.transition = "";
  if (canPrep()) return waitOffScreen(); // (swiped back: it waits again, as it was)
  searchBar.hidden = searchView.hidden = true;
  for (const el of [searchView, searchBar]) el.classList.remove("sv-peek", "sv-in");
}
// The search page, built and laid out ahead of time (phones, and a trackpad
// once it has swiped), waiting off to the left of Home: a swipe past Home
// then only moves it. Built in the swipe's first frame it was ~18ms (the
// page, then its layout): 2-3 frames lost just as it should follow the
// finger. It waits where a swipe brings it from (sv-peek), drawn (sv-in),
// out of reach (inert, set while idle: it restyles the whole page, ~4ms,
// so never in a swipe's frames); rebuilt while idle when older than
// SV_FRESH_MS / 2.
let svPrepped = false, svPrepAt = 0;
const SV_FRESH_MS = 30e3;
const canPrep = () => view === "all" && (touchScreen.matches || wheelSwiped);
function waitOffScreen() {
  for (const el of [searchView, searchBar]) el.classList.add("sv-peek", "sv-in");
  searchBar.hidden = searchView.hidden = false;
  svPrepped = true;
  idle(() => { if (svPrepped) searchView.inert = searchBar.inert = true; }, { timeout: 1000 });
}
function unprepSearch() {
  if (!svPrepped) return;
  svPrepped = false;
  searchBar.hidden = searchView.hidden = true;
  for (const el of [searchView, searchBar]) { el.classList.remove("sv-peek", "sv-in"); el.inert = false; }
}
function prepSearch() {
  if (searchOpen || svSwipe || (!searchView.hidden && !svPrepped)) return; // (open, or on its way in)
  if (!canPrep()) return unprepSearch(); // (another league: no search page to its left)
  if (typeof settled === "function" && !settled()) return prepSearchLater();
  if (svPrepped && Date.now() - svPrepAt < SV_FRESH_MS / 2) return;
  waitOffScreen();
  searchView.scrollTop = 0;
  renderSearch();
  loadUpcoming();
  void searchView.offsetHeight; // (its layout now, while nothing moves)
  svPrepAt = Date.now();
}
const idle = window.requestIdleCallback || ((f) => setTimeout(f, 150));
let prepQueued = false;
function prepSearchLater() {
  if (prepQueued) return;
  prepQueued = true;
  idle(() => { prepQueued = false; prepSearch(); }, { timeout: 1000 });
}
// Out of search: a page open here closes first, then the search page fades
function exitSearch(then, { instant = false } = {}) {
  if (!searchOpen) return then?.();
  searchOpen = false;
  const seq = ++svSeq;
  searchInput.blur();
  clearTimeout(searchTimer);
  clearInterval(homeGhostTimer);
  // (the landing of a swipe back to Home: kept light. On phones the page
  // isn't taken down, it goes back to wait off screen (stale: rebuilt when
  // idle), and the big panel's places aren't remeasured (alignTop: 700px and
  // up only). Both were ~15ms in the frame the swipe settled.)
  const gone = () => {
    svClear([searchView, searchBar]); // (swiped away: back in place)
    if (canPrep()) { waitOffScreen(); svPrepAt = 0; prepSearchLater(); }
    else {
      searchBar.hidden = searchView.hidden = true;
      for (const el of [searchView, searchBar]) el.classList.remove("sv-peek");
    }
    document.body.classList.remove("search-open");
    homeGhost?.remove(); // (the Home page's copy: done with)
    homeGhost = null;
    if (!phoneMQ.matches && typeof alignTop === "function") alignTop();
  };
  const fade = () => {
    showList(false);
    // What's under it changes first (a league picked: its scores), then the
    // fade starts two frames on, with nothing else to do as it runs (the
    // change, done as it began, held its first frames back)
    then?.();
    if (instant) {
      searchBar.classList.remove("sv-in");
      searchView.classList.remove("sv-in");
      return gone(); // (swiped away: off the screen already)
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (searchOpen || seq !== svSeq) return;
      searchBar.classList.remove("sv-in");
      searchView.classList.remove("sv-in");
      searchTimer = setTimeout(gone, reducedMotion() ? 0 : 220);
    }));
  };
  if (pageOpen()) {
    navCloseAll();
    searchTimer = setTimeout(fade, reducedMotion() ? 0 : 300);
  } else fade();
}
// A league: its scores (the league button's menu, or a league in the results)
function leaveSearchFor(k) {
  exitSearch(() => {
    if (k === view) return;
    applyTheme(k);
    setView(k);
  });
}
// Phones: a swipe to the left goes back to Home, the Home page pushing the
// search page away (as the game sheets push each other: one comes in as the
// other goes, 16px apart). The Home page that comes in is a copy of it, as it
// is under the search page (its header, the cards on screen, the tab bar),
// made ahead of time: a layer the size of the screen, which Safari draws in
// full even off the screen, so it comes in drawn. (The page itself, moved
// off the screen, Safari stops drawing: it came back blank for a moment.)
// At the end the search page goes and the copy with it, the real one there
// under it, the same. Let go far enough (or flicked) it's done, or both
// spring back. Not while a page is open here, or dragging a circle.
let svSwipe = null;
const SV_GAP = 16; // (between the two pages, as between the game sheets)
const phoneMQ = matchMedia("(max-width: 699.98px)");
let homeGhost = null, homeGhostTimer = 0;
// Exit's own width (phones: it folds from exactly that to nothing as you type)
function measureExit() {
  const ex = searchBar.querySelector(".sv-exit");
  if (ex && !searchBar.classList.contains("sv-typing") && ex.offsetWidth) searchBar.style.setProperty("--exit-w", `${ex.offsetWidth}px`);
}
function buildHomeGhost() {
  const g = document.createElement("div");
  g.className = "sv-home-ghost";
  g.setAttribute("aria-hidden", "true");
  g.inert = true;
  for (const el of [document.querySelector(".top"), main, tabbarEl]) {
    if (!el || el.hidden) continue;
    const r = el.getBoundingClientRect();
    const c = el.cloneNode(true);
    c.removeAttribute("id");
    for (const x of c.querySelectorAll("[id]")) x.removeAttribute("id");
    c.style.cssText += `;position:absolute;left:${r.left}px;top:${r.top}px;right:auto;bottom:auto;width:${r.width}px;height:${r.height}px;margin:0;transform:none;translate:none;transition:none;opacity:1`;
    g.append(c);
  }
  homeGhost?.remove();
  document.body.append(g);
  homeGhost = g;
}
// The Home page that comes in: phones, its copy; 700px and up (a trackpad),
// the page itself, which stays drawn under the search page there
const svHome = () => phoneMQ.matches ? (homeGhost ? [homeGhost] : []) : [document.querySelector(".top"), main];
function svMove(x) {
  for (const el of [searchView, searchBar]) el.style.transform = `translate3d(${x}px, 0, 0)`;
  for (const el of svHome()) el.style.transform = `translate3d(${innerWidth + SV_GAP + x}px, 0, 0)`;
}
function svClear(els) {
  for (const el of els) el.style.transition = el.style.transform = "";
}
searchView.addEventListener("touchstart", (e) => {
  const t = e.touches[0];
  svSwipe = e.touches.length === 1 && !pageOpen() && !e.target.closest(".sv-editing")
    ? { x0: t.clientX, y0: t.clientY, dx: 0, on: false, w: innerWidth, pts: [{ x: t.clientX, t: e.timeStamp }] }
    : null;
}, { passive: true });
searchView.addEventListener("touchmove", (e) => {
  const s = svSwipe;
  if (!s) return;
  const t = e.touches[0];
  const dx = t.clientX - s.x0, dy = t.clientY - s.y0;
  if (!s.on) {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    if (dx > 0 || Math.abs(dx) < 1.15 * Math.abs(dy)) return (svSwipe = null); // (a scroll, or the wrong way)
    s.on = true;
    showList(false);
    searchInput.blur();
    if (!homeGhost) buildHomeGhost(); // (not made yet: now, at the latest)
  }
  e.preventDefault(); // (ours: the page doesn't scroll while it slides)
  s.dx = Math.min(0, dx);
  s.pts.push({ x: t.clientX, t: e.timeStamp });
  if (s.pts.length > 8) s.pts.shift();
  svMove(s.dx);
}, { passive: false });
function svRelease(e) {
  const s = svSwipe;
  svSwipe = null;
  if (!s?.on) return;
  const last = s.pts[s.pts.length - 1], first = s.pts.find((p) => last.t - p.t <= 80) || s.pts[0];
  svFinish(s, last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0, e.type === "touchcancel");
}
// Let go (a finger, or a trackpad's two): on to Home if far enough or
// flicked, at the swipe's speed, or both pages spring back
function svFinish(s, vx, cancelled) {
  const go = !cancelled && (s.dx < -s.w * 0.22 || (vx < -0.18 && s.dx < -10));
  const w = s.w + SV_GAP;
  const { ms, ease } = glideTiming(go ? w + s.dx : -s.dx, Math.abs(vx), go ? 250 : 200, go ? 400 : 340);
  const tr = ms ? `transform ${ms}ms ${ease}` : "none";
  const home = svHome();
  for (const el of [searchView, searchBar, ...home]) el.style.transition = tr;
  svMove(go ? -w : 0);
  setTimeout(() => {
    if (homeGhost) homeGhost.style.transition = "";
    if (go) exitSearch(null, { instant: true }); // (the real Home page, under the copy: the same)
    else svClear([searchView, searchBar]);
    if (!phoneMQ.matches) svClear(home); // (the page itself: in place, as it was, under or out)
    if (!go) return;
    homeGhost?.remove();
    homeGhost = null;
  }, ms + 30);
}
// Trackpad: the same swipe back to Home from two fingers going left
// (cards.js turns the wheel steps into a drag)
wheelSwipers.push({
  claim: (e, dx) => searchOpen && !pageOpen() && dx < 0 && !svSwipe && !e.target.closest?.(".sv-editing"),
  start() {
    svSwipe = { dx: 0, on: true, w: innerWidth, wheel: true };
    showList(false);
    searchInput.blur();
    if (phoneMQ.matches && !homeGhost) buildHomeGhost();
  },
  move(dx) {
    if (!svSwipe?.wheel) return;
    svSwipe.dx = Math.min(0, dx);
    svMove(svSwipe.dx);
  },
  end(dx, vx) {
    const s = svSwipe;
    svSwipe = null;
    if (!s?.wheel) return;
    s.dx = Math.min(0, dx);
    svFinish(s, vx, false);
  },
});
searchView.addEventListener("touchend", svRelease, { passive: true });
searchView.addEventListener("touchcancel", svRelease, { passive: true });
// Esc: the list closes first; then an open page (its own Esc: game.js,
// team.js); then search
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !searchOpen || leagueMenuOpen()) return;
  if (!searchList.hidden) {
    e.preventDefault();
    e.stopPropagation(); // (only the list: not the page under it too)
    return showList(false);
  }
  if (pageOpen()) return;
  e.preventDefault();
  exitSearch();
}, true); // (first, while a menu Esc is about to close still counts as open)
