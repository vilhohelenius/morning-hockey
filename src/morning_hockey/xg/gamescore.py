"""Per-skater counts for Dom Luszczyszyn's single-game Game Score; the weights
live in web/functions/_shared/gameScore.ts."""
from __future__ import annotations

from .onice import _SHIFT, _sec

KEYS = ("g", "a1", "a2", "sog", "blk", "pd", "pt", "fow", "fol", "cf", "ca", "gf", "ga")
_ATTEMPTS = {"goal", "shot-on-goal", "missed-shot", "blocked-shot"}


def game_score_counts(play_by_play: dict, shifts: list[dict]) -> dict[int, list[int]]:
    """player_id -> counts in KEYS order. cf/ca/gf/ga are 5v5 on-ice (shot attempts
    and goals); same shift boundary rule as onice.py: start < t <= end."""
    goalies = {s["playerId"] for s in play_by_play.get("rosterSpots", []) if s["positionCode"] == "G"}
    on = [
        (s["playerId"], s["teamId"], s["period"], _sec(s["startTime"]), _sec(s["endTime"]))
        for s in shifts
        if s.get("typeCode") == _SHIFT and s["playerId"] not in goalies and s.get("startTime") and s.get("endTime")
    ]
    counts: dict[int, dict[str, int]] = {row[0]: dict.fromkeys(KEYS, 0) for row in on}

    def add(player, key):
        if player in counts:
            counts[player][key] += 1

    for play in play_by_play["plays"]:
        period, kind, det = play["periodDescriptor"], play["typeDescKey"], play.get("details", {})
        if period.get("periodType") == "SO":
            continue
        if kind == "goal":
            add(det.get("scoringPlayerId"), "g")
            add(det.get("scoringPlayerId"), "sog")
            add(det.get("assist1PlayerId"), "a1")
            add(det.get("assist2PlayerId"), "a2")
        elif kind == "shot-on-goal":
            add(det.get("shootingPlayerId"), "sog")
        elif kind == "blocked-shot" and det.get("reason") != "teammate-blocked":
            add(det.get("blockingPlayerId"), "blk")
        elif kind == "faceoff":
            add(det.get("winningPlayerId"), "fow")
            add(det.get("losingPlayerId"), "fol")
        elif kind == "penalty" and det.get("typeCode") in ("MIN", "BEN", "MAJ", "MAT"):
            add(det.get("drawnByPlayerId"), "pd")
            add(det.get("committedByPlayerId"), "pt")

        if kind in _ATTEMPTS and play.get("situationCode") == "1551":
            t, shooting = _sec(play["timeInPeriod"]), det.get("eventOwnerTeamId")
            for player, team in {(p, tm) for p, tm, per, start, end in on if per == period["number"] and start < t <= end}:
                add(player, "cf" if team == shooting else "ca")
                if kind == "goal":
                    add(player, "gf" if team == shooting else "ga")
    return {player: [c[k] for k in KEYS] for player, c in counts.items()}
