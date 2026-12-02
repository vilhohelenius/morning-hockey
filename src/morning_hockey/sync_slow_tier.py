"""CLI entry point for the Cloudflare migration's slow-tier sync job:
skater/goalie/rookie season stats and standings, a few times a day.

Reuses league_stats.py, rookies.py and standings.py's existing build_*
functions completely unchanged -- this script is only the new D1 write
adapter on top. See d1/schema.sql and morning_hockey.d1_sync.
"""
from __future__ import annotations

import datetime as dt
import os
import time

from .d1_sync import (
    D1Client,
    sync_if_changed,
    sync_finnish_goalies,
    sync_finnish_skaters,
    sync_goalie_stats,
    sync_rookie_stats,
    sync_skater_stats,
    sync_standings,
    sync_team_rosters,
    sync_team_season_stats,
)
from .league_stats import build_goalie_top, build_skater_top
from .nhl_api import NHLClient
from .rookies import build_rookie_top
from .standings import build_standings
from .suomiporssi import build_goalie_leaderboard, build_leaderboard, current_season_id
from .team import build_all_team_rosters, build_all_team_season_stats


def _sync(d1: D1Client, key: str, data, write, label: str) -> None:
    result = sync_if_changed(d1, key, data, write)
    outcome = "unchanged, skipped" if result is None else f"wrote {result}"
    print(f"{label}: {outcome}. ({_lap():.0f} s)", flush=True)


_last_lap = time.monotonic()


def _lap() -> float:
    """Seconds since the previous call: each step's fetch + write time."""
    global _last_lap
    previous, _last_lap = _last_lap, time.monotonic()
    return _last_lap - previous


def _rookies(d1: D1Client, client: NHLClient, season_id: int):
    d1.execute("CREATE TABLE IF NOT EXISTS rookie_status (season_id INTEGER NOT NULL, player_id INTEGER NOT NULL, "
               "is_rookie INTEGER NOT NULL, PRIMARY KEY (season_id, player_id))")
    stored = d1.execute("SELECT player_id, is_rookie FROM rookie_status WHERE season_id = ?", [season_id])
    known = {r["player_id"]: bool(r["is_rookie"]) for r in stored["result"][0]["results"]}
    before = set(known)
    rookies = build_rookie_top(client, season_id, known=known)
    new = [(season_id, pid, int(flag)) for pid, flag in known.items() if pid not in before]
    for i in range(0, len(new), 30):  # D1 allows 100 bound params per query
        chunk = new[i:i + 30]
        d1.execute("INSERT OR REPLACE INTO rookie_status VALUES " + ",".join(["(?, ?, ?)"] * len(chunk)),
                   [v for row in chunk for v in row])
    print(f"Rookie checks: {len(new)} new profile(s), {len(before)} cached.")
    return rookies


# Slow-tier data only changes when games finish, so most runs are skipped; these
# UTC hours always run anyway (~12 and ~14 Finnish time) as a safety net.
_ALWAYS_RUN_HOURS_UTC = (10, 12)


def finished_games_hash(d1: D1Client) -> str:
    rows = d1.execute("SELECT group_concat(game_id) AS ids FROM (SELECT game_id FROM games WHERE is_finished = 1 ORDER BY game_id)")
    return rows["result"][0]["results"][0]["ids"] or ""


def run() -> None:
    account_id = os.environ["CF_ACCOUNT_ID"]
    database_id = os.environ["CF_D1_DATABASE_ID"]
    api_token = os.environ["CF_API_TOKEN"]

    client = NHLClient()
    d1 = D1Client(account_id, database_id, api_token)
    d1.execute("CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, hash TEXT NOT NULL)")

    finished = finished_games_hash(d1)
    previous = d1.execute("SELECT hash FROM sync_state WHERE key = 'slow_finished'")["result"][0]["results"]
    if previous and previous[0]["hash"] == finished and dt.datetime.now(dt.timezone.utc).hour not in _ALWAYS_RUN_HOURS_UTC:
        print("No newly finished games and not a scheduled refresh hour: skipped.")
        return

    season_id = current_season_id(client)
    _lap()

    skaters = build_skater_top(client, season_id)
    _sync(d1, "skaters", (season_id, skaters), lambda: sync_skater_stats(d1, skaters, season_id), "Skaters")

    goalies = build_goalie_top(client, season_id)
    _sync(d1, "goalies", (season_id, goalies), lambda: sync_goalie_stats(d1, goalies, season_id), "Goalies")

    rookies = _rookies(d1, client, season_id)
    _sync(d1, "rookies", (season_id, rookies), lambda: sync_rookie_stats(d1, rookies, season_id), "Rookies")

    standings = build_standings(client)
    _sync(d1, "standings", standings, lambda: sync_standings(d1, standings), "Standings")

    fin_skaters = build_leaderboard(client, season_id)
    _sync(d1, "fin_skaters", (season_id, fin_skaters), lambda: sync_finnish_skaters(d1, fin_skaters, season_id), "Finnish skaters")

    fin_goalies = build_goalie_leaderboard(client, season_id)
    _sync(d1, "fin_goalies", (season_id, fin_goalies), lambda: sync_finnish_goalies(d1, fin_goalies, season_id), "Finnish goalies")

    all_abbrevs = [row.abbrev for division in standings.divisions for row in division.rows]

    rosters = build_all_team_rosters(client, all_abbrevs, season_id)
    _sync(d1, "rosters", rosters, lambda: sync_team_rosters(d1, rosters), "Rosters (skaters, goalies)")

    team_stats = build_all_team_season_stats(client, all_abbrevs, season_id)
    _sync(d1, "team_stats", team_stats, lambda: sync_team_season_stats(d1, team_stats), "Team season stats")

    d1.execute("INSERT OR REPLACE INTO sync_state (key, hash) VALUES ('slow_finished', ?)", [finished])


if __name__ == "__main__":
    run()
