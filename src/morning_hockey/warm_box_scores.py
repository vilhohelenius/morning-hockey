"""Warms game_box_scores: opens the game page of finished games that have no cached box score yet.
The web code (boxScoreCache.ts) parses and stores the report on first view, so the first real
visitor no longer pays the NHL fetches. One request per game = its own Worker subrequest budget."""
import datetime as dt
import os
import time
import urllib.request

from morning_hockey.d1_sync import D1Client, query_game_ids

SITE = os.environ.get("WARM_SITE", "https://morning-hockey.pages.dev")
LIMIT = 25  # per run; the fast tier runs every 10 min, so a backlog drains quickly


def main() -> None:
    d1 = D1Client(os.environ["CF_ACCOUNT_ID"], os.environ["CF_D1_DATABASE_ID"], os.environ["CF_API_TOKEN"])
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=3)).isoformat(timespec="seconds")
    ids = query_game_ids(
        d1,
        "SELECT game_id FROM games WHERE start_time_utc > ? AND is_finished = 1 "
        "AND NOT EXISTS (SELECT 1 FROM game_box_scores b WHERE b.game_id = games.game_id) ORDER BY game_id LIMIT ?",
        [since, LIMIT],
    )
    for game_id in ids:
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{SITE}/ottelut/{game_id}", headers={"User-Agent": "box-warmer"}), timeout=30) as r:
                print(f"{game_id}: {r.status}")
        except Exception as error:  # one bad game must not stop the rest
            print(f"{game_id}: failed ({error})")
        time.sleep(1)
    print(f"Warmed {len(ids)} game(s).")


if __name__ == "__main__":
    main()
