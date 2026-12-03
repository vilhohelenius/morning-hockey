"""Compact per-game shot list for the game page's shot map and cumulative xG chart."""
from __future__ import annotations

from .compute import shot_probabilities


def shot_map(play_by_play: dict) -> list[list]:
    """One [team_id, shooter_id, x, y, period, game_sec, xg, result, skaters, opp_skaters]
    per unblocked attempt; x/y are flipped so the shooting team attacks towards +x,
    result is "g" goal, "s" saved, "m" missed."""
    shots = shot_probabilities(play_by_play)
    if shots.empty:
        return []
    raw = {p["eventId"]: p["details"] for p in play_by_play["plays"] if "xCoord" in p.get("details", {})}
    rows = []
    for r in shots.itertuples():
        det = raw[r.eventId]
        # features.py keeps only |y|; recover its sign from the same flip it applied to x
        flip = 1 if det["xCoord"] == r.x else -1
        rows.append([
            int(r.teamId), int(r.shooterId) if r.shooterId == r.shooterId and r.shooterId else None,
            int(r.x), int(det["yCoord"] * flip), int(r.period), int(r.gameSec), round(float(r.xg_skater), 3),
            "g" if r.goal else "s" if r.onGoal else "m", int(r.shooterSkaters), int(r.defenderSkaters),
        ])
    return rows
