"""Shift rows for a game, checked against the boxscore. The shift chart API is
empty for whole stretches of games and wrong in some others, so the official
HTML time-on-ice reports are the fallback."""
from __future__ import annotations

import re

from .onice import _sec

_TOLERANCE_SEC = 5
_PLAYER = re.compile(r'class="playerHeading[^"]*"[^>]*>\s*(\d+) ')
# one shift row: shift #, period, start "elapsed / remaining", end, duration
_SHIFT_ROW = re.compile(
    r"<td[^>]*>\d+</td>\s*<td[^>]*>(\d|OT)</td>\s*<td[^>]*>(\d+:\d\d) / [^<]*</td>"
    r"\s*<td[^>]*>[^<]*</td>\s*<td[^>]*>(\d+:\d\d)</td>"
)


def parse_report(html: str, team_id: int, players: dict[int, int]) -> list[dict]:
    """Rows shaped like the API's. players: sweater number -> playerId."""
    rows = []
    parts = _PLAYER.split(html)  # [head, number, block, number, block, ...]
    for number, block in zip(parts[1::2], parts[2::2]):
        for period, start, duration in _SHIFT_ROW.findall(block):
            end = _sec(start) + _sec(duration)
            rows.append({
                "typeCode": 517, "playerId": players[int(number)], "teamId": team_id,
                "period": 4 if period == "OT" else int(period),
                "startTime": start, "endTime": f"{end // 60:02d}:{end % 60:02d}",
            })
    return rows


def html_shifts(client, play_by_play: dict) -> list[dict]:
    rows = []
    for side, prefix in (("awayTeam", "TV"), ("homeTeam", "TH")):
        team_id = play_by_play[side]["id"]
        players = {s["sweaterNumber"]: s["playerId"] for s in play_by_play["rosterSpots"] if s["teamId"] == team_id}
        html = client.toi_report(play_by_play["season"], play_by_play["id"], prefix)
        rows += parse_report(html, team_id, players)
    return rows


def toi_matches(onice_rows: list[dict], boxscore: dict) -> bool:
    toi = {r["player_id"]: r["toi_sec"] for r in onice_rows}
    stats = boxscore["playerByGameStats"]
    return all(
        abs(toi.get(p["playerId"], 0) - _sec(p["toi"])) <= _TOLERANCE_SEC
        for side in ("awayTeam", "homeTeam")
        for group in ("forwards", "defense")
        for p in stats[side][group]
    )
