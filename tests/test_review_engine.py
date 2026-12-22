"""Comprehensive unit + integration test suite for the Local Stockfish 19 Game Review engine."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import chess

from backend.classifier import classify_move
from backend.engine import EngineService, export_annotated_pgn, reclassify_review
from backend.eval_math import (
    caps2_move_accuracy,
    cp_or_mate_to_ep_white,
    detect_game_phases,
    lichess_move_accuracy,
    lichess_win_pct_from_cp,
    rating_to_logistic_k,
)
from backend.models import PVLine, ReviewSettings
from backend.openings import OpeningBook
from backend.tactics import detect_sacrifice_offer, extract_tactical_motifs, static_exchange_eval


OPERA_GAME = """[Event "Paris Opera Game"]
[Site "Paris FRA"]
[Date "1858.11.02"]
[White "Paul Morphy"]
[Black "Duke Karl"]
[WhiteElo "2500"]
[BlackElo "1800"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8
13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0"""


def test_eval_math():
    # Lichess exact constants sanity check
    assert abs(lichess_win_pct_from_cp(0) - 50.0) < 1e-6
    assert 0.00435 <= rating_to_logistic_k(600) < rating_to_logistic_k(2300) <= 0.0050
    assert lichess_move_accuracy(0.5, 0.5) == 100.0
    assert abs(lichess_move_accuracy(0.60, 0.55) - 80.82) < 0.5
    assert abs(lichess_move_accuracy(0.60, 0.40) - 41.02) < 0.5
    assert caps2_move_accuracy(0.7, 0.7) == 100.0
    # Higher rating converts +200 cp more sharply than lower rating
    ep_low = cp_or_mate_to_ep_white(200, None, None, None, None, "chesscom", avg_rating=700)
    ep_high = cp_or_mate_to_ep_white(200, None, None, None, None, "chesscom", avg_rating=2400)
    assert ep_high > ep_low > 0.5
    # Engine-true uses raw WDL directly
    ep_eng = cp_or_mate_to_ep_white(100, None, 600, 350, 50, "engine")
    assert abs(ep_eng - 0.775) < 1e-6
    # Mate scores
    assert cp_or_mate_to_ep_white(None, 1, None, None, None, "chesscom") > 0.995
    assert cp_or_mate_to_ep_white(None, -1, None, None, None, "chesscom") < 0.005
    print("[PASS] test_eval_math")


def test_openings_and_phases():
    book = OpeningBook()
    assert book.entry_count >= 2500, f"Expected >=2500 ECO entries, got {book.entry_count}"
    print(f"  ECO entries: {book.entry_count}, Polyglot: {book.bin_path}")
    moves = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"]
    is_bk, eco_after, deepest = book.classify_game_book(moves)
    assert is_bk[0] and is_bk[4]
    assert deepest is not None and "Ruy Lopez" in deepest.name
    phases, trans = detect_game_phases(moves)
    assert phases[0] == "opening"
    print(f"[PASS] test_openings_and_phases ({deepest.eco} {deepest.name})")


def test_tactics_and_sacrifice():
    # Opera Game 10. Nxb5 (famous knight sac!)
    b = chess.Board()
    for san in "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5".split():
        b.push_san(san)
    mv_nxb5 = b.parse_san("Nxb5")
    sac = detect_sacrifice_offer(b, mv_nxb5)
    assert sac is not None and sac.piece == "N" and sac.see_loss >= 1, f"Missed Nxb5 sac: {sac}"
    print(f"  Opera 10.Nxb5 -> {sac.reason} (accept: {sac.opponent_capture_san})")

    # Opera Game 16. Qb8+ (queen sacrifice!)
    b2 = chess.Board()
    for san in "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7".split():
        b2.push_san(san)
    mv_qb8 = b2.parse_san("Qb8+")
    sac2 = detect_sacrifice_offer(b2, mv_qb8)
    assert sac2 is not None and sac2.piece == "Q", f"Missed Qb8+ sac: {sac2}"
    print(f"  Opera 16.Qb8+ -> {sac2.reason} (accept: {sac2.opponent_capture_san})")

    # Simple equal trade MUST NOT trigger sacrifice
    b3 = chess.Board("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")
    b3.push_san("Bb5")
    b3.push_san("a6")
    sac_trade = detect_sacrifice_offer(b3, b3.parse_san("Bxc6"))
    assert sac_trade is None, f"False positive sac on Bxc6 trade: {sac_trade}"

    # Checkmate motif
    b2.push(mv_qb8)
    b2.push_san("Nxb8")
    motifs = extract_tactical_motifs(b2, b2.parse_san("Rd8#"))
    assert "checkmate" in motifs
    print("[PASS] test_tactics_and_sacrifice")


def test_miss_vs_blunder():
    b = chess.Board()
    # Opponent hung rook -> equal before opp error (0.50), winning after (+0.95), we play passive move staying ~0.50 -> MISS!
    cls_miss, _, _ = classify_move(
        board_before=b,
        move=chess.Move.from_uci("a2a3"),
        prev_move=None,
        prev_ep_loss=0.45,
        prev_was_opp_error=True,
        ep_before_opp_mover_pov=0.50,
        is_book=False,
        is_forced=False,
        best_move_uci="e2e4",
        top_pvs=[PVLine(rank=1, uci="e2e4", san="e4", ep_mover=0.95, pv_uci=["e2e4"], pv_san=["e4"])],
        best_ep_mover=0.95,
        played_ep_mover=0.50,
        ep_loss=0.45,
        mate_before_mover=None,
        mate_after_mover=None,
        sacrifice=None,
    )
    assert cls_miss == "miss", f"Expected miss, got {cls_miss}"

    # Same setup, EXCEPT we blunder down to 0.05 (far worse than 0.50) -> BLUNDER!
    cls_blunder, _, _ = classify_move(
        board_before=b,
        move=chess.Move.from_uci("a2a3"),
        prev_move=None,
        prev_ep_loss=0.45,
        prev_was_opp_error=True,
        ep_before_opp_mover_pov=0.50,
        is_book=False,
        is_forced=False,
        best_move_uci="e2e4",
        top_pvs=[PVLine(rank=1, uci="e2e4", san="e4", ep_mover=0.95, pv_uci=["e2e4"], pv_san=["e4"])],
        best_ep_mover=0.95,
        played_ep_mover=0.05,
        ep_loss=0.90,
        mate_before_mover=None,
        mate_after_mover=None,
        sacrifice=None,
    )
    assert cls_blunder == "blunder", f"Expected blunder, got {cls_blunder}"
    print("[PASS] test_miss_vs_blunder")


def test_v2_classifier_gates():
    from backend.models import SacrificeInfo
    b = chess.Board()
    # 1) Positional >0.20 EP loss with material_lost=0 -> capped at Mistake under Chess.com V2
    c_pos, _, _ = classify_move(
        board_before=b,
        move=chess.Move.from_uci("a2a3"),
        prev_move=None,
        prev_ep_loss=0.0,
        prev_was_opp_error=False,
        ep_before_opp_mover_pov=0.5,
        is_book=False,
        is_forced=False,
        best_move_uci="e2e4",
        top_pvs=[PVLine(rank=1, uci="e2e4", san="e4", ep_mover=0.55, pv_uci=["e2e4"], pv_san=["e4"])],
        best_ep_mover=0.55,
        played_ep_mover=0.30,
        ep_loss=0.25,
        mate_before_mover=None,
        mate_after_mover=None,
        sacrifice=None,
        material_lost=0.0,
    )
    assert c_pos == "mistake", f"Expected positional >0.20 drop to cap at mistake, got {c_pos}"

    # 2) Same drop WITH material_lost=3.0 -> Blunder!
    c_mat, _, _ = classify_move(
        board_before=b,
        move=chess.Move.from_uci("a2a3"),
        prev_move=None,
        prev_ep_loss=0.0,
        prev_was_opp_error=False,
        ep_before_opp_mover_pov=0.5,
        is_book=False,
        is_forced=False,
        best_move_uci="e2e4",
        top_pvs=[PVLine(rank=1, uci="e2e4", san="e4", ep_mover=0.55, pv_uci=["e2e4"], pv_san=["e4"])],
        best_ep_mover=0.55,
        played_ep_mover=0.30,
        ep_loss=0.25,
        mate_before_mover=None,
        mate_after_mover=None,
        sacrifice=None,
        material_lost=3.0,
    )
    assert c_mat == "blunder", f"Expected blunder when material_lost=3, got {c_mat}"

    # 3) Brilliant blocked when in check before
    b_chk = chess.Board("4k3/8/8/8/8/8/4r3/4K2R w - - 0 1")  # White king in check from Re2
    fake_sac = SacrificeInfo(piece="R", square="h1", value=5, is_direct_offer=True, is_en_prise_offer=False, see_loss=5, reason="test")
    c_chk, _, _ = classify_move(
        board_before=b_chk,
        move=chess.Move.from_uci("e1f1"),
        prev_move=None,
        prev_ep_loss=0.0,
        prev_was_opp_error=False,
        ep_before_opp_mover_pov=0.5,
        is_book=False,
        is_forced=False,
        best_move_uci="e1f1",
        top_pvs=[
            PVLine(rank=1, uci="e1f1", san="Kf1", ep_mover=0.60, pv_uci=["e1f1"], pv_san=["Kf1"]),
            PVLine(rank=2, uci="e1d1", san="Kd1", ep_mover=0.30, pv_uci=["e1d1"], pv_san=["Kd1"]),
        ],
        best_ep_mover=0.60,
        played_ep_mover=0.60,
        ep_loss=0.0,
        mate_before_mover=None,
        mate_after_mover=None,
        sacrifice=fake_sac,
    )
    assert c_chk == "best", f"In-check escape should NOT be brilliant/great, got {c_chk}"

    # 4) Delayed forced mate -> good (not inaccuracy/mistake)
    c_delay, _, _ = classify_move(
        board_before=b,
        move=chess.Move.from_uci("e2e4"),
        prev_move=None,
        prev_ep_loss=0.0,
        prev_was_opp_error=False,
        ep_before_opp_mover_pov=0.99,
        is_book=False,
        is_forced=False,
        best_move_uci="d2d4",
        top_pvs=[PVLine(rank=1, uci="d2d4", san="d4", ep_mover=0.999, pv_uci=["d2d4"], pv_san=["d4"])],
        best_ep_mover=0.999,
        played_ep_mover=0.998,
        ep_loss=0.001,
        mate_before_mover=3,
        mate_after_mover=5,
        sacrifice=None,
    )
    assert c_delay == "good", f"Delayed mate should be good, got {c_delay}"

    # 5) Free hanging capture blocked from Great
    b_free = chess.Board("4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1")  # Black Q undefended on d5
    c_free, _, _ = classify_move(
        board_before=b_free,
        move=chess.Move.from_uci("d1d5"),
        prev_move=None,
        prev_ep_loss=0.3,
        prev_was_opp_error=True,
        ep_before_opp_mover_pov=0.5,
        is_book=False,
        is_forced=False,
        best_move_uci="d1d5",
        top_pvs=[
            PVLine(rank=1, uci="d1d5", san="Rxd5", ep_mover=0.95, pv_uci=["d1d5"], pv_san=["Rxd5"]),
            PVLine(rank=2, uci="e1e2", san="Ke2", ep_mover=0.10, pv_uci=["e1e2"], pv_san=["Ke2"]),
        ],
        best_ep_mover=0.95,
        played_ep_mover=0.95,
        ep_loss=0.0,
        mate_before_mover=None,
        mate_after_mover=None,
        sacrifice=None,
    )
    assert c_free == "best", f"Free hanging capture should be best, not great, got {c_free}"

    # 6) Allowing mate when already <= -1000 cp -> inaccuracy (Lichess rule)
    c_hopeless, _, _ = classify_move(
        board_before=b,
        move=chess.Move.from_uci("a2a3"),
        prev_move=None,
        prev_ep_loss=0.0,
        prev_was_opp_error=False,
        ep_before_opp_mover_pov=0.01,
        is_book=False,
        is_forced=False,
        best_move_uci="e2e4",
        top_pvs=[PVLine(rank=1, uci="e2e4", san="e4", ep_mover=0.15, pv_uci=["e2e4"], pv_san=["e4"])],
        best_ep_mover=0.15,
        played_ep_mover=0.001,
        ep_loss=0.149,
        mate_before_mover=None,
        mate_after_mover=-4,
        sacrifice=None,
        cp_before_mover=-1200,
    )
    assert c_hopeless == "inaccuracy", f"Mate allowed from -1200cp should be inaccuracy, got {c_hopeless}"
    print("[PASS] test_v2_classifier_gates")


def test_full_stockfish_opera_game():
    svc = EngineService()
    try:
        health = svc.get_health()
        print(f"  Engine: {health['engine_name']} | Syzygy files: {health['syzygy_files']}")
        review = svc.run_review(
            OPERA_GAME,
            ReviewSettings(preset="fast", bias_mode="chesscom", strictness="chesscom", online_tb7=False),
        )
        print(f"  Opera Game elapsed: {review.elapsed_seconds}s")
        print(f"  White (Morphy): CAPS={review.white_summary.caps_accuracy}% | Lichess={review.white_summary.lichess_accuracy}% | ACPL={review.white_summary.acpl} | GR={review.white_summary.game_rating}")
        print(f"  Black (Duke):   CAPS={review.black_summary.caps_accuracy}% | Lichess={review.black_summary.lichess_accuracy}% | ACPL={review.black_summary.acpl} | GR={review.black_summary.game_rating}")
        print(f"  Opening: {review.opening_eco} - {review.opening_name}")
        for m in review.moves:
            if m.classification in ("brilliant", "great", "miss", "blunder", "mistake"):
                print(f"    {m.move_number}{'.' if m.color=='white' else '...'} {m.san:7s} -> {m.classification.upper():9s} (ΔEP={m.ep_loss:.3f}, best={m.best_move_san}) | {m.coach_comment}")

        # Instant reclassification test (zero engine re-run!)
        re = reclassify_review(review, bias_mode="engine", strictness="strict", white_rating_override=None, black_rating_override=None)
        assert re.settings.bias_mode == "engine"
        print(f"  Reclassified (Engine WDL): White={re.white_summary.caps_accuracy}% | Black={re.black_summary.caps_accuracy}%")

        # PGN export sanity
        pgn_out = export_annotated_pgn(review)
        assert "[%eval" in pgn_out and "Rd8#" in pgn_out
        print("[PASS] test_full_stockfish_opera_game")
    finally:
        svc.close()


if __name__ == "__main__":
    test_eval_math()
    test_openings_and_phases()
    test_tactics_and_sacrifice()
    test_miss_vs_blunder()
    test_v2_classifier_gates()
    test_full_stockfish_opera_game()
    print("\nALL TESTS PASSED!")
