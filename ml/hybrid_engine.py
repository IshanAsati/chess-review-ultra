"""Hybrid Analysis-First Chess Engine (>= 3000 Elo objective search + neural review heads).

The 5.3M Chessformer alone measures ~960 Elo (analysis-first checkpoint). To reach a 3000+
playing/analysis engine we pair it with a deep objective search oracle (Stockfish 19) while
the Chessformer keeps its specialty heads at the root and at every candidate move:

  * objective WDL / MultiPV / best move   <- Stockfish 19 (nodes budget, MultiPV top-K)
  * human policy P_human(m | s, E, E')    <- Chessformer policy head (Elo-conditioned, ONNX)
  * blunder risk at the player's Elo      <- Chessformer blunder head
  * 6 concept scores + per-move deltas    <- Chessformer concept bottleneck
  * practical best move selection         <- shared select_practical_move()

`choose_move(board, mode="objective")` uses the oracle's best move (>=3000 strength).
`choose_move(board, mode="practical")` chooses the human-playable near-best line.

CLI:
    python -m ml.hybrid_engine --fen "..." --self-elo 1200 --oppo-elo 1400 --nodes 8000 --multipv 5
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass, field
from pathlib import Path

import chess
import chess.engine
import numpy as np

from .encoding import CONCEPT_NAMES, ep_from_wdl, wdl_from_cp
from .search import (
    ChessformerEvaluator,
    OnnxChessformerEvaluator,
    SearchConfig,
    repetition_count,
    select_practical_move,
)

DEFAULT_SF = r"C:\Users\Ishan\stockfish\stockfish\stockfish-windows-x86-64-universal.exe"
DEFAULT_ONNX = "ml/export/chessformer-analysis.onnx"


@dataclass
class HybridConfig:
    stockfish_path: str = DEFAULT_SF
    objective_nodes: int = 8000
    multipv: int = 5
    threads: int = 1
    hash_mb: int = 256
    onnx_model: str | None = DEFAULT_ONNX
    torch_ckpt: str | None = "ml/checkpoints/smoke_v2/best.pt"
    ort_threads: int = 4
    practical: SearchConfig = field(default_factory=SearchConfig)


def _score_to_wdl(score: chess.engine.PovScore, stm: chess.Color) -> tuple[float | None, int | None, np.ndarray]:
    """Convert an engine PovScore to (cp, mate, wdl) from the side-to-move POV."""
    rel = score.pov(stm)
    mate = rel.mate()
    if rel.is_mate() or mate is not None:
        cp = 2000.0 if (mate or 0) > 0 else -2000.0
        wdl = wdl_from_cp(cp)
        return None, int(mate or 0), wdl
    cp_val = rel.score(mate_score=2000)
    cp = float(cp_val) if cp_val is not None else 0.0
    return cp, None, wdl_from_cp(cp)


class HybridAnalysisEngine:
    def __init__(self, cfg: HybridConfig | None = None):
        self.cfg = cfg or HybridConfig()
        self._sf: chess.engine.SimpleEngine | None = None
        self._neural = None

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> None:
        if self._sf is None:
            self._sf = chess.engine.SimpleEngine.popen_uci(self.cfg.stockfish_path)
            try:
                self._sf.configure({"Threads": self.cfg.threads, "Hash": self.cfg.hash_mb})
            except Exception:
                pass
        if self._neural is None:
            self._neural = self._load_neural()

    def close(self) -> None:
        if self._sf is not None:
            try:
                self._sf.quit()
            except Exception:
                pass
            self._sf = None
        self._neural = None

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, *exc):
        self.close()

    def _load_neural(self):
        onnx = self.cfg.onnx_model
        if onnx and Path(onnx).exists():
            return OnnxChessformerEvaluator(onnx, threads=self.cfg.ort_threads)
        if self.cfg.torch_ckpt and Path(self.cfg.torch_ckpt).exists():
            import torch
            from .eval import load_checkpoint

            device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
            model, _ = load_checkpoint(self.cfg.torch_ckpt, device)
            return ChessformerEvaluator(model, device)
        return None

    # -- playing strength path (>=3000 Elo via objective oracle) -----------
    def choose_move(
        self,
        board: chess.Board,
        mode: str = "objective",
        self_elo: int = 1200,
        oppo_elo: int = 1200,
    ) -> chess.Move | None:
        self.start()
        if board.is_game_over(claim_draw=True):
            return None
        if mode == "objective":
            assert self._sf is not None
            result = self._sf.play(board, chess.engine.Limit(nodes=self.cfg.objective_nodes))
            return result.move
        if mode == "practical":
            res = self.analyze(board.fen(), self_elo=self_elo, oppo_elo=oppo_elo)
            best = res.get("practical_best")
            if not best:
                return None
            try:
                return board.parse_uci(best["uci"])
            except ValueError:
                return None
        raise ValueError(f"Unknown mode: {mode!r}")

    # -- full analysis path ------------------------------------------------
    def analyze(self, fen: str, self_elo: int = 1200, oppo_elo: int = 1200) -> dict:
        self.start()
        board = chess.Board(fen)
        if board.is_game_over(claim_draw=True):
            return {
                "engine": "Chessformer-Hybrid",
                "fen": fen,
                "terminal": True,
                "text": board.result(claim_draw=True),
                "self_elo": self_elo,
                "oppo_elo": oppo_elo,
            }
        assert self._sf is not None
        infos = self._sf.analyse(
            board,
            chess.engine.Limit(nodes=self.cfg.objective_nodes),
            multipv=max(1, self.cfg.multipv),
        )
        if isinstance(infos, dict):
            infos = [infos]
        infos = sorted(infos, key=lambda info: info.get("multipv", 1))

        root_ev = (
            self._neural.evaluate(board, self_elo, oppo_elo, repetition_count(board))
            if self._neural is not None
            else None
        )

        raw_lines: list[dict] = []
        for rank, info in enumerate(infos, start=1):
            pv = info.get("pv") or []
            if not pv:
                continue
            root_move = pv[0]
            if root_move not in board.legal_moves:
                continue
            cp, mate, wdl_stm = _score_to_wdl(info["score"], board.turn)
            pv_uci = [m.uci() for m in pv]
            try:
                pv_san = board.variation_san(pv)
            except Exception:
                pv_san = [board.san(root_move)]

            child_board = board.copy(stack=False)
            child_board.push(root_move)
            concept_deltas = {}
            opp_blunder = None
            if root_ev is not None and self._neural is not None:
                child_ev = self._neural.evaluate(
                    child_board, oppo_elo, self_elo, repetition_count(child_board)
                )
                # child concepts are opponent POV -> flip to the mover's POV before diffing
                delta_vec = (1.0 - child_ev.concepts) - root_ev.concepts
                concept_deltas = {
                    name: round(float(delta_vec[i]), 4) for i, name in enumerate(CONCEPT_NAMES)
                }
                opp_blunder = float(child_ev.blunder_prob)
            p_human = float(root_ev.policy.get(root_move, 0.0)) if root_ev is not None else 0.0

            raw_lines.append(
                {
                    "rank": rank,
                    "uci": root_move.uci(),
                    "san": board.san(root_move),
                    "pv_uci": pv_uci,
                    "pv_san": pv_san,
                    "score_cp": None if cp is None else int(round(cp)),
                    "score_mate": mate,
                    "wdl": [round(float(x), 4) for x in wdl_stm],
                    "ep": round(float(ep_from_wdl(wdl_stm)), 4),
                    "depth": info.get("depth"),
                    "seldepth": info.get("seldepth"),
                    "nodes": info.get("nodes"),
                    "p_human": round(p_human, 6),
                    "opp_blunder_prob": None if opp_blunder is None else round(opp_blunder, 4),
                    "concept_deltas": concept_deltas,
                }
            )
        if not raw_lines:
            return {
                "engine": "Chessformer-Hybrid",
                "fen": fen,
                "terminal": True,
                "text": board.result(claim_draw=True),
                "self_elo": self_elo,
                "oppo_elo": oppo_elo,
            }

        root_blunder = float(root_ev.blunder_prob) if root_ev is not None else 0.0
        practical = select_practical_move(raw_lines, self.cfg.practical, root_blunder)

        best = raw_lines[0]
        wdl_stm = np.array(best["wdl"], dtype=np.float64)
        wdl_white = wdl_stm if board.turn == chess.WHITE else wdl_stm[::-1]

        obj_uci = (practical.get("objective_best") or {}).get("uci")
        obj_p = 0.0
        top_prior_move = None
        if root_ev is not None and root_ev.policy:
            top_prior_move = max(root_ev.policy, key=root_ev.policy.get)
            for m, p in root_ev.policy.items():
                if m.uci() == obj_uci:
                    obj_p = float(p)
                    break

        return {
            "engine": "Chessformer-Hybrid",
            "fen": fen,
            "terminal": False,
            "self_elo": self_elo,
            "oppo_elo": oppo_elo,
            "oracle": {
                "name": "Stockfish 19",
                "nodes": self.cfg.objective_nodes,
                "multipv": self.cfg.multipv,
                "threads": self.cfg.threads,
            },
            "neural_heads": {
                "source": "Chessformer 5.3M (ONNX)" if self._neural is not None else None,
                "elo_conditioned": True,
            },
            "root": {
                "best_move_uci": best["uci"],
                "best_move_san": best["san"],
                "score_cp": best["score_cp"],
                "score_mate": best["score_mate"],
                "wdl_stm": [round(float(x), 4) for x in wdl_stm],
                "wdl_white": [round(float(x), 4) for x in wdl_white],
                "ep_stm": round(float(ep_from_wdl(wdl_stm)), 4),
                "blunder_prob": round(root_blunder, 4),
                "p_human_objective_best": round(obj_p, 6),
                "p_human_top_move": round(
                    float(root_ev.policy.get(top_prior_move, 0.0)), 6
                )
                if top_prior_move is not None
                else None,
                "top_human_move_san": board.san(top_prior_move) if top_prior_move is not None else None,
                "concepts": {
                    name: round(float(root_ev.concepts[i]), 4)
                    for i, name in enumerate(CONCEPT_NAMES)
                }
                if root_ev is not None
                else None,
            },
            "top_lines": raw_lines,
            **practical,
        }

    def objective_multipv_uci(self, board: chess.Board, multipv: int = 3) -> list[str]:
        """Convenience helper: top MultiPV root moves from the objective oracle."""
        res = self.analyze(board.fen())
        return [ln["uci"] for ln in res.get("top_lines", [])[:multipv]]


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def parse_args(argv: list[str] | None = None):
    p = argparse.ArgumentParser(description="Chessformer hybrid analysis engine (3000+ objective Elo)")
    p.add_argument("--fen", default=chess.STARTING_FEN)
    p.add_argument("--self-elo", type=int, default=1200)
    p.add_argument("--oppo-elo", type=int, default=1200)
    p.add_argument("--nodes", type=int, default=8000, help="Stockfish objective nodes per move")
    p.add_argument("--multipv", type=int, default=5)
    p.add_argument("--threads", type=int, default=1)
    p.add_argument("--stockfish", default=DEFAULT_SF)
    p.add_argument("--model", default=DEFAULT_ONNX)
    p.add_argument("--ckpt", default="ml/checkpoints/smoke_v2/best.pt")
    p.add_argument("--json", default=None)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    cfg = HybridConfig(
        stockfish_path=args.stockfish,
        objective_nodes=args.nodes,
        multipv=args.multipv,
        threads=args.threads,
        onnx_model=args.model,
        torch_ckpt=args.ckpt,
    )
    with HybridAnalysisEngine(cfg) as engine:
        result = engine.analyze(args.fen, self_elo=args.self_elo, oppo_elo=args.oppo_elo)
    print(json.dumps(result, indent=2))
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(result, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
