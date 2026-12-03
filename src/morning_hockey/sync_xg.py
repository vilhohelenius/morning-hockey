"""CLI entry point for the xG/GSAx sync: fetches play-by-play for finished
regular-season games that have no xG rows yet, scores every shot with the
shipped models (xg/), and writes per-game skater/goalie rows to D1.

  python -m morning_hockey.sync_xg                      # incremental (digest workflow): xG, team xG, on-ice
  python -m morning_hockey.sync_xg --backfill 20242025  # every game of one season
  python -m morning_hockey.sync_xg --backfill-teams 20242025  # only team_game_xg rows (xGF%, incl. 5v5)
  python -m morning_hockey.sync_xg --backfill-onice 20242025  # skater on-ice xGF/xGA (shift charts)
  python -m morning_hockey.sync_xg --backfill-wp-inputs 20242025  # team shots on goal + DZ giveaways (win probability)
"""
from __future__ import annotations

import argparse
import json
import os

import requests

from .d1_sync import D1Client, query_game_ids, unprocessed_xg_game_ids, sync_onice_games, sync_team_xg_games, sync_xg_games
from .nhl_api import NHLClient
from .xg.compute import compute_game, compute_team_game
from .xg.gamescore import game_score_counts
from .winprob.inputs import compute_wp_inputs
from .winprob.sync import sync_win_probabilities, sync_wp_inputs
from .xg.onice import onice_game
from .xg.shift_source import html_shifts, toi_matches
from .xg.shot_map import shot_map

_FINISHED_STATES = {"OFF", "FINAL"}
# Upper bound on regular-season game numbers: 32 teams x 84 games / 2 from 2026-27
# (it was 1312 at 82 games). Numbers a season never used 404 and are skipped.
_REGULAR_SEASON_GAMES = 1344
_WRITE_EVERY = 25  # games per D1 write during a backfill
_MAX_PER_RUN = 150  # incremental safety cap; the next digest run picks up the rest


def _process(client: NHLClient, d1: D1Client, game_ids: list[int], teams_only: bool = False) -> int:
    """Returns how many games had xG rows written. teams_only skips the
    skater/goalie rows (already in D1) and writes just team_game_xg."""
    skaters: list[dict] = []
    goalies: list[dict] = []
    teams: list[dict] = []
    done = 0
    for index, game_id in enumerate(game_ids, 1):
        try:
            play_by_play = client.play_by_play(game_id)
        except requests.HTTPError as error:
            print(f"Skipping {game_id}: {error}")
            continue
        if play_by_play.get("gameState") not in _FINISHED_STATES:
            continue
        if not teams_only:
            game_skaters, game_goalies = compute_game(play_by_play)
            skaters += game_skaters
            goalies += game_goalies
        teams += compute_team_game(play_by_play)
        done += 1
        if done % _WRITE_EVERY == 0 or index == len(game_ids):
            _flush(d1, skaters, goalies, teams)
            skaters, goalies, teams = [], [], []
            print(f"{index}/{len(game_ids)} games processed")
    _flush(d1, skaters, goalies, teams)
    return done


def _flush(d1: D1Client, skaters: list[dict], goalies: list[dict], teams: list[dict]) -> None:
    if skaters or goalies:
        sync_xg_games(d1, skaters, goalies)
    if teams:
        sync_team_xg_games(d1, teams)


def unprocessed_games(d1: D1Client) -> list[int]:
    return unprocessed_xg_game_ids(d1, _MAX_PER_RUN)


def _season_game_ids(season: int) -> list[int]:
    start_year = season // 10_000
    return [start_year * 1_000_000 + 20_000 + n for n in range(1, _REGULAR_SEASON_GAMES + 1)]


def backfill_games(d1: D1Client, season: int) -> list[int]:
    have = set(query_game_ids(d1, "SELECT DISTINCT game_id FROM skater_game_xg WHERE season = ?", [season]))
    return [game_id for game_id in _season_game_ids(season) if game_id not in have]


def backfill_team_games(d1: D1Client, season: int) -> list[int]:
    """Games with skater xG rows (so finished) but no team row (with high-danger counts) yet; avoids probing the
    season's unplayed game numbers one by one."""
    have = set(query_game_ids(d1, "SELECT DISTINCT game_id FROM team_game_xg WHERE season = ? AND hd_for IS NOT NULL", [season]))
    return [g for g in query_game_ids(d1, "SELECT DISTINCT game_id FROM skater_game_xg WHERE season = ? ORDER BY game_id", [season]) if g not in have]


def backfill_onice_games(d1: D1Client, season: int) -> list[int]:
    """Games of the season that have xG rows (so are finished) but no on-ice rows yet."""
    have = set(query_game_ids(d1, "SELECT DISTINCT game_id FROM skater_game_onice_xg WHERE season = ?", [season]))
    return [g for g in query_game_ids(d1, "SELECT DISTINCT game_id FROM skater_game_xg WHERE season = ? ORDER BY game_id", [season]) if g not in have]


def unprocessed_onice_games(d1: D1Client) -> list[int]:
    """Incremental: latest season's xG-processed games without on-ice rows, newest first.
    Older seasons are left to --backfill-onice. Driven from `games` with NOT EXISTS
    lookups: D1 bills rows scanned, and scanning the xG/on-ice tables is ~250k rows."""
    return query_game_ids(
        d1,
        "SELECT game_id FROM games WHERE game_id / 1000000 = (SELECT MAX(game_id) / 1000000 FROM games) "
        "AND is_finished = 1 AND substr(game_id, 5, 2) = '02' "
        "AND EXISTS (SELECT 1 FROM skater_game_xg x WHERE x.game_id = games.game_id) "
        "AND NOT EXISTS (SELECT 1 FROM skater_game_onice_xg o WHERE o.game_id = games.game_id) "
        "ORDER BY game_id DESC LIMIT ?",
        [_MAX_PER_RUN],
    )


def _checked_onice(client: NHLClient, game_id: int, play_by_play: dict | None = None) -> tuple[list[dict], list[dict]]:
    """(on-ice rows, shifts) from the first shift source whose TOI matches the boxscore;
    empty if neither does, so a later run retries the game."""
    play_by_play = play_by_play or client.play_by_play(game_id)
    boxscore = client.boxscore(game_id)
    shifts = client.shifts(game_id)
    rows = onice_game(play_by_play, shifts)
    if rows and toi_matches(rows, boxscore):
        return rows, shifts
    try:
        shifts = html_shifts(client, play_by_play)
        rows = onice_game(play_by_play, shifts)
    except (requests.HTTPError, KeyError) as error:
        print(f"{game_id}: HTML shift report unusable: {error!r}")
        return [], []
    if rows and toi_matches(rows, boxscore):
        print(f"{game_id}: used HTML shift report")
        return rows, shifts
    print(f"{game_id}: no shift source matches the boxscore, not stored")
    return [], []


def _process_onice(client: NHLClient, d1: D1Client, game_ids: list[int]) -> int:
    rows: list[dict] = []
    done = 0
    for index, game_id in enumerate(game_ids, 1):
        try:
            game_rows, _ = _checked_onice(client, game_id)
        except requests.HTTPError as error:
            print(f"Skipping {game_id}: {error}")
            continue
        rows += game_rows
        done += bool(game_rows)
        if index % _WRITE_EVERY == 0 or index == len(game_ids):
            sync_onice_games(d1, rows)
            rows = []
            print(f"{index}/{len(game_ids)} games processed")
    return done


def _sync_game_extras(client: NHLClient, d1: D1Client) -> int:
    """Shot map and Game Score counts for current-season games that lack them, newest
    first. All xG tables are rewritten from the same play-by-play, so the game page's
    numbers agree even if the NHL corrected the game after its first xG sync."""
    d1.execute("CREATE TABLE IF NOT EXISTS game_shot_maps (game_id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
    d1.execute("CREATE TABLE IF NOT EXISTS game_score_stats (game_id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
    # team page's player map filters by team; without this it scans the whole season
    d1.execute("CREATE INDEX IF NOT EXISTS idx_onice_team_season ON skater_game_onice_xg (team_id, season)")
    game_ids = query_game_ids(
        d1,
        "SELECT DISTINCT game_id FROM team_game_xg WHERE season = (SELECT MAX(season) FROM team_game_xg) "
        "AND game_id NOT IN (SELECT game_id FROM game_score_stats) ORDER BY game_id DESC LIMIT ?",
        [_MAX_PER_RUN],
    )
    done = 0
    for game_id in game_ids:
        try:
            play_by_play = client.play_by_play(game_id)
            onice, shifts = _checked_onice(client, game_id, play_by_play)
        except requests.HTTPError as error:
            print(f"Skipping {game_id}: {error}")
            continue
        shots = shot_map(play_by_play)
        if not shots:
            continue
        skaters, goalies = compute_game(play_by_play)
        _flush(d1, skaters, goalies, compute_team_game(play_by_play))
        _store_json(d1, "game_shot_maps", game_id, shots)
        if onice:  # without usable shifts there is no score; a later run retries
            sync_onice_games(d1, onice)
            _store_json(d1, "game_score_stats", game_id, game_score_counts(play_by_play, shifts))
        done += 1
    return done


def _store_json(d1: D1Client, table: str, game_id: int, data) -> None:
    d1.execute(f"INSERT OR REPLACE INTO {table} (game_id, data) VALUES (?, ?)", [game_id, json.dumps(data, separators=(",", ":"))])


def wp_input_games(d1: D1Client, season: int | None = None) -> list[int]:
    """Games with team xG rows but no win-probability inputs yet; season None = the latest season, newest first."""
    if season is None:
        where, params, order = "season = (SELECT MAX(season) FROM team_game_xg)", [_MAX_PER_RUN], "DESC LIMIT ?"
    else:
        where, params, order = "season = ?", [season], "ASC"
    return query_game_ids(
        d1,
        f"SELECT DISTINCT game_id FROM team_game_xg WHERE {where} "
        f"AND game_id NOT IN (SELECT game_id FROM team_game_wp_inputs) ORDER BY game_id {order}",
        params,
    )


def _process_wp_inputs(client: NHLClient, d1: D1Client, game_ids: list[int]) -> int:
    rows: list[dict] = []
    done = 0
    for index, game_id in enumerate(game_ids, 1):
        try:
            rows += compute_wp_inputs(client.play_by_play(game_id))
            done += 1
        except requests.HTTPError as error:
            print(f"Skipping {game_id}: {error}")
        if rows and (index % _WRITE_EVERY == 0 or index == len(game_ids)):
            sync_wp_inputs(d1, rows)
            rows = []
            print(f"{index}/{len(game_ids)} games processed")
    return done


def run() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--backfill", type=int, metavar="SEASON", help="e.g. 20242025")
    parser.add_argument("--backfill-teams", type=int, metavar="SEASON", help="only team_game_xg rows for a season")
    parser.add_argument("--backfill-onice", type=int, metavar="SEASON", help="skater on-ice xG, e.g. 20242025")
    parser.add_argument("--backfill-wp-inputs", type=int, metavar="SEASON", help="win probability inputs, e.g. 20242025")
    args = parser.parse_args()

    d1 = D1Client(os.environ["CF_ACCOUNT_ID"], os.environ["CF_D1_DATABASE_ID"], os.environ["CF_API_TOKEN"])
    if args.backfill_onice:
        done = _process_onice(NHLClient(), d1, backfill_onice_games(d1, args.backfill_onice))
        print(f"Synced on-ice xG for {done} game(s) to D1.")
        return
    if args.backfill_wp_inputs:
        done = _process_wp_inputs(NHLClient(), d1, wp_input_games(d1, args.backfill_wp_inputs))
        print(f"Synced win probability inputs for {done} game(s) to D1.")
        return
    if args.backfill_teams:
        game_ids, teams_only = backfill_team_games(d1, args.backfill_teams), True
    elif args.backfill:
        game_ids, teams_only = backfill_games(d1, args.backfill), False
    else:
        game_ids, teams_only = unprocessed_games(d1), False
    done = _process(NHLClient(), d1, game_ids, teams_only)
    print(f"Synced xG for {done} game(s) to D1.")
    if not (args.backfill or args.backfill_teams):
        print(f"Synced on-ice xG for {_process_onice(NHLClient(), d1, unprocessed_onice_games(d1))} game(s) to D1.")
        try:
            print(f"Synced shot maps and Game Score for {_sync_game_extras(NHLClient(), d1)} game(s) to D1.")
        except Exception as error:
            print(f"Shot map / Game Score step skipped: {error}")
        try:  # no-op-safe: a missing table or data must not fail the digest run
            wp_done = _process_wp_inputs(NHLClient(), d1, wp_input_games(d1))
            print(f"Win probability: {sync_win_probabilities(d1, bool(done or wp_done))} upcoming game(s) predicted.")
        except Exception as error:
            print(f"Win probability step skipped: {error}")


if __name__ == "__main__":
    run()
