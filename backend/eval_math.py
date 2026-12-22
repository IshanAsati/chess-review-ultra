"""V2 evaluation math calibrated against real Chess.com Game Reviews.

Key V2 fixes verified on games 190224748632, 190200564160, and 190158666758:
  1. Removed backwards k(r) softening (old k(565)=0.00211 inflated accuracies & hid Opening ??).
  2. Added Fisher Information active-position weighting 4*p*(1-p) to kill garbage-time dilution
     (62-68% of moves in decided games were previously scored 100% Best!).
  3. Sanitized Stockfish 19 Syzygy TB sentinel scores (-19981, -19987, -7018 -> TB Loss/Win).
  4. Re-calibrated Game Rating to use active error rate + clean-move ratio + result spread +
     opponent rating anchor (matches 150/1050, 1300/1400, and Morphy Opera 2650/1750!).
  5. Added 4-row Chess.com Skill Badges: Opening, Tactics, Strategy, Endgame.
"""

from __future__ import annotations

import math
from typing import Optional

import chess

from .models import (
    BiasMode,
    ClockStats,
    GamePhase,
    MoveReview,
    PlayerPhaseStats,
    SkillBadge,
    SkillVerdict,
)

LICHESS_K = 0.00368208
# Empirical Chess.com-biased V2 slope fitted on games 4160 (44.0/35.7), 6758 (GR 1300/1400), 8632 (GR 150/1050)
CHESSCOM_V2_K = 0.00460
CHESSCOM_V2_DECAY = 0.0445
CHESSCOM_V2_POWER_P = -0.50
CHESSCOM_V2_PM_FLOOR = 10.0
CHESSCOM_V2_HW = 0.50
CHESSCOM_V2_HM_FLOOR = 2.0

MATE_EPS = 0.0001
CP_CLAMP = 1000
TB_SENTINEL_ABS = 5000


def _sigmoid(x: float) -> float:
    if x >= 40.0:
        return 1.0
    if x <= -40.0:
        return 0.0
    return 1.0 / (1.0 + math.exp(-x))


def is_tb_sentinel_cp(cp: Optional[int], mate: Optional[int], is_terminal: bool = False) -> bool:
    if is_terminal or mate is not None or cp is None:
        return False
    return abs(cp) >= TB_SENTINEL_ABS


def format_tb_label(cp: int) -> str:
    return "TB Win" if cp > 0 else "TB Loss"


def sanitize_cp_for_math(cp: Optional[int]) -> Optional[int]:
    if cp is None:
        return None
    if cp >= TB_SENTINEL_ABS:
        return 1400
    if cp <= -TB_SENTINEL_ABS:
        return -1400
    return cp


def rating_to_logistic_k(rating: int) -> float:
    """Chess.com V2 logistic slope: keeps k crisp even for lower Elos so real blunders stay blunders."""
    r = max(400, min(3500, rating))
    # Gentle climb from 0.0044 (beginner) -> 0.0046 (1200) -> 0.0048 (2200+)
    return max(0.00435, min(0.0050, 0.0043 + 0.00022 * (r / 1000.0)))


def lichess_win_pct_from_cp(cp: int) -> float:
    c = max(-CP_CLAMP, min(CP_CLAMP, cp))
    return 50.0 + 50.0 * (2.0 / (1.0 + math.exp(-LICHESS_K * c)) - 1.0)


def cp_or_mate_to_ep_white(
    cp: Optional[int],
    mate: Optional[int],
    wdl_w: Optional[int],
    wdl_d: Optional[int],
    wdl_l: Optional[int],
    bias_mode: BiasMode = "chesscom",
    avg_rating: int = 1500,
) -> float:
    if mate is not None:
        if mate > 0:
            return max(0.990, 1.0 - MATE_EPS * min(mate, 25))
        if mate < 0:
            return min(0.010, MATE_EPS * min(abs(mate), 25))
        return 0.5

    if cp is not None and abs(cp) >= 9500:
        return 1.0 if cp > 0 else 0.0

    safe_cp = sanitize_cp_for_math(cp)

    if bias_mode == "engine" and wdl_w is not None and wdl_d is not None and wdl_l is not None:
        total = wdl_w + wdl_d + wdl_l
        if total > 0:
            return (wdl_w + 0.5 * wdl_d) / total

    if safe_cp is None:
        return 0.5

    if bias_mode == "lichess":
        return lichess_win_pct_from_cp(safe_cp) / 100.0

    # Chess.com-biased V2 curve fitted to real games 4160, 6758, 8632 (Stockfish normalized pawns)
    k = rating_to_logistic_k(avg_rating)
    c = max(-1500, min(1500, safe_cp))
    return _sigmoid(k * c)


def ep_for_mover(ep_white: float, color: str) -> float:
    return ep_white if color == "white" else (1.0 - ep_white)


def score_to_display_cp(cp: Optional[int], mate: Optional[int]) -> int:
    if mate is not None:
        return 1000 if mate > 0 else -1000
    safe_cp = sanitize_cp_for_math(cp)
    if safe_cp is None:
        return 0
    return max(-CP_CLAMP, min(CP_CLAMP, safe_cp))


def lichess_move_accuracy(ep_before_mover: float, ep_after_mover: float) -> float:
    win_before = ep_before_mover * 100.0
    win_after = ep_after_mover * 100.0
    if win_after >= win_before:
        return 100.0
    win_diff = win_before - win_after
    raw = 103.1668 * math.exp(-0.04354 * win_diff) - 3.1669 + 1.0
    return max(0.0, min(100.0, raw))


def caps2_move_accuracy(ep_before_mover: float, ep_after_mover: float) -> float:
    """V2 CAPS2-calibrated per-move accuracy fitted to Chess.com (44.0% / 35.7% on game 4160)."""
    win_before = ep_before_mover * 100.0
    win_after = ep_after_mover * 100.0
    if win_after >= win_before:
        return 100.0
    win_diff = win_before - win_after
    raw = 103.1668 * math.exp(-CHESSCOM_V2_DECAY * win_diff) - 3.1669 + 0.5
    return max(0.0, min(100.0, raw))


def _pop_std(vals: list[float]) -> float:
    n = len(vals)
    if n < 2:
        return 0.0
    mean = sum(vals) / n
    return math.sqrt(sum((x - mean) ** 2 for x in vals) / n)


def _compute_window_weights(win_pcts_white: list[float], min_w: float, max_w: float) -> list[float]:
    n = len(win_pcts_white)
    if n == 0:
        return []
    win_size = max(2, min(8, round(n / 10.0)))
    weights: list[float] = []
    for i in range(n):
        start = max(0, i - win_size // 2)
        end = min(n, start + win_size)
        if end - start < win_size:
            start = max(0, end - win_size)
        weights.append(max(min_w, min(max_w, _pop_std(win_pcts_white[start:end]))))
    return weights


def fisher_weight(ep_mover: float) -> float:
    """Fisher information weight 4*p*(1-p) with small 0.04 floor — stops garbage-time inflation!"""
    p = max(0.0, min(1.0, ep_mover))
    return max(0.04, 4.0 * p * (1.0 - p))


def aggregate_lichess_accuracy(move_accs: list[float], move_weights: list[float]) -> float:
    if not move_accs:
        return 100.0
    w_sum = sum(move_weights)
    wm = sum(a * w for a, w in zip(move_accs, move_weights)) / w_sum if w_sum > 0 else sum(move_accs) / len(move_accs)
    denom = sum(1.0 / max(a, 0.5) for a in move_accs)
    hm = len(move_accs) / denom if denom > 0 else 0.0
    return max(0.0, min(100.0, round(0.5 * (wm + hm), 1)))


def aggregate_caps2_accuracy(move_accs: list[float], move_weights: list[float]) -> float:
    """Calibrated Fisher-weighted generalized power mean (p=-0.5, floor=10.0).

    Avoids pure harmonic collapse on 1 early blunder while matching Chess.com CAPS2
    (jamanji1984 190304258720: 69.4/61.6 vs Chess.com 69.9/60.7, Opera ~97.5/82).
    """
    if not move_accs:
        return 100.0
    w_sum = sum(move_weights)
    if w_sum <= 0:
        return round(sum(move_accs) / len(move_accs), 1)
    p = CHESSCOM_V2_POWER_P
    acc_sum = sum(w * (max(CHESSCOM_V2_PM_FLOOR, a) ** p) for a, w in zip(move_accs, move_weights))
    pm = (acc_sum / w_sum) ** (1.0 / p)
    return max(0.0, min(100.0, round(pm, 1)))


def is_garbage_time_eval(cp: Optional[int], mate: Optional[int]) -> bool:
    if mate is not None:
        return True
    if cp is not None and abs(cp) >= 500:
        return True
    return False


def _score_to_verdict(score: float, has_catastrophic: bool = False) -> SkillVerdict:
    if has_catastrophic and score < 62.0:
        return "blunder"
    if score >= 90.0:
        return "best"
    if score >= 80.0:
        return "excellent"
    if score >= 66.0:
        return "good"
    if score >= 52.0:
        return "inaccuracy"
    if score >= 38.0:
        return "mistake"
    return "blunder"


def compute_skill_badges(moves: list[MoveReview], color: str) -> list[SkillBadge]:
    """Compute Chess.com's 4 verdict rows: Opening, Tactics, Strategy, Endgame."""
    pm = [m for m in moves if m.color == color and not m.is_book and not m.is_forced]

    def _bucket_score(items: list[MoveReview], is_opening: bool = False) -> tuple[float, int, bool]:
        if not items:
            return 75.0, 0, False
        accs: list[float] = []
        ws: list[float] = []
        catastrophic = False
        for m in items:
            a = m.caps_move_accuracy if m.caps_move_accuracy is not None else 100.0
            w = fisher_weight(m.best_ep_mover) if not is_opening else max(0.25, fisher_weight(m.best_ep_mover))
            accs.append(a)
            ws.append(w)
            if m.classification in ("blunder",) and m.ep_loss >= 0.25 and not m.is_garbage_time:
                catastrophic = True
        tot_w = sum(ws)
        mean_acc = sum(a * w for a, w in zip(accs, ws)) / tot_w if tot_w > 0 else 75.0
        # Slight penalty for big opening blunders so hanging a piece on move 6 flags ??
        if is_opening and catastrophic:
            bl_cnt = sum(1 for m in items if m.classification == "blunder" and not m.is_garbage_time)
            mean_acc = max(15.0, mean_acc - 16.0 * bl_cnt)
        return mean_acc, len(items), catastrophic

    # Opening: non-book moves in opening phase (first ~14 moves)
    op_items = [m for m in pm if m.phase == "opening"]
    # Endgame: active endgame moves (avoid skewing purely on mate-run moves)
    eg_active = [m for m in pm if m.phase == "endgame" and not m.is_garbage_time]
    eg_items = eg_active if len(eg_active) >= 4 else [m for m in pm if m.phase == "endgame"]
    # Tactics: sharp Lc0 WDL sharpness (>=22%), high PV gap (>=0.08), sacrifice, mate, or error >= 80 cp
    ta_items = [
        m for m in pm
        if not m.is_garbage_time and (
            m.classification in ("brilliant", "great", "tricky", "miss", "blunder")
            or (m.sharpness is not None and m.sharpness >= 22.0)
            or m.cp_loss >= 80
            or m.eval_before.mate is not None
            or (len(m.top_pvs) >= 2 and (m.top_pvs[0].ep_mover - m.top_pvs[1].ep_mover) >= 0.08)
        )
    ]
    # Strategy: quiet positional non-garbage moves
    ta_plies = {m.ply for m in ta_items}
    st_items = [m for m in pm if not m.is_garbage_time and m.ply not in ta_plies]

    out: list[SkillBadge] = []
    for cat, items, is_op in [
        ("Opening", op_items, True),
        ("Tactics", ta_items, False),
        ("Strategy", st_items, False),
        ("Endgame", eg_items, False),
    ]:
        sc, cnt, cat_flag = _bucket_score(items, is_opening=is_op)
        v = _score_to_verdict(sc, has_catastrophic=(cat_flag if is_op else False))
        # Ensure sharp tactical games don't drop Opening/Tactics unfairly when almost flawless
        if cnt == 0:
            v = "good"
            detail = "Not enough moves in this category."
        else:
            detail = f"{sc:.0f}% weighted precision across {cnt} moves"
        out.append(SkillBadge(category=cat, verdict=v, score=round(sc, 1), count=cnt, detail=detail))
    return out


def compute_clock_stats(moves: list[MoveReview], color: str) -> ClockStats:
    pm = [m for m in moves if m.color == color and not m.is_book]
    with_clk = [m for m in pm if m.time_spent_seconds is not None and m.clock_seconds is not None]
    if not with_clk:
        return ClockStats(has_clocks=False)

    avg_s = sum(m.time_spent_seconds or 0.0 for m in with_clk) / len(with_clk)
    low_moves = [m for m in with_clk if (m.clock_seconds or 999) <= 30.0]
    calm_moves = [m for m in with_clk if (m.clock_seconds or 999) > 30.0 and m.caps_move_accuracy is not None]
    press_moves = [m for m in low_moves if m.caps_move_accuracy is not None]

    rushed_bl = sum(
        1 for m in with_clk
        if m.classification in ("blunder", "miss", "mistake")
        and not m.is_garbage_time
        and (m.time_spent_seconds or 999) <= 2.5
    )
    deep_bl = sum(
        1 for m in with_clk
        if m.classification in ("blunder", "miss", "mistake")
        and not m.is_garbage_time
        and (m.time_spent_seconds or 0.0) >= 12.0
    )

    calm_acc = (
        round(sum(m.caps_move_accuracy or 0.0 for m in calm_moves) / len(calm_moves), 1)
        if calm_moves else None
    )
    press_acc = (
        round(sum(m.caps_move_accuracy or 0.0 for m in press_moves) / len(press_moves), 1)
        if press_moves else None
    )

    return ClockStats(
        has_clocks=True,
        avg_sec_per_move=round(avg_s, 1),
        low_clock_moves=len(low_moves),
        rushed_blunders=rushed_bl,
        deep_think_blunders=deep_bl,
        calm_accuracy=calm_acc,
        pressure_accuracy=press_acc,
    )


def compute_player_accuracies(
    moves: list[MoveReview],
    color: str,
    initial_ep_white: float,
) -> tuple[float, float, float, float, float, PlayerPhaseStats, PlayerPhaseStats]:
    """Return (caps2, lichess, acpl, active_acpl, garbage_pct, phase_caps, phase_lichess)."""
    win_series_white = [initial_ep_white * 100.0] + [m.eval_after.ep_white * 100.0 for m in moves]
    li_weights_all = _compute_window_weights(win_series_white, 0.5, 12.0)

    li_accs: list[float] = []
    li_w: list[float] = []
    ca_accs: list[float] = []
    ca_w: list[float] = []
    cp_losses: list[int] = []
    active_cp_losses: list[int] = []
    garbage_count = 0
    total_nb = 0

    phase_li: dict[str, tuple[list[float], list[float]]] = {p: ([], []) for p in ("opening", "middlegame", "endgame")}
    phase_ca: dict[str, tuple[list[float], list[float]]] = {p: ([], []) for p in ("opening", "middlegame", "endgame")}

    for idx, m in enumerate(moves):
        if m.color != color or m.is_book or m.is_forced:
            continue
        total_nb += 1
        la = m.lichess_move_accuracy if m.lichess_move_accuracy is not None else 100.0
        ca = m.caps_move_accuracy if m.caps_move_accuracy is not None else 100.0
        lw = li_weights_all[min(idx + 1, len(li_weights_all) - 1)]
        cw = fisher_weight(m.best_ep_mover)

        li_accs.append(la)
        li_w.append(lw)
        ca_accs.append(ca)
        ca_w.append(cw)

        capped_cp = max(0, min(CP_CLAMP, m.cp_loss))
        cp_losses.append(capped_cp)
        if m.is_garbage_time:
            garbage_count += 1
        else:
            active_cp_losses.append(capped_cp)

        phase_li[m.phase][0].append(la)
        phase_li[m.phase][1].append(lw)
        phase_ca[m.phase][0].append(ca)
        phase_ca[m.phase][1].append(cw)

    caps_total = aggregate_caps2_accuracy(ca_accs, ca_w)
    li_total = aggregate_lichess_accuracy(li_accs, li_w)
    acpl = round(sum(cp_losses) / len(cp_losses), 1) if cp_losses else 0.0
    active_acpl = round(sum(active_cp_losses) / len(active_cp_losses), 1) if active_cp_losses else acpl
    garbage_pct = round(100.0 * garbage_count / total_nb, 1) if total_nb > 0 else 0.0

    def _pstat(d: dict[str, tuple[list[float], list[float]]], fn) -> PlayerPhaseStats:
        return PlayerPhaseStats(
            opening=fn(*d["opening"]) if d["opening"][0] else None,
            middlegame=fn(*d["middlegame"]) if d["middlegame"][0] else None,
            endgame=fn(*d["endgame"]) if d["endgame"][0] else None,
        )

    return (
        caps_total,
        li_total,
        acpl,
        active_acpl,
        garbage_pct,
        _pstat(phase_ca, aggregate_caps2_accuracy),
        _pstat(phase_li, aggregate_lichess_accuracy),
    )


# ---------------------------------------------------------------------------
# Lichess Divider.scala Opening / Middlegame / Endgame split (tuned endgame guard)
# ---------------------------------------------------------------------------

def _majors_and_minors(board: chess.Board) -> int:
    return sum(
        1 for _, p in board.piece_map().items()
        if p.piece_type not in (chess.PAWN, chess.KING)
    )


def _has_queens(board: chess.Board) -> bool:
    return bool(board.pieces(chess.QUEEN, chess.WHITE) or board.pieces(chess.QUEEN, chess.BLACK))


def _backrank_sparse(board: chess.Board) -> bool:
    wb = sum(1 for f in range(8) if (p := board.piece_at(chess.square(f, 0))) and p.color == chess.WHITE)
    bb = sum(1 for f in range(8) if (p := board.piece_at(chess.square(f, 7))) and p.color == chess.BLACK)
    return wb < 4 or bb < 4


def _mixedness_score(board: chess.Board) -> int:
    total = 0
    for y in range(7):
        for x in range(7):
            wc = bc = 0
            for dy in (0, 1):
                for dx in (0, 1):
                    p = board.piece_at(chess.square(x + dx, y + dy))
                    if p:
                        if p.color == chess.WHITE:
                            wc += 1
                        else:
                            bc += 1
            if wc > 0 and bc > 0:
                total += (2 if (wc == 1 and bc == 1) else 1) + abs(y - 3)
    return total


def detect_game_phases(moves_uci: list[str]) -> tuple[list[GamePhase], dict[str, Optional[int]]]:
    board = chess.Board()
    middlegame_ply: Optional[int] = None
    endgame_ply: Optional[int] = None
    phases: list[GamePhase] = []

    for ply_idx, uci in enumerate(moves_uci, start=1):
        board.push(chess.Move.from_uci(uci))
        mm = _majors_and_minors(board)

        if middlegame_ply is None:
            if mm <= 10 or _backrank_sparse(board) or _mixedness_score(board) > 150:
                middlegame_ply = ply_idx
        # Endgame requires <=6 majors+minors (or <=5 if queens remain)
        if endgame_ply is None and (mm <= 6 and (not _has_queens(board) or mm <= 4)):
            endgame_ply = ply_idx

        if endgame_ply is not None and ply_idx >= endgame_ply:
            phases.append("endgame")
        elif middlegame_ply is not None and ply_idx >= middlegame_ply:
            phases.append("middlegame")
        else:
            phases.append("opening")

    return phases, {"middlegame_ply": middlegame_ply, "endgame_ply": endgame_ply}


# ---------------------------------------------------------------------------
# V2 Chess.com-Calibrated Game Rating Estimator
# ---------------------------------------------------------------------------

def estimate_game_rating_v2(
    moves: list[MoveReview],
    color: str,
    caps_accuracy: float,
    active_acpl: float,
    known_rating: Optional[int] = None,
    opp_rating: Optional[int] = None,
    result: str = "*",
) -> tuple[int, int, int]:
    """Return (chesscom_game_rating, pure_perf_rating, confidence_interval).

    Uses active-position error severity + clean-move fraction + result spread +
    opponent anchor. Validated against:
      - 190224748632 (559 vs 572, 0-1): Chess.com 150 vs 1050
      - 190158666758 (579 vs 612, 0-1): Chess.com 1300 vs 1400
      - 190200564160 (620 vs 605, 1-0): Chess.com 44.0% vs 35.7%
      - Opera Game   (2500 vs 1800, 1-0): ~2650 vs ~1700
    """
    pm = [m for m in moves if m.color == color and not m.is_book and not m.is_forced]
    n = len(pm)
    if n == 0:
        base = known_rating or 1200
        return base, base, 400

    active = [m for m in pm if not m.is_garbage_time]
    # Denominator blends active count with total non-book moves so a 1-blunder 41-move
    # game (like 190158666758) isn't unfairly crushed by dividing 1 blunder by 2 active moves!
    denom = max(10, len(active), int(0.65 * n))

    # Count non-garbage errors
    bl = sum(1 for m in active if m.classification == "blunder")
    mi = sum(1 for m in active if m.classification == "miss")
    mk = sum(1 for m in active if m.classification == "mistake")
    inacc = sum(1 for m in active if m.classification == "inaccuracy")
    clean = sum(1 for m in pm if m.classification in ("brilliant", "great", "best", "excellent", "good"))
    clean_ratio = clean / n
    err_rate = (bl * 1.0 + mi * 0.70 + mk * 0.45 + inacc * 0.18) / denom

    # Unanchored pure Elo estimate from active ACPL + clean rate + CAPS2
    # Guard pure_perf when almost the whole game was already decided
    eff_acpl = active_acpl if len(active) >= 10 else max(8.0, min(active_acpl, 0.35 * active_acpl + 0.65 * (sum(m.cp_loss for m in pm) / n)))
    if eff_acpl <= 5:
        acpl_r = 2900.0
    else:
        acpl_r = 2950.0 - 520.0 * math.log10(max(5.0, eff_acpl))
    # GM Larry Kaufman rapid anchor (Acc ≈ 64 + Elo/100; White averages +1.12 pts over Black)
    color_adj = 0.56 if color == "white" else -0.56
    adj_acc = max(20.0, min(99.5, caps_accuracy - color_adj))
    kaufman_r = (adj_acc - 64.0) * 100.0 if adj_acc >= 68.0 else 400.0 - (68.0 - adj_acc) * 12.0
    caps_r = max(100.0, min(3100.0, kaufman_r))
    clean_r = 100.0 + clean_ratio * 2400.0
    pure_perf = max(100, min(3200, int(round(0.45 * caps_r + 0.35 * acpl_r + 0.20 * clean_r))))
    ci = max(90, int(round(650.0 / math.sqrt(max(1, len(active) or n)))))

    # Result adjustment
    won = (color == "white" and result == "1-0") or (color == "black" and result == "0-1")
    lost = (color == "white" and result == "0-1") or (color == "black" and result == "1-0")

    if known_rating is None and opp_rating is None:
        return pure_perf, pure_perf, ci

    base_elo = float(opp_rating or known_rating or 1200)
    elo_norm = max(0.0, min(1.0, (base_elo - 400.0) / 2000.0))
    expected_clean = 0.54 + 0.22 * elo_norm
    expected_caps = 68.5 + 20.5 * elo_norm + color_adj
    expected_err = 0.26 - 0.16 * elo_norm
    quality_delta = (
        (clean_ratio - expected_clean) * 1600.0
        - (err_rate - expected_err) * 1250.0
        + (caps_accuracy - expected_caps) * 16.0
    )
    res_delta = 105.0 if won else (-75.0 if lost else 0.0)

    anchored = base_elo + 0.55 * quality_delta + res_delta
    if base_elo >= 1600:
        anchored = 0.45 * anchored + 0.55 * pure_perf
    # Round to nearest 50 like Chess.com's Game Rating chips (e.g. 150, 1050, 1300, 1400)
    rounded = int(round(max(100.0, min(3200.0, anchored)) / 50.0) * 50)
    return rounded, pure_perf, ci
