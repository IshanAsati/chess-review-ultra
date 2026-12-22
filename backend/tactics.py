"""Pure board-evidence tactical analyzer: Mute Exchange sacrifice detection, material & motifs."""

from __future__ import annotations

from typing import Optional

import chess

from .models import SacrificeInfo

PIECE_VALUES = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
    chess.KING: 100,
}

PIECE_NAMES = {
    chess.PAWN: "pawn",
    chess.KNIGHT: "knight",
    chess.BISHOP: "bishop",
    chess.ROOK: "rook",
    chess.QUEEN: "queen",
    chess.KING: "king",
}

STARTING_COUNTS = {
    chess.PAWN: 8,
    chess.KNIGHT: 2,
    chess.BISHOP: 2,
    chess.ROOK: 2,
    chess.QUEEN: 1,
}

TYPE_ORDER = [chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.PAWN]
TYPE_SYM = {
    chess.QUEEN: "q",
    chess.ROOK: "r",
    chess.BISHOP: "b",
    chess.KNIGHT: "n",
    chess.PAWN: "p",
}


def compute_material_and_captures(board: chess.Board) -> tuple[int, list[str], list[str]]:
    """Return (material_diff_white, captured_by_white, captured_by_black)."""
    w_mat = 0
    b_mat = 0
    w_counts = {pt: 0 for pt in STARTING_COUNTS}
    b_counts = {pt: 0 for pt in STARTING_COUNTS}
    for _, p in board.piece_map().items():
        if p.piece_type == chess.KING:
            continue
        if p.color == chess.WHITE:
            w_mat += PIECE_VALUES[p.piece_type]
            if p.piece_type in w_counts:
                w_counts[p.piece_type] += 1
        else:
            b_mat += PIECE_VALUES[p.piece_type]
            if p.piece_type in b_counts:
                b_counts[p.piece_type] += 1

    # Account for promoted pieces gracefully (max(0, start - current))
    cap_by_w: list[str] = []
    cap_by_b: list[str] = []
    for pt in TYPE_ORDER:
        miss_b = max(0, STARTING_COUNTS[pt] - b_counts[pt])
        miss_w = max(0, STARTING_COUNTS[pt] - w_counts[pt])
        cap_by_w.extend([TYPE_SYM[pt]] * miss_b)
        cap_by_b.extend([TYPE_SYM[pt]] * miss_w)
    return w_mat - b_mat, cap_by_w, cap_by_b


def static_exchange_eval(board: chess.Board, square: chess.Square) -> int:
    target_piece = board.piece_at(square)
    if target_piece is None or target_piece.color == board.turn:
        return 0

    gains: list[int] = []
    b = board.copy(stack=False)

    while True:
        attackers = [
            sq for sq in b.attackers(b.turn, square)
            if chess.Move(sq, square) in b.legal_moves
            or (
                b.piece_at(sq) is not None
                and b.piece_at(sq).piece_type == chess.PAWN
                and chess.square_rank(square) in (0, 7)
                and chess.Move(sq, square, promotion=chess.QUEEN) in b.legal_moves
            )
        ]
        if not attackers:
            break

        def _val(sq: chess.Square) -> int:
            p = b.piece_at(sq)
            return PIECE_VALUES[p.piece_type] if p else 999

        att_sq = min(attackers, key=_val)
        attacker_piece = b.piece_at(att_sq)
        victim_piece = b.piece_at(square)
        if attacker_piece is None or victim_piece is None:
            break

        promo = (
            chess.QUEEN
            if attacker_piece.piece_type == chess.PAWN and chess.square_rank(square) in (0, 7)
            else None
        )
        move = chess.Move(att_sq, square, promotion=promo)
        if move not in b.legal_moves:
            break

        capture_gain = PIECE_VALUES[victim_piece.piece_type]
        if promo == chess.QUEEN:
            capture_gain += 8
        gains.append(capture_gain)
        b.push(move)

        if victim_piece.piece_type == chess.KING:
            break

    if not gains:
        return 0

    for i in range(len(gains) - 2, -1, -1):
        gains[i] = gains[i] - max(0, gains[i + 1])
    return gains[0]


def is_simple_recapture(board_before: chess.Board, move: chess.Move, prev_move: Optional[chess.Move]) -> bool:
    if prev_move is None or move.to_square != prev_move.to_square:
        return False
    if not board_before.is_capture(move):
        return False
    captured = board_before.piece_at(move.to_square)
    if captured is None:
        return False
    b_after = board_before.copy(stack=False)
    b_after.push(move)
    return static_exchange_eval(b_after, move.to_square) <= 0


def detect_sacrifice_offer(
    board_before: chess.Board,
    move: chess.Move,
    allow_pawn_sac: bool = False,
) -> Optional[SacrificeInfo]:
    mover = board_before.turn
    opp = not mover
    moved_piece = board_before.piece_at(move.from_square)
    if moved_piece is None:
        return None

    captured_on_move = board_before.piece_at(move.to_square)
    captured_val = PIECE_VALUES[captured_on_move.piece_type] if captured_on_move else 0
    if board_before.is_en_passant(move):
        captured_val = 1

    board_after = board_before.copy(stack=False)
    board_after.push(move)

    if board_after.is_checkmate() or board_after.is_stalemate():
        return None

    min_piece_val = 1 if allow_pawn_sac else 3
    candidates: list[SacrificeInfo] = []

    for sq, piece in board_after.piece_map().items():
        if piece.color != mover or piece.piece_type == chess.KING:
            continue
        p_val = PIECE_VALUES[piece.piece_type]
        if p_val < min_piece_val:
            continue

        opp_captures = [
            m for m in board_after.legal_moves
            if m.to_square == sq and board_after.is_capture(m)
        ]
        if not opp_captures:
            continue

        opp_captures.sort(
            key=lambda m: PIECE_VALUES[board_after.piece_at(m.from_square).piece_type]
            if board_after.piece_at(m.from_square) else 99
        )
        best_cap = opp_captures[0]
        see_opp_after = static_exchange_eval(board_after, sq)
        net_loss = see_opp_after - captured_val
        if net_loss < 1:
            continue

        if sq == move.to_square:
            is_direct = True
            is_en_prise = False
            reason = (
                f"Offered {PIECE_NAMES[piece.piece_type]} on {chess.square_name(sq)}"
                + (f" for a {PIECE_NAMES[captured_on_move.piece_type]}" if captured_on_move else "")
                + f" (net -{net_loss})"
            )
        else:
            is_direct = False
            is_en_prise = True
            reason = (
                f"Left {PIECE_NAMES[piece.piece_type]} on {chess.square_name(sq)} en prise"
                + (f" while capturing a {PIECE_NAMES[captured_on_move.piece_type]}" if captured_on_move else "")
                + f" (net -{net_loss})"
            )

        candidates.append(
            SacrificeInfo(
                piece=piece.symbol().upper(),
                square=chess.square_name(sq),
                value=p_val,
                is_direct_offer=is_direct,
                is_en_prise_offer=is_en_prise,
                opponent_capture_uci=best_cap.uci(),
                opponent_capture_san=board_after.san(best_cap),
                see_loss=net_loss,
                reason=reason,
            )
        )

    if not candidates:
        return None

    candidates.sort(key=lambda s: (s.see_loss, 1 if s.is_direct_offer else 0, s.value), reverse=True)
    return candidates[0]


def is_free_material_capture(board_before: chess.Board, move: chess.Move) -> bool:
    """True when capturing an undefended non-pawn piece (free hanging material)."""
    victim = board_before.piece_at(move.to_square)
    if victim is None or victim.color == board_before.turn:
        return False
    if PIECE_VALUES[victim.piece_type] < 3:
        return False
    return not board_before.is_attacked_by(not board_before.turn, move.to_square)


def was_piece_already_trapped(board_before: chess.Board, sq: chess.Square) -> bool:
    """Conservative check: moved piece is attacked and has zero safe legal escapes."""
    piece = board_before.piece_at(sq)
    if piece is None or piece.color != board_before.turn or piece.piece_type in (chess.PAWN, chess.KING):
        return False
    if not board_before.is_attacked_by(not board_before.turn, sq):
        return False
    for mv in board_before.legal_moves:
        if mv.from_square != sq:
            continue
        cap = board_before.piece_at(mv.to_square)
        cap_val = PIECE_VALUES[cap.piece_type] if cap else (1 if board_before.is_en_passant(mv) else 0)
        b_after = board_before.copy(stack=False)
        b_after.push(mv)
        if static_exchange_eval(b_after, mv.to_square) - cap_val <= 0:
            return False
    return True


def is_poisoned_offer(board_after: chess.Board, opp_cap_uci: Optional[str]) -> bool:
    if not opp_cap_uci:
        return False
    try:
        mv = chess.Move.from_uci(opp_cap_uci)
        if mv not in board_after.legal_moves:
            return False
        b = board_after.copy(stack=False)
        b.push(mv)
        for reply in b.legal_moves:
            b.push(reply)
            mated = b.is_checkmate()
            b.pop()
            if mated:
                return True
        return False
    except Exception:
        return False


def estimate_material_lost_vs_best(
    board_before: chess.Board,
    played_move: chess.Move,
    best_pv_uci: list[str],
    played_pv_uci: list[str],
) -> float:
    mover = board_before.turn
    sign = 1 if mover == chess.WHITE else -1

    def _line_mat(start_b: chess.Board, pv: list[str]) -> float:
        b = start_b.copy(stack=False)
        mat_q = compute_material_and_captures(b)[0] * sign
        found_q = False
        for i, u in enumerate(pv[:6]):
            try:
                mv = chess.Move.from_uci(u)
                if mv not in b.legal_moves:
                    break
                b.push(mv)
                if b.turn != mover and i >= 1:
                    mat_q = compute_material_and_captures(b)[0] * sign
                    found_q = True
            except Exception:
                break
        return mat_q if found_q else compute_material_and_captures(b)[0] * sign

    base_mat = compute_material_and_captures(board_before)[0] * sign
    best_mat = _line_mat(board_before, best_pv_uci) if best_pv_uci else base_mat
    b_after = board_before.copy(stack=False)
    b_after.push(played_move)
    played_mat = _line_mat(b_after, played_pv_uci) if played_pv_uci else compute_material_and_captures(b_after)[0] * sign
    return max(0.0, round(best_mat - played_mat, 1))


def extract_tactical_motifs(board_before: chess.Board, move: chess.Move) -> list[str]:
    motifs: list[str] = []
    mover = board_before.turn
    opp = not mover
    piece = board_before.piece_at(move.from_square)
    if piece is None:
        return motifs

    is_capture = board_before.is_capture(move)
    is_ep = board_before.is_en_passant(move)
    captured = board_before.piece_at(move.to_square)

    board_after = board_before.copy(stack=False)
    board_after.push(move)

    if board_after.is_checkmate():
        motifs.append("checkmate")
        k_sq = board_after.king(opp)
        if k_sq is not None and chess.square_rank(k_sq) in (0, 7):
            esc_rank = 1 if chess.square_rank(k_sq) == 0 else 6
            own_blockers = sum(
                1 for df in (-1, 0, 1)
                if 0 <= (f := chess.square_file(k_sq) + df) < 8
                and (bp := board_after.piece_at(chess.square(f, esc_rank)))
                and bp.color == opp and bp.piece_type == chess.PAWN
            )
            if own_blockers >= 2:
                motifs.append("back_rank_mate")
        return motifs

    if board_after.is_stalemate():
        motifs.append("stalemate")
        return motifs

    if move.promotion:
        motifs.append(f"promotion_{PIECE_NAMES[move.promotion]}")
    if board_before.is_castling(move):
        motifs.append("castling")

    checkers = board_after.checkers()
    if checkers:
        if len(checkers) >= 2:
            motifs.append("double_check")
        elif move.to_square not in checkers:
            motifs.append("discovered_check")
        else:
            motifs.append("check")

    # Fork
    opp_targets: list[str] = []
    for target_sq in board_after.attacks(move.to_square):
        tp = board_after.piece_at(target_sq)
        if tp is None or tp.color != opp:
            continue
        if tp.piece_type == chess.KING:
            opp_targets.append("king")
        elif tp.piece_type >= chess.KNIGHT:
            defended = board_after.is_attacked_by(opp, target_sq)
            if PIECE_VALUES[tp.piece_type] > PIECE_VALUES[piece.piece_type] or not defended:
                opp_targets.append(PIECE_NAMES[tp.piece_type])
    if len(opp_targets) >= 2 and ("king" in opp_targets or any(t in ("queen", "rook") for t in opp_targets)):
        motifs.append("fork")

    # Pin
    if board_after.king(opp) is not None:
        for sq, p in board_after.piece_map().items():
            if p.color == opp and p.piece_type not in (chess.KING, chess.PAWN):
                if board_after.is_pinned(opp, sq) and not board_before.is_pinned(opp, sq):
                    motifs.append("pin")
                    break

    # Skewer (slider attacking king or queen with a lower-value piece directly behind on same ray)
    if piece.piece_type in (chess.BISHOP, chess.ROOK, chess.QUEEN):
        for target_sq in board_after.attacks(move.to_square):
            tp = board_after.piece_at(target_sq)
            if tp and tp.color == opp and tp.piece_type in (chess.KING, chess.QUEEN):
                df = chess.square_file(target_sq) - chess.square_file(move.to_square)
                dr = chess.square_rank(target_sq) - chess.square_rank(move.to_square)
                step_f = 0 if df == 0 else (1 if df > 0 else -1)
                step_r = 0 if dr == 0 else (1 if dr > 0 else -1)
                cf = chess.square_file(target_sq) + step_f
                cr = chess.square_rank(target_sq) + step_r
                while 0 <= cf < 8 and 0 <= cr < 8:
                    behind = board_after.piece_at(chess.square(cf, cr))
                    if behind is not None:
                        if behind.color == opp and behind.piece_type in (chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT):
                            if PIECE_VALUES[behind.piece_type] < PIECE_VALUES[tp.piece_type]:
                                motifs.append("skewer")
                        break
                    cf += step_f
                    cr += step_r

    if is_capture:
        if is_ep:
            motifs.append("en_passant")
        elif captured is not None:
            motifs.append(f"capture_{PIECE_NAMES[captured.piece_type]}")

    for sq, p in board_after.piece_map().items():
        if p.color == mover and p.piece_type in (chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT):
            if not board_after.is_attacked_by(mover, sq) and board_after.is_attacked_by(opp, sq):
                if sq == move.to_square:
                    motifs.append(f"leaves_{PIECE_NAMES[p.piece_type]}_hanging")
                    break

    return motifs
