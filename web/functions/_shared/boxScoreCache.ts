// Shared by /ottelut/[gameId] (the full report) and the dashboard's "Viime
// yön ottelut" click-to-expand info box: fetch a finished game's box score
// from the NHL API on first request and cache it in game_box_scores, or
// read it straight from the cache on every later request (by either
// route). Extracted here so both places share one cache-read/fetch/write
// path instead of the dashboard re-implementing its own copy.

import { attachGoalClips, buildGoalEvents, buildGoalieChanges, buildPenaltyEvents, buildShootoutAttempts, buildTeamStats, parseTimeline, resolveFinalType, serializeTimeline, type RawPlayByPlay, type RawShift } from "./boxscore";
import { rosterNationalities, teamPlayerStats } from "./gameReport";
import type { GameBoxScoreRow, GameRow, GoalEvent, GoalieChange, GoalieGameStat, PenaltyEvent, PlayerGameStat, ShootoutAttempt, TeamStatRow } from "./types";

function seasonIdForDate(dateStr: string): number {
  const [year, month] = dateStr.split("-").map(Number);
  const startYear = month >= 8 ? year : year - 1;
  return startYear * 10_000 + (startYear + 1);
}

const NHL_BASE = "https://api-web.nhle.com/v1";

async function fetchJson(path: string): Promise<any> {
  const response = await fetch(`${NHL_BASE}${path}`);
  if (!response.ok) throw new Error(`NHL API ${path} returned ${response.status}`);
  return response.json();
}

// A live game's current period/clock, from landing's own `clock` +
// `periodDescriptor` -- only meaningful (and only ever populated) for the
// uncached fetchLiveBoxScore path; a cache hit (a finished game) always
// gets `live: null`, since the cache is for settled results only and
// where/how much time is left no longer means anything once a game's over.
export interface LiveStatus {
  periodNumber: number;
  periodType: string; // "REG" | "OT" | "SO"
  timeRemaining: string; // "MM:SS", counts down to 00:00
  // "MM:SS" played in the period (counts up, like the match timeline's event
  // times); absent on rows cached before it existed.
  timeElapsed?: string;
  inIntermission: boolean;
}

export interface ParsedBoxScore {
  finalType: string;
  goals: GoalEvent[];
  // From play-by-play; stored alongside goals in game_box_scores.goals_json
  // (see serializeTimeline) so the timeline needed no D1 schema change.
  penalties: PenaltyEvent[];
  goalieChanges: GoalieChange[];
  shootout: ShootoutAttempt[];
  // False if play-by-play could not be fetched/is missing from the cache row.
  timelineComplete: boolean;
  teamStats: TeamStatRow[];
  awaySkaters: PlayerGameStat[];
  homeSkaters: PlayerGameStat[];
  awayGoalies: GoalieGameStat[];
  homeGoalies: GoalieGameStat[];
  live: LiveStatus | null;
  // NHL's own current state for this game ("FUT"|"PRE"|"LIVE"|"CRIT"|"OFF"|
  // "FINAL", same vocabulary digest.py's FINISHED_STATES already uses) --
  // lets getBoxScore below write the result straight back into `games`
  // instead of waiting for the next ~30 min fast-tier cron tick to notice a
  // game has started or finished.
  nhlGameState: string;
  // landing's own running score -- fresher than games.*_score, which only
  // moves with the ~10 min fast-tier cron. null on a cache hit.
  awayScore: number | null;
  homeScore: number | null;
}

const NHL_FINISHED_STATES = new Set(["OFF", "FINAL"]);

// Rosters only feed the Finnish-player flags and barely change mid-game, so
// each live refresh must not re-fetch them (NHL rate-limits with 429s).
const ROSTER_TTL_MS = 6 * 60 * 60 * 1000;
const rosterCache = new Map<string, { at: number; data: Promise<any> }>();

function fetchRoster(abbrev: string): Promise<any> {
  const hit = rosterCache.get(abbrev);
  if (hit && Date.now() - hit.at < ROSTER_TTL_MS) return hit.data;
  const data = fetchJson(`/roster/${abbrev}/current`);
  rosterCache.set(abbrev, { at: Date.now(), data });
  data.catch(() => rosterCache.delete(abbrev));
  return data;
}

// Regular-season OT is 5 min, playoff OT a full 20 (game ids: ...03xxxx).
function elapsedInPeriod(game: GameRow, periodType: string, secondsRemaining: number): string {
  const length = periodType === "REG" || String(game.game_id).slice(4, 6) === "03" ? 1200 : 300;
  const played = Math.max(0, length - secondsRemaining);
  return `${String(Math.floor(played / 60)).padStart(2, "0")}:${String(played % 60).padStart(2, "0")}`;
}

async function fetchAndParseBoxScore(game: GameRow): Promise<ParsedBoxScore> {
  const seasonId = seasonIdForDate(game.date);

  const [landing, rightRail, boxscore, awayRoster, homeRoster, playByPlay, shifts] = await Promise.all([
    fetchJson(`/gamecenter/${game.game_id}/landing`),
    fetchJson(`/gamecenter/${game.game_id}/right-rail`),
    fetchJson(`/gamecenter/${game.game_id}/boxscore`),
    fetchRoster(game.away_abbrev),
    fetchRoster(game.home_abbrev),
    // Penalties + goal highlight clips only live here. Optional: a failure
    // must not take down the rest of the box score.
    fetchJson(`/gamecenter/${game.game_id}/play-by-play`).catch((error): null => {
      console.error(`Play-by-play fetch failed for game ${game.game_id}:`, error);
      return null;
    }) as Promise<RawPlayByPlay | null>,
    // Exact goalie-change times; optional (falls back to play-by-play shots).
    fetch(`https://api.nhle.com/stats/rest/en/shiftcharts?cayenneExp=gameId=${game.game_id}`)
      .then((r) => (r.ok ? r.json<{ data?: RawShift[] }>() : null))
      .then((j) => j?.data ?? null)
      .catch((): null => null),
  ]);


  const finnishIds = new Set<number>();
  const awayNationalities = rosterNationalities(awayRoster);
  const homeNationalities = rosterNationalities(homeRoster);
  for (const [id, country] of awayNationalities) if (country === "FIN") finnishIds.add(id);
  for (const [id, country] of homeNationalities) if (country === "FIN") finnishIds.add(id);
  const nationalities = new Map([...awayNationalities, ...homeNationalities]);

  const baseGoals = buildGoalEvents(landing?.summary?.scoring ?? [], game.away_abbrev, game.home_abbrev, finnishIds);
  const goals = playByPlay ? attachGoalClips(baseGoals, playByPlay, game.away_abbrev, game.home_abbrev) : baseGoals;
  const penalties = playByPlay ? buildPenaltyEvents(playByPlay, game.away_abbrev, game.home_abbrev, finnishIds) : [];
  const goalieChanges = playByPlay ? buildGoalieChanges(playByPlay, game.away_abbrev, game.home_abbrev, finnishIds, shifts?.length ? shifts : null) : [];
  const awayScore: number = landing?.awayTeam?.score ?? game.away_score;
  const homeScore: number = landing?.homeTeam?.score ?? game.home_score;
  const teamStats = buildTeamStats(rightRail?.teamGameStats ?? [], awayScore, homeScore);

  const playerStats = boxscore?.playerByGameStats ?? {};
  const { skaters: awaySkaters, goalies: awayGoalies } = teamPlayerStats(
    playerStats.awayTeam ?? {},
    game.away_abbrev,
    seasonId,
    nationalities,
  );
  const { skaters: homeSkaters, goalies: homeGoalies } = teamPlayerStats(
    playerStats.homeTeam ?? {},
    game.home_abbrev,
    seasonId,
    nationalities,
  );

  const live: LiveStatus | null =
    landing?.clock && landing?.periodDescriptor
      ? {
          periodNumber: landing.periodDescriptor.number ?? 0,
          periodType: landing.periodDescriptor.periodType ?? "REG",
          timeRemaining: landing.clock.timeRemaining ?? "00:00",
          timeElapsed: elapsedInPeriod(game, landing.periodDescriptor.periodType ?? "REG", landing.clock.secondsRemaining ?? 0),
          inIntermission: !!landing.clock.inIntermission,
        }
      : null;

  const nhlGameState: string = landing?.gameState ?? game.game_state;
  const finalType = resolveFinalType(landing, playByPlay, NHL_FINISHED_STATES.has(nhlGameState));
  const shootout = buildShootoutAttempts(landing?.summary?.shootout?.events, finnishIds);

  return { finalType, goals, penalties, goalieChanges, shootout, timelineComplete: playByPlay !== null, teamStats, awaySkaters, homeSkaters, awayGoalies, homeGoalies, live, nhlGameState, awayScore, homeScore };
}

function fromCacheRow(cached: GameBoxScoreRow): ParsedBoxScore {
  const timeline = parseTimeline(cached.goals_json);
  return {
    finalType: cached.final_type,
    goals: timeline.goals,
    penalties: timeline.penalties,
    goalieChanges: timeline.goalieChanges,
    shootout: timeline.shootout,
    timelineComplete: timeline.complete,
    teamStats: JSON.parse(cached.team_stats_json),
    awaySkaters: JSON.parse(cached.away_skaters_json),
    homeSkaters: JSON.parse(cached.home_skaters_json),
    awayGoalies: JSON.parse(cached.away_goalies_json),
    homeGoalies: JSON.parse(cached.home_goalies_json),
    live: cached.live_json ? JSON.parse(cached.live_json) : null,
    // Only meaningful right after a fresh NHL fetch (see getBoxScore's
    // write-through below) -- nothing reads it off a cache hit.
    nhlGameState: "",
    awayScore: null,
    homeScore: null,
  };
}

// Read-only, no NHL fetch -- for pages listing many games at once (Arkisto
// can list a whole season), where eagerly fetching+caching every uncached
// one on a single page load would mean a burst of live NHL calls instead
// of the on-demand, one-game-at-a-time cost the architecture is built
// around. A game not yet cached here (nobody has opened its full report or
// seen it on the dashboard yet) just won't have a popup until someone does.
export async function getCachedBoxScores(db: D1Database, gameIds: number[]): Promise<Map<number, ParsedBoxScore>> {
  const map = new Map<number, ParsedBoxScore>();
  if (!gameIds.length) return map;

  const placeholders = gameIds.map(() => "?").join(",");
  const { results } = await db
    .prepare(`SELECT * FROM game_box_scores WHERE game_id IN (${placeholders})`)
    .bind(...gameIds)
    .all<GameBoxScoreRow>();

  for (const row of results) map.set(row.game_id, fromCacheRow(row));
  return map;
}

// A cache row written before blocked_shots/hits/giveaways/takeaways/
// faceoff_pct (skaters) and ev/pp/sh_goals_against (goalies) existed in the
// parser is missing those keys entirely rather than having them as 0 --
// this substring check is cheaper than JSON.parse and catches exactly that
// gap, so a stale row is treated as a cache miss and transparently
// refetched/re-cached below instead of needing a one-off backfill script.
//
// For a finished game that's otherwise fine, the cache is permanent -- a
// settled result never changes. For a game still in progress, it's instead
// good for LIVE_CACHE_TTL_MS: short enough that nobody waits long for a new
// goal to show up, long enough that several visitors hitting the dashboard
// within the same few seconds share one NHL fetch instead of one each.
const LIVE_CACHE_TTL_MS = 15_000;

function isStale(cached: GameBoxScoreRow, game: GameRow): boolean {
  if (!cached.away_skaters_json.includes('"blocked_shots"') || !cached.away_goalies_json.includes('"ev_goals_against"')) return true;
  // 2026-10-02: team_stats_json's row labels were renamed ("Torjutut
  // laukaukset" -> "Blokatut laukaukset", "Menetetyt kiekot" -> "Kiekon
  // menetykset", "Riistetyt kiekot" -> "Kiekon riistot") -- same
  // cheap-substring-check pattern as the missing-key case above, so an
  // already-cached finished game picks up the new wording on next view
  // instead of being stuck with whatever text was cached before the rename.
  if (cached.team_stats_json.includes('"Torjutut laukaukset"') || cached.team_stats_json.includes('"Menetetyt kiekot"') || cached.team_stats_json.includes('"Riistetyt kiekot"')) return true;
  // 2026-10-06: goals_json became {v:3 -> v:6 2026-10-15 adds player ids (v5 2026-10-08 adds goalieChanges (v5: exact times from shift charts); complete, goals, penalties, shootout} (match
  // timeline). A legacy bare-array row, or one whose play-by-play fetch
  // failed (complete:false), is refetched -- again no migration needed.
  if (!cached.goals_json.startsWith('{"v":6,"complete":true')) return true;
  // A cache row is only a trustworthy "settled result" if it was itself
  // captured after the game looked over -- `live_json` is non-null exactly
  // when the fetch that produced this row still saw a clock/period (see
  // fetchAndParseBoxScore). `games.is_finished` flips via the independent
  // fast-tier cron sync, so it can go true well after the last (in-progress)
  // box score fetch -- without this check, that early snapshot would be
  // treated as permanently fresh and never refetched once finished.
  if (game.is_finished) return cached.live_json !== null;
  return Date.now() - new Date(cached.cached_at).getTime() > LIVE_CACHE_TTL_MS;
}

export async function loadBoxScoreRows(db: D1Database, gameIds: number[]): Promise<Map<number, GameBoxScoreRow>> {
  if (!gameIds.length) return new Map();
  const { results } = await db
    .prepare(`SELECT * FROM game_box_scores WHERE game_id IN (${gameIds.map(() => "?").join(",")})`)
    .bind(...gameIds)
    .all<GameBoxScoreRow>();
  return new Map(results.map((r) => [r.game_id, r]));
}

// For any game that's started (finished or currently live -- callers should
// check game.is_finished || isLive(game) first; an upcoming game has no box
// score yet and should show a "not played yet" placeholder instead).
//
// Also self-heals `games.is_finished`/`game_state`/`final_type` the moment a
// live fetch's own landing payload reveals NHL already considers the game
// started or finished but this row's own 30-min-cron-synced fields haven't
// caught up yet -- closes that gap on the next view instead of waiting for
// the next fast-tier sync. Mutates the passed-in `game` to match, so this
// same request's own rendering reflects it immediately too.
// `preloaded` (from loadBoxScoreRows) replaces the per-game cache lookup when
// a page renders many games, so it costs one query instead of one per game.
export async function getBoxScore(
  db: D1Database,
  game: GameRow,
  preloaded?: Map<number, GameBoxScoreRow>,
): Promise<{ box: ParsedBoxScore | null; fetchError: boolean }> {
  const cached = preloaded
    ? (preloaded.get(game.game_id) ?? null)
    : await db.prepare("SELECT * FROM game_box_scores WHERE game_id = ?").bind(game.game_id).first<GameBoxScoreRow>();
  if (cached && !isStale(cached, game)) {
    const box = fromCacheRow(cached);
    // A fresh live cache row can be newer than games.*_score, which the
    // fast-tier cron overwrites from the (laggier) schedule endpoint.
    const lastGoal = game.is_finished ? undefined : box.goals[box.goals.length - 1];
    if (lastGoal) {
      game.away_score = lastGoal.away_score;
      game.home_score = lastGoal.home_score;
    }
    return { box, fetchError: false };
  }

  try {
    const box = await fetchAndParseBoxScore(game);
    // NHL's edge caches can briefly serve an older snapshot than one we've
    // already stored; a live game never loses goals, so keep the newer row.
    if (cached && !game.is_finished && !NHL_FINISHED_STATES.has(box.nhlGameState)) {
      const prev = fromCacheRow(cached);
      if (prev.goals.length > box.goals.length || (box.awayScore ?? 0) + (box.homeScore ?? 0) < game.away_score + game.home_score) {
        return { box: prev, fetchError: false };
      }
    }
    const params = [
      box.finalType,
      serializeTimeline({ goals: box.goals, penalties: box.penalties, goalieChanges: box.goalieChanges, shootout: box.shootout, complete: box.timelineComplete }),
      JSON.stringify(box.teamStats),
      JSON.stringify(box.awaySkaters),
      JSON.stringify(box.homeSkaters),
      JSON.stringify(box.awayGoalies),
      JSON.stringify(box.homeGoalies),
      // NULL once NHL calls the game over: its landing still carries a
      // 00:00 clock, which isStale would read as "captured mid-game" and
      // refetch the finished game on every view (-> NHL 429s).
      box.live && !NHL_FINISHED_STATES.has(box.nhlGameState) ? JSON.stringify(box.live) : null,
      new Date().toISOString(),
    ];
    if (cached) {
      await db
        .prepare(
          `UPDATE game_box_scores SET
            final_type = ?, goals_json = ?, team_stats_json = ?,
            away_skaters_json = ?, home_skaters_json = ?, away_goalies_json = ?, home_goalies_json = ?, live_json = ?, cached_at = ?
          WHERE game_id = ?`,
        )
        .bind(...params, game.game_id)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO game_box_scores (
            game_id, final_type, goals_json, team_stats_json,
            away_skaters_json, home_skaters_json, away_goalies_json, home_goalies_json, live_json, cached_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(game.game_id, ...params)
        .run();
    }

    const awayScore = box.awayScore ?? game.away_score;
    const homeScore = box.homeScore ?? game.home_score;
    const stateChanged = !!box.nhlGameState && box.nhlGameState !== game.game_state;
    if (stateChanged || awayScore !== game.away_score || homeScore !== game.home_score) {
      // Writes the live score back on every fetch, not only on a state change
      // -- otherwise a goal shows in the timeline but the score stays behind
      // until the next fast-tier cron tick.
      const state = stateChanged ? box.nhlGameState : game.game_state;
      const finished = NHL_FINISHED_STATES.has(state);
      await db
        .prepare("UPDATE games SET is_finished = ?, game_state = ?, final_type = ?, away_score = ?, home_score = ? WHERE game_id = ?")
        .bind(finished ? 1 : 0, state, stateChanged ? box.finalType : game.final_type, awayScore, homeScore, game.game_id)
        .run();
      game.is_finished = finished ? 1 : 0;
      game.game_state = state;
      if (stateChanged) game.final_type = box.finalType;
      game.away_score = awayScore;
      game.home_score = homeScore;
    }

    return { box, fetchError: false };
  } catch (error) {
    console.error(`Box score fetch failed for game ${game.game_id}:`, error);
    // A row captured mid-game is only a partial fallback (e.g. a timeline
    // ending at the 2nd period): flag it so list pages retry.
    if (cached) return { box: fromCacheRow(cached), fetchError: cached.live_json !== null };
    return { box: null, fetchError: true };
  }
}

// A page that listed games whose box score fetch failed (e.g. a first view
// right after many games finished: each uncached game costs 6 NHL fetches,
// and one request has a limited fetch budget) reloads itself shortly so the
// already-cached games are free and the rest get their turn. Max 5 tries per 10 min,
// and never once the visitor has started revealing results.
export function missingBoxRetryScript(missing: number): string {
  if (!missing) return "";
  return `<script>
(function () {
  try {
    if (document.querySelector(".spoiler-reveal-toggle:checked")) return;
    // Time-bucketed (10 min) so an exhausted budget doesn't block this page
    // for the rest of the browser session.
    var key = "box-retry:" + location.pathname + location.search + ":" + Math.floor(Date.now() / 600000);
    var tries = Number(sessionStorage.getItem(key) || 0);
    if (tries >= 5) return;
    sessionStorage.setItem(key, String(tries + 1));
    setTimeout(function () { location.reload(); }, 1000);
  } catch (e) {}
})();
</script>`;
}
