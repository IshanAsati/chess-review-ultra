"""V2 Coach Commentary, threat explanations, clock-pressure callouts, and Key Moments."""

from __future__ import annotations

from typing import Optional

from .models import EvalSnapshot, KeyMoment, MoveReview, PlayerSummary

PIECE_FULL = {
    "P": "pawn",
    "N": "knight",
    "B": "bishop",
    "R": "rook",
    "Q": "queen",
    "K": "king",
}


def _format_eval(ev: EvalSnapshot) -> str:
    if ev.is_tb_sentinel and ev.tb_label:
        return ev.tb_label
    if ev.mate is not None:
        return f"M{ev.mate}" if ev.mate > 0 else f"-M{abs(ev.mate)}"
    if ev.cp is None:
        return "0.00"
    if abs(ev.cp) >= 9500:
        return "Mate"
    val = ev.cp / 100.0
    return f"+{val:.2f}" if val >= 0 else f"{val:.2f}"


def _motif_phrase(motifs: list[str]) -> str:
    if "back_rank_mate" in motifs:
        return "delivering a back-rank checkmate"
    if "checkmate" in motifs:
        return "delivering checkmate"
    if "double_check" in motifs:
        return "with a crushing double check"
    if "discovered_check" in motifs:
        return "unleashing a discovered check"
    if "skewer" in motifs:
        return "skewering two pieces"
    if "fork" in motifs:
        return "creating a dangerous fork"
    if "pin" in motifs:
        return "pinning a key piece"
    for m in motifs:
        if m.startswith("promotion_"):
            return f"promoting to a {m.split('_', 1)[1]}"
    for m in motifs:
        if m.startswith("leaves_") and m.endswith("_hanging"):
            piece = m[len("leaves_"):-len("_hanging")]
            return f"leaving the {piece} hanging"
    return ""


def _time_callout(m: MoveReview) -> str:
    if m.classification in ("blunder", "miss", "mistake") and not m.is_garbage_time:
        if m.time_spent_seconds is not None and m.time_spent_seconds <= 2.2:
            return f" (Played fast in {m.time_spent_seconds:.1f}s.)"
        if m.clock_seconds is not None and m.clock_seconds <= 30.0:
            return f" (Under time pressure with {m.clock_seconds:.0f}s left.)"
    return ""


def _neural_callout(m: MoveReview) -> str:
    notes: list[str] = []
    if m.classification in ("brilliant", "great", "best") and m.policy_prior is not None and m.policy_prior < 0.14:
        notes.append(f"Only {m.policy_prior*100:.0f}% Lc0 intuition — deeply hidden find!")
    elif m.classification in ("blunder", "mistake") and m.policy_prior is not None and m.policy_prior >= 0.28 and not m.is_garbage_time:
        notes.append(f"It looks tempting ({m.policy_prior*100:.0f}% intuition!), making it an easy blind spot.")
    if m.is_fortress_suspect:
        notes.append("Fortress/disagreement alert: Stockfish 19 and Lc0 evaluate this very differently!")
    return (" " + " ".join(notes)) if notes else ""


def generate_move_comment(m: MoveReview, is_last_book: bool = False) -> str:
    cls = m.classification
    best_san = m.best_move_san or ""
    threat_san = m.threat_san or ""
    eval_str = _format_eval(m.eval_after)
    motif_text = _motif_phrase(m.motifs)
    ep_lost_pct = m.ep_loss * 100.0
    t_note = _time_callout(m)
    n_note = _neural_callout(m)

    if cls == "book":
        if is_last_book and m.opening_name:
            return f"Last book move in the {m.opening_name} ({m.opening_eco}). Entering original play next!"
        if m.opening_name:
            return f"Standard theory in the {m.opening_name} ({m.opening_eco})."
        return "A recognized opening book move."

    if cls == "forced":
        return f"{m.san} is the only legal move available here."

    if cls == "brilliant":
        sac = m.sacrifice
        if sac:
            p_name = PIECE_FULL.get(sac.piece.upper(), sac.piece.lower())
            cap_clause = (
                f" If accepted with {sac.opponent_capture_san}, you stay in command ({eval_str})."
                if sac.opponent_capture_san
                else f" Position stays strong ({eval_str})."
            )
            return f"Brilliant! {m.san} sacrifices the {p_name} on {sac.square}.{cap_clause}{n_note}"
        return f"Brilliant find! {m.san} is an inspired sacrifice ({eval_str}).{n_note}"

    if cls == "great":
        if "checkmate" in m.motifs:
            return f"Checkmate! {m.san} finishes the game cleanly."
        if "only_move" in m.secondary_flags:
            extra = f" ({motif_text})" if motif_text else ""
            return f"Great move! {m.san} is the only strong continuation{extra}. Everything else collapses.{n_note}"
        return f"Great move! {m.san} turns the tide of the game ({eval_str}).{n_note}"

    if cls == "tricky":
        if m.opp_best_policy is not None and m.opp_gap_after is not None and m.opp_best_policy <= 0.30 and threat_san:
            return (
                f"Tricky! {m.san} sets a sneaky trap — opponent's only refutation ({threat_san}) "
                f"has just {m.opp_best_policy*100:.0f}% intuition, else they lose {m.opp_gap_after*100:.0f}+ EP!"
            )
        if m.opp_gap_after is not None and m.opp_gap_after >= 0.14 and threat_san:
            return (
                f"Tricky! {m.san} isn't the engine's top choice, but it sets a dangerous trap — "
                f"your opponent must find {threat_san} or lose {m.opp_gap_after*100:.0f}+ EP!"
            )
        return f"Tricky! {m.san} poses sharp practical problems for your opponent ({eval_str})."

    if cls == "best":
        if "checkmate" in m.motifs:
            return f"Checkmate! {m.san} finishes the game cleanly."
        if motif_text:
            return f"{m.san} is the best move, {motif_text} ({eval_str}).{n_note}"
        return f"{m.san} is the engine's top choice ({eval_str}).{n_note}"

    if cls == "excellent":
        alt = f" {best_san} was slightly sharper." if best_san and best_san != m.san else ""
        return f"Strong move.{alt} Eval: {eval_str}."

    if cls == "good":
        alt = f" {best_san} was a bit better." if best_san and best_san != m.san else ""
        return f"Solid choice.{alt} ({ep_lost_pct:.1f} EP lost)."

    if cls == "miss":
        if "missed_mate" in m.secondary_flags and best_san:
            return f"Miss! {best_san} started a forced checkmate. Your opponent escaped to {eval_str}.{t_note}"
        if best_san and best_san != m.san:
            return f"Miss! You overlooked {best_san}, leaving {ep_lost_pct:.1f} EP on the table.{t_note}"
        return f"Miss! A strong tactical chance slipped away here.{t_note}"

    if cls == "inaccuracy":
        alt = f" {best_san} was stronger." if best_san and best_san != m.san else ""
        thr = f" Watch out for {threat_san}." if threat_san else ""
        return f"Inaccuracy.{alt}{thr} Gives back {ep_lost_pct:.1f} EP ({eval_str}).{t_note}"

    if cls == "mistake":
        alt = f" {best_san} was better." if best_san and best_san != m.san else ""
        thr = f" Opponent can punish with {threat_san}." if threat_san else ""
        return f"Mistake.{alt}{thr} Drops {ep_lost_pct:.1f} EP ({eval_str}).{t_note}{n_note}"

    if "allowed_mate" in m.secondary_flags and m.eval_after.mate is not None:
        alt = f" {best_san} kept you alive." if best_san and best_san != m.san else ""
        return f"Blunder! {m.san} allows forced checkmate in {abs(m.eval_after.mate)}.{alt}{t_note}"
    thr = f" Refutation: {threat_san}." if threat_san else ""
    extra = f" ({motif_text})" if motif_text else ""
    alt = f" {best_san} was needed instead." if best_san and best_san != m.san else ""
    return f"Blunder! {m.san} swings the game heavily{extra} (−{ep_lost_pct:.1f} EP).{thr}{alt}{t_note}{n_note}"


def select_key_moments(moves: list[MoveReview], max_moments: int = 8) -> list[KeyMoment]:
    lead_changes: set[int] = set()
    leader: Optional[str] = None
    for m in moves:
        ep_w = m.eval_after.ep_white
        if ep_w >= 0.58:
            if leader == "black":
                lead_changes.add(m.ply)
            leader = "white"
        elif ep_w <= 0.42:
            if leader == "white":
                lead_changes.add(m.ply)
            leader = "black"
    decisive_ply: Optional[int] = None
    if len(moves) >= 4:
        final_ep_w = moves[-1].eval_after.ep_white
        win_w = final_ep_w >= 0.85
        win_b = final_ep_w <= 0.15
        if win_w or win_b:
            for m in reversed(moves):
                if (m.eval_after.ep_white >= 0.85) if win_w else (m.eval_after.ep_white <= 0.15):
                    decisive_ply = m.ply
                else:
                    break

    scored: list[tuple[float, MoveReview]] = []
    for m in moves:
        score = 0.0
        if m.classification == "brilliant":
            score = 100.0
        elif m.classification == "great":
            score = 88.0
        elif m.classification == "tricky":
            score = 80.0
        elif m.classification == "miss" and not m.is_garbage_time:
            score = 78.0 + m.ep_loss * 50.0
        elif m.classification == "blunder" and not m.is_garbage_time:
            score = 75.0 + m.ep_loss * 60.0
        elif m.classification == "mistake" and m.ep_loss >= 0.14 and not m.is_garbage_time:
            score = 45.0 + m.ep_loss * 40.0
        if m.ply in lead_changes:
            score += 15.0
        if decisive_ply == m.ply:
            score += 20.0
        if "checkmate" in m.motifs:
            score = max(score, 65.0)
        if score > 0:
            scored.append((score, m))

    scored.sort(key=lambda x: x[0], reverse=True)
    picked = sorted([m for _, m in scored[:max_moments]], key=lambda x: x.ply)
    picked_plies = {m.ply for m in picked}
    for m in moves:
        m.is_key_moment = m.ply in picked_plies
        m.is_puzzle_candidate = (
            m.classification in ("blunder", "miss", "mistake")
            and not m.is_garbage_time
            and m.best_move_uci is not None
            and m.best_move_uci != m.uci
            and m.ep_loss >= 0.13
        )

    titles = {
        "brilliant": "Brilliant Sacrifice",
        "great": "Critical Find",
        "tricky": "Tricky Trap",
        "miss": "Missed Opportunity",
        "blunder": "Turning-Point Blunder",
        "mistake": "Key Mistake",
    }

    return [
        KeyMoment(
            ply=m.ply,
            move_number=m.move_number,
            color=m.color,
            san=m.san,
            classification=m.classification,
            title="Checkmate" if "checkmate" in m.motifs else titles.get(m.classification, "Key Moment"),
            description=m.coach_comment,
            is_puzzle=m.is_puzzle_candidate,
            best_move_uci=m.best_move_uci,
            best_move_san=m.best_move_san,
        )
        for m in picked
    ]


def generate_game_summary(
    white: PlayerSummary,
    black: PlayerSummary,
    result: str,
    opening_name: Optional[str],
    opening_eco: Optional[str],
) -> str:
    parts: list[str] = []
    if opening_name:
        parts.append(f"{opening_name} ({opening_eco})." if opening_eco else f"{opening_name}.")
    if result == "1-0":
        parts.append(f"{white.name} won ({white.caps_accuracy:.1f}% vs {black.caps_accuracy:.1f}% · GR {white.game_rating} vs {black.game_rating}).")
    elif result == "0-1":
        parts.append(f"{black.name} won ({black.caps_accuracy:.1f}% vs {white.caps_accuracy:.1f}% · GR {black.game_rating} vs {white.game_rating}).")
    elif result == "1/2-1/2":
        parts.append(f"Draw ({white.caps_accuracy:.1f}% vs {black.caps_accuracy:.1f}%).")
    else:
        parts.append(f"Accuracy: {white.name} {white.caps_accuracy:.1f}% vs {black.name} {black.caps_accuracy:.1f}%.")

    w_tr = white.counts.get("tricky", 0) + black.counts.get("tricky", 0)
    w_br = white.counts.get("brilliant", 0) + black.counts.get("brilliant", 0)
    if w_br:
        parts.append(f"{w_br} Brilliant sacrifice(s)!")
    if w_tr:
        parts.append(f"{w_tr} Tricky practical trap(s)!")
    if white.clock_stats.rushed_blunders + black.clock_stats.rushed_blunders > 0:
        parts.append(
            f"Rushed errors (≤2.5s): {white.name} {white.clock_stats.rushed_blunders}, {black.name} {black.clock_stats.rushed_blunders}."
        )
    return " ".join(parts)
