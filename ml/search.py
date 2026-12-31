"""Lightweight PUCT MCTS using the Chessformer's Objective WDL + Human Policy heads.

Returns balanced Multi-PV (top 3-5 lines), the root's P_human, blunder_prob and
6 concept deltas (concepts after the move, flipped to the mover's POV, minus root).

Practical Best Move Selection
------------------------------
The objective best move (highest searched Q) is not always the best *coaching* move.
We also compute a practical best move:

  * switch trigger: the objective-best line has low human findability
    (`P_human < min_human_prob`) or is far below the most human-playable candidate
    (`P_human < human_peak_ratio * max_candidate_p_human`).
  * candidate pool: root moves within `practical_margin` expected points of the best.
  * practical utility: Q + w_human * P_human + w_opp_blunder * opponent_blunder_prob.
  * if no near-best candidate beats the objective best's utility, the objective best is kept.

Both `objective_best` and `practical_best` are always reported.
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass, field
from pathlib import Path

import chess
import numpy as np
import torch

from .encoding import (
    CONCEPT_NAMES,
    PROMO_ORDER,
    PROMO_TO_IDX,
    encode_board_numpy,
    elo_to_bucket,
    ep_from_wdl,
)
from .eval import load_checkpoint
from .model import Chessformer


@dataclass
class SearchConfig:
    simulations: int = 128
    c_puct: float = 1.5
    top_k: int = 5
    # Practical best move selection
    practical_margin: float = 0.03
    min_human_prob: float = 0.05
    human_peak_ratio: float = 0.4
    w_human: float = 0.25
    w_opp_blunder: float = 0.10


@dataclass
class EvalResult:
    wdl: np.ndarray  # STM POV [win, draw, loss]
    blunder_prob: float  # probability STM blunders >= 0.15 EP (conditioned on STM Elo)
    concepts: np.ndarray  # [6] STM POV
    policy: dict = field(default_factory=dict)  # chess.Move -> prob

    @property
    def ep(self) -> float:
        return ep_from_wdl(self.wdl)


class ChessformerEvaluator:
    def __init__(self, model: Chessformer, device: torch.device | None = None):
        self.model = model
        self.device = device or torch.device("cpu")
        self.model.eval()
        self._cache: dict[tuple, EvalResult] = {}

    @torch.no_grad()
    def evaluate(self, board: chess.Board, stm_elo: int, opp_elo: int, reps: int = 1) -> EvalResult:
        """Network evaluation from the board's side-to-move POV, conditioned on (stm_elo, opp_elo)."""
        key = (" ".join(board.fen().split()[:4]), elo_to_bucket(stm_elo), elo_to_bucket(opp_elo), reps)
        cached = self._cache.get(key)
        if cached is not None:
            return cached

        feat = torch.from_numpy(encode_board_numpy(board, reps)).unsqueeze(0).to(self.device)
        se = torch.tensor([elo_to_bucket(stm_elo)], dtype=torch.long, device=self.device)
        oe = torch.tensor([elo_to_bucket(opp_elo)], dtype=torch.long, device=self.device)
        out = self.model(feat, se, oe)

        wdl = torch.softmax(out["wdl_logits"][0].float(), dim=-1).cpu().numpy()
        blunder = float(torch.sigmoid(out["blunder_logit"][0].float()).cpu().item())
        concepts = out["concepts"][0].float().cpu().numpy()
        logits = out["policy_fromto_logits"][0].float()
        promo_logits = out["policy_promo_logits"][0].float()  # [64, 4]

        legal_moves = list(board.legal_moves)
        mask = torch.zeros(4096, dtype=torch.bool, device=logits.device)
        for mv in legal_moves:
            mask[mv.from_square * 64 + mv.to_square] = True
        probs_fromto = torch.softmax(logits.masked_fill(~mask, -1.0e9), dim=-1).cpu().numpy()
        probs_promo = torch.softmax(promo_logits, dim=-1).cpu().numpy()

        policy: dict[chess.Move, float] = {}
        for mv in legal_moves:
            p = float(probs_fromto[mv.from_square * 64 + mv.to_square])
            if mv.promotion:
                promo_char = chess.piece_symbol(mv.promotion)
                p *= float(probs_promo[mv.to_square, PROMO_ORDER.index(promo_char)])
            policy[mv] = p

        result = EvalResult(wdl=wdl, blunder_prob=blunder, concepts=concepts, policy=policy)
        if len(self._cache) > 20000:
            self._cache.clear()
        self._cache[key] = result
        return result


class OnnxChessformerEvaluator:
    """Fast CPU evaluator through ONNX Runtime, same interface as ChessformerEvaluator."""

    def __init__(self, onnx_path: str | Path, threads: int = 4):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        self.sess = ort.InferenceSession(
            str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"]
        )
        self._cache: dict[tuple, EvalResult] = {}

    def evaluate(self, board: chess.Board, stm_elo: int, oppo_elo: int, reps: int = 1) -> EvalResult:
        key = (
            " ".join(board.fen().split(" ")[:4]),
            elo_to_bucket(stm_elo),
            elo_to_bucket(oppo_elo),
            min(reps, 3),
        )
        cached = self._cache.get(key)
        if cached is not None:
            return cached

        feat = encode_board_numpy(board, reps).astype(np.float32)[None]
        mask = np.zeros((1, 4096), dtype=np.float32)
        legal = list(board.legal_moves)
        for mv in legal:
            mask[0, mv.from_square * 64 + mv.to_square] = 1.0
        outs = self.sess.run(
            None,
            {
                "board_feat": feat,
                "self_elo": np.array([elo_to_bucket(stm_elo)], dtype=np.int32),
                "oppo_elo": np.array([elo_to_bucket(oppo_elo)], dtype=np.int32),
                "legal_mask": mask,
            },
        )
        wdl, pol, promo, blunder, concepts = outs
        policy: dict[chess.Move, float] = {}
        for mv in legal:
            p = float(pol[0, mv.from_square * 64 + mv.to_square])
            if mv.promotion:
                p *= float(promo[0, mv.to_square, PROMO_TO_IDX[chess.piece_symbol(mv.promotion)]])
            policy[mv] = p
        ev = EvalResult(
            wdl=wdl[0],
            blunder_prob=float(blunder[0]),
            concepts=concepts[0],
            policy=policy,
        )
        if len(self._cache) > 50000:
            self._cache.clear()
        self._cache[key] = ev
        return ev


class _Node:
    __slots__ = (
        "board",
        "parent",
        "move",
        "children",
        "prior",
        "visits",
        "value_sum",
        "expanded",
        "terminal_value",
        "eval_result",
    )

    def __init__(self, board: chess.Board, parent=None, move=None, prior: float = 0.0):
        self.board = board
        self.parent = parent
        self.move = move
        self.children: list[_Node] = []
        self.prior = prior
        self.visits = 0
        self.value_sum = 0.0
        self.expanded = False
        self.terminal_value: float | None = None  # expected points for THIS node's STM
        self.eval_result: EvalResult | None = None


def _terminal_points(board: chess.Board) -> float | None:
    """Expected points for STM if terminal, else None."""
    if board.is_checkmate():
        return 0.0  # STM is checkmated
    if board.is_game_over(claim_draw=True):
        return 0.5
    return None


def _repetition_count(board: chess.Board) -> int:
    key = " ".join(board.fen().split(" ")[:4])
    count = 1
    b = board.copy()
    while b.move_stack:
        b.pop()
        if " ".join(b.fen().split(" ")[:4]) == key:
            count += 1
            if count >= 3:
                break
    return count


repetition_count = _repetition_count


def select_practical_move(lines: list[dict], cfg: SearchConfig, root_blunder_prob: float) -> dict:
    """Shared practical-best-move rule (used by PUCT search and the hybrid engine).

    Each line dict needs: uci, san, ep (objective expected points for the mover),
    p_human, opp_blunder_prob; optionally q_ep and visits.
    """
    if not lines:
        return {
            "objective_best": None,
            "practical_best": None,
            "practical_switched": False,
            "practical_reason": "no lines",
        }

    def _p(ln: dict) -> float:
        return float(ln.get("p_human", ln.get("_p_human", 0.0)))

    def _opp(ln: dict) -> float:
        return float(ln.get("opp_blunder_prob", ln.get("_opp_blunder", 0.0)))

    def _ep(ln: dict) -> float:
        return float(ln.get("ep", ln.get("_ep_mover", 0.0)))

    def _q(ln: dict):
        q = ln.get("q_ep")
        return q if q is not None else _ep(ln)

    def objective_key(ln: dict):
        return (_q(ln), ln.get("visits", 0))

    objective_best = max(lines, key=objective_key)
    obj_q = _q(objective_best)
    obj_p = _p(objective_best)
    max_p = max(_p(ln) for ln in lines)

    triggers: list[str] = []
    if obj_p < cfg.min_human_prob:
        triggers.append(f"objective_best P_human {obj_p:.3f} < {cfg.min_human_prob}")
    if max_p > 0 and obj_p < cfg.human_peak_ratio * max_p:
        triggers.append(
            f"objective_best P_human {obj_p:.3f} < {cfg.human_peak_ratio} x peak {max_p:.3f}"
        )

    near_best = [ln for ln in lines if _ep(ln) >= _ep(objective_best) - cfg.practical_margin]
    if not near_best:
        near_best = [objective_best]

    def utility(ln: dict) -> float:
        return _q(ln) + cfg.w_human * _p(ln) + cfg.w_opp_blunder * _opp(ln)

    practical_best = max(near_best, key=utility)
    switched = practical_best is not objective_best and bool(triggers)
    if triggers:
        reason = "; ".join(triggers)
    else:
        reason = "objective best is human-playable (no switch)"
    if not switched:
        practical_best = objective_best
        practical_san = objective_best["san"]
        if triggers and practical_best is objective_best:
            reason += " (no near-best alternative had higher practical utility)"
    else:
        practical_san = practical_best["san"]
    return {
        "objective_best": {"uci": objective_best["uci"], "san": objective_best["san"]},
        "practical_best": {"uci": practical_best["uci"], "san": practical_san},
        "practical_switched": bool(switched),
        "practical_reason": reason,
        "practical_pool": [
            {
                "san": ln["san"],
                "ep": round(_ep(ln), 4),
                "p_human": round(_p(ln), 4),
                "utility": round(utility(ln), 4),
            }
            for ln in near_best
        ],
        "root_blunder_prob": round(float(root_blunder_prob), 4),
        "objective_ep": round(float(obj_q), 4),
    }


class PuctSearch:
    def __init__(self, evaluator: ChessformerEvaluator, cfg: SearchConfig | None = None):
        self.evaluator = evaluator
        self.cfg = cfg or SearchConfig()

    # -- MCTS primitives ---------------------------------------------------
    def _node_elos(self, board: chess.Board, root_turn: chess.Color, self_elo: int, oppo_elo: int):
        if board.turn == root_turn:
            return self_elo, oppo_elo
        return oppo_elo, self_elo

    def _expand(self, node: _Node, root_turn: chess.Color, self_elo: int, oppo_elo: int) -> None:
        if node.expanded:
            return
        node.expanded = True
        terminal = _terminal_points(node.board)
        if terminal is not None:
            node.terminal_value = terminal
            return
        stm_elo, other_elo = self._node_elos(node.board, root_turn, self_elo, oppo_elo)
        ev = self.evaluator.evaluate(node.board, stm_elo, other_elo, _repetition_count(node.board))
        node.eval_result = ev
        for mv in node.board.legal_moves:
            child_board = node.board.copy(stack=False)
            child_board.push(mv)
            child = _Node(child_board, parent=node, move=mv, prior=float(ev.policy.get(mv, 1e-6)))
            node.children.append(child)

    def _select_child(self, node: _Node) -> _Node:
        sqrt_n = math.sqrt(max(1, node.visits))
        # First-play urgency: unvisited children are valued at the parent's current value
        # (values are expected points in [0, 1], centred at 0.5, so Q=0 would starve them).
        parent_q = node.value_sum / node.visits if node.visits > 0 else 0.5
        best: _Node | None = None
        best_score = -1e18
        for child in node.children:
            if child.visits > 0:
                # values stored for child's STM; flip to parent's STM
                q = 1.0 - child.value_sum / child.visits
            else:
                q = parent_q
            score = q + self.cfg.c_puct * child.prior * sqrt_n / (1.0 + child.visits)
            if score > best_score:
                best_score = score
                best = child
        assert best is not None
        return best

    def _select_leaf(self, root: _Node) -> _Node:
        node = root
        while node.children:
            node = self._select_child(node)
        return node

    @torch.no_grad()
    def search(self, board: chess.Board, self_elo: int, oppo_elo: int) -> dict:
        cfg = self.cfg
        root_turn = board.turn
        self_elo = self_elo if self_elo else 1200
        oppo_elo = oppo_elo if oppo_elo else 1200
        root = _Node(board.copy(stack=False))
        self._expand(root, root_turn, self_elo, oppo_elo)

        for _ in range(cfg.simulations):
            leaf = self._select_leaf(root)
            if leaf.terminal_value is not None:
                value = leaf.terminal_value
            else:
                self._expand(leaf, root_turn, self_elo, oppo_elo)
                value = leaf.terminal_value if leaf.terminal_value is not None else leaf.eval_result.ep
            node = leaf
            v = value
            while node is not None:
                node.visits += 1
                node.value_sum += v
                v = 1.0 - v
                node = node.parent

        if root.eval_result is None:
            # root itself is terminal (game over)
            return {
                "fen": board.fen(),
                "terminal": True,
                "value_stm": root.terminal_value,
                "text": board.result(claim_draw=True),
            }

        root_ev = root.eval_result
        # Evaluate all root children on demand (network cache makes repeated evals cheap)
        children = sorted(root.children, key=lambda c: (c.visits, c.prior), reverse=True)
        top_children = children[: max(cfg.top_k, 1)]
        # Ensure top-k by visits; also include high-prior candidates that were never visited
        if any(c.visits == 0 for c in top_children):
            unvisited = sorted(
                [c for c in root.children if c.visits == 0],
                key=lambda c: c.prior,
                reverse=True,
            )
            top_children = (
                [c for c in top_children if c.visits > 0] + unvisited
            )[: max(cfg.top_k, 1)]

        lines = []
        for rank, child in enumerate(top_children, start=1):
            child_board = child.board
            opp_elo, own_elo = self._node_elos(child_board, root_turn, self_elo, oppo_elo)
            child_ev = self.evaluator.evaluate(
                child_board, opp_elo, own_elo, _repetition_count(child_board)
            )
            # Convert child evaluation (opponent = child STM POV) to root mover POV
            wdl_mover = child_ev.wdl[::-1]
            ep_mover = float(wdl_mover[0] + 0.5 * wdl_mover[1])
            q = (1.0 - child.value_sum / child.visits) if child.visits > 0 else float("nan")
            concept_deltas = (1.0 - child_ev.concepts) - root_ev.concepts
            lines.append(
                {
                    "rank": rank,
                    "uci": child.move.uci(),
                    "san": board.san(child.move),
                    "visits": child.visits,
                    "prior": round(child.prior, 6),
                    "p_human": round(float(root_ev.policy.get(child.move, 0.0)), 6),
                    "q_ep": None if math.isnan(q) else round(q, 4),
                    "ep": round(ep_mover, 4),
                    "wdl": [round(float(x), 4) for x in wdl_mover],
                    "opp_blunder_prob": round(float(child_ev.blunder_prob), 4),
                    "concept_deltas": {
                        name: round(float(concept_deltas[i]), 4)
                        for i, name in enumerate(CONCEPT_NAMES)
                    },
                    "_child": child,
                    "_ep_mover": ep_mover,
                    "_p_human": float(root_ev.policy.get(child.move, 0.0)),
                    "_opp_blunder": float(child_ev.blunder_prob),
                }
            )

        practical = self._select_practical(lines, root_ev.blunder_prob)
        for ln in lines:
            for k in ("_child", "_ep_mover", "_p_human", "_opp_blunder"):
                ln.pop(k, None)

        top_prior_move = max(root_ev.policy, key=root_ev.policy.get) if root_ev.policy else None
        obj_uci = (practical.get("objective_best") or {}).get("uci")
        obj_p = 0.0
        if obj_uci:
            for m, p in root_ev.policy.items():
                if m.uci() == obj_uci:
                    obj_p = float(p)
                    break

        wdl_stm = root_ev.wdl
        wdl_white = wdl_stm if root_turn == chess.WHITE else wdl_stm[::-1]
        return {
            "fen": board.fen(),
            "terminal": False,
            "self_elo": self_elo,
            "oppo_elo": oppo_elo,
            "root": {
                "wdl_stm": [round(float(x), 4) for x in wdl_stm],
                "wdl_white": [round(float(x), 4) for x in wdl_white],
                "ep_stm": round(float(root_ev.ep), 4),
                "blunder_prob": round(float(root_ev.blunder_prob), 4),
                "p_human_objective_best": round(obj_p, 6),
                "p_human_top_move": round(float(root_ev.policy.get(top_prior_move, 0.0)), 6),
                "top_human_move_san": board.san(top_prior_move) if top_prior_move is not None else None,
                "concepts": {
                    name: round(float(root_ev.concepts[i]), 4)
                    for i, name in enumerate(CONCEPT_NAMES)
                },
            },
            "top_lines": lines,
            **practical,
        }

    def _select_practical(self, lines: list[dict], root_blunder_prob: float) -> dict:
        return select_practical_move(lines, self.cfg, root_blunder_prob)


def analyze(
    model: Chessformer,
    fen: str,
    self_elo: int = 1200,
    oppo_elo: int = 1200,
    simulations: int = 128,
    top_k: int = 5,
    c_puct: float = 1.5,
    device: torch.device | None = None,
) -> dict:
    board = chess.Board(fen)
    evaluator = ChessformerEvaluator(model, device)
    searcher = PuctSearch(evaluator, SearchConfig(simulations=simulations, top_k=top_k, c_puct=c_puct))
    return searcher.search(board, self_elo, oppo_elo)


def parse_args(argv: list[str] | None = None):
    p = argparse.ArgumentParser(description="Run Chessformer PUCT search on a FEN")
    p.add_argument("--ckpt", default="ml/checkpoints/best.pt")
    p.add_argument("--fen", default=chess.STARTING_FEN)
    p.add_argument("--self-elo", type=int, default=1200)
    p.add_argument("--oppo-elo", type=int, default=1200)
    p.add_argument("--sims", type=int, default=128)
    p.add_argument("--top-k", type=int, default=5)
    p.add_argument("--c-puct", type=float, default=1.5)
    p.add_argument("--json", default=None, help="Optional output JSON path")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    device = torch.device("cpu")
    model, _ = load_checkpoint(args.ckpt, device)
    result = analyze(
        model,
        args.fen,
        self_elo=args.self_elo,
        oppo_elo=args.oppo_elo,
        simulations=args.sims,
        top_k=args.top_k,
        c_puct=args.c_puct,
        device=device,
    )
    print(json.dumps(result, indent=2))
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(result, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
