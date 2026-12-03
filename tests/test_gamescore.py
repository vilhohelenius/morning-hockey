from morning_hockey.xg.gamescore import KEYS, game_score_counts


def _play(kind, time, **details):
    return {"typeDescKey": kind, "timeInPeriod": time, "situationCode": "1551",
            "periodDescriptor": {"number": 1, "periodType": "REG"}, "details": details}


def test_game_score_counts():
    shift = lambda p, team: {"typeCode": 517, "playerId": p, "teamId": team, "period": 1, "startTime": "00:00", "endTime": "01:00"}
    pbp = {"plays": [
        _play("goal", "00:30", eventOwnerTeamId=10, scoringPlayerId=1, assist1PlayerId=2),
        _play("faceoff", "00:30", winningPlayerId=3, losingPlayerId=1),
        _play("penalty", "00:50", typeCode="MIN", committedByPlayerId=3, drawnByPlayerId=1),
        _play("missed-shot", "01:30", eventOwnerTeamId=20),  # nobody on the ice any more
    ]}
    out = {p: dict(zip(KEYS, v)) for p, v in game_score_counts(pbp, [shift(1, 10), shift(2, 10), shift(3, 20)]).items()}
    assert (out[1]["g"], out[1]["sog"], out[1]["pd"], out[1]["fol"], out[1]["cf"], out[1]["gf"]) == (1, 1, 1, 1, 1, 1)
    assert out[2]["a1"] == 1
    assert (out[3]["ca"], out[3]["ga"], out[3]["pt"], out[3]["fow"], out[3]["cf"]) == (1, 1, 1, 1, 0)
