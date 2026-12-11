// Team page (team.js).
// Click a team's logo on any scoreboard card or inside an open game's matchup
// hero to explore that team's record, highlighted game, and full season
// schedule (Previous Games / Upcoming, grouped by collapsible months).
//
// One #team-view: the big panel's twin on tablet / desktop (>= 700px), drawn
// over the open game, and the slide-up sheet on phones (< 700px).

const teamView = $("team-view");
const TEAM_CACHE_MS = 300000;
const teamCache = new Map(); // "league:id" → { at, info, events }
const teamInFlight = new Map(); // "league:id" → Promise<entry | null>

let openTeamId = null;
let openTeamLeague = null;
let openTeamFromGame = null;   // game id if pushed over an open game
let openTeamSourceGame = null; // snapshot from scoreboard/game for immediate hero + featured card
let openTeamTab = "upcoming";  // "upcoming" | "previous"
let openTeamVs = null;         // an opponent's id: only the games against it (a matchup from search)
let teamLoadSeq = 0;
let teamSheetTimer = 0;
let teamFadeTimer = 0;
let teamSnapTimer = 0;
let teamAnimUntil = 0;
let teamAnimateSeg = false;
const teamCollapsed = new Set(); // "view:monthKey"

const isTeamOpen = () => !!openTeamId;
// A matchup (search): the schedule keeps only the games against that opponent
// The opponent in a matchup, for the hero: name, logo, record, rank
function matchupOpp(events) {
  // (their game together now: the next one, else the last; its ranks are now's)
  const theirs = events.filter((e) => e.opp.id === openTeamVs);
  const ev = theirs.find((e) => e.phase !== "post") || theirs[theirs.length - 1];
  const own = ev && [ev.away, ev.home].find((t) => t?.id === openTeamId);
  const oppInfo = teamCache.get(`${openTeamLeague}:${openTeamVs}`)?.info; // (its own page's: loaded for its colors)
  const row = typeof teamById === "function" ? teamById(openTeamLeague, openTeamVs) : null;
  const logo = ev?.opp.logo || (typeof teamLogo === "function" ? teamLogo(openTeamLeague, openTeamVs) : "");
  return {
    name: row?.[2] || ev?.opp.fullName || ev?.opp.shortName || "",
    logo,
    heroLogo: heroLogoUrl(logo),
    record: lookupOppRecord(openTeamLeague, openTeamVs) || ev?.opp.record || oppInfo?.record || "",
    rank: ev?.opp.rank || lookupConfRank(openTeamLeague, openTeamVs) || "",
    ownRank: own?.rank || "", // (the team's own rank, from the same game: the two match)
  };
}
const vsGames = (events) => (openTeamVs ? events.filter((ev) => ev.opp.id === openTeamVs) : events);
// The opponent's full name, from the team lists (search loaded them), else its games
function vsName(events) {
  const t = typeof teamById === "function" ? teamById(openTeamLeague, openTeamVs) : null;
  return t?.[2] || events.find((ev) => ev.opp.id === openTeamVs)?.opp.fullName || "";
}

// ---------- helpers ----------
const TP_CHEVRON = `<svg class="tp-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.5 6 4l3.5 3.5"/></svg>`;
const TP_BACK_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>`;
const TP_CLOSE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>`;

function heroLogoUrl(url) {
  const s = smallLogo(url);
  return s ? s.replace("&w=96&h=96", "&w=192&h=192") : "";
}

function teamApiBase(leagueKey) {
  const lg = LEAGUES[leagueKey];
  if (!lg || lg.fights) return null;
  return lg.api.replace(/\/scoreboard$/, "");
}

function findTeamFallback(leagueKey, teamId, sourceGame) {
  const sid = String(teamId);
  if (sourceGame) {
    for (const side of ["away", "home"]) {
      const t = sourceGame[side];
      if (t && String(t.id) === sid) {
        return {
          id: sid,
          name: t.fullName || t.abbr || "",
          shortName: t.abbr || "",
          abbr: t.abbr || "",
          color: t.color || "",
          logo: t.logo || "",
          heroLogo: heroLogoUrl(t.logo || ""),
          record: t.record || "",
          standing: "",
          rank: t.rank || null,
        };
      }
    }
  }
  // Search current scoreboard cache
  const games = last?.[leagueKey];
  if (Array.isArray(games)) {
    for (const g of games) {
      for (const side of ["away", "home"]) {
        const t = g[side];
        if (t && String(t.id) === sid) {
          return {
            id: sid,
            name: t.fullName || t.abbr || "",
            shortName: t.abbr || "",
            abbr: t.abbr || "",
            color: t.color || "",
            logo: t.logo || "",
            heroLogo: heroLogoUrl(t.logo || ""),
            record: t.record || "",
            standing: "",
            rank: t.rank || null,
          };
        }
      }
    }
  }
  return { id: sid, name: "", shortName: "", abbr: "", logo: "", heroLogo: "", record: "", standing: "", rank: null };
}

const TP_TV_MAP = { Fox: "FOX", NBCSN: "NBCS", "NBC Sports": "NBCS", "NBC Sports Network": "NBCS", "Disney Plus": "Disney+", "ESPN Plus": "ESPN+", "Paramount Plus": "Paramount+", "Apple TV Plus": "Apple TV+" };
function parseTeamBroadcasts(comp) {
  const raw = [];
  const list = [
    // (the team schedule puts radio, e.g. "ERADM", in broadcasts too: dropped like the scoreboard's)
    ...(comp?.broadcasts || []).filter((b) => !isRadioFeed(b)).map((b) => ({ market: b.market, names: b.media?.shortName ? [b.media.shortName] : Array.isArray(b.names) ? b.names : [] })),
    ...(comp?.geoBroadcasts || []).filter((b) => !isRadioFeed(b)).map((b) => ({ market: b.market, names: [b.media?.shortName || b.media?.name || ""].filter(Boolean) })),
  ];
  for (const b of list) {
    const market = String(b.market?.type || b.market || "").toLowerCase();
    const isNational = market === "national";
    for (const n of b.names) {
      const clean = TP_TV_MAP[n] || (typeof TV_NAMES !== "undefined" && TV_NAMES[n]) || n;
      if (isNational || (!market && typeof NATIONAL_NET !== "undefined" && NATIONAL_NET.test(NETWORK_NAMES?.[clean] || clean))) {
        if (typeof isDroppedAddon === "function" ? isDroppedAddon(clean) : (typeof ADD_ON !== "undefined" && ADD_ON.test(clean))) continue;
        raw.push(clean);
      }
    }
  }
  if (!raw.length) return "";
  const withP = typeof withPeacock === "function" ? withPeacock([...new Set(raw)]) : [...new Set(raw)];
  // (the one order: streaming, cable, over-the-air: cards.js orderNetworks)
  return orderNetworks(withP).slice(0, 3).join("/");
}

function lookupConfRank(leagueKey, teamId) {
  if (!teamId || typeof confStandings === "undefined") return null;
  const sid = String(teamId);
  const st = confStandings.get(leagueKey);
  if (!st?.groups) return null;
  for (const grp of st.groups) {
    const idx = grp.rows?.findIndex((r) => r.id === sid);
    if (idx != null && idx >= 0) {
      const row = grp.rows[idx];
      return (row.seed && Number.isFinite(row.seed)) ? String(row.seed) : String(idx + 1);
    }
  }
  return null;
}

function parseTeamSpread(comp, fix) {
  const details = comp?.odds?.[0]?.details;
  if (!details) return "";
  const [team, ...rest] = details.split(" ");
  return rest.length ? `${fix(team)} ${rest.join(" ")}` : details;
}

function lookupOppRecord(leagueKey, teamId) {
  if (!teamId) return "";
  const sid = String(teamId);
  const st = typeof confStandings !== "undefined" ? confStandings.get(leagueKey) : null;
  if (st?.groups) {
    for (const grp of st.groups) {
      const row = grp.rows?.find((r) => r.id === sid);
      if (row && row.w !== "" && row.l !== "") return `${row.w}-${row.l}${Number(row.t) > 0 ? `-${row.t}` : ""}`; // (NFL ties: 7-5-1)
    }
  }
  const games = last?.[leagueKey];
  if (Array.isArray(games)) {
    for (const g of games) {
      for (const s of ["away", "home"]) {
        if (g[s] && String(g[s].id) === sid && g[s].record) return g[s].record;
      }
    }
  }
  return "";
}

function lookupGameSpread(eventId, sourceGame) {
  const fromSnap = (g) => {
    const det = g?.extras?.[1] || "";
    return /^(\S+ [-+]?\d+(?:\.\d+)?|EVEN)$/i.test(det) ? det : "";
  };
  if (sourceGame && String(sourceGame.id) === String(eventId)) {
    const s = fromSnap(sourceGame);
    if (s) return s;
  }
  const [, g] = findGame(String(eventId));
  return fromSnap(g);
}

function parseScheduleEvents(data, leagueKey, teamId) {
  const fix = (x) => LEAGUES[leagueKey]?.abbr?.[x] || x || "";
  const sid = String(teamId);
  const nowYear = new Date().getFullYear();
  const out = [];

  for (const ev of data?.events || []) {
    const comp = ev.competitions?.[0];
    if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length < 2) continue;
    const st = comp.status?.type || {};
    const state = st.state || (st.completed ? "post" : "pre");
    const date = ev.date ? new Date(ev.date) : null;
    if (!date || Number.isNaN(date.getTime())) continue;

    const readSide = (c) => {
      const t = c.team || {};
      const logoHref = t.logos?.[0]?.href || t.logo || "";
      const rawScore = c.score?.displayValue ?? (typeof c.score === "object" ? "" : c.score);
      const rank = c.curatedRank?.current;
      return {
        id: t.id ? String(t.id) : "",
        abbr: t.abbreviation ? fix(t.abbreviation) : "TBD",
        shortName: t.shortDisplayName || t.displayName || (t.abbreviation ? fix(t.abbreviation) : "TBD"),
        fullName: t.displayName || t.shortDisplayName || "",
        logo: smallLogo(logoHref),
        score: rawScore != null ? String(rawScore) : "",
        winner: c.winner === true,
        record: c.record?.[0]?.displayValue || c.records?.[0]?.summary || "",
        rank: rank && rank <= 25 ? rank : null,
      };
    };

    const rawAway = comp.competitors.find((c) => c.homeAway === "away") || comp.competitors[1];
    const rawHome = comp.competitors.find((c) => c.homeAway === "home") || comp.competitors[0];
    const away = readSide(rawAway);
    const home = readSide(rawHome);
    const isHome = home.id === sid;
    const me = isHome ? home : away;
    const opp = isHome ? away : home;

    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const monthLabel = date.toLocaleDateString(undefined, { month: "long" });
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    const day = date.getDate();

    out.push({
      id: String(ev.id),
      league: leagueKey,
      date,
      monthKey,
      monthLabel,
      weekday,
      day,
      phase: state === "post" || st.completed ? "post" : state === "in" ? "in" : "pre",
      status: st.shortDetail || st.description || "",
      tv: parseTeamBroadcasts(comp),
      spread: parseTeamSpread(comp, fix),
      away,
      home,
      me,
      opp,
      isHome,
      won: me.winner,
      lost: opp.winner,
    });
  }
  out.sort((a, b) => a.date - b.date);
  return out;
}

function loadTeamData(leagueKey, teamId) {
  const key = `${leagueKey}:${teamId}`;
  const cached = teamCache.get(key);
  if (cached && Date.now() - cached.at < TEAM_CACHE_MS) return Promise.resolve(cached);
  if (teamInFlight.has(key)) return teamInFlight.get(key);

  const base = teamApiBase(leagueKey);
  if (!base) return Promise.resolve(null);

  const sig = AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined;
  const p = fetch(`${base}/teams/${teamId}/schedule`, { signal: sig })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((rawSched) => {
      if (!rawSched) return null;
      const fix = (x) => LEAGUES[leagueKey]?.abbr?.[x] || x || "";
      const t = rawSched.team || {};
      const logoHref = t.logoDark || t.logo || "";
      const info = {
        id: String(teamId),
        name: t.displayName || "",
        shortName: t.shortDisplayName || t.name || "",
        abbr: t.abbreviation ? fix(t.abbreviation) : "",
        logo: smallLogo(logoHref),
        heroLogo: heroLogoUrl(logoHref),
        record: t.recordSummary || "",
        standing: t.standingSummary || "",
        rank: t.rank && t.rank <= 25 ? t.rank : null,
        color: t.color || "",
      };
      const events = parseScheduleEvents(rawSched, leagueKey, teamId);
      const entry = { at: Date.now(), info, events };
      teamCache.set(key, entry);
      // Seed game.js's Recent Form cache from the schedule we already fetched
      if (typeof formResolved !== "undefined" && !formResolved.has(key)) {
        const formGames = events
          .filter((ev) => ev.phase === "post")
          .map((ev) => ({
            date: ev.date,
            result: ev.won ? "W" : ev.lost ? "L" : "T",
            score: `${ev.me.score}-${ev.opp.score}`,
            at: ev.isHome ? "vs" : "@",
            opp: ev.opp.abbr,
          }));
        formResolved.set(key, formGames);
      }
      return entry;
    })
    .finally(() => teamInFlight.delete(key));
  teamInFlight.set(key, p);
  return p;
}
function preloadTeamData(leagueKey, teamId) {
  if (!leagueKey || !teamId || LEAGUES[leagueKey]?.fights) return;
  loadTeamData(leagueKey, String(teamId));
}
let gameTeamsTimer = 0;
function preloadGameTeams(leagueKey, game) {
  clearTimeout(gameTeamsTimer);
  if (!leagueKey || !game || LEAGUES[leagueKey]?.fights) return;
  const ids = [game.away?.id, game.home?.id].filter(Boolean).map(String);
  if (!ids.length) return;
  gameTeamsTimer = setTimeout(() => {
    for (const id of ids) preloadTeamData(leagueKey, id);
  }, 160);
}

// ---------- rendering ----------
function groupByMonth(events, descending = false) {
  const list = descending ? [...events].reverse() : events;
  const map = new Map();
  for (const ev of list) {
    let g = map.get(ev.monthKey);
    if (!g) { g = { key: ev.monthKey, label: ev.monthLabel, games: [] }; map.set(ev.monthKey, g); }
    g.games.push(ev);
  }
  return [...map.values()];
}

function tpDateBadge(ev) {
  const today = sameDay(startOfDay(ev.date), startOfDay(new Date()));
  return `
    <div class="tp-date${today ? " is-today" : ""}">
      <span class="tp-wd">${today ? "Today" : esc(ev.weekday)}</span>
      <span class="tp-day">${tightOnes(ev.day)}</span>
    </div>`;
}
// The rounded font's "1" has extra room on its right ("1 3"): pull what
// follows it in (team.css .tp-one). Other pairs are left as the font sets them.
const tightOnes = (n) => String(n).replace(/1(?=\d)/g, '<span class="tp-one">1</span>');

function tpLogoImg(logo, cls = "tp-opp-logo", eager = false) {
  if (!logo) return `<span class="logo-ph ${cls}" aria-hidden="true"></span>`;
  return `<img class="${cls}" src="${logo}" alt="" width="34" height="34" decoding="async"${eager ? "" : ' loading="lazy"'} style="--logo-scale: ${logoScale(logo)}" onerror="logoFailed(this)">`;
}

function renderUpcomingRow(ev, { featured = false, eager = false } = {}) {
  const hidden = spoiled.has(ev.id);
  const live = ev.phase === "in";
  const timeStr = live
    ? (hidden ? "Live · Hidden" : esc(ev.status || "Live"))
    : TIME_FMT.format(ev.date);
  const oppName = `${ev.opp.rank ? `<span class="tp-rank">${ev.opp.rank}</span>` : ""}${esc(ev.opp.shortName)}`;
  const oppRec = ev.opp.record || lookupOppRecord(ev.league, ev.opp.id);
  const spread = !hidden && !live ? (ev.spread || lookupGameSpread(ev.id, openTeamSourceGame)) : "";
  const watchParts = [
    ev.tv ? `<span class="tp-tv">${esc(ev.tv)}</span>` : "",
    spread ? `<span class="tp-spread">${esc(spread)}</span>` : "",
  ].filter(Boolean);
  const bottomRight = watchParts.length ? `<span class="tp-watch">${watchParts.join('<span class="tp-dot">·</span>')}</span>` : "";

  return `
    <li class="tp-item">
      <button class="tp-row${featured ? " is-featured" : ""}${live ? " is-live" : ""}" type="button" data-tp-game="${esc(ev.id)}">
        ${tpDateBadge(ev)}
        <div class="tp-logo-slot">${tpLogoImg(ev.opp.logo, "tp-opp-logo", featured || eager)}</div>
        <div class="tp-info">
          <div class="tp-line">
            <span class="tp-match"><span class="tp-at">${ev.isHome ? "vs" : "@"}</span><span class="tp-opp-name">${oppName}</span></span>
            <span class="tp-time${live && !hidden ? " live" : ""}">${timeStr}</span>
          </div>
          ${oppRec || bottomRight ? `<div class="tp-line tp-sub"><span class="tp-rec">${esc(oppRec)}</span>${bottomRight}</div>` : ""}
        </div>
      </button>
    </li>`;
}

// A matchup's game still to come: laid out like its finals (away on top,
// home under, each with its record), the time at the right and "TV · spread"
// under it
function renderNextRow(ev, { eager = false } = {}) {
  const spread = ev.spread || lookupGameSpread(ev.id, openTeamSourceGame);
  const watch = [ev.tv ? `<span class="tp-tv">${esc(ev.tv)}</span>` : "", spread ? `<span class="tp-spread">${esc(spread)}</span>` : ""].filter(Boolean);
  const teamLine = (t) => {
    const rec = t.record || lookupOppRecord(ev.league, t.id) || teamCache.get(`${ev.league}:${t.id}`)?.info?.record || "";
    return `
    <div class="tp-st-team">
      ${t.logo
        ? `<img class="tp-st-logo" src="${t.logo}" alt="" width="26" height="26" decoding="async"${eager ? "" : ' loading="lazy"'} style="--logo-scale: ${logoScale(t.logo)}" onerror="logoFailed(this)">`
        : `<span class="logo-ph tp-st-logo" aria-hidden="true"></span>`}
      <span class="tp-st-nm">
        <span class="tp-st-name">${t.rank ? `<span class="tp-rank">${t.rank}</span>` : ""}${esc(t.shortName || t.abbr)}</span>
        ${rec ? `<span class="tp-st-rec">${esc(rec)}</span>` : ""}
      </span>
    </div>`;
  };
  return `
    <li class="tp-item">
      <button class="tp-row tp-row-stack tp-row-next" type="button" data-tp-game="${esc(ev.id)}">
        ${tpDateBadge(ev)}
        <div class="tp-st-teams">
          ${teamLine(ev.away)}
          ${teamLine(ev.home)}
        </div>
        <div class="tp-next-when">
          <span class="tp-time">${TIME_FMT.format(ev.date)}</span>
          ${watch.length ? `<span class="tp-watch">${watch.join('<span class="tp-dot">·</span>')}</span>` : ""}
        </div>
      </button>
    </li>`;
}

function renderLiveRow(ev, { featured = false, eager = false } = {}) {
  const hidden = spoiled.has(ev.id);
  const clock = hidden ? "Hidden" : esc(ev.status || "Live");
  const logo = (t) => t.logo
    ? `<img class="tp-lv-logo" src="${t.logo}" alt="" width="34" height="34" decoding="async"${featured || eager ? "" : ' loading="lazy"'} style="--logo-scale: ${logoScale(t.logo)}" onerror="logoFailed(this)">`
    : `<span class="logo-ph tp-lv-logo" aria-hidden="true"></span>`;
  return `
    <li class="tp-item">
      <button class="tp-row tp-row-live${featured ? " is-featured" : ""}" type="button" data-tp-game="${esc(ev.id)}">
        <span class="tp-lv-logo-cell away">${logo(ev.away)}</span>
        <span class="tp-lv-sc away">${hidden ? "" : esc(ev.away.score ?? "")}</span>
        <span class="tp-lv-clock${hidden ? " hidden" : ""}">${clock}</span>
        <span class="tp-lv-sc home">${hidden ? "" : esc(ev.home.score ?? "")}</span>
        <span class="tp-lv-logo-cell home">${logo(ev.home)}</span>
        <span class="tp-lv-name away">${esc(ev.away.shortName || ev.away.abbr)}</span>
        <span class="tp-lv-tv">${!hidden && ev.tv ? esc(ev.tv) : ""}</span>
        <span class="tp-lv-name home">${esc(ev.home.shortName || ev.home.abbr)}</span>
      </button>
    </li>`;
}

function renderFinalRow(ev, { featured = false, eager = false } = {}) {
  const hidden = spoiled.has(ev.id);
  const winCls = (t) => {
    if (hidden) return "";
    if (t.winner) return " won";
    return (ev.away.winner || ev.home.winner) ? " lost" : "";
  };
  const teamLine = (t) => `
    <div class="tp-st-team${winCls(t)}">
      ${t.logo
        ? `<img class="tp-st-logo" src="${t.logo}" alt="" width="26" height="26" decoding="async"${featured || eager ? "" : ' loading="lazy"'} style="--logo-scale: ${logoScale(t.logo)}" onerror="logoFailed(this)">`
        : `<span class="logo-ph tp-st-logo" aria-hidden="true"></span>`}
      <span class="tp-st-nm">
        <span class="tp-st-name">${t.rank ? `<span class="tp-rank">${t.rank}</span>` : ""}${esc(t.shortName || t.abbr)}</span>
        ${t.record && !hidden ? `<span class="tp-st-rec">${esc(t.record)}</span>` : ""}
      </span>
      <span class="tp-st-sc">${hidden ? "" : esc(t.score)}</span>
    </div>`;
  const wl = hidden ? "" : ev.won ? "w" : ev.lost ? "l" : "t";
  return `
    <li class="tp-item">
      <button class="tp-row tp-row-stack${featured ? " is-featured" : ""}" type="button" data-tp-game="${esc(ev.id)}"${wl ? ` data-wl="${wl}"` : ""}>
        ${tpDateBadge(ev)}
        <div class="tp-st-teams">
          ${teamLine(ev.away)}
          ${teamLine(ev.home)}
        </div>
      </button>
    </li>`;
}

// ---------- moving through the stack (game.js navStack) ----------
let gameUnderTimer = 0, teamUnderTimer = 0;

// A game from a team page, a team from a game page: always a new layer on top
function navOpenGame(gid, lg) {
  openGameOver(String(gid), lg);
}
function navOpenTeam(tid, lg, { sourceGame = null, sourceLogo = null } = {}) {
  if (!lg || LEAGUES[lg]?.fights) return;
  openTeamOverGame(String(tid), lg, { sourceGame, sourceLogo });
}

// From search (or a favorite in the league menu): the team page on its own,
// the first layer (anything open closes); vs: a matchup, only the games
// against that team
function openTeamRoot(tid, lg, { vs = null } = {}) {
  if (!lg || !LEAGUES[lg] || LEAGUES[lg].fights) return;
  if (navStack.length > 1) clearTeamLayers();
  if (isTeamOpen()) closeTeam({ backToGame: false, instant: true });
  const entry = { kind: "team", id: String(tid), league: lg, vs: vs ? String(vs) : null };
  if (navStack.length) navReset(entry);
  else navPush(entry);
  openTeam(String(tid), lg, { vs });
}

// The team page stays drawn, under a game; its state is put away (the stack
// keeps which team it is) so nothing on it reacts until it's back on top
function suspendTeam() {
  teamLogoFlight?.cancel();
  clearTimeout(teamFadeTimer);
  openTeamId = openTeamLeague = openTeamFromGame = openTeamSourceGame = null;
  teamLoadSeq++;
  teamView.classList.add("tp-under");
}
function resumeTeam(entry) {
  openTeamId = entry.id;
  openTeamLeague = entry.league;
  openTeamFromGame = entry.fromGame || null;
  teamView.classList.remove("tp-under");
}
function clearTeamView() {
  clearTimeout(teamFadeTimer);
  clearTimeout(teamSheetTimer);
  clearTimeout(teamSnapTimer);
  teamView.hidden = true;
  teamView.innerHTML = "";
  teamView.classList.remove("tp-in", "tp-over", "sheet-in", "tp-pinned", "tp-swiped-back", "tp-under");
  teamView.style.setProperty("--tp-dx", "0px");
  teamView.style.setProperty("--sheet-dy", "0px");
  teamView.style.pointerEvents = teamView.style.transition = teamView.style.transform = teamView.style.opacity = "";
}
// Every team page layer gone, the game on top (if any) alone (game.js openGame)
function clearTeamLayers() {
  clearTimeout(teamUnderTimer);
  clearTimeout(gameUnderTimer);
  teamLogoFlight?.cancel();
  openTeamId = openTeamLeague = openTeamFromGame = openTeamSourceGame = null;
  teamLoadSeq++;
  clearTeamView();
  mainGameView.classList.remove("gv-top", "gv-under-team");
  mainGameView.style.opacity = "";
}
function clearGameView() {
  clearTimeout(gameUnderTimer);
  clearPeeks();
  mainGameView.hidden = true;
  mainGameView.innerHTML = "";
  mainGameView.classList.remove("sheet-in", "gv-top", "gv-under-team");
  mainGameView.style.pointerEvents = mainGameView.style.transition = mainGameView.style.transform = mainGameView.style.opacity = "";
  setSheetProp("--sheet-dx", "0px");
  setSheetProp("--sheet-dy", "0px");
}
// Instant game snapshot from the open team's cached schedule so opening any
// past or upcoming game never renders an empty header or waits for /summary
function teamSnapForGame(gid, leagueKey) {
  const entry = openTeamId ? teamCache.get(`${leagueKey}:${openTeamId}`) : null;
  const ev = entry?.events?.find((e) => e.id === String(gid));
  if (!ev) return null;
  const color = entry.info?.color || "";
  const withTeam = (t) => ({
    ...t,
    record: t.record || (t.id === entry.info?.id ? entry.info.record : lookupOppRecord(leagueKey, t.id)) || "",
    color: t.id === entry.info?.id ? color : "",
    fav: !!(t.id && isFavorite(leagueKey, t.id)),
  });
  return {
    id: ev.id,
    leagueKey,
    start: ev.date,
    phase: ev.phase,
    status: ev.phase === "pre" ? TIME_FMT.format(ev.date) : ev.status,
    extras: [ev.tv || "", ev.spread || ""],
    away: withTeam(ev.away),
    home: withTeam(ev.home),
  };
}

// Quietly preload the games currently visible on the team page (2 at a time),
// so tapping a row opens the full game immediately with no loading skeleton
let tpVisTimer = 0, tpVisQueue = [], tpVisBusy = 0;
function preloadTeamGamesSoon(wait = 120) {
  clearTimeout(tpVisTimer);
  if (!openTeamId || !openTeamLeague) return;
  tpVisTimer = setTimeout(() => (window.requestIdleCallback || setTimeout)(preloadTeamVisible, { timeout: 600 }), wait);
}
function preloadTeamVisible() {
  if (!openTeamId || !openTeamLeague || document.hidden || navigator.connection?.saveData) return;
  if (typeof preloadGame !== "function") return;
  const body = teamView.querySelector(".tp-body");
  if (!body) return;
  const br = body.getBoundingClientRect();
  const lg = openTeamLeague, tid = openTeamId;
  const seen = new Set(), items = [];
  for (const btn of body.querySelectorAll("[data-tp-game]")) {
    const id = btn.dataset.tpGame;
    if (!id || seen.has(id) || btn.closest(".tp-month.collapsed")) continue;
    const r = btn.getBoundingClientRect();
    if (!r.height || r.bottom < br.top - 120) continue;
    if (r.top > br.bottom + 240) break;
    seen.add(id);
    items.push({ id, lg, tid });
    if (items.length >= 8) break;
  }
  tpVisQueue = items.filter(({ id }) => {
    const e = typeof preloaded !== "undefined" ? preloaded.get(id) : null;
    return !(e && !e.failed && (!e.at || Date.now() - e.at < 120000));
  });
  for (let n = tpVisBusy; n < 2; n++) nextTeamPreload();
}
function nextTeamPreload() {
  if (!tpVisQueue.length) return;
  tpVisBusy++;
  const go = () => {
    if (!openTeamId || scrollingNow() || tpDrag) {
      if (!openTeamId) { tpVisQueue = []; tpVisBusy--; return; }
      return void setTimeout(go, 180);
    }
    const item = tpVisQueue.shift();
    if (!item || openTeamId !== item.tid || openTeamLeague !== item.lg) { tpVisBusy--; return nextTeamPreload(); }
    const snap = teamSnapForGame(item.id, item.lg);
    preloadGame(item.id, { low: true, league: item.lg, snap });
    const ready = (typeof preloaded !== "undefined" && preloaded.get(item.id)?.ready) || Promise.resolve();
    ready.finally(() => { tpVisBusy--; nextTeamPreload(); });
  };
  go();
}

function endGameState() {
  if (openId && summary && !summary.fight && typeof preloaded !== "undefined") {
    preloaded.set(openId, { at: Date.now(), parsed: summary, ready: Promise.resolve() });
  }
  openId = openLeague = openSnap = summary = null;
  clearInterval(summaryTimer);
}

// Layer 2 or 3: a game over the team page. Desktop swaps cleanly in place
// (zero view-transition / opacity flicker); phones glide 24px in from the right.
function openGameOver(gid, lg) {
  const snap = teamSnapForGame(gid, lg); // read before suspendTeam() clears openTeamId
  navPush({ kind: "game", id: gid, league: lg });
  gameLayer = navStack.length - 1;
  suspendTeam();
  clearTimeout(gameUnderTimer);
  endGameState(); // (saves any open game's summary into preloaded before clearing)
  const sheet = isSheet();
  mainGameView.style.transition = "none";
  mainGameView.style.pointerEvents = "";
  mainGameView.classList.remove("gv-under-team");
  mainGameView.classList.toggle("sheet-in", sheet);
  setSheetProp("--sheet-dx", sheet ? "40px" : "0px");
  setSheetProp("--sheet-dy", "0px");
  if (sheet) {
    mainGameView.style.opacity = "0";
    setSheetOpen(true);
  } else {
    mainGameView.style.opacity = "";
  }
  // Render synchronously BEFORE raising gv-top so old content never flashes
  // on top of the team page, and skip wash cross-fade from any previous game.
  washFadeOff = true;
  try { openGame(gid, lg, false, { keepTeam: true, snap }); } finally { washFadeOff = false; }
  mainGameView.classList.add("gv-top");
  if (sheet) {
    void mainGameView.offsetHeight;
    mainGameView.style.transition = "";
    setSheetProp("--sheet-dx", "0px");
    mainGameView.style.opacity = "";
  } else {
    mainGameView.style.transition = "";
  }
}

// Layer 2 or 3: a team page over the game (the page that was under the game,
// if any, is drawn again on the way back: showTeamUnder)
function openTeamOverGame(tid, lg, { sourceGame, sourceLogo }) {
  navPush({ kind: "team", id: tid, league: lg, fromGame: openId });
  clearTimeout(teamUnderTimer);
  if (teamView.classList.contains("tp-under")) clearTeamView();
  // (a full-size game over a team page stays full size under this one, so
  // going back to it doesn't resize it: .gv-top.gv-under-team, style.css)
  // Layer 2 (over the first game, still sheet-sized): grows to full size with
  // the logo flying in, the move into the team. Past that, every page is
  // full size already: a short slide in from the right, fading in.
  const grow = !mainGameView.classList.contains("gv-top");
  openTeam(tid, lg, { fromGame: openId, sourceGame, sourceLogo: grow ? sourceLogo : null, grow });
}

// Back from a team page to the game under it (fades, or follows a swipe right);
// with a team page under that game, it's drawn again once the fade is done
function popTeamLayer() {
  const game = navStack[navStack.length - 1];
  const under = navStack[navStack.length - 2];
  closeTeam({ backToGame: true, fromHistory: true });
  if (!under) return;
  clearTimeout(teamUnderTimer);
  teamUnderTimer = setTimeout(() => {
    if (navStack[navStack.length - 1] !== game || openTeamId) return;
    showTeamUnder(under);
  }, reducedMotion() ? 0 : isSheet() ? 480 : 270);
}
function showTeamUnder(entry) {
  clearTeamView();
  teamView.style.transition = "none";
  openTeam(entry.id, entry.league, { noSlide: true, keepGame: true, vs: entry.vs });
  if (entry.fromGame) {
    // (it was over a game: its back arrow and look, for when it's on top again)
    openTeamFromGame = entry.fromGame;
    teamView.classList.add("tp-over");
    const cached = teamCache.get(`${entry.league}:${entry.id}`);
    renderTeamView(cached || null, !cached);
  }
  suspendTeam();
  mainGameView.classList.remove("gv-under-team");
  mainGameView.classList.add("gv-top");
  void teamView.offsetHeight;
  teamView.style.transition = "";
}

// Back from a game to the team page under it: instant on desktop (no ghost
// overlay or view transition), 24px right fade (or swipe glide) on phones
function popGameLayer() {
  const team = navStack[navStack.length - 1];
  const under = navStack[navStack.length - 2];
  const sheet = isSheet();
  const swiped = sheet && parseFloat(mainGameView.style.getPropertyValue("--sheet-dx")) > 0;
  endGameState();
  clearPeeks();
  mainGameView.style.pointerEvents = "none";
  if (sheet && !swiped) { setSheetProp("--sheet-dx", "40px"); mainGameView.style.opacity = "0"; }
  else if (!sheet) mainGameView.classList.remove("gv-top");
  resumeTeam(team);
  clearTimeout(gameUnderTimer);
  const finish = () => {
    if (openId || navStack[navStack.length - 1] !== team) return;
    clearGameView();
    if (!under) return;
    mainGameView.style.transition = "none";
    mainGameView.classList.add("gv-under-team");
    if (sheet) mainGameView.classList.add("sheet-in");
    gameLayer = navStack.length - 2;
    if (gameLayer > 0) mainGameView.classList.add("gv-top"); // (over a team page itself: full size)
    washFadeOff = true;
    try { openGame(under.id, under.league, false, { keepTeam: true }); } finally { washFadeOff = false; }
    void mainGameView.offsetHeight;
    mainGameView.style.transition = "";
  };
  if (!sheet || reducedMotion()) finish();
  else gameUnderTimer = setTimeout(finish, swiped ? 220 : 480);
}

// Everything closes at once (grab bar, X, swipe down) with a game over a team
// page: both sheets slide down together as one unified sheet, never revealing
// the team page behind the game
function closeAllSheets() {
  clearTimeout(teamUnderTimer);
  clearTimeout(gameUnderTimer);
  teamLogoFlight?.cancel();
  openTeamId = openTeamLeague = openTeamFromGame = openTeamSourceGame = null;
  teamLoadSeq++;
  endGameState();
  document.body.classList.remove("sheet-drag");
  const flyLeft = sheetFlyUntil - performance.now();
  const flying = flyLeft > 0;
  sheetFlyUntil = 0;
  let ms = reducedMotion() ? 0 : flying ? Math.round(flyLeft) : SHEET_CLOSE_MS;
  if (!flying) {
    const { y, tr, gone } = sheetExit(); // (off the screen at speed: game.js)
    teamView.style.transition = tr;
    teamView.style.transform = `translate3d(0px, ${y}px, 0)`;
    mainGameView.style.transition = tr;
    mainGameView.style.transform = `translate3d(0px, ${y}px, 0)`;
    ms = gone;
  }
  teamView.classList.remove("sheet-in", "tp-over", "tp-in");
  for (const el of sheetPanels) el.classList.remove("sheet-in");
  sheetScrim.style.opacity = "";
  clearTimeout(sheetDimTimer);
  sheetDimTimer = setTimeout(() => { if (!openTeamId && !openId) setSheetOpen(false); }, Math.round(ms * 0.2));
  clearTimeout(teamSheetTimer);
  teamSheetTimer = setTimeout(() => {
    if (openTeamId || openId) return;
    clearTeamView();
    clearGameView();
    document.documentElement.classList.remove("game-open");
    document.body.classList.remove("game-open");
    setSheetOpen(false);
    markSelected();
  }, ms + 30);
}

function renderScheduleMonths(events, tabView, vs = "") {
  if (!events.length) {
    if (tabView === "all") return `<p class="tp-empty">No games against ${esc(vs)} this season.</p>`;
    const which = tabView === "previous" ? "previous" : "upcoming";
    return `<p class="tp-empty">${vs ? `No ${which} games against ${esc(vs)}.` : `No ${which} games scheduled.`}</p>`;
  }
  const groups = groupByMonth(events, tabView === "previous");
  let idx = 0;
  return groups.map((g) => {
    const key = `${tabView}:${g.key}`;
    const fixed = tabView === "all"; // (a matchup's few games: months as plain labels, no folding)
    const closed = !fixed && teamCollapsed.has(key);
    const rows = g.games.map((ev) => {
      const eager = idx++ < 10;
      return ev.phase === "post" ? renderFinalRow(ev, { eager }) : ev.phase === "in" ? renderLiveRow(ev, { eager }) : fixed ? renderNextRow(ev, { eager }) : renderUpcomingRow(ev, { eager });
    }).join("");
    return `
      <div class="tp-month${closed ? " collapsed" : ""}" data-month="${esc(key)}">
        ${fixed
          ? `<div class="tp-month-head tp-month-fixed"><span>${esc(g.label)}</span></div>`
          : `<button class="tp-month-head" type="button" aria-expanded="${!closed}">
          <span>${esc(g.label)}</span>
          ${TP_CHEVRON}
        </button>`}
        <div class="tp-month-wrap"><ul class="tp-list">${rows}</ul></div>
      </div>`;
  }).join("");
}

function findFeaturedEvent(events, sourceGame) {
  const today = startOfDay(new Date());
  const isTodayEv = (d) => d && sameDay(startOfDay(d), today);

  // Only show the Today card if the team actually has a game today (pre, live, or final)
  const todayEv = events.find((e) => isTodayEv(e.date));
  if (todayEv) {
    // Overlay freshest live scoreboard status & scores when the game is on today's scoreboard
    const [, liveSnap] = findGame(todayEv.id);
    const snap = liveSnap || (sourceGame && String(sourceGame.id) === todayEv.id ? sourceGame : null);
    if (snap && (snap.phase === "in" || snap.phase === "post")) {
      return {
        ...todayEv,
        phase: snap.phase,
        status: snap.status || todayEv.status,
        away: { ...todayEv.away, score: snap.away?.score ?? todayEv.away.score, winner: snap.away?.winner ?? todayEv.away.winner },
        home: { ...todayEv.home, score: snap.home?.score ?? todayEv.home.score, winner: snap.home?.winner ?? todayEv.home.winner },
      };
    }
    return todayEv;
  }

  if (sourceGame?.start && isTodayEv(new Date(sourceGame.start))) {
    const sid = String(openTeamId);
    const away = sourceGame.away, home = sourceGame.home;
    if (away && home) {
      const isHome = String(home.id) === sid;
      const date = new Date(sourceGame.start);
      return {
        id: String(sourceGame.id),
        league: openTeamLeague,
        date,
        monthKey: "",
        monthLabel: "",
        weekday: date.toLocaleDateString(undefined, { weekday: "short" }),
        day: date.getDate(),
        phase: sourceGame.phase || "pre",
        status: sourceGame.status || "",
        tv: (sourceGame.extras?.[0] && typeof NATIONAL_NET !== "undefined" && NATIONAL_NET.test(sourceGame.extras[0])) ? sourceGame.extras[0] : "",
        spread: lookupGameSpread(sourceGame.id, sourceGame),
        away: { ...away, shortName: away.fullName || away.abbr },
        home: { ...home, shortName: home.fullName || home.abbr },
        me: isHome ? home : away,
        opp: isHome ? { ...away, shortName: away.fullName || away.abbr } : { ...home, shortName: home.fullName || home.abbr },
        isHome,
        won: (isHome ? home : away).winner,
        lost: (isHome ? away : home).winner,
      };
    }
  }
  return null;
}

function syncTeamSeg(animate = false) {
  const bar = teamView.querySelector(".tp-segbar");
  const thumb = bar?.querySelector(".gv-seg-thumb");
  const active = bar?.querySelector(".gv-seg.on");
  if (!bar || !thumb || !active) return;
  slideThumb(thumb, { x: active.offsetLeft, w: active.offsetWidth }, animate);
}

const ACT_STAR = STAR.replace('class="fav-star" viewBox="0 0 24 24" aria-label="Favorite"', 'viewBox="0 0 24 24" aria-hidden="true"');
function renderTeamView(data = null, loading = false, failed = false) {
  if (!openTeamId || !openTeamLeague) return;
  const league = LEAGUES[openTeamLeague];
  const fallback = findTeamFallback(openTeamLeague, openTeamId, openTeamSourceGame);
  const info = {
    ...fallback,
    ...(data?.info || {}),
    name: data?.info?.name || fallback.name || "Team",
    logo: data?.info?.logo || fallback.logo,
    heroLogo: data?.info?.heroLogo || fallback.heroLogo || heroLogoUrl(fallback.logo),
    record: data?.info?.record || fallback.record,
    standing: data?.info?.standing || "",
    rank: data?.info?.rank || fallback.rank,
  };
  const fav = isFavorite(openTeamLeague, openTeamId);
  const events = vsGames(data?.events || []);
  const vs = openTeamVs ? vsName(data?.events || []) : "";

  // A matchup: every game between them in one list, in date order (no
  // Today card, no Previous / Upcoming)
  const combined = !!openTeamVs;
  const featured = combined ? null : findFeaturedEvent(events, openTeamSourceGame);
  const upcoming = events.filter((e) => e.phase !== "post" && (!featured || e.id !== featured.id));
  const previous = events.filter((e) => e.phase === "post");

  // Default to Previous Games if there are no upcoming games at all
  if (data && !combined && openTeamTab === "upcoming" && !upcoming.length && previous.length) {
    openTeamTab = "previous";
  }

  teamView.dataset.league = openTeamLeague;
  teamView.setAttribute("aria-label", info.name);

  // The team's color, tamed, as a wash across the page's top (an accent, not
  // the whole page: team.css), on desktop and phones alike
  // A matchup: both teams' colors, as a game's page has them: the left
  // team's on the left, the other's on the right, meeting in the middle (the
  // other team's color: from its own schedule, loaded once, then drawn again)
  const wash = tameColor(info.color);
  if (wash) teamView.style.setProperty("--team-wash", wash.css);
  else teamView.style.removeProperty("--team-wash");
  teamView.classList.toggle("tp-matchup", !!openTeamVs);
  if (openTeamVs) {
    const oppInfo = teamCache.get(`${openTeamLeague}:${openTeamVs}`)?.info;
    if (!oppInfo) {
      const vsNow = openTeamVs, idNow = openTeamId;
      loadTeamData(openTeamLeague, vsNow).then((d) => {
        if (d && openTeamVs === vsNow && openTeamId === idNow) renderTeamView(teamCache.get(`${openTeamLeague}:${openTeamId}`) || null, false);
      });
    }
    const w = tameMatchup({ color: info.color }, { color: oppInfo?.color || "" });
    teamView.style.setProperty("--team-wash", w.away);
    teamView.style.setProperty("--team-wash-b", oppInfo ? w.home : "transparent");
  } else teamView.style.removeProperty("--team-wash-b");

  const isOverlay = !!openTeamFromGame;
  const mobileBackBtn = isOverlay
    ? `<button class="gv-x tp-back-x" data-tp-back aria-label="Back to game">${TP_BACK_ICON}</button>`
    : `<button class="gv-x" data-tp-close aria-label="Close team page">${TP_CLOSE_ICON}</button>`;

  const pinName = openTeamVs && vs ? `${info.name} vs ${vs}` : info.name;

  // Favorite this team (the star in the top row: gold when it's one)
  const favWhat = `${fav ? "Unfavorite" : "Favorite"} ${info.name}`;
  const favAct = `<button class="top-act act-fav${fav ? " on" : ""}" data-tp-fav aria-pressed="${fav}" aria-label="${esc(favWhat)}" title="${esc(favWhat)}">${ACT_STAR}</button>`;
  const sheetTopHtml = `
    <div class="gv-sheet-top tp-sheet-top">
      ${mobileBackBtn}
      <button class="gv-grab" data-tp-close aria-label="Close team page"><i></i></button>
      <div class="tp-sheet-title" aria-hidden="true">
        <span class="tp-pin-name">${esc(pinName)}</span>
      </div>
      <span class="top-acts">${favAct}<span class="gv-sheet-lg" aria-hidden="true">${leagueIcon(openTeamLeague)}</span></span>
    </div>`;

  const desktopBarHtml = `
    <div class="gv-bar tp-bar">
      <button class="gv-close" ${isOverlay ? "data-tp-back" : "data-tp-close"} aria-label="${isOverlay ? "Back to game" : "Close team page"}">
        ${TP_BACK_ICON}
        <span>${isOverlay ? "Game" : typeof searchIsOpen === "function" && searchIsOpen() ? "Back" : "Scores"}</span>
      </button>
      <div class="tp-pin-mid" aria-hidden="true">
        <span class="tp-pin-name">${esc(pinName)}</span>
      </div>
      <span class="top-acts">${favAct}<span class="gv-league">${leagueIcon(openTeamLeague)}${esc(league.title || league.name)}</span></span>
    </div>`;

  // Conference overall standing for pro leagues (NBA/NFL/MLB), AP rank for college
  const standingNum = info.rank || lookupConfRank(openTeamLeague, openTeamId);
  // A matchup: both teams side by side, each as its team page shows it
  const opp = openTeamVs ? matchupOpp(data?.events || []) : null;
  const heroSide = (t, isFav) => `
      <div class="tp-vs-side${isFav ? " fav" : ""}">
        <div class="tp-hero-logo-wrap" style="--logo-scale: ${logoScale(t.logo)}">
          ${t.heroLogo
            ? `<img class="tp-hero-logo" src="${t.heroLogo}" alt="" width="88" height="88" decoding="async" onerror="logoFailed(this)">`
            : `<span class="logo-ph tp-hero-logo" aria-hidden="true"></span>`}
        </div>
        <h2 class="tp-name">${t.rank ? `<span class="tp-hero-rank">${esc(t.rank)}</span>\u2060` : ""}${esc(t.name)}</h2>
        ${t.record ? `<p class="tp-meta">${esc(t.record)}</p>` : ""}
      </div>`;
  const heroHtml = opp ? `
    <header class="tp-hero tp-hero-vs">
      ${heroSide({ ...info, rank: (opp.ownRank || standingNum) }, fav)}
      <span class="tp-vs-word" aria-hidden="true">vs</span>
      ${heroSide(opp, isFavorite(openTeamLeague, openTeamVs))}
    </header>` : `
    <header class="tp-hero${fav ? " fav" : ""}">
      <div class="tp-hero-logo-wrap" style="--logo-scale: ${logoScale(info.logo)}">
        ${info.heroLogo
          ? `<img class="tp-hero-logo" src="${info.heroLogo}" alt="" width="88" height="88" decoding="async" onerror="logoFailed(this)">`
          : `<span class="logo-ph tp-hero-logo" aria-hidden="true"></span>`}
        ${fav ? STAR : ""}
      </div>
      <h2 class="tp-name">${standingNum ? `<span class="tp-hero-rank">${esc(standingNum)}</span>\u2060` : ""}${esc(info.name)}</h2>
      ${info.record ? `<p class="tp-meta">${esc(info.record)}</p>` : ""}
    </header>`;

  const featuredRow = featured
    ? featured.phase === "post"
      ? renderFinalRow(featured, { featured: true })
      : featured.phase === "in"
        ? renderLiveRow(featured, { featured: true })
        : renderUpcomingRow(featured, { featured: true })
    : "";
  const featuredHtml = featured
    ? `<section class="gv-tile tp-tile tp-featured">
        <ul class="tp-list">${featuredRow}</ul>
      </section>`
    : "";

  let scheduleBody;
  if (loading && !data) {
    scheduleBody = `
      <div class="tp-months">
        <div class="tp-skel" aria-hidden="true">
          <i></i><i></i><i></i><i></i>
        </div>
      </div>`;
  } else if (failed && !data) {
    scheduleBody = `
      <div class="tp-months">
        <div class="gv-msg tp-msg">
          <p>Couldn't load schedule.</p>
          <button class="gv-more" type="button" data-tp-retry>Try Again</button>
        </div>
      </div>`;
  } else {
    const activeList = combined ? events : openTeamTab === "previous" ? previous : upcoming;
    scheduleBody = `<div class="tp-months">${renderScheduleMonths(activeList, combined ? "all" : openTeamTab, vs)}</div>`;
  }

  // .tp-dock holds the Today card (if any) + the Schedule card's top cap
  // (rounded top corners + Previous/Upcoming segmented control) so both cards
  // stick at the exact same moment while .tp-body scrolls natively up & down.
  // (the Today card scrolls away with the page; only the tabs stick. The
  // empty marker sits where the dock would be unstuck: team.js
  // updateTeamScrollState compares the two to know when it's stuck.)
  const dockHtml = `
    ${featuredHtml}
    <div class="tp-dock-mark" aria-hidden="true"></div>
    <div class="tp-dock">
      <div class="tp-sched-head${combined ? " tp-sched-plain" : ""}">
        ${combined ? `<h3 class="tp-sched-title">Games</h3>` : `<div class="gv-segbar gv-segbar-fill tp-segbar" role="tablist">
          <span class="gv-seg-thumb" aria-hidden="true"></span>
          <button class="gv-seg${openTeamTab === "previous" ? " on" : ""}" type="button" role="tab" data-tp-tab="previous" aria-selected="${openTeamTab === "previous"}"><span class="tp-seg-lbl">Previous<span class="tp-seg-ext"> Games</span></span></button>
          <button class="gv-seg${openTeamTab === "upcoming" ? " on" : ""}" type="button" role="tab" data-tp-tab="upcoming" aria-selected="${openTeamTab === "upcoming"}"><span class="tp-seg-lbl">Upcoming<span class="tp-seg-ext"> Games</span></span></button>
        </div>`}
      </div>
    </div>`;

  const schedBodyHtml = `
    <section class="tp-sched-body">
      ${scheduleBody}
    </section>`;

  const prevScroll = teamView.querySelector(".tp-body")?.scrollTop || 0;
  teamView.classList.remove("tp-pinned");
  teamView.innerHTML = `
    ${sheetTopHtml}
    ${desktopBarHtml}
    <div class="tp-body">
      <div class="tp-head-wrap">
        ${heroHtml}
      </div>
      ${dockHtml}
      ${schedBodyHtml}
      <p class="gv-credit">Data by ESPN</p>
    </div>`;

  const body = teamView.querySelector(".tp-body");
  if (body && prevScroll > 0 && !loading) {
    body.scrollTop = prevScroll;
    updateTeamPin();
  }

  const anim = teamAnimateSeg;
  teamAnimateSeg = false;
  syncTeamSeg(anim);
  fitTeamPinTitle();
  placeTeamSchedule();
  markTeamStuckMonths();
  if (data) preloadTeamGamesSoon(120);
}

// Measure #team-view dimensions, .tp-dock height, and static scroll offsets once
// so 120Hz scroll frames in .tp-body do pure arithmetic with ZERO layout reads.
let tpScrollM = null;
function placeTeamSchedule() {
  const body = teamView.querySelector(".tp-body");
  if (!body) { tpScrollM = null; return; }
  const page = teamView.getBoundingClientRect();
  const bodyBox = body.getBoundingClientRect();
  if (!page.width || !page.height) return;

  const dock = body.querySelector(".tp-dock");
  const months = body.querySelector(".tp-months");
  const anchor = body.querySelector(".tp-meta") || body.querySelector(".tp-name");
  // (in layout px: measured while the sheet opens, the page is scaled down by
  // its animation, and screen sizes came out short: the stuck tabs' backdrop
  // ended before the panel's edge, a lighter block beside the card)
  const k = teamView.offsetWidth ? page.width / teamView.offsetWidth : 1;
  const headOff = Math.round((bodyBox.top - page.top) / k); // 68px (.gv-sheet-top)
  const dockH = dock ? Math.floor(dock.offsetHeight) : 0;
  const mLeft = months ? Math.round((months.getBoundingClientRect().left - page.left) / k) : 0;

  const y = body.scrollTop;
  const topInBody = (el) => el.getBoundingClientRect().top - bodyBox.top + y;
  const pinAt = anchor ? topInBody(anchor) + anchor.offsetHeight : Infinity;
  tpScrollM = { body, pinAt, dock };

  const s = body.style;
  s.setProperty("--tp-w", `${teamView.offsetWidth}px`);
  s.setProperty("--tp-h", `${teamView.offsetHeight}px`);
  s.setProperty("--tp-head-off", `${headOff}px`);
  s.setProperty("--tp-dock-h", `${dockH}px`);
  s.setProperty("--tp-m-x", `${mLeft}px`);
  if (dock) s.setProperty("--tp-d-x", `${Math.round((dock.getBoundingClientRect().left - page.left) / k)}px`);
  updateTeamScrollState();
}

// Live Today card team names: centered under the logo unless too long.
function fitTeamPinTitle() {
  // "Previous Games" / "Upcoming Games", both shortened to "Previous" /
  // "Upcoming" only when either doesn't fit
  for (const bar of teamView.querySelectorAll(".tp-segbar")) {
    bar.classList.remove("tp-seg-short");
    const tight = [...bar.querySelectorAll(".gv-seg")].some((b) => {
      const lbl = b.querySelector(".tp-seg-lbl"), cs = getComputedStyle(b);
      const room = b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return lbl && room > 0 && lbl.getBoundingClientRect().width > room + 0.01;
    });
    if (tight) bar.classList.add("tp-seg-short");
  }
  // Measured exactly, the same in every browser: its width uncapped (its
  // whole name) against the room it has. (scrollWidth rounds, so a name
  // 0.5–1px too wide, like "Celtics" at 49 of 48px, passed as fitting and
  // showed "Celti…"; a Range around clipped text can measure only what shows.)
  for (const lvName of teamView.querySelectorAll(".tp-lv-name")) {
    lvName.classList.remove("is-long");
    const room = lvName.getBoundingClientRect().width;
    if (!room) continue;
    lvName.style.maxWidth = "none";
    const whole = lvName.getBoundingClientRect().width;
    lvName.style.maxWidth = "";
    if (whole > room + 0.01) lvName.classList.add("is-long");
  }
}

function updateTeamScrollState() {
  const m = tpScrollM;
  if (!m || !m.body.isConnected) return;
  const y = m.body.scrollTop;
  const pinned = Number.isFinite(m.pinAt) && y >= m.pinAt - 1;
  // Stuck = pushed off its own spot, read from the page as it is now (positions
  // measured once at render went stale as logos and the Today card loaded, so
  // a month header could stick without its backdrop and show the rows under it)
  const mark = m.body.querySelector(".tp-dock-mark");
  const dockStuck = !!(m.dock && mark && m.dock.getBoundingClientRect().top - mark.getBoundingClientRect().top > 0.5);
  if (teamView.classList.contains("tp-pinned") !== pinned) teamView.classList.toggle("tp-pinned", pinned);
  if (m.dock && m.dock.classList.contains("is-stuck") !== dockStuck) m.dock.classList.toggle("is-stuck", dockStuck);
  for (const month of m.body.querySelectorAll(".tp-month")) {
    const head = month.firstElementChild;
    if (!head?.classList.contains("tp-month-head")) continue;
    const stuck = head.getBoundingClientRect().top - month.getBoundingClientRect().top > 1.5; // (1px: the border between months)
    if (head.classList.contains("is-stuck") !== stuck) head.classList.toggle("is-stuck", stuck);
  }
}
const markTeamStuckMonths = updateTeamScrollState;
const updateTeamPin = updateTeamScrollState;

let tpScrollRaf = 0;
teamView.addEventListener("scroll", (e) => {
  if (!e.target.classList?.contains("tp-body")) return;
  preloadTeamGamesSoon(180);
  if (tpScrollRaf) return;
  tpScrollRaf = requestAnimationFrame(() => {
    tpScrollRaf = 0;
    updateTeamScrollState();
  });
}, { capture: true, passive: true });

// ---------- logo flight morph (apple-sports style) ----------

// ---------- open / close ----------
// A copy of the logo flies from one spot to the other (the real ones hidden
// meanwhile): from the game to the team page at layer 2, and back
let teamLogoFlight = null;
function flyTeamLogo(fromEl, toEl, fromRect = null, toRect = null) {
  teamLogoFlight?.cancel();
  teamLogoFlight = null;
  if (!fromEl || !toEl || reducedMotion()) return;
  const from = fromRect || fromEl.getBoundingClientRect();
  const to = toRect || toEl.getBoundingClientRect();
  if (!from.width || !to.width) return;
  const copy = document.createElement("img");
  copy.className = "tp-logo-flight";
  copy.src = toEl.src || fromEl.src;
  copy.alt = "";
  Object.assign(copy.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
  document.body.append(copy);
  fromEl.style.visibility = "hidden";
  toEl.style.visibility = "hidden";
  const anim = copy.animate(
    [
      { transform: `translate3d(${from.left - to.left}px, ${from.top - to.top}px, 0) scale(${from.width / to.width}, ${from.height / to.height})` },
      { transform: "translate3d(0, 0, 0) scale(1, 1)" },
    ],
    { duration: isSheet() ? 460 : 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
  );
  teamLogoFlight = anim;
  const cleanup = () => {
    copy.remove();
    fromEl.style.visibility = "";
    toEl.style.visibility = "";
    if (teamLogoFlight === anim) teamLogoFlight = null;
  };
  anim.finished.then(cleanup, cleanup);
}

function openTeam(teamId, leagueKey, opts = {}) {
  if (!teamId || !leagueKey || !LEAGUES[leagueKey] || LEAGUES[leagueKey].fights) return;
  // (history: the stack in game.js does it; noSlide: in place, no slide up;
  // keepGame: drawn under the open game, which stays: showTeamUnder)
  const { fromGame = null, sourceGame = null, sourceLogo = null, grow = false, noSlide = false, keepGame = false, vs = null } = opts;
  const sid = String(teamId);

  clearTimeout(teamSheetTimer);
  clearTimeout(teamFadeTimer);
  clearTimeout(teamSnapTimer);
  teamView.style.pointerEvents = teamView.style.transition = teamView.style.transform = teamView.style.opacity = ""; // (a swap's fade, cut short)

  const wasGameOpen = !!openId && !keepGame;

  // Opening as root from a scoreboard card while a game was open on desktop:
  // clear underlying game state cleanly without closing the split-view shell
  if (!fromGame && wasGameOpen) {
    openId = openLeague = openSnap = summary = null;
    clearInterval(summaryTimer);
    clearPeeks();
    mainGameView.hidden = true;
    mainGameView.innerHTML = "";
    markSelected();
  }

  openTeamId = sid;
  openTeamLeague = leagueKey;
  openTeamFromGame = fromGame || null;
  openTeamSourceGame = sourceGame || null;
  openTeamTab = "upcoming";
  openTeamVs = vs ? String(vs) : null;
  teamCollapsed.clear();
  teamAnimateSeg = false;

  const cached = teamCache.get(`${leagueKey}:${sid}`);
  const isOverlay = !!openTeamFromGame;

  teamView.classList.toggle("tp-over", isOverlay);
  teamView.classList.remove("tp-swiped-back");
  teamView.style.setProperty("--sheet-dy", "0px");
  teamView.style.setProperty("--tp-dx", "0px");
  mainGameView.style.opacity = "";
  teamAnimUntil = reducedMotion() || noSlide ? 0 : performance.now() + (isSheet() ? 460 : 260);

  if (isOverlay && grow) {
    // Layer 2: render once at final scale(1) geometry so placeTeamSchedule &
    // logo target rect are exact, then scale 0.92 → 1 + fade purely on GPU
    if (isSheet()) setSheetOpen(true);
    teamView.hidden = false;
    teamView.style.transition = "none";
    teamView.classList.add("tp-in", "sheet-in");
    renderTeamView(cached || null, !cached);
    const heroLogo = sourceLogo ? teamView.querySelector(".tp-hero-logo") : null;
    const fromRect = sourceLogo ? sourceLogo.getBoundingClientRect() : null;
    const toRect = heroLogo ? heroLogo.getBoundingClientRect() : null;
    teamView.classList.remove("tp-in");
    void teamView.offsetWidth;
    teamView.style.transition = "";
    teamView.classList.add("tp-in");
    mainGameView.classList.add("gv-under-team");
    if (sourceLogo && heroLogo) flyTeamLogo(sourceLogo, heroLogo, fromRect, toRect);
  } else if (isOverlay) {
    // Deeper: full size, 24px in from the right, fading in (like a game over
    // a team page; back: the reverse, closeTeam)
    if (isSheet()) setSheetOpen(true);
    teamView.hidden = false;
    teamView.style.transition = "none";
    teamView.classList.add("tp-in", "sheet-in");
    renderTeamView(cached || null, !cached);
    teamView.style.setProperty("--tp-dx", isSheet() ? "40px" : "24px");
    teamView.style.opacity = "0";
    void teamView.offsetWidth;
    teamView.style.transition = "";
    teamView.style.setProperty("--tp-dx", "0px");
    teamView.style.opacity = "";
    mainGameView.classList.add("gv-under-team");
  } else {
    // Root open (from scoreboard card)
    mainGameView.classList.remove("gv-under-team");
    document.documentElement.classList.add("game-open");
    document.body.classList.add("game-open");
    teamView.hidden = false;
    teamView.classList.add("tp-in");
    renderTeamView(cached || null, !cached);
    alignTop();
    if (isSheet() && noSlide) {
      teamView.style.transition = "none";
      setSheetOpen(true);
      teamView.classList.add("sheet-in");
      void teamView.offsetHeight;
      teamView.style.transition = "";
    } else if (isSheet()) {
      teamView.classList.remove("sheet-in");
      setSheetOpen(true);
      sheetScrim.style.opacity = "";
      // Laid out now, drawn below the screen in the next frame, slid up in
      // the frame after (game.js slideSheet: Safari would start the slide's
      // clock before a busy first frame, and it jumped part way up)
      void teamView.offsetHeight;
      const id = openTeamId;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (openTeamId === id && !teamView.hidden && isSheet()) teamView.classList.add("sheet-in");
      }));
    }
  }

  // Preload league standings so opponent records show on upcoming schedule rows
  if (typeof loadConfStandings === "function") loadConfStandings(leagueKey);

  // Fetch fresh data if not cached (wait until open animation finishes before
  // rebuilding the DOM so 60/120Hz opening frames never drop mid-flight)
  if (!cached || Date.now() - cached.at >= TEAM_CACHE_MS) {
    const seq = ++teamLoadSeq;
    loadTeamData(leagueKey, sid).then((data) => {
      const apply = () => {
        if (seq !== teamLoadSeq || openTeamId !== sid || openTeamLeague !== leagueKey) return;
        renderTeamView(data, false, !data);
      };
      const wait = teamAnimUntil - performance.now();
      if (wait > 12) setTimeout(apply, wait);
      else apply();
    });
  }
}

function closeTeam({ backToGame = true, fromHistory = false, instant = false, swiped = false, glideMs = 240 } = {}) {
  if (!openTeamId) return;

  // Back (over a game) or close everything: through the history, so the
  // phone's back and these agree (→ popstate → navPopTo → here, fromHistory)
  if (!fromHistory && !instant) {
    if (navStack.length) {
      if (backToGame && openTeamFromGame) {
        if (swiped) {
          teamView.classList.add("tp-swiped-back");
          teamView.dataset.glideMs = String(glideMs);
        }
        return navBack();
      }
      return navCloseAll();
    }
    history.replaceState(null, "");
  }

  const wasOverlay = !!openTeamFromGame;
  const closingTeamId = openTeamId;
  const wasSwiped = swiped || teamView.classList.contains("tp-swiped-back");
  const swipedMs = Number(teamView.dataset.glideMs) || glideMs || 200;
  delete teamView.dataset.glideMs;
  const returningToGame = backToGame && wasOverlay && !!openId;

  openTeamId = openTeamLeague = openTeamFromGame = openTeamSourceGame = null;
  teamLoadSeq++;

  if (instant) {
    teamLogoFlight?.cancel();
    mainGameView.classList.remove("gv-under-team");
    mainGameView.style.opacity = "";
    teamView.classList.remove("tp-in", "tp-over", "sheet-in", "tp-swiped-back", "tp-pinned");
    teamView.style.setProperty("--tp-dx", "0px");
    teamView.style.transition = teamView.style.transform = teamView.style.opacity = "";
    teamView.hidden = true;
    teamView.innerHTML = "";
    return;
  }

  if (returningToGame) {
    // The reverse of how it came in. After a swipe right: off to the right,
    // from where the finger left it. Back to the first game: shrinks to its
    // size and fades, the logo flying back. Deeper: 24px right, fading out.
    const toFirst = !mainGameView.classList.contains("gv-top");
    mainGameView.classList.remove("gv-under-team");
    mainGameView.style.opacity = "";
    let cleanupMs = isSheet() ? 480 : 270;
    const alreadyGliding = teamView.dataset.swipingOut === "1";
    delete teamView.dataset.swipingOut;
    if (wasSwiped) {
      const dur = reducedMotion() ? 0 : swipedMs;
      if (!alreadyGliding) {
        teamView.style.transition = dur ? `transform ${dur}ms cubic-bezier(0.22, 1, 0.36, 1)` : "none";
        teamView.style.transform = `translate3d(${(teamView.offsetWidth || 400) + 16}px, 0px, 0)`;
      }
      cleanupMs = dur + 25;
    } else if (toFirst) {
      const heroImg = teamView.querySelector(".tp-hero-logo");
      const body = teamView.querySelector(".tp-body");
      const targetLogo = mainGameView.querySelector(`.gv-logo-btn[data-team-id="${CSS.escape(closingTeamId)}"] img`);
      if (heroImg && body && targetLogo && heroImg.getBoundingClientRect().bottom > body.getBoundingClientRect().top) {
        flyTeamLogo(heroImg, targetLogo); // (only if the logo is still in view)
      }
      teamView.classList.remove("tp-in");
    } else {
      teamView.style.setProperty("--tp-dx", isSheet() ? "40px" : "24px");
      teamView.style.opacity = "0";
      cleanupMs = isSheet() ? 480 : 250;
    }
    teamFadeTimer = setTimeout(() => {
      if (openTeamId) return;
      teamView.hidden = true;
      teamView.innerHTML = "";
      teamView.classList.remove("tp-in", "tp-over", "sheet-in", "tp-pinned", "tp-swiped-back");
      teamView.style.setProperty("--tp-dx", "0px");
      teamView.style.transition = teamView.style.transform = teamView.style.opacity = "";
    }, reducedMotion() ? 0 : cleanupMs);
    return;
  }

  // Closing all the way to the scoreboard
  if (wasOverlay && openId) {
    // Tear down underlying game state cleanly (keep gv-under-team during slide-down so it never flashes)
    openId = openLeague = openSnap = summary = null;
    clearInterval(summaryTimer);
  }

  if (isSheet() && teamView.classList.contains("sheet-in")) {
    document.body.classList.remove("sheet-drag");
    const { y, tr, gone } = sheetExit(); // (off the screen at speed: game.js)
    teamView.style.transition = tr;
    teamView.style.transform = `translate3d(0px, ${y}px, 0)`;
    if (!mainGameView.hidden) {
      mainGameView.style.transition = tr;
      mainGameView.style.transform = `translate3d(0px, ${y}px, 0)`;
    }
    teamView.classList.remove("sheet-in", "tp-over", "tp-in");
    for (const el of sheetPanels) el.classList.remove("sheet-in");
    sheetScrim.style.opacity = "";
    const ms = gone;
    clearTimeout(sheetDimTimer);
    sheetDimTimer = setTimeout(() => { if (!openTeamId && !openId) setSheetOpen(false); }, Math.round(ms * 0.2));
    teamSheetTimer = setTimeout(() => {
      if (openTeamId || openId) return;
      clearPeeks();
      document.documentElement.classList.remove("game-open");
      document.body.classList.remove("game-open");
      teamView.hidden = true;
      teamView.innerHTML = "";
      teamView.classList.remove("tp-in", "tp-over", "tp-pinned", "tp-swiped-back");
      teamView.style.setProperty("--tp-dx", "0px");
      teamView.style.transition = teamView.style.transform = "";
      mainGameView.classList.remove("gv-under-team");
      mainGameView.style.opacity = "";
      mainGameView.style.transition = mainGameView.style.transform = "";
      mainGameView.hidden = true;
      mainGameView.innerHTML = "";
      setSheetOpen(false);
      markSelected();
    }, ms + 30);
    return;
  }

  mainGameView.classList.remove("gv-under-team");
  mainGameView.style.opacity = "";

  clearPeeks();
  document.documentElement.classList.remove("game-open");
  document.body.classList.remove("game-open", "gv-sliding");
  teamView.hidden = true;
  teamView.innerHTML = "";
  teamView.classList.remove("tp-in", "tp-over", "sheet-in");
  mainGameView.hidden = true;
  mainGameView.innerHTML = "";
  markSelected();
}

// ---------- interactions ----------
teamView.addEventListener("click", (e) => {
  if (tpSwallowClick) { tpSwallowClick = false; return e.stopPropagation(); }
  if (e.target.closest("[data-tp-back]")) return closeTeam({ backToGame: true });
  if (e.target.closest("[data-tp-close]")) return closeTeam({ backToGame: false });
  if (e.target.closest("[data-tp-fav]")) {
    const lg = openTeamLeague, id = openTeamId;
    if (isFavorite(lg, id)) SETTINGS.favorites = SETTINGS.favorites.filter((f) => !(f.league === lg && f.id === id));
    else SETTINGS.favorites.push({ league: lg, id });
    settingsChanged(); // (saved, and the scores redrawn with it)
    renderTeamView(teamCache.get(`${lg}:${id}`) || null, false);
    return;
  }

  if (e.target.closest("[data-tp-retry]")) {
    const sid = openTeamId, lg = openTeamLeague;
    teamCache.delete(`${lg}:${sid}`);
    renderTeamView(null, true, false);
    const seq = ++teamLoadSeq;
    loadTeamData(lg, sid).then((data) => {
      if (seq !== teamLoadSeq || openTeamId !== sid || openTeamLeague !== lg) return;
      renderTeamView(data, false, !data);
    });
    return;
  }

  const tab = e.target.closest("[data-tp-tab]");
  if (tab) {
    const next = tab.dataset.tpTab;
    if (next === openTeamTab) return;
    openTeamTab = next;
    teamAnimateSeg = true;
    const cached = teamCache.get(`${openTeamLeague}:${openTeamId}`);
    // Update active tab + month list without wiping hero scroll unnecessarily
    const bar = teamView.querySelector(".tp-segbar");
    bar?.querySelectorAll(".gv-seg").forEach((b) => {
      const on = b.dataset.tpTab === next;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    syncTeamSeg(true);
    // (the thumb starts sliding this frame; the list is swapped the next, so
    // the slide never waits on it)
    afterPaint(() => {
      if (openTeamTab !== next) return; // (switched again meanwhile)
      const monthsEl = teamView.querySelector(".tp-months");
      if (!monthsEl || !cached) return;
      const evs = vsGames(cached.events);
      const featured = findFeaturedEvent(evs, openTeamSourceGame);
      const list = next === "previous"
        ? evs.filter((ev) => ev.phase === "post")
        : evs.filter((ev) => ev.phase !== "post" && (!featured || ev.id !== featured.id));
      monthsEl.innerHTML = renderScheduleMonths(list, next, openTeamVs ? vsName(cached.events) : "");
      placeTeamSchedule();
      markTeamStuckMonths();
      fadeIn(monthsEl); // (like Playoffs / Division: the other list fades in)
      preloadTeamGamesSoon(80);
    });
    return;
  }

  const mHead = e.target.closest("button.tp-month-head");
  if (mHead) {
    const box = mHead.closest(".tp-month");
    if (!box) return;
    const key = box.dataset.month;
    const list = box.querySelector(".tp-month-wrap > .tp-list");
    const closing = !box.classList.contains("collapsed");
    // Closing a month whose header is pinned at the top: the games already
    // scrolled under it would slide back out through it as the page gets
    // shorter. So the page goes back to the month's start and the list up by
    // as much (nothing moves on screen), clipped at the header: its games fold
    // up into the header instead.
    const body = teamView.querySelector(".tp-body");
    const into = closing && list && body ? Math.round(mHead.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientTop) : 0;
    if (into > 0) {
      body.scrollTop -= into;
      list.style.marginTop = `${-into}px`;
      box.classList.add("folding");
    } else if (!closing && list) {
      list.style.marginTop = "";
      box.classList.remove("folding");
    }
    const nowClosed = box.classList.toggle("collapsed");
    mHead.setAttribute("aria-expanded", String(!nowClosed));
    if (nowClosed) teamCollapsed.add(key);
    else teamCollapsed.delete(key);
    requestAnimationFrame(() => { placeTeamSchedule(); updateTeamScrollState(); });
    setTimeout(() => {
      if (box.classList.contains("collapsed") && list) { list.style.marginTop = ""; box.classList.remove("folding"); }
      placeTeamSchedule();
      updateTeamScrollState();
    }, 260);
    return;
  }

  const gameRowBtn = e.target.closest("[data-tp-game]");
  if (gameRowBtn) navOpenGame(gameRowBtn.dataset.tpGame, openTeamLeague);
});

// Preload a game's summary on desktop hover and immediately on press so
// clicking any schedule row opens complete with zero loading wait
let tpHoverTimer = 0;
teamView.addEventListener("pointerover", (e) => {
  if (e.pointerType !== "mouse" || !openTeamId || !openTeamLeague) return;
  const row = e.target.closest?.("[data-tp-game]");
  clearTimeout(tpHoverTimer);
  if (!row || typeof preloadGame !== "function") return;
  const id = row.dataset.tpGame, lg = openTeamLeague;
  tpHoverTimer = setTimeout(() => {
    if (openTeamLeague === lg) preloadGame(id, { league: lg, snap: teamSnapForGame(id, lg) });
  }, 60);
});
teamView.addEventListener("pointerdown", (e) => {
  if (!openTeamId || !openTeamLeague || typeof preloadGame !== "function") return;
  const row = e.target.closest?.("[data-tp-game]");
  if (row) preloadGame(row.dataset.tpGame, { league: openTeamLeague, snap: teamSnapForGame(row.dataset.tpGame, openTeamLeague) });
}, { passive: true });

// Keep segmented thumb aligned on genuine viewport resizes (not animations)
let lastTpW = 0, lastTpH = 0;
const tpResizeObs = new ResizeObserver(() => {
  if (!openTeamId) return;
  const w = teamView.clientWidth, h = teamView.clientHeight;
  if (!w || (w === lastTpW && h === lastTpH)) return;
  lastTpW = w;
  lastTpH = h;
  syncTeamSeg(false);
  fitTeamPinTitle();
  placeTeamSchedule();
});
tpResizeObs.observe(teamView);
document.fonts?.ready.then(() => { if (openTeamId) fitTeamPinTitle(); }); // (names measured in a fallback font run wider once the real one loads)

// Escape closes team page (returning to game if pushed over one)
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !openTeamId) return;
  if (leagueMenuOpen() || !cardMenu.hidden || settingsWanted || cal.classList.contains("open")) return;
  e.stopImmediatePropagation();
  closeTeam({ backToGame: true });
}, true);

// Clicking the dimmed mobile scrim closes team sheet
sheetScrim.addEventListener("click", () => {
  if (openTeamId) closeTeam({ backToGame: false });
});

// ---------- mobile sheet drag-to-dismiss ----------
let tpDrag = null;
let tpGrab = null;
let tpSwallowClick = false;

teamView.addEventListener("touchstart", (e) => {
  if (!openTeamId || e.touches.length !== 1) return (tpDrag = null);
  if (!isSheet() && !openTeamFromGame) return (tpDrag = null);
  const rowTap = e.target.closest?.("[data-tp-game]");
  if (rowTap && openTeamLeague && typeof preloadGame === "function") {
    preloadGame(rowTap.dataset.tpGame, { league: openTeamLeague, snap: teamSnapForGame(rowTap.dataset.tpGame, openTeamLeague) });
  }
  if (teamSnapTimer) {
    clearTimeout(teamSnapTimer);
    teamSnapTimer = 0;
    teamView.style.transition = teamView.style.transform = "";
    mainGameView.style.transition = mainGameView.style.transform = "";
  }
  const t = e.touches[0];
  tpDrag = {
    x: t.clientX,
    y: t.clientY,
    t: e.timeStamp,
    grab: !!e.target.closest?.(".gv-grab"),
    edge: browserEdgeSwipe(t.clientX), // (the browser's own back: game.js)
    scroller: sideScroller(e.target), // (a table that scrolls sideways: its drag while it can still go that way, not swipe back)
    w: teamView.offsetWidth || 1,
    h: teamView.offsetHeight || 1,
    samples: [{ x: t.clientX, y: t.clientY, t: e.timeStamp }],
    mode: null, // "down" | "back"
  };
}, { passive: true });

teamView.addEventListener("touchmove", (e) => {
  if (!tpDrag) return;
  const t = e.touches[0];
  const dx = t.clientX - tpDrag.x;
  const dy = t.clientY - tpDrag.y;

  if (!tpDrag.mode) {
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
    // Swipe right anywhere on a team page pushed over a matchup -> interactive swipe back
    if (tpDrag.edge && Math.abs(dx) > Math.abs(dy)) return (tpDrag = null);
    if (sideScrollsToward(tpDrag.scroller, dx) && Math.abs(dx) > Math.abs(dy)) return (tpDrag = null);
    if (openTeamFromGame && !tpDrag.grab && dx > 0 && Math.abs(dx) > Math.abs(dy)) {
      tpDrag.mode = "back";
      document.body.classList.add("sheet-drag");
    } else if (!tpDrag.grab && Math.abs(dx) > Math.abs(dy)) {
      // Absorb horizontal left swipes (or root team horizontal swipes) so iOS
      // never triggers horizontal overscroll bounce / layer flicker
      tpDrag.mode = "absorb";
    } else if (isSheet() && (tpDrag.grab || (dy > 0 && Math.abs(dy) > Math.abs(dx)))) {
      const body = teamView.querySelector(".tp-body");
      if (tpDrag.grab || !body || body.scrollTop <= 2) {
        tpDrag.mode = "down";
        document.body.classList.add("sheet-drag");
      } else {
        return (tpDrag = null);
      }
    } else {
      // Never intercept normal vertical scrolling — keep 100% native 120Hz iOS momentum
      return (tpDrag = null);
    }
  }

  if (e.cancelable) e.preventDefault();
  if (tpDrag.mode === "absorb") return;
  tpDrag.samples.push({ x: t.clientX, y: t.clientY, t: e.timeStamp });
  if (tpDrag.samples.length > 12) tpDrag.samples.shift();
  if (tpDrag.mode === "back") {
    const x = Math.max(0, dx);
    teamView.style.transform = `translate3d(${x}px, 0px, 0)`;
    if (!isSheet()) mainGameView.style.opacity = String(Math.min(1, x / (tpDrag.w * 0.85)));
  } else {
    const d = Math.max(0, dy);
    teamView.style.transform = `translate3d(0px, ${d}px, 0)`;
    if (openTeamFromGame) mainGameView.style.transform = `translate3d(0px, ${d}px, 0)`;
  }
}, { passive: false });

const endTpTouch = (e) => {
  if (!tpDrag?.mode) return (tpDrag = null);
  if (tpDrag.mode === "absorb") return (tpDrag = null);
  const t = e.changedTouches[0];
  const dx = Math.max(0, t.clientX - tpDrag.x);
  const dy = Math.max(0, t.clientY - tpDrag.y);
  tpDrag.samples.push({ x: t.clientX, y: t.clientY, t: e.timeStamp });
  const vx = sheetReleaseSpeed(tpDrag.samples, "x");
  const vy = sheetReleaseSpeed(tpDrag.samples, "y");
  const { mode, w } = tpDrag;
  tpDrag = null;
  document.body.classList.remove("sheet-drag");
  if (mode === "back") {
    if (dx > w * 0.24 || (dx > 14 && vx > 0.2)) {
      const rest = Math.max(0, w + 16 - dx);
      // On at the finger's speed, settling off the screen (app.js glideTiming),
      // started on the finger's lift (no wait for popstate)
      const { ms, ease } = glideTiming(rest, Math.max(0, vx), 220, 360);
      teamView.dataset.swipingOut = "1";
      teamView.style.transition = ms ? `transform ${ms}ms ${ease}` : "none";
      teamView.style.transform = `translate3d(${w + 16}px, 0px, 0)`;
      return closeTeam({ backToGame: true, swiped: true, glideMs: ms });
    }
    const { ms: dur, ease } = glideTiming(dx, Math.max(0, -vx), 200, 340); // (back into place)
    teamView.style.transition = dur ? `transform ${dur}ms ${ease}` : "none";
    teamView.style.transform = "translate3d(0px, 0px, 0)";
    mainGameView.style.opacity = "";
    clearTimeout(teamSnapTimer);
    teamSnapTimer = setTimeout(() => { teamSnapTimer = 0; teamView.style.transition = teamView.style.transform = ""; }, dur + 25);
    return;
  }
  if (dy > 100 || (dy > 18 && vy > 0.38)) {
    return closeTeam({ backToGame: false });
  }
  const dur = reducedMotion() ? 0 : 160;
  const tr = dur ? `transform ${dur}ms cubic-bezier(0.22, 1, 0.36, 1)` : "none";
  teamView.style.transition = tr;
  teamView.style.transform = "translate3d(0px, 0px, 0)";
  if (openTeamFromGame) {
    mainGameView.style.transition = tr;
    mainGameView.style.transform = "translate3d(0px, 0px, 0)";
  }
  clearTimeout(teamSnapTimer);
  teamSnapTimer = setTimeout(() => {
    teamSnapTimer = 0;
    teamView.style.transition = teamView.style.transform = "";
    if (openTeamFromGame) mainGameView.style.transition = mainGameView.style.transform = "";
  }, dur + 25);
};
teamView.addEventListener("touchend", endTpTouch);
teamView.addEventListener("touchcancel", endTpTouch);

teamView.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || e.button !== 0 || !isSheet() || !e.target.closest?.(".gv-grab")) return;
  tpGrab = { y: e.clientY, t: e.timeStamp, h: teamView.offsetHeight || 1, moved: false };
  e.target.closest(".gv-grab").setPointerCapture(e.pointerId);
});
teamView.addEventListener("pointermove", (e) => {
  if (!tpGrab) return;
  const dy = Math.max(0, e.clientY - tpGrab.y);
  if (!tpGrab.moved && dy < 4) return;
  tpGrab.moved = true;
  document.body.classList.add("sheet-drag");
  teamView.style.setProperty("--sheet-dy", `${dy}px`);
  if (openTeamFromGame) mainGameView.style.setProperty("--sheet-dy", `${dy}px`);
});
const endTpGrab = (e) => {
  if (!tpGrab) return;
  const { y, t, moved } = tpGrab;
  tpGrab = null;
  if (!moved) return;
  tpSwallowClick = true;
  setTimeout(() => (tpSwallowClick = false), 0);
  const dy = Math.max(0, e.clientY - y);
  const v = dy / Math.max(1, e.timeStamp - t);
  document.body.classList.remove("sheet-drag");
  if (dy > 120 || (dy > 20 && v > 0.5)) return closeTeam({ backToGame: false });
  teamView.style.setProperty("--sheet-dy", "0px");
  if (openTeamFromGame) mainGameView.style.setProperty("--sheet-dy", "0px");
};
teamView.addEventListener("pointerup", endTpGrab);
teamView.addEventListener("pointercancel", endTpGrab);

// Crossing 700px either way (a window resized, a tablet turned) closes the
// team page(s) cleanly, leaving the game you were on: the two layouts' pages
// are laid out differently
sheetMQ.addEventListener("change", () => {
  // Layers (a game over a team page…): the game you're on stays, alone;
  // the team pages go
  if (navStack.length > 1) {
    clearTimeout(teamUnderTimer);
    clearTimeout(gameUnderTimer);
    const top = navStack[navStack.length - 1];
    const game = top.kind === "game" ? top : navStack[navStack.length - 2];
    openTeamId = openTeamLeague = openTeamFromGame = openTeamSourceGame = null;
    clearTeamView();
    mainGameView.classList.remove("gv-top", "gv-under-team");
    mainGameView.style.opacity = "";
    setSheetOpen(isSheet() && !!openId);
    document.body.classList.remove("sheet-drag");
    if (game && openId === game.id) { gameLayer = 0; navReset(game); alignTop(); }
    else navCloseAll();
    return;
  }
  if (!openTeamId) return;
  {
    const hadGame = !!openTeamFromGame && !!openId;
    closeTeam({ backToGame: hadGame, instant: true });
    setSheetOpen(isSheet() && hadGame);
    document.body.classList.remove("sheet-drag");
    if (!hadGame) {
      document.documentElement.classList.remove("game-open");
      document.body.classList.remove("game-open");
      markSelected();
      navCloseAll(); // (the team page's history step)
    } else {
      alignTop();
    }
  }
});

window.onTeamStandingsLoaded = (leagueKey) => {
  if (!openTeamId || openTeamLeague !== leagueKey) return;
  const cached = teamCache.get(`${openTeamLeague}:${openTeamId}`);
  if (cached) renderTeamView(cached, false, false);
};

// Clean up any stale team history state on fresh reload
if (history.state?.team) history.replaceState(null, "", location.pathname);
