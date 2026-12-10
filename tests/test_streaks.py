from morning_hockey.sync_streaks import compute_streaks


def g(pid, day, points, game_id=None):
    return {"playerId": pid, "gameDate": f"2026-10-{day:02d}", "gameId": game_id or day, "points": points,
            "goals": points, "assists": 0, "skaterFullName": f"P{pid}", "teamAbbrev": "BOS"}


def test_active_and_best():
    games = [g(1, d, p) for d, p in enumerate([1, 1, 1, 1, 0, 2, 1, 1], 1)]  # best 4, active 3
    games += [g(2, d, p) for d, p in enumerate([1, 1, 0], 1)]  # too short
    rows = {(r["player_id"], r["kind"]): r for r in compute_streaks(games, 20262027)}
    assert set(rows) == {(1, "best"), (1, "active")}
    assert rows[(1, "best")]["games"] == 4 and rows[(1, "active")]["games"] == 3
    assert rows[(1, "active")]["points"] == 4 and rows[(1, "active")]["start_date"] == "2026-10-06"


def test_sql_literal_escapes_names():
    from morning_hockey.d1_sync import _sql_literal

    assert _sql_literal("Jackson Blake") == "'Jackson Blake'"
    assert _sql_literal("Ryan O'Reilly") == "'Ryan O''Reilly'"


def test_all_streaks_floors_and_several_per_player():
    from morning_hockey.sync_streaks import compute_all_streaks

    pts = [1] * 9 + [0] + [1] * 8 + [0] + [1] * 5  # 9 and 8 (both "best"), running 5 ("active")
    rows = compute_all_streaks([g(1, d, p, d) for d, p in enumerate(pts, 1)], 20262027)
    best = sorted(r["games"] for r in rows if r["kind"] == "best")
    active = [r for r in rows if r["kind"] == "active"]
    assert best == [8, 9] and len(active) == 1 and active[0]["games"] == 5 and active[0]["ongoing"] == 1
    assert not any(r["ongoing"] for r in rows if r["games"] == 9)
