"""Quantitative calibration harness comparing Chess Ultra accuracy & classifications
against Chess.com reference games (local SQLite DB + optional JSON benchmark file).

Usage:
    python scripts/calibrate_review.py
    python scripts/calibrate_review.py path/to/chesscom_benchmark.json
"""

from __future__ import annotations

import json
import math
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.eval_math import (
    CHESSCOM_V2_PM_FLOOR,
    CHESSCOM_V2_POWER_P,
    aggregate_caps2_accuracy,
    fisher_weight,
)

# Known ground-truth Chess.com Game Review references verified from real screenshots in this project:
KNOWN_REFS: dict[str, tuple[float, float]] = {
    "4c44ec01-a59": (69.9, 60.7),  # IshanBlunders vs jamanji1984 (190304258720)
}


def power_mean(accs: list[float], ws: list[float], p: float, floor: float) -> float:
    wsum = sum(ws)
    if wsum <= 0:
        return 100.0
    xs = [max(floor, a) for a in accs]
    if abs(p) < 1e-6:
        return math.exp(sum(w * math.log(x) for x, w in zip(xs, ws)) / wsum)
    return (sum(w * (x ** p) for x, w in zip(xs, ws)) / wsum) ** (1.0 / p)


def main() -> None:
    db_path = ROOT / "data" / "reviews.sqlite3"
    if not db_path.exists():
        print("No data/reviews.sqlite3 found.")
        return

    con = sqlite3.connect(str(db_path))
    rows = con.execute("SELECT id, white, black, result, payload FROM reviews ORDER BY created_at DESC").fetchall()
    print(f"Loaded {len(rows)} saved review(s) | Current power mean: p={CHESSCOM_V2_POWER_P}, floor={CHESSCOM_V2_PM_FLOOR}\n")

    diffs_new: list[float] = []
    diffs_old: list[float] = []

    for rid, white, black, result, raw in rows:
        data = json.loads(raw)
        moves = data["moves"]
        old_w = data["white_summary"]["caps_accuracy"]
        old_b = data["black_summary"]["caps_accuracy"]

        calc: dict[str, float] = {}
        for col in ("white", "black"):
            pm = [m for m in moves if m["color"] == col and not m["is_book"] and not m["is_forced"]]
            accs = [m["caps_move_accuracy"] if m["caps_move_accuracy"] is not None else 100.0 for m in pm]
            ws = [fisher_weight(m["best_ep_mover"]) for m in pm]
            calc[col] = aggregate_caps2_accuracy(accs, ws)

        ref_note = ""
        if rid in KNOWN_REFS:
            rw, rb = KNOWN_REFS[rid]
            diffs_new.extend([abs(calc["white"] - rw), abs(calc["black"] - rb)])
            diffs_old.extend([abs(old_w - rw), abs(old_b - rb)])
            ref_note = f"  [Chess.com ref: {rw:.1f}/{rb:.1f}]"

        print(f"{rid} | {white} vs {black} ({result}) | old={old_w:.1f}/{old_b:.1f} -> new={calc['white']:.1f}/{calc['black']:.1f}{ref_note}")

    if diffs_new:
        mae_old = sum(diffs_old) / len(diffs_old)
        mae_new = sum(diffs_new) / len(diffs_new)
        within3 = sum(1 for d in diffs_new if d <= 3.0) / len(diffs_new) * 100.0
        print(f"\nBenchmark vs known Chess.com refs ({len(diffs_new)} player-sides):")
        print(f"  Old (0.5 harmonic blend) MAE: {mae_old:.2f} pts")
        print(f"  New (power mean p={CHESSCOM_V2_POWER_P}, floor={CHESSCOM_V2_PM_FLOOR}) MAE: {mae_new:.2f} pts | <=3 pts: {within3:.0f}%")

    if len(sys.argv) > 1:
        extra = Path(sys.argv[1])
        if extra.exists():
            items = json.loads(extra.read_text(encoding="utf-8"))
            print(f"\nExtra benchmark file loaded: {len(items)} items (hook into EngineService for full sweep).")


if __name__ == "__main__":
    main()
