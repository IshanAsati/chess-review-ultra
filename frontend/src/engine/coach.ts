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
  if (motifs.includes('double_check')) return 'with a double check';
  if (motifs.includes('discovered_check')) return 'opening a discovered check';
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
  if (['genius', 'brilliant', 'great', 'best'].includes(m.classification) && m.policy_prior != null && m.policy_prior < 0.14) {
    notes.push(`Low Lc0 prior (${Math.round(m.policy_prior * 100)}%) — hard move to spot.`);
  } else if (
    ['blunder', 'mistake'].includes(m.classification) &&
    m.policy_prior != null &&
    m.policy_prior >= 0.28 &&
    !m.is_garbage_time
  ) {
    notes.push(`Common human try (${Math.round(m.policy_prior * 100)}% Lc0 prior), easy to overlook the refutation.`);
  }
  if (m.is_fortress_suspect) {
    notes.push('Stockfish and Lc0 disagree here (possible fortress).');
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
      return `Last book move in the ${m.opening_name} (${m.opening_eco || ''}). Leaving theory next.`;
    }
    if (m.opening_name) return `Standard theory in the ${m.opening_name} (${m.opening_eco || ''}).`;
    return 'A recognized opening book move.';
  }
  if (cls === 'forced') return `${m.san} is the only legal move available here.`;
  if (cls === 'genius') {
    if (m.sacrifice) {
      const pName = PIECE_FULL[m.sacrifice.piece.toUpperCase()] || m.sacrifice.piece.toLowerCase();
      const cap = m.sacrifice.opponent_capture_san
        ? ` If ${m.sacrifice.opponent_capture_san}, you stay ahead (${evalStr}).`
        : ` Position holds (${evalStr}).`;
      return `Genius — a sacrifice that's very hard to spot (${pName} on ${m.sacrifice.square}).${cap}${nNote}`;
    }
    return `Genius — a sacrifice that's very hard to spot (${evalStr}).${nNote}`;
  }
  if (cls === 'brilliant') {
    if (m.sacrifice) {
      const pName = PIECE_FULL[m.sacrifice.piece.toUpperCase()] || m.sacrifice.piece.toLowerCase();
      const cap = m.sacrifice.opponent_capture_san
        ? ` If ${m.sacrifice.opponent_capture_san}, you stay ahead (${evalStr}).`
        : ` Position holds (${evalStr}).`;
      return `Brilliant sacrifice of the ${pName} on ${m.sacrifice.square}.${cap}${nNote}`;
    }
    return `Sound sacrifice (${evalStr}).${nNote}`;
  }
  if (cls === 'great') {
    if (m.motifs.includes('checkmate')) return `Checkmate. ${m.san} ends the game.`;
    if (m.secondary_flags.includes('only_move')) {
      return `Great move — ${m.san} is the only strong continuation${mText ? ` (${mText})` : ''}.${nNote}`;
    }
    return `Great move — ${m.san} shifts the evaluation in your favor (${evalStr}).${nNote}`;
  }
  if (cls === 'tricky') {
    if (m.opp_best_policy != null && m.opp_gap_after != null && m.opp_best_policy <= 0.3 && threatSan) {
      return `Tricky practical try — only ${threatSan} refutes it (${Math.round(
        m.opp_best_policy * 100
      )}% Lc0 prior), otherwise Black drops ${Math.round(m.opp_gap_after * 100)}+ EP.`;
    }
    if (m.opp_gap_after != null && m.opp_gap_after >= 0.14 && threatSan) {
      return `Tricky try — not the top engine line, but the opponent must find ${threatSan} or drop ${Math.round(
        m.opp_gap_after * 100
      )}+ EP.`;
    }
    return `Tricky practical move posing concrete problems (${evalStr}).`;
  }
  if (cls === 'best') {
    if (m.motifs.includes('checkmate')) return `Checkmate. ${m.san} ends the game.`;
    return mText ? `${m.san} is the top move, ${mText} (${evalStr}).${nNote}` : `${m.san} is the engine's top choice (${evalStr}).${nNote}`;
  }
  if (cls === 'excellent') {
    return `Strong move.${bestSan && bestSan !== m.san ? ` ${bestSan} was slightly sharper.` : ''} Eval: ${evalStr}.`;
  }
  if (cls === 'good') {
    return `Solid choice.${bestSan && bestSan !== m.san ? ` ${bestSan} was a bit better.` : ''} (${epLostPct} EP lost).`;
  }
  if (cls === 'miss') {
    if (m.secondary_flags.includes('missed_mate') && bestSan) {
      return `Miss. ${bestSan} started a forced mate; the position dropped to ${evalStr}.${tNote}`;
    }
    if (bestSan && bestSan !== m.san) {
      return `Miss. ${bestSan} was stronger, costing ${epLostPct} EP.${tNote}`;
    }
    return `Miss. A clear tactical chance was missed here.${tNote}`;
  }
  if (cls === 'inaccuracy') {
    return `Inaccuracy.${bestSan && bestSan !== m.san ? ` ${bestSan} was stronger.` : ''}${threatSan ? ` Watch ${threatSan}.` : ''} Costs ${epLostPct} EP (${evalStr}).${tNote}`;
  }
  if (cls === 'mistake') {
    return `Mistake.${bestSan && bestSan !== m.san ? ` ${bestSan} was better.` : ''}${threatSan ? ` Refutation: ${threatSan}.` : ''} Drops ${epLostPct} EP (${evalStr}).${tNote}${nNote}`;
  }
  if (m.secondary_flags.includes('allowed_mate') && m.eval_after.mate !== null) {
    return `Blunder. ${m.san} allows mate in ${Math.abs(m.eval_after.mate)}.${bestSan && bestSan !== m.san ? ` ${bestSan} held the position.` : ''}${tNote}`;
  }
  return `Blunder. ${m.san} drops ${epLostPct} EP${mText ? ` (${mText})` : ''}.${threatSan ? ` Refutation: ${threatSan}.` : ''}${bestSan && bestSan !== m.san ? ` ${bestSan} was needed.` : ''}${tNote}${nNote}`;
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
    if (m.classification === 'genius') score = 110;
    else if (m.classification === 'brilliant') score = 100;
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
    genius: 'Genius Sacrifice',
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
  const ge = (white.counts.genius || 0) + (black.counts.genius || 0);
  const br = (white.counts.brilliant || 0) + (black.counts.brilliant || 0);
  const tr = (white.counts.tricky || 0) + (black.counts.tricky || 0);
  if (ge) parts.push(`${ge} genius sacrifice${ge === 1 ? '' : 's'}.`);
  if (br) parts.push(`${br} brilliant sacrifice${br === 1 ? '' : 's'}.`);
  if (tr) parts.push(`${tr} tricky move${tr === 1 ? '' : 's'}.`);
  if ((white.clock_stats?.rushed_blunders || 0) + (black.clock_stats?.rushed_blunders || 0) > 0) {
    parts.push(
      `Rushed errors (≤2.5s): ${white.name} ${white.clock_stats?.rushed_blunders || 0}, ${black.name} ${black.clock_stats?.rushed_blunders || 0}.`
    );
  }
  return parts.join(' ');
}
