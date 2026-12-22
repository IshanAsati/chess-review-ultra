"""Official Chess.com Public API client + 1-click Game URL resolver."""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

USER_AGENT = "chess-review-local/2.0 (+local-stockfish-review-app)"
GAME_ID_RE = re.compile(r"/game/(?:live|daily)/(\d+)")


def _fetch_json(url: str, timeout: int = 15) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise ValueError(f"Chess.com resource not found: {url}") from exc
        raise RuntimeError(f"Chess.com API error {exc.code}: {exc.reason}") from exc


def extract_game_id(url: str) -> Optional[str]:
    m = GAME_ID_RE.search(url)
    if m:
        return m.group(1)
    digits = re.search(r"\b(\d{8,14})\b", url)
    return digits.group(1) if digits else None


def get_archives(username: str) -> list[dict[str, str]]:
    clean = urllib.parse.quote(username.strip().lower())
    data = _fetch_json(f"https://api.chess.com/pub/player/{clean}/games/archives")
    archives = data.get("archives", [])
    items: list[dict[str, str]] = []
    for url in reversed(archives):
        parts = url.rstrip("/").split("/")
        if len(parts) >= 2:
            year, month = parts[-2], parts[-1]
            items.append({"year": year, "month": month, "label": f"{year}-{month}", "url": url})
    return items


def get_monthly_games(username: str, year: str, month: str, limit: int = 50) -> list[dict[str, Any]]:
    clean = urllib.parse.quote(username.strip().lower())
    m = str(month).zfill(2)
    data = _fetch_json(f"https://api.chess.com/pub/player/{clean}/games/{year}/{m}")
    games = data.get("games", [])
    results: list[dict[str, Any]] = []
    for g in reversed(games):
        pgn = g.get("pgn")
        if not pgn or g.get("rules", "chess") != "chess":
            continue
        w = g.get("white", {})
        b = g.get("black", {})
        results.append(
            {
                "url": g.get("url", ""),
                "time_class": g.get("time_class", ""),
                "time_control": g.get("time_control", ""),
                "end_time": g.get("end_time", 0),
                "rated": bool(g.get("rated", False)),
                "white": w.get("username", "White"),
                "white_rating": w.get("rating"),
                "white_result": w.get("result", ""),
                "black": b.get("username", "Black"),
                "black_rating": b.get("rating"),
                "black_result": b.get("result", ""),
                "eco_url": g.get("eco", ""),
                "pgn": pgn,
            }
        )
        if len(results) >= limit:
            break
    return results


def fetch_pgn_by_url(url: str, username: Optional[str] = None) -> dict[str, Any]:
    """Resolve a Chess.com game/review URL to its full PGN via the public archives API."""
    gid = extract_game_id(url)
    if not gid:
        raise ValueError("Could not find a Chess.com game ID in that URL.")

    # Search recent 4 months of the supplied username (clean documented public API)
    if username and username.strip():
        archives = get_archives(username)
        for arch in archives[:6]:
            data = _fetch_json(arch["url"])
            for g in data.get("games", []):
                g_url = g.get("url", "")
                if g_url.rstrip("/").endswith(f"/{gid}") and g.get("pgn"):
                    return {
                        "game_id": gid,
                        "url": g_url,
                        "pgn": g["pgn"],
                        "white": g.get("white", {}).get("username", "White"),
                        "black": g.get("black", {}).get("username", "Black"),
                    }
        raise ValueError(f"Game {gid} was not found in {username}'s recent 6 months of public archives.")

    raise ValueError("Enter the Chess.com username of either player so we can fetch this game via the public API.")
