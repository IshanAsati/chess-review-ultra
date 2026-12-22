// Coach commentary, Key Moments selection & game summary (browser-native).

import { formatEvalText, type KeyMoment, type MoveReview, type PlayerSummary } from '../types';

const PIECE_FULL: Record<string, string> = {
  P: 'pawn',
  N: 'knight',
  B: 'bishop',
  R: 'rook',
  Q: 'queen',
  K: 'king',
};

function motifPhrase(motifs: string[]): string {
  if (motifs.includes('back_rank_mate')) return 'delivering a back-rank checkmate';
  if (motifs.includes('checkmate')) return 'delivering checkmate';
  if (motifs.includes('double_check')) return 'with a crushing double check';
  if (motifs.includes('discovered_check')) return 'unleashing a discovered check';
  if (motifs.includes('skewer')) return 'skewering two pieces';
  if (motifs.includes('fork')) return 'creating a dangerous fork';
  if (motifs.includes('pin')) return 'pinning a key piece';
  for (const m of motifs) {
    if (m.startsWith('promotion_')) return `promoting to a ${m.slice(10)}`;
  }
  for (const m of motifs) {
    if (m.startsWith('leaves_') && m.endsWith('_hanging')) {
      return `leaving the ${m.slice(7, -8)} hanging`;
    }
  }
  return '';
}

function timeCallout(m: MoveReview): string {
  if (['blunder', 'miss', 'mistake'].includes(m.classification) && !m.is_garbage_time) {
    if (m.time_spent_seconds !== null && m.time_spent_seconds <= 2.2) {
      return ` (Played fast in ${m.time_spent_seconds.toFixed(1)}s.)`;
    }
    if (m.clock_seconds !== null && m.clock_seconds <= 30.0) {
      return ` (Under time pressure with ${Math.round(m.clock_seconds)}s left.)`;
    }
  }
  return '';
}

function neuralCallout(m: MoveReview): string {
  const notes: string[] = [];
  if (['brilliant', 'great', 'best'].includes(m.classification) && m.policy_prior != null && m.policy_prior < 0.14) {
    notes.push(`Only ${Math.round(m.policy_prior * 100)}% Lc0 intuition — deeply hidden find!`);
  } else if (
    ['blunder', 'mistake'].includes(m.classification) &&
    m.policy_prior != null &&
    m.policy_prior >= 0.28 &&
    !m.is_garbage_time
  ) {
    notes.push(`It looks tempting (${Math.round(m.policy_prior * 100)}% intuition!), making it an easy blind spot.`);
  }
  if (m.is_fortress_suspect) {
    notes.push('Fortress/disagreement alert: Stockfish and Lc0 evaluate this differently!');
  }
  return notes.length ? ` ${notes.join(' ')}` : '';
}

export function generateMoveComment(m: MoveReview, isLastBook = false): string {
  const cls = m.classification;
  const bestSan = m.best_move_san || '';
  const threatSan = m.threat_san || '';
  const evalStr = formatEvalText(m.eval_after);
  const mText = motifPhrase(m.motifs);
  const epLostPct = (m.ep_loss * 100).toFixed(1);
  const tNote = timeCallout(m);
  const nNote = neuralCallout(m);

  if (cls === 'book') {
    if (isLastBook && m.opening_name) {
      return `Last book move in the ${m.opening_name} (${m.opening_eco || ''}). Entering original play next!`;
    }
    if (m.opening_name) return `Standard theory in the ${m.opening_name} (${m.opening_eco || ''}).`;
    return 'A recognized opening book move.';
  }
  if (cls === 'forced') return `${m.san} is the only legal move available here.`;
  if (cls === 'brilliant') {
    if (m.sacrifice) {
      const pName = PIECE_FULL[m.sacrifice.piece.toUpperCase()] || m.sacrifice.piece.toLowerCase();
      const cap = m.sacrifice.opponent_capture_san
        ? ` If accepted with ${m.sacrifice.opponent_capture_san}, you stay in command (${evalStr}).`
        : ` Position stays strong (${evalStr}).`;
      return `Brilliant! ${m.san} sacrifices the ${pName} on ${m.sacrifice.square}.${cap}${nNote}`;
    }
    return `Brilliant find! ${m.san} is an inspired sacrifice (${evalStr}).${nNote}`;
  }
  if (cls === 'great') {
    if (m.motifs.includes('checkmate')) return `Checkmate! ${m.san} finishes the game cleanly.`;
    if (m.secondary_flags.includes('only_move')) {
      return `Great move! ${m.san} is the only strong continuation${mText ? ` (${mText})` : ''}. Everything else collapses.${nNote}`;
    }
    return `Great move! ${m.san} turns the tide of the game (${evalStr}).${nNote}`;
  }
  if (cls === 'tricky') {
    if (m.opp_best_policy != null && m.opp_gap_after != null && m.opp_best_policy <= 0.3 && threatSan) {
      return `Tricky! ${m.san} sets a sneaky trap — opponent's only refutation (${threatSan}) has just ${Math.round(
        m.opp_best_policy * 100
      )}% intuition, else they lose ${Math.round(m.opp_gap_after * 100)}+ EP!`;
    }
    if (m.opp_gap_after != null && m.opp_gap_after >= 0.14 && threatSan) {
      return `Tricky! ${m.san} isn't the engine's top choice, but it sets a dangerous trap — your opponent must find ${threatSan} or lose ${Math.round(
        m.opp_gap_after * 100
      )}+ EP!`;
    }
    return `Tricky! ${m.san} poses sharp practical problems for your opponent (${evalStr}).`;
  }
  if (cls === 'best') {
    if (m.motifs.includes('checkmate')) return `Checkmate! ${m.san} finishes the game cleanly.`;
    return mText ? `${m.san} is the best move, ${mText} (${evalStr}).${nNote}` : `${m.san} is the engine's top choice (${evalStr}).${nNote}`;
  }
  if (cls === 'excellent') {
    return `Strong move.${bestSan && bestSan !== m.san ? ` ${bestSan} was slightly sharper.` : ''} Eval: ${evalStr}.`;
  }
  if (cls === 'good') {
    return `Solid choice.${bestSan && bestSan !== m.san ? ` ${bestSan} was a bit better.` : ''} (${epLostPct} EP lost).`;
  }
  if (cls === 'miss') {
    if (m.secondary_flags.includes('missed_mate') && bestSan) {
      return `Miss! ${bestSan} started a forced checkmate. Your opponent escaped to ${evalStr}.${tNote}`;
    }
    if (bestSan && bestSan !== m.san) {
      return `Miss! You overlooked ${bestSan}, leaving ${epLostPct} EP on the table.${tNote}`;
    }
    return `Miss! A strong tactical chance slipped away here.${tNote}`;
  }
  if (cls === 'inaccuracy') {
    return `Inaccuracy.${bestSan && bestSan !== m.san ? ` ${bestSan} was stronger.` : ''}${threatSan ? ` Watch out for ${threatSan}.` : ''} Gives back ${epLostPct} EP (${evalStr}).${tNote}`;
  }
  if (cls === 'mistake') {
    return `Mistake.${bestSan && bestSan !== m.san ? ` ${bestSan} was better.` : ''}${threatSan ? ` Opponent can punish with ${threatSan}.` : ''} Drops ${epLostPct} EP (${evalStr}).${tNote}${nNote}`;
  }
  if (m.secondary_flags.includes('allowed_mate') && m.eval_after.mate !== null) {
    return `Blunder! ${m.san} allows forced checkmate in ${Math.abs(m.eval_after.mate)}.${bestSan && bestSan !== m.san ? ` ${bestSan} kept you alive.` : ''}${tNote}`;
  }
  return `Blunder! ${m.san} swings the game heavily${mText ? ` (${mText})` : ''} (−${epLostPct} EP).${threatSan ? ` Refutation: ${threatSan}.` : ''}${bestSan && bestSan !== m.san ? ` ${bestSan} was needed instead.` : ''}${tNote}${nNote}`;
}

export interface CoachArrowShape {
  orig: string;
  dest?: string;
  brush: 'green' | 'red' | 'yellow' | 'blue';
}

/** 4-color Chess.com Game Review arrow spec: green=better/best, red=threat/error, yellow=idea/motif, blue=opponent plan. */
export function buildCoachShapes(m: MoveReview): CoachArrowShape[] {
  const shapes: CoachArrowShape[] = [];
  if (m.best_move_uci && m.best_move_uci.length >= 4 && m.best_move_uci !== m.uci) {
    shapes.push({ orig: m.best_move_uci.slice(0, 2), dest: m.best_move_uci.slice(2, 4), brush: 'green' });
  }
  if (m.threat_uci && m.threat_uci.length >= 4 && ['inaccuracy', 'mistake', 'miss', 'blunder', 'tricky'].includes(m.classification)) {
    shapes.push({ orig: m.threat_uci.slice(0, 2), dest: m.threat_uci.slice(2, 4), brush: 'red' });
  }
  // Opponent plan follow-up (2nd ply of opponent refutation / best line) in blue
  const follow = m.top_pvs?.[0]?.pv_uci?.[1];
  if (follow && follow.length >= 4 && m.best_move_uci !== m.uci && ['mistake', 'blunder', 'miss'].includes(m.classification)) {
    shapes.push({ orig: follow.slice(0, 2), dest: follow.slice(2, 4), brush: 'blue' });
  }
  // Highlight tactical target square / sacrificed piece in yellow/orange
  if (m.sacrifice?.square) {
    shapes.push({ orig: m.sacrifice.square, brush: 'yellow' });
  } else if (m.motifs.some((t) => ['fork', 'pin', 'skewer', 'double_check', 'discovered_check'].includes(t))) {
    shapes.push({ orig: m.to_sq, brush: 'yellow' });
  }
  return shapes;
}

export function selectKeyMoments(moves: MoveReview[], maxMoments = 8): KeyMoment[] {
  // Identify lead-change plies (hysteresis 0.42 <-> 0.58) & decisive ply (stays >= 0.85 to end)
  const leadChanges = new Set<number>();
  let leader: 'white' | 'black' | null = null;
  for (const m of moves) {
    const epW = m.eval_after.ep_white;
    if (epW >= 0.58) {
      if (leader === 'black') leadChanges.add(m.ply);
      leader = 'white';
    } else if (epW <= 0.42) {
      if (leader === 'white') leadChanges.add(m.ply);
      leader = 'black';
    }
  }
  let decisivePly: number | null = null;
  if (moves.length >= 4) {
    const finalEpW = moves[moves.length - 1].eval_after.ep_white;
    const winnerIsWhite = finalEpW >= 0.85;
    const winnerIsBlack = finalEpW <= 0.15;
    if (winnerIsWhite || winnerIsBlack) {
      for (let i = moves.length - 1; i >= 0; i--) {
        const epW = moves[i].eval_after.ep_white;
        const ok = winnerIsWhite ? epW >= 0.85 : epW <= 0.15;
        if (ok) decisivePly = moves[i].ply;
        else break;
      }
    }
  }

  const scored: Array<{ score: number; m: MoveReview }> = [];
  for (const m of moves) {
    let score = 0;
    if (m.classification === 'brilliant') score = 100;
    else if (m.classification === 'great') score = 88;
    else if (m.classification === 'tricky') score = 80;
    else if (m.classification === 'miss' && !m.is_garbage_time) score = 78 + m.ep_loss * 50;
    else if (m.classification === 'blunder' && !m.is_garbage_time) score = 75 + m.ep_loss * 60;
    else if (m.classification === 'mistake' && m.ep_loss >= 0.14 && !m.is_garbage_time) score = 45 + m.ep_loss * 40;
    if (leadChanges.has(m.ply)) score += 15;
    if (decisivePly === m.ply) score += 20;
    if (m.motifs.includes('checkmate')) score = Math.max(score, 65);
    if (score > 0) scored.push({ score, m });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked = scored.slice(0, maxMoments).map((x) => x.m).sort((a, b) => a.ply - b.ply);
  const pickedPlies = new Set(picked.map((m) => m.ply));

  for (const m of moves) {
    m.is_key_moment = pickedPlies.has(m.ply);
    m.is_puzzle_candidate =
      ['blunder', 'miss', 'mistake', 'inaccuracy'].includes(m.classification) &&
      !m.is_garbage_time &&
      m.best_move_uci !== null &&
      m.best_move_uci !== m.uci &&
      m.ep_loss >= 0.08;
  }

  const titles: Record<string, string> = {
    brilliant: 'Brilliant Sacrifice',
    great: 'Critical Find',
    tricky: 'Tricky Trap',
    miss: 'Missed Opportunity',
    blunder: 'Turning-Point Blunder',
    mistake: 'Key Mistake',
  };
  return picked.map((m) => ({
    ply: m.ply,
    move_number: m.move_number,
    color: m.color,
    san: m.san,
    classification: m.classification,
    title: m.motifs.includes('checkmate') ? 'Checkmate' : titles[m.classification] || 'Key Moment',
    description: m.coach_comment,
    is_puzzle: m.is_puzzle_candidate,
    best_move_uci: m.best_move_uci,
    best_move_san: m.best_move_san,
  }));
}

export function generateGameSummary(
  white: PlayerSummary,
  black: PlayerSummary,
  result: string,
  openingName: string | null,
  openingEco: string | null
): string {
  const parts: string[] = [];
  if (openingName) parts.push(openingEco ? `${openingName} (${openingEco}).` : `${openingName}.`);
  if (result === '1-0') {
    parts.push(`${white.name} won (${white.caps_accuracy.toFixed(1)}% vs ${black.caps_accuracy.toFixed(1)}% · GR ${white.game_rating} vs ${black.game_rating}).`);
  } else if (result === '0-1') {
    parts.push(`${black.name} won (${black.caps_accuracy.toFixed(1)}% vs ${white.caps_accuracy.toFixed(1)}% · GR ${black.game_rating} vs ${white.game_rating}).`);
  } else if (result === '1/2-1/2') {
    parts.push(`Draw (${white.caps_accuracy.toFixed(1)}% vs ${black.caps_accuracy.toFixed(1)}%).`);
  } else {
    parts.push(`Accuracy: ${white.name} ${white.caps_accuracy.toFixed(1)}% vs ${black.name} ${black.caps_accuracy.toFixed(1)}%.`);
  }
  const br = (white.counts.brilliant || 0) + (black.counts.brilliant || 0);
  const tr = (white.counts.tricky || 0) + (black.counts.tricky || 0);
  if (br) parts.push(`${br} Brilliant sacrifice(s)!`);
  if (tr) parts.push(`${tr} Tricky practical trap(s)!`);
  if ((white.clock_stats?.rushed_blunders || 0) + (black.clock_stats?.rushed_blunders || 0) > 0) {
    parts.push(
      `Rushed errors (≤2.5s): ${white.name} ${white.clock_stats?.rushed_blunders || 0}, ${black.name} ${black.clock_stats?.rushed_blunders || 0}.`
    );
  }
  return parts.join(' ');
}
