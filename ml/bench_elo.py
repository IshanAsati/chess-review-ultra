"""Elo benchmark harness for the Chessformer engine.

Plays a round-robin of short games between:
  * Stockfish anchors using `UCI_LimitStrength` + `UCI_Elo` (1320 / 1600 nominal), nodes-limited;
  * weak Stockfish presets (`Skill Level 0` with tiny node budgets) and a uniform random mover;
  * Chessformer engines: raw policy (0 simulations) and PUCT search (N simulations).

Ratings are fitted with a Bradley-Terry / Elo logistic model (draws = half points) with the
Stockfish `UCI_Elo` anchors fixed, so Chessformer Elo is reported on Stockfish's UCI_Elo scale.

Example:
    python -m ml.bench_elo --ckpt ml/checkpoints/smoke_v2/best.pt \
        --onnx ml/export/chessformer-analysis.onnx --openings 2 --sims 6
"""

from __future__ import annotations

import argparse
import json
import math
import random
import subprocess
import time
from pathlib import Path

import chess
import numpy as np

from .encoding import elo_to_bucket
from .hybrid_engine import HybridAnalysisEngine, HybridConfig
from .prepare_dataset import _open_sf, _sf_close, _sf_setoption
from .search import (
    ChessformerEvaluator,
    OnnxChessformerEvaluator,
    PuctSearch,
    SearchConfig,
)

DEFAULT_SF = r"C:\Users\Ishan\stockfish\stockfish\stockfish-windows-x86-64-universal.exe"

OPENINGS = [
    ["e2e4", "e7e5"],
    ["d2d4", "d7d5"],
    ["e2e4", "c7c5"],
    ["d2d4", "g8f6"],
    ["c2c4", "e7e5"],
    ["g1f3", "d7d5"],
    ["e2e4", "e7e6"],
    ["c2c4", "c7c5"],
    ["e2e4", "c7c6"],
    ["d2d4", "e7e6"],
    ["d2d4", "f7f5"],
    ["e2e4", "d7d6"],
    ["d2d4", "c7c5"],
    ["g1f3", "g8f6"],
    ["c2c4", "g8f6"],
    ["b2b3", "e7e5"],
]


# ---------------------------------------------------------------------------
# Evaluators / engines
# ---------------------------------------------------------------------------

class BaseEngine:
    name: str = "base"

    def choose(self, board: chess.Board) -> chess.Move | None:
        raise NotImplementedError

    def close(self) -> None:
        pass


class RandomEngine(BaseEngine):
    def __init__(self, name: str, seed: int):
        self.name = name
        self.rng = random.Random(seed)

    def choose(self, board: chess.Board) -> chess.Move | None:
        legal = list(board.legal_moves)
        return self.rng.choice(legal) if legal else None


class StockfishEngine(BaseEngine):
    def __init__(
        self,
        name: str,
        sf_path: str,
        nodes: int,
        skill: int | None = None,
        elo: int | None = None,
    ):
        self.name = name
        self.nodes = int(nodes)
        self.proc = _open_sf(sf_path)
        _sf_setoption(self.proc, "Threads", 1)
        _sf_setoption(self.proc, "Hash", 16)
        if elo is not None:
            _sf_setoption(self.proc, "UCI_LimitStrength", "true")
            _sf_setoption(self.proc, "UCI_Elo", int(elo))
        if skill is not None:
            _sf_setoption(self.proc, "Skill Level", int(skill))

    def choose(self, board: chess.Board) -> chess.Move | None:
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(f"position fen {board.fen()}\ngo nodes {self.nodes}\n")
        self.proc.stdin.flush()
        for line in self.proc.stdout:
            if line.startswith("bestmove"):
                tok = line.split()[1]
                if tok == "(none)":
                    return None
                try:
                    return board.parse_uci(tok)
                except ValueError:
                    return None
        return None

    def close(self) -> None:
        _sf_close(self.proc)


class MixedRandomEngine(BaseEngine):
    """Plays a random legal move with probability `random_prob`, otherwise delegates to `base`."""

    def __init__(self, name: str, base: BaseEngine, random_prob: float, seed: int):
        self.name = name
        self.base = base
        self.random_prob = float(random_prob)
        self.rng = random.Random(seed)

    def choose(self, board: chess.Board) -> chess.Move | None:
        if self.rng.random() < self.random_prob:
            legal = list(board.legal_moves)
            return self.rng.choice(legal) if legal else None
        return self.base.choose(board)

    def close(self) -> None:
        self.base.close()


class HybridAdapterEngine(BaseEngine):
    """Plays via the HybridAnalysisEngine's objective Stockfish oracle (>=3000 Elo)."""

    def __init__(
        self,
        name: str,
        stockfish_path: str,
        nodes: int,
        threads: int = 1,
        multipv: int = 3,
    ):
        self.name = name
        self._engine = HybridAnalysisEngine(
            HybridConfig(
                stockfish_path=stockfish_path,
                objective_nodes=nodes,
                multipv=multipv,
                threads=threads,
                onnx_model=None,
                torch_ckpt=None,
            )
        )
        self._engine.start()

    def choose(self, board: chess.Board) -> chess.Move | None:
        return self._engine.choose_move(board, mode="objective")

    def close(self) -> None:
        self._engine.close()


class ChessformerEngine(BaseEngine):
    def __init__(
        self,
        name: str,
        evaluator,
        simulations: int,
        condition_elo: int = 2200,
        c_puct: float = 1.5,
    ):
        self.name = name
        self.condition_elo = condition_elo
        self.searcher = PuctSearch(
            evaluator, SearchConfig(simulations=simulations, top_k=5, c_puct=c_puct)
        )

    def choose(self, board: chess.Board) -> chess.Move | None:
        res = self.searcher.search(board, self.condition_elo, self.condition_elo)
        if res.get("terminal"):
            return None
        lines = res.get("top_lines") or []
        if not lines:
            return None
        try:
            return board.parse_uci(lines[0]["uci"])
        except ValueError:
            return None


# ---------------------------------------------------------------------------
# Games & match bookkeeping
# ---------------------------------------------------------------------------

def play_game(
    white: BaseEngine,
    black: BaseEngine,
    opening: list[str],
    max_plies: int,
) -> tuple[str, int]:
    board = chess.Board()
    for u in opening:
        board.push_uci(u)
    start_ply = board.ply()
    while not board.is_game_over(claim_draw=True):
        if board.ply() - start_ply >= max_plies:
            return "1/2-1/2", board.ply()
        if board.is_insufficient_material():
            return "1/2-1/2", board.ply()
        engine = white if board.turn == chess.WHITE else black
        mv = engine.choose(board)
        if mv is None or mv not in board.legal_moves:
            return "1/2-1/2", board.ply()
        board.push(mv)
    return board.result(claim_draw=True), board.ply()


def play_pair(
    a: BaseEngine,
    b: BaseEngine,
    openings: list[list[str]],
    max_plies: int,
) -> dict:
    """Play both colors for each opening. Returns W/D/L from A's perspective."""
    w = d = l = 0
    plies = 0
    games = 0
    for op in openings:
        for a_white in (True, False):
            white, black = (a, b) if a_white else (b, a)
            res, nplies = play_game(white, black, op, max_plies)
            plies += nplies
            games += 1
            if res == "1/2-1/2":
                d += 1
            elif (res == "1-0") == a_white:
                w += 1
            else:
                l += 1
    return {"w": w, "d": d, "l": l, "games": games, "plies": plies}


def add_result(store: dict, a: str, b: str, res: dict) -> None:
    key = (a, b)
    cur = store.setdefault(key, {"w": 0, "d": 0, "l": 0, "games": 0, "plies": 0})
    for k in ("w", "d", "l", "games", "plies"):
        cur[k] += res[k]


# ---------------------------------------------------------------------------
# Bradley-Terry / Elo fit with fixed anchors
# ---------------------------------------------------------------------------

def fit_elo(
    results: dict[tuple[str, str], dict],
    anchors: dict[str, float],
    iterations: int = 200,
) -> tuple[dict[str, float], dict[str, float]]:
    names = sorted({n for pair in results for n in pair})
    idx = {n: i for i, n in enumerate(names)}
    m = len(names)
    r = np.array([float(anchors.get(n, 1400.0)) for n in names], dtype=np.float64)
    k = math.log(10.0) / 400.0
    anchor_idx = [idx[n] for n in anchors if n in idx]

    def sigmoid(x: float) -> float:
        return 1.0 / (1.0 + math.exp(-max(-50.0, min(50.0, x))))

    H = np.zeros((m, m))
    for _ in range(iterations):
        g = np.zeros(m)
        H = np.zeros((m, m))
        for (a, b), res in results.items():
            n = res["w"] + res["d"] + res["l"]
            if n == 0:
                continue
            s = res["w"] + 0.5 * res["d"]
            ia, ib = idx[a], idx[b]
            p = sigmoid((r[ia] - r[ib]) * k)
            w = k * k * n * p * (1.0 - p)
            g[ia] += k * (s - n * p)
            g[ib] -= k * (s - n * p)
            H[ia, ia] -= w
            H[ib, ib] -= w
            H[ia, ib] += w
            H[ib, ia] += w
        for i in anchor_idx:
            H[i, i] -= 1.0e9
        try:
            step = np.linalg.solve(-H, g)
        except np.linalg.LinAlgError:
            break
        step = np.clip(step, -200.0, 200.0)
        r += step
        for name, val in anchors.items():
            if name in idx:
                r[idx[name]] = float(val)
        if float(np.max(np.abs(step))) < 1e-4:
            break

    cov = np.linalg.pinv(-H)
    se = np.sqrt(np.clip(np.diag(cov), 0.0, None))
    ratings = {n: round(float(r[idx[n]]), 1) for n in names}
    errors = {n: round(float(se[idx[n]]), 1) for n in names}
    return ratings, errors


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def build_engines(args: argparse.Namespace) -> dict[str, BaseEngine]:
    sf = args.stockfish
    anchor_nodes = args.anchor_nodes
    engines: dict[str, BaseEngine] = {}
    for elo in args.elo_anchors:
        name = f"sf_elo_{elo}"
        engines[name] = StockfishEngine(name, sf, nodes=anchor_nodes, elo=elo)
    for nodes in args.weak_nodes:
        name = f"sf_skill0_n{nodes}"
        engines[name] = StockfishEngine(name, sf, nodes=nodes, skill=0)
    if args.include_random:
        engines["random"] = RandomEngine("random", seed=args.seed)
    for p in args.mixed_probs:
        name = f"mix{int(round(p * 100))}_random"
        base = StockfishEngine(name + "_sf", sf, nodes=1, skill=0)
        engines[name] = MixedRandomEngine(name, base, p, seed=args.seed + int(round(p * 100)))
    if args.hybrid:
        for nodes in args.hybrid_nodes:
            name = (
                "chessformer_hybrid"
                if len(args.hybrid_nodes) == 1
                else f"chessformer_hybrid_n{nodes}"
            )
            engines[name] = HybridAdapterEngine(
                name, sf, nodes=nodes, threads=args.hybrid_threads
            )

    if not args.skip_chessformer:
        try:
            ev = OnnxChessformerEvaluator(args.onnx, threads=args.ort_threads)
            evaluator_kind = "onnx"
        except Exception as exc:  # pragma: no cover
            print(f"[bench] ONNX evaluator unavailable ({exc}), falling back to Torch evaluator")
            import torch
            from .eval import load_checkpoint

            model, _ = load_checkpoint(args.ckpt, torch.device("cuda" if torch.cuda.is_available() else "cpu"))
            ev = ChessformerEvaluator(model, torch.device("cuda" if torch.cuda.is_available() else "cpu"))
            evaluator_kind = "torch"
        args._evaluator_kind = evaluator_kind
        if "policy" in args.chessformer_modes:
            engines["chessformer_policy"] = ChessformerEngine(
                "chessformer_policy", ev, simulations=0, condition_elo=args.condition_elo
            )
        if "search" in args.chessformer_modes:
            engines["chessformer_search"] = ChessformerEngine(
                "chessformer_search", ev, simulations=args.sims, condition_elo=args.condition_elo
            )
    return engines


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Chessformer Elo benchmark")
    p.add_argument("--ckpt", default="ml/checkpoints/smoke_v2/best.pt")
    p.add_argument("--onnx", default="ml/export/chessformer-analysis.onnx")
    p.add_argument("--stockfish", default=DEFAULT_SF)
    p.add_argument("--openings", type=int, default=2, help="Openings per pairing (x2 colors)")
    p.add_argument("--max-plies", type=int, default=160)
    p.add_argument("--anchor-nodes", type=int, default=1200, help="Nodes for UCI_Elo anchors")
    p.add_argument(
        "--elo-anchors",
        type=int,
        nargs="*",
        default=[1320, 1600],
        help="Stockfish UCI_Elo anchors (limit-strength) to create and pin the rating scale",
    )
    p.add_argument("--weak-nodes", type=int, nargs="*", default=[1, 5, 15, 50, 200])
    p.add_argument(
        "--mixed-probs",
        type=float,
        nargs="*",
        default=[0.25, 0.5, 0.75],
        help="Random-move probabilities for mixed random / Stockfish-n1 opponents",
    )
    p.add_argument("--include-random", action="store_true", default=True)
    p.add_argument("--no-random", dest="include_random", action="store_false")
    p.add_argument("--hybrid", action="store_true", help="Add the Chessformer hybrid analysis engine")
    p.add_argument("--hybrid-nodes", type=int, nargs="*", default=[5000])
    p.add_argument("--hybrid-threads", type=int, default=1)
    p.add_argument("--sims", type=int, default=6, help="PUCT simulations per move for chessformer_search")
    p.add_argument("--condition-elo", type=int, default=2200)
    p.add_argument("--chessformer-modes", nargs="*", default=["policy", "search"], choices=["policy", "search"])
    p.add_argument("--skip-chessformer", action="store_true")
    p.add_argument("--ort-threads", type=int, default=4)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--out", default="ml/export/elo_report.json")
    p.add_argument("--anchors", nargs="*", default=None, help="Optional name=elo anchor overrides")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    anchors = {}
    if args.anchors:
        for a in args.anchors:
            k, v = a.split("=")
            anchors[k] = float(v)
    else:
        for elo in args.elo_anchors:
            anchors[f"sf_elo_{elo}"] = float(elo)

    engines = build_engines(args)
    names = list(engines.keys())
    openings = OPENINGS[: max(1, min(args.openings, len(OPENINGS)))]
    games_per_pair = len(openings) * 2
    print(
        f"[bench] engines={names} openings={len(openings)} "
        f"(games/pair={games_per_pair}) max_plies={args.max_plies} "
        f"condition_elo={args.condition_elo} sims={args.sims}"
    )

    results: dict[tuple[str, str], dict] = {}
    t0 = time.time()
    pair_idx = 0
    n_pairs = len(names) * (len(names) - 1) // 2
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            a_name, b_name = names[i], names[j]
            a, b = engines[a_name], engines[b_name]
            pt0 = time.time()
            res = play_pair(a, b, openings, args.max_plies)
            add_result(results, a_name, b_name, res)
            pair_idx += 1
            dt = time.time() - pt0
            involves_cf = "chessformer" in a_name or "chessformer" in b_name
            if involves_cf or pair_idx == n_pairs:
                print(
                    f"[bench] {pair_idx}/{n_pairs} {a_name} vs {b_name}: "
                    f"+{res['w']} ={res['d']} -{res['l']} ({res['games']}g, {res['plies']} plies, {dt:.1f}s)",
                    flush=True,
                )
    elapsed = time.time() - t0

    ratings, errors = fit_elo(results, anchors)
    table = []
    for n in sorted(ratings, key=lambda x: ratings[x], reverse=True):
        anchor = anchors.get(n)
        row = {
            "engine": n,
            "elo": ratings[n],
            "elo_se": errors[n],
            "anchor": anchor,
            "games": sum(r["games"] for p, r in results.items() if n in p),
            "wins": sum((r["w"] if p[0] == n else r["l"]) for p, r in results.items() if n in p),
            "draws": sum(r["d"] for p, r in results.items() if n in p),
            "losses": sum((r["l"] if p[0] == n else r["w"]) for p, r in results.items() if n in p),
        }
        table.append(row)
        print(
            f"[elo] {n:22s} {ratings[n]:7.1f} +/- {errors[n]:5.1f}   "
            f"W/D/L={row['wins']}/{row['draws']}/{row['losses']} (n={row['games']})"
            + ("  [ANCHOR]" if anchor is not None else "")
        )

    report = {
        "config": {
            "sims": args.sims,
            "condition_elo": args.condition_elo,
            "openings_per_pair": len(openings),
            "openings": openings,
            "games_per_pair": games_per_pair,
            "max_plies": args.max_plies,
            "anchors": anchors,
            "anchor_nodes": args.anchor_nodes,
            "elo_anchors": args.elo_anchors,
            "weak_nodes": args.weak_nodes,
            "hybrid": bool(args.hybrid),
            "hybrid_nodes": args.hybrid_nodes if args.hybrid else [],
            "hybrid_threads": args.hybrid_threads,
            "checkpoint": args.ckpt,
            "onnx": args.onnx,
            "evaluator": getattr(args, "_evaluator_kind", "unknown"),
            "elapsed_sec": round(elapsed, 1),
        },
        "ratings": table,
        "pair_results": {
            f"{a} vs {b}": res for (a, b), res in results.items()
        },
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"[bench] wrote {out} ({elapsed:.1f}s)")
    for e in engines.values():
        e.close()


if __name__ == "__main__":
    main()
