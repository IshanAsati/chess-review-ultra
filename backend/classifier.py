"""ULTRA V3 Classification waterfall: SF19 precision + Lc0 policy prior, sharpness & blunder taxonomy."""

from __future__ import annotations

from typing import Optional

import chess

from .config import EP_THRESHOLDS
from .models import MoveClass, PVLine, SacrificeInfo, Strictness
from .tactics import is_free_material_capture, is_poisoned_offer, is_simple_recapture, was_piece_already_trapped


def _brilliant_params(strictness: Strictness, mover_rating: int) -> dict[str, float]:
    if strictness == "strict":
        return {"max_ep_loss": 0.004, "min_ep_after": 0.48, "max_pv2_ep": 0.85, "min_accept_ep": 0.48}
    if strictness == "generous":
        return {"max_ep_loss": 0.025, "min_ep_after": 0.40, "max_pv2_ep": 0.93, "min_accept_ep": 0.40}
    if mover_rating < 1000:
        return {"max_ep_loss": 0.020, "min_ep_after": 0.42, "max_pv2_ep": 0.92, "min_accept_ep": 0.42}
    if mover_rating < 1600:
        return {"max_ep_loss": 0.014, "min_ep_after": 0.45, "max_pv2_ep": 0.89, "min_accept_ep": 0.45}
    return {"max_ep_loss": 0.008, "min_ep_after": 0.47, "max_pv2_ep": 0.87, "min_accept_ep": 0.47}


def _great_gap(strictness: Strictness, mover_rating: int = 1500) -> float:
    if strictness == "strict":
        return 0.20
    if strictness == "generous":
        return 0.12
    if mover_rating < 1000:
        return 0.13
    if mover_rating < 1600:
        return 0.15
    return 0.16


def _tricky_params(strictness: Strictness) -> dict[str, float]:
    if strictness == "strict":
        return {"min_opp_gap": 0.21, "max_ep_loss": 0.11, "min_ep_after": 0.35, "opp_hard_p": 0.22}
    if strictness == "generous":
        return {"min_opp_gap": 0.12, "max_ep_loss": 0.16, "min_ep_after": 0.25, "opp_hard_p": 0.36}
    return {"min_opp_gap": 0.15, "max_ep_loss": 0.14, "min_ep_after": 0.30, "opp_hard_p": 0.28}


def classify_blunder_type(
    *,
    cls: MoveClass,
    phase: str,
    motifs: list[str],
    secondary: list[str],
    policy_prior: Optional[float],
    sharpness: Optional[float],
    time_spent: Optional[float],
    clock_seconds: Optional[float],
    is_fortress_suspect: bool,
) -> Optional[str]:
    if cls not in ("inaccuracy", "mistake", "miss", "blunder"):
        return None
    if "allowed_mate" in secondary:
        return "walked_into_mate"
    if "missed_mate" in secondary:
        return "missed_mate"
    if any(m.startswith("leaves_") and m.endswith("_hanging") for m in motifs):
        return "hanging_piece"
    if is_fortress_suspect and phase == "endgame":
        return "fortress_break"
    if cls == "miss":
        return "missed_tactic"
    if (time_spent is not None and time_spent <= 2.2) or (clock_seconds is not None and clock_seconds <= 20.0):
        return "time_trouble"
    if policy_prior is not None and policy_prior >= 0.24:
        return "instinctive_trap"
    if phase == "opening":
        return "opening_slip"
    if phase == "endgame":
        return "endgame_technique"
    if sharpness is not None and sharpness < 20.0:
        return "positional_drift"
    return "missed_tactic"


def classify_move(
    *,
    board_before: chess.Board,
    move: chess.Move,
    prev_move: Optional[chess.Move],
    prev_ep_loss: float,
    prev_was_opp_error: bool,
    ep_before_opp_mover_pov: Optional[float],
    is_book: bool,
    is_forced: bool,
    best_move_uci: Optional[str],
    top_pvs: list[PVLine],
    best_ep_mover: float,
    played_ep_mover: float,
    ep_loss: float,
    mate_before_mover: Optional[int],
    mate_after_mover: Optional[int],
    sacrifice: Optional[SacrificeInfo],
    opp_gap_after: Optional[float] = None,
    policy_prior: Optional[float] = None,
    opp_best_policy: Optional[float] = None,
    strictness: Strictness = "chesscom",
    mover_rating: int = 1500,
    phase: Optional[str] = None,
    first_depth_best: Optional[int] = None,
    material_lost: Optional[float] = None,
    cp_before_mover: Optional[int] = None,
) -> tuple[MoveClass, list[str], str]:
    secondary: list[str] = []
    played_uci = move.uci()
    is_top_move = best_move_uci == played_uci or ep_loss <= 0.0005

    if is_top_move:
        secondary.append("best")
    if sacrifice is not None:
        secondary.append("piece_sacrifice")
    if is_top_move and policy_prior is not None and policy_prior < 0.18:
        secondary.append("surprise_find")
    if is_top_move and first_depth_best is not None and first_depth_best >= 7:
        secondary.append("deep_find")

    # 1. Book
    if is_book:
        return "book", secondary, "Standard opening theory move."

    # 2. Forced
    if is_forced:
        return "forced", secondary, "Only legal move in the position."

    pv2_ep: Optional[float] = None
    if len(top_pvs) >= 2:
        for pv in top_pvs:
            if pv.uci != played_uci and pv.uci != best_move_uci:
                pv2_ep = pv.ep_mover
                break
        if pv2_ep is None:
            pv2_ep = top_pvs[1].ep_mover

    pv_gap = (best_ep_mover - pv2_ep) if pv2_ep is not None else 0.0
    great_gap = _great_gap(strictness, mover_rating)
    if pv_gap >= great_gap and is_top_move:
        secondary.append("only_move")

    in_check_before = board_before.is_check()
    is_queen_promo = move.promotion == chess.QUEEN
    had_forced_mate_before = mate_before_mover is not None and mate_before_mover > 0
    already_getting_mated = mate_before_mover is not None and mate_before_mover < 0

    # 3. Brilliant (!!) — Good piece sacrifice, not in check, not queen promo, not trapped/poisoned, endgame only-move
    bp = _brilliant_params(strictness, mover_rating)
    if sacrifice is not None and not in_check_before and not is_queen_promo and ep_loss <= bp["max_ep_loss"]:
        accept_ok = sacrifice.accept_ep_mover is None or sacrifice.accept_ep_mover >= bp["min_accept_ep"]
        not_already_crushing = (pv2_ep is None and best_ep_mover < 0.94) or (pv2_ep is not None and pv2_ep < bp["max_pv2_ep"])
        endgame_ok = phase != "endgame" or pv2_ep is None or pv_gap >= 0.08
        sac_sq = chess.parse_square(sacrifice.square) if sacrifice.square else move.from_square
        trapped = was_piece_already_trapped(board_before, sac_sq) or was_piece_already_trapped(board_before, move.from_square)
        b_after_tmp = board_before.copy(stack=False)
        b_after_tmp.push(move)
        poisoned = is_poisoned_offer(b_after_tmp, sacrifice.opponent_capture_uci)
        if played_ep_mover >= bp["min_ep_after"] and not_already_crushing and accept_ok and endgame_ok and not trapped and not poisoned:
            p_note = (
                f" (Lc0 intuition: only {policy_prior*100:.0f}%!)"
                if policy_prior is not None and policy_prior < 0.28
                else (f" (hidden until depth {first_depth_best}!)" if first_depth_best is not None and first_depth_best >= 7 else "")
            )
            return (
                "brilliant",
                secondary,
                f"Brilliant piece sacrifice: {sacrifice.reason}. Position stays strong ({played_ep_mover*100:.0f}% EP).{p_note}",
            )

    # 4. Great (!) — Reject recaptures, free hanging captures, in-check escapes, queen promos & existing mates
    trivial_recapture = is_simple_recapture(board_before, move, prev_move)
    free_cap = is_free_material_capture(board_before, move)
    obvious_shallow = (
        (first_depth_best is not None and first_depth_best <= 2 and pv_gap < 0.25)
        if policy_prior is None
        else (policy_prior >= 0.80 and pv_gap < 0.30)
    )
    too_obvious = trivial_recapture or free_cap or in_check_before or is_queen_promo or had_forced_mate_before or obvious_shallow
    if is_top_move and not too_obvious and pv2_ep is not None:
        if pv_gap >= great_gap and played_ep_mover >= 0.30 and pv2_ep < 0.85:
            p_note = (
                f" Only {policy_prior*100:.0f}% intuition!"
                if policy_prior is not None and policy_prior < 0.22
                else (f" Surfaced at depth {first_depth_best}!" if first_depth_best is not None and first_depth_best >= 6 else "")
            )
            return "great", secondary, f"Only strong move — alternatives drop {pv_gap*100:.0f} EP.{p_note}"
        if prev_was_opp_error and ep_before_opp_mover_pov is not None and ep_before_opp_mover_pov <= 0.56 and played_ep_mover >= 0.72 and pv_gap >= 0.11:
            return "great", secondary, "Critical punishment that turned the game winning."
        if prev_was_opp_error and ep_before_opp_mover_pov is not None and ep_before_opp_mover_pov <= 0.32 and played_ep_mover >= 0.45 and pv_gap >= 0.11:
            return "great", secondary, "Crucial defensive save that salvaged equality."

    # 5. Best (★) or delayed forced mate
    if is_top_move:
        return "best", secondary, "Engine's top choice in this position."
    if had_forced_mate_before and mate_after_mover is not None and mate_after_mover > 0:
        return "good", secondary, f"Maintains forced checkmate (M+{mate_after_mover})."

    # 6. Tricky (!?) — Platinum Hybrid formula
    tp = _tricky_params(strictness)
    narrow_trap = opp_gap_after is not None and opp_gap_after >= tp["min_opp_gap"]
    neural_hard_reply = (
        opp_gap_after is not None
        and opp_gap_after >= 0.10
        and opp_best_policy is not None
        and opp_best_policy <= tp["opp_hard_p"]
    )
    if (
        not trivial_recapture
        and 0.015 <= ep_loss <= tp["max_ep_loss"]
        and played_ep_mover >= tp["min_ep_after"]
        and best_ep_mover < 0.90
        and (narrow_trap or neural_hard_reply or (sacrifice is not None and ep_loss <= 0.10))
    ):
        secondary.append("trap")
        if opp_best_policy is not None and opp_gap_after is not None and opp_best_policy <= tp["opp_hard_p"]:
            return (
                "tricky",
                secondary,
                f"Practical trap: opponent's only refutation has just {opp_best_policy*100:.0f}% Lc0 intuition (alternatives drop {opp_gap_after*100:.0f} EP)!",
            )
        if narrow_trap and opp_gap_after is not None:
            return (
                "tricky",
                secondary,
                f"Practical trap: slight {ep_loss*100:.1f} EP concession, but opponent's 2nd-best reply loses {opp_gap_after*100:.0f} EP!",
            )
        return "tricky", secondary, f"Tricky sacrifice setting practical problems ({ep_loss*100:.1f} EP concession)."

    dropped_forced_mate = had_forced_mate_before and (mate_after_mover is None or mate_after_mover <= 0)
    allowed_forced_mate = (not already_getting_mated) and (mate_after_mover is not None and mate_after_mover < 0)

    # 7. Miss (✕) — Chess.com V2: missed mate OR failed to punish opponent error
    if ep_loss >= EP_THRESHOLDS["inaccuracy_max"]:
        had_opp_gift = prev_was_opp_error and prev_ep_loss >= 0.10 and best_ep_mover >= 0.70
        didnt_self_collapse = (
            (ep_before_opp_mover_pov is None or played_ep_mover >= ep_before_opp_mover_pov - 0.12)
            and not allowed_forced_mate
        )
        if dropped_forced_mate and not allowed_forced_mate and played_ep_mover >= 0.50:
            secondary.append("missed_mate")
            return "miss", secondary, f"Missed a forced checkmate (M+{mate_before_mover})."
        if had_opp_gift and didnt_self_collapse and ep_loss >= 0.12:
            return "miss", secondary, f"Missed a chance to punish opponent's error ({ep_loss*100:.1f} EP left on board)."

    # 8. Allowed Mate — Lichess-calibrated severity when already lost
    if allowed_forced_mate and ep_loss >= 0.10:
        if cp_before_mover is not None and cp_before_mover <= -999:
            return "inaccuracy", secondary, "Checkmate is now unavoidable (already lost before move)."
        if cp_before_mover is not None and cp_before_mover <= -700:
            return "mistake", secondary, f"Allowed a forced checkmate (M-{abs(mate_after_mover)}) from a badly lost position."
        secondary.append("allowed_mate")
        return "blunder", secondary, f"Allowed a forced checkmate (M-{abs(mate_after_mover)})."

    # 9. Standard Classification V2 brackets + Blunder material/mate gate
    if ep_loss <= EP_THRESHOLDS["excellent_max"]:
        return "excellent", secondary, f"Nearly as good as the best move ({ep_loss*100:.1f} EP lost)."
    if ep_loss <= EP_THRESHOLDS["good_max"]:
        return "good", secondary, f"Solid, playable move ({ep_loss*100:.1f} EP lost)."
    if ep_loss <= EP_THRESHOLDS["inaccuracy_max"]:
        return "inaccuracy", secondary, f"Slight inaccuracy ({ep_loss*100:.1f} EP lost)."
    if ep_loss <= EP_THRESHOLDS["mistake_max"]:
        return "mistake", secondary, f"Mistake that worsens your chances ({ep_loss*100:.1f} EP lost)."
    if material_lost is not None and material_lost < 1.0 and not allowed_forced_mate and not dropped_forced_mate:
        return "mistake", secondary, f"Severe positional mistake ({ep_loss*100:.1f} EP lost without immediate material drop)."
    return "blunder", secondary, f"Major blunder causing a massive swing ({ep_loss*100:.1f} EP lost)."
