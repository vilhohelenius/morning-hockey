import datetime as dt
import pytest

from morning_hockey.winprob.season import fetch_schedule, power_scores, simulate_season
from morning_hockey.winprob.model import WinProbState
from morning_hockey.winprob.sync import _TEAM_IDS

TEAMS = sorted(set(_TEAM_IDS) - {"ARI"})
DIVISIONS = {a: ("E" if i < 16 else "W", "ABCD"[i // 8]) for i, a in enumerate(TEAMS)}
TODAY = dt.date(2026, 11, 1)


def _schedule():
    games = []
    for k in range(40):  # every team plays 40 games against a rotating opponent; the first 10 are played
        for i, a in enumerate(TEAMS):
            b = TEAMS[(i + 1 + k) % 32]
            if a < b:
                games.append({"id": len(games), "season": 20262027, "date": f"2026-10-{1 + k % 28:02d}" if k < 10 else f"2027-02-{1 + k % 28:02d}",
                              "home": a, "away": b, "home_score": 4 if a == "BOS" else 2, "away_score": 1,
                              "finished": k < 10, "final_type": "REG"})
    return games


def test_simulation_totals_and_ordering():
    rows = {r["abbrev"]: r for r in simulate_season([], _schedule(), DIVISIONS, TODAY, sims=2000)}
    assert sum(r["p_playoffs"] for r in rows.values()) == pytest.approx(16, abs=0.01)  # 3 x 4 divisions + 2 x 2 wild cards
    assert sum(r["p_division"] for r in rows.values()) == pytest.approx(4, abs=0.01)
    assert sum(r["p_presidents"] for r in rows.values()) == pytest.approx(1, abs=0.01)
    assert sum(r["p_cup"] for r in rows.values()) == pytest.approx(1, abs=0.01)
    assert all(r["p_cup"] <= r["p_final"] <= r["p_conf_final"] <= r["p_round2"] <= r["p_playoffs"] for r in rows.values())
    for key, total in (("p_round2", 8), ("p_conf_final", 4), ("p_final", 2)):
        assert sum(r[key] for r in rows.values()) == pytest.approx(total, abs=0.01)
    assert all(r["points_p10"] <= r["exp_points"] <= r["points_p90"] for r in rows.values())
    assert rows["BOS"]["points"] > rows["TOR"]["points"] or rows["BOS"]["games_played"] == 0
    assert rows["BOS"]["p_playoffs"] >= rows["TOR"]["p_playoffs"]


def test_opponent_odds_match_round_odds():
    opponents = []
    rows = simulate_season([], _schedule(), DIVISIONS, TODAY, sims=2000, opponents=opponents)
    for r in rows:
        for rnd, key in enumerate(("p_playoffs", "p_round2", "p_conf_final", "p_final"), 1):
            ps = [o["p"] for o in opponents if o["abbrev"] == r["abbrev"] and o["round"] == rnd]
            dropped = 0.005 * (31 - len(ps)) + 0.002  # left-out rows and rounding
            assert -0.002 <= r[key] - sum(ps) <= dropped
    first = {(o["abbrev"], o["opponent"], o["round"]): o["p"] for o in opponents}
    assert all(first.get((b, a, rnd), p) == p for (a, b, rnd), p in first.items())
    # long shots keep their likeliest opponents even under the storage limit
    for r in rows:
        if r["p_playoffs"] >= 0.002:
            assert any(o["abbrev"] == r["abbrev"] and o["round"] == 1 for o in opponents)


def test_tonight_odds_average_back_to_the_playoff_odds():
    schedule = _schedule()
    day = next(g["date"] for g in schedule if not g["finished"])
    games = []
    rows = simulate_season([], schedule, DIVISIONS, dt.date.fromisoformat(day), sims=4000, games=games)
    tonight = {g["id"] for g in schedule if g["date"] == day and not g["finished"]}
    assert {g["game_id"] for g in games} == tonight and len(games) == 32 * len(tonight)
    p = {r["abbrev"]: r["p_playoffs"] for r in rows}
    for g in games:
        assert min(g["p_home_win"], g["p_away_win"]) - 0.001 <= p[g["abbrev"]] <= max(g["p_home_win"], g["p_away_win"]) + 0.001
    own = [g for g in games if g["abbrev"] == g["home"]]
    assert sum(g["p_hreg"] - g["p_areg"] for g in own) > 0  # winning helps


def test_fetch_schedule_reads_scores_and_states():
    class Fake:
        def club_schedule_season(self, abbrev):
            g = lambda i, state, t, typ=2: {"id": i, "season": 20262027, "gameType": typ, "gameDate": "2026-10-01", "gameState": state,
                                          "homeTeam": {"abbrev": "BOS", "score": 3}, "awayTeam": {"abbrev": "TOR", "score": 2},
                                          **({"gameOutcome": {"lastPeriodType": t}} if t else {})}
            return {"games": [g(1, "OFF", "OT"), g(2, "FUT", None), g(3, "OFF", "REG", typ=3)]}

    got = fetch_schedule(Fake(), ["BOS", "TOR"])
    assert [(g["id"], g["finished"], g["final_type"]) for g in got] == [(1, True, "OT"), (2, False, "REG")]


def test_power_scores_rank_the_winner_first():
    state = WinProbState()
    side = {"gf": 5, "ga": 1, "xgf": 4.0, "xga": 1.0, "xgf5": 3.0, "xga5": 1.0, "sog_f": 35, "sog_a": 20, "dz": 3}
    lose = {"gf": 1, "ga": 5, "xgf": 1.0, "xga": 4.0, "xgf5": 1.0, "xga5": 3.0, "sog_f": 20, "sog_a": 35, "dz": 3}
    state.update({"season": 20262027, "date": "2026-10-10", "final_type": "REG", "home_id": _TEAM_IDS["BOS"],
                  "away_id": _TEAM_IDS["TOR"], "teams": {_TEAM_IDS["BOS"]: side, _TEAM_IDS["TOR"]: lose}, "goalies": []})
    power = dict(zip(TEAMS, power_scores(state, TEAMS, 20262027, TODAY)))
    assert power["BOS"] == max(power.values()) > 0 > min(power.values()) == power["TOR"]
