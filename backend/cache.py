"""Persistent SQLite cache for Stockfish position analyses and saved game reviews."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Optional

from .config import CACHE_DB_PATH, REVIEWS_DB_PATH


class AnalysisCache:
    def __init__(self, db_path: Path = CACHE_DB_PATH):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=15)

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS eval_cache (
                    cache_key TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    nodes INTEGER NOT NULL,
                    multipv INTEGER NOT NULL,
                    created_at REAL NOT NULL
                )
                """
            )
            conn.commit()

    def get(self, cache_key: str) -> Optional[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT payload FROM eval_cache WHERE cache_key = ?",
                (cache_key,),
            ).fetchone()
        if not row:
            return None
        try:
            return json.loads(row[0])
        except Exception:
            return None

    def put(self, cache_key: str, payload: dict[str, Any], nodes: int, multipv: int) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO eval_cache (cache_key, payload, nodes, multipv, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (cache_key, json.dumps(payload), nodes, multipv, time.time()),
            )
            conn.commit()


class ReviewStore:
    def __init__(self, db_path: Path = REVIEWS_DB_PATH):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=15)

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS reviews (
                    id TEXT PRIMARY KEY,
                    white TEXT,
                    black TEXT,
                    result TEXT,
                    opening_name TEXT,
                    white_acc REAL,
                    black_acc REAL,
                    preset TEXT,
                    created_at TEXT,
                    payload TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def save(self, review_dict: dict[str, Any]) -> None:
        meta = review_dict.get("meta", {})
        settings = review_dict.get("settings", {})
        ws = review_dict.get("white_summary", {})
        bs = review_dict.get("black_summary", {})
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO reviews
                (id, white, black, result, opening_name, white_acc, black_acc, preset, created_at, payload)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    review_dict["id"],
                    meta.get("white", "White"),
                    meta.get("black", "Black"),
                    meta.get("result", "*"),
                    review_dict.get("opening_name") or meta.get("opening_name") or "",
                    float(ws.get("caps_accuracy", 0.0)),
                    float(bs.get("caps_accuracy", 0.0)),
                    settings.get("preset", "balanced"),
                    review_dict.get("created_at", ""),
                    json.dumps(review_dict),
                ),
            )
            conn.commit()

    def list_recent(self, limit: int = 40) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, white, black, result, opening_name, white_acc, black_acc, preset, created_at
                FROM reviews
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            {
                "id": r[0],
                "white": r[1],
                "black": r[2],
                "result": r[3],
                "opening_name": r[4],
                "white_acc": r[5],
                "black_acc": r[6],
                "preset": r[7],
                "created_at": r[8],
            }
            for r in rows
        ]

    def get(self, review_id: str) -> Optional[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT payload FROM reviews WHERE id = ?",
                (review_id,),
            ).fetchone()
        if not row:
            return None
        return json.loads(row[0])

    def delete(self, review_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM reviews WHERE id = ?", (review_id,))
            conn.commit()
            return cur.rowcount > 0
