// Deterministic tactical & positional coach commentary grounded in chess.js facts.

import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import { classifyMove } from '../engine/classifier';
import { detectSacrificeOffer, extractTacticalMotifs, staticExchangeEval } from '../engine/tactics';
import { cpOrMateToEpWhite, epForMover } from '../engine/evalMath';
import type { MoveClass, PVLine } from '../types';

export type CoachMood = 'idle' | 'thinking' | 'happy' | 'genius' | 'alert' | 'hint' | 'deepThink';

export interface CoachChatEntry {
  id: string;
  kind: 'coach' | 'user';
  ply: number;
  text: string;
  /** Present on user move pills */
  san?: string;
  piece?: PieceSymbol;
  color?: Color;
  uci?: string;
  from?: string;
  to?: string;
  cls?: MoveClass;
  undone?: boolean;
  /** Optional inline move chip shown inside a coach nudge/hint bubble */
  chip?: { san: string; piece: PieceSymbol; color: Color; uci: string };
  /** Highlight border on active think/focus prompt */
  focused?: boolean;
  /** Brief detail shown when user expands a move pill */
  detail?: string;
}

const PIECE_NAME: Record<PieceSymbol, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Find a concrete indirect tactical defense created by a move:
 *  "Your queen protects the pawn on c3 indirectly: if my rook on e2 takes it, your queen can take my rook on e8."
 */
export function findIndirectDefenseLine(
  fenAfter: string,
  mover: Color,
  isUserMove: boolean,
): string | null {
  try {
    const ch = new Chess(fenAfter);
    const opp: Color = mover === 'w' ? 'b' : 'w';
    if (ch.turn() !== opp) return null;

    const moverPoss = isUserMove ? 'Your' : 'My';
    const oppPoss = isUserMove ? 'my' : 'your';

    const oppCaptures = ch.moves({ verbose: true }).filter((m) => Boolean(m.captured));
    for (const capMv of oppCaptures.slice(0, 14)) {
      const victim = ch.get(capMv.to as Square);
      const attacker = ch.get(capMv.from as Square);
      if (!victim || !attacker || victim.type === 'k') continue;
      // Only interesting if the target looks undefended or attacked by a cheaper/equal piece
      const sim = new Chess(fenAfter);
      let playedCap: Move | null = null;
      try {
        playedCap = sim.move(capMv);
      } catch {
        continue;
      }
      if (!playedCap) continue;

      // Check whether mover can win an undefended/valuable enemy piece (not the capture square itself)
      const replies = sim.moves({ verbose: true }).filter((r) => Boolean(r.captured) && r.to !== capMv.to);
      for (const rep of replies) {
        const targetAfter = sim.get(rep.to as Square);
        const hero = sim.get(rep.from as Square);
        if (!targetAfter || !hero || targetAfter.type === 'k') continue;
        if (PIECE_VALUE[targetAfter.type] < 3) continue;
        // Was hero ALREADY able to grab that enemy piece before opp moved? If yes, not indirect!
        const wasAttackingBefore = (() => {
          try {
            const checkBefore = new Chess(fenAfter);
            const parts = checkBefore.fen().split(' ');
            parts[1] = mover;
            parts[3] = '-';
            const alt = new Chess(parts.join(' '));
            return alt.moves({ verbose: true }).some((m) => m.from === rep.from && m.to === rep.to);
          } catch {
            return true;
          }
        })();
        if (wasAttackingBefore) continue;
        if (PIECE_VALUE[targetAfter.type] >= PIECE_VALUE[victim.type] + 1) {
          const heroSq = rep.from;
          const victimName = PIECE_NAME[victim.type];
          const attackerName = PIECE_NAME[attacker.type];
          const targetName = PIECE_NAME[targetAfter.type];
          return `${moverPoss} ${PIECE_NAME[hero.type]} on ${heroSq} defends the ${victimName} on ${capMv.to} indirectly: if ${oppPoss} ${attackerName} takes on ${capMv.to}, ${moverPoss.toLowerCase()} ${PIECE_NAME[hero.type]} can capture ${oppPoss} ${targetName} on ${rep.to}.`;
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/** Find enemy pieces/pawns freshly attacked by the piece that just moved. */
function findFreshAttacks(fenBefore: string, fenAfter: string, toSq: Square, mover: Color): Array<{ sq: string; piece: PieceSymbol }> {
  const out: Array<{ sq: string; piece: PieceSymbol }> = [];
  try {
    const chAfter = new Chess(fenAfter);
    const parts = chAfter.fen().split(' ');
    parts[1] = mover;
    parts[3] = '-';
    const probeAfter = new Chess(parts.join(' '));
    const opp: Color = mover === 'w' ? 'b' : 'w';
    const seen = new Set<string>();
    for (const m of probeAfter.moves({ square: toSq, verbose: true })) {
      if (!m.captured || seen.has(m.to)) continue;
      const target = chAfter.get(m.to as Square);
      if (!target || target.color !== opp || target.type === 'k') continue;
      seen.add(m.to);
      out.push({ sq: m.to, piece: target.type });
    }
    void fenBefore;
    out.sort((a, b) => PIECE_VALUE[b.piece] - PIECE_VALUE[a.piece]);
  } catch {
    // ignore
  }
  return out;
}

/** Find a loose hanging piece left by the mover on the board (for blunt coach warnings). */
function findWorstHanging(fenAfter: string, mover: Color): { sq: string; piece: PieceSymbol; attacker: PieceSymbol } | null {
  try {
    const ch = new Chess(fenAfter);
    let best: { sq: string; piece: PieceSymbol; attacker: PieceSymbol; loss: number } | null = null;
    for (const m of ch.moves({ verbose: true })) {
      if (!m.captured) continue;
      const target = ch.get(m.to as Square);
      const att = ch.get(m.from as Square);
      if (!target || !att || target.color !== mover || target.type === 'k') continue;
      const loss = staticExchangeEval(fenAfter, m.to as Square);
      if (loss >= 1 && (!best || loss > best.loss)) {
        best = { sq: m.to, piece: target.type, attacker: att.type, loss };
      }
    }
    return best ? { sq: best.sq, piece: best.piece, attacker: best.attacker } : null;
  } catch {
    return null;
  }
}

export function classifyCoachMove(args: {
  fenBefore: string;
  playedUci: string;
  prevUci: string | null;
  prevEpLoss: number;
  bestLines: PVLine[];
  playedCpWhite: number | null;
  playedMateWhite: number | null;
  ply: number;
  moverRating: number;
  firstDepthBest?: number | null;
}): { cls: MoveClass; epLoss: number; epWhiteAfter: number; reason: string } {
  const ch = new Chess(args.fenBefore);
  const color: 'white' | 'black' = ch.turn() === 'w' ? 'white' : 'black';
  const legalCount = ch.moves().length;
  const best = args.bestLines[0] ?? null;

  const bestEpWhite = best
    ? cpOrMateToEpWhite(best.cp, best.mate, best.wdl_w, best.wdl_d, best.wdl_l, 'chesscom', args.moverRating)
    : 0.5;
  const playedEpWhite = cpOrMateToEpWhite(
    args.playedCpWhite,
    args.playedMateWhite,
    null,
    null,
    null,
    'chesscom',
    args.moverRating,
  );
  const bestEpMover = epForMover(bestEpWhite, color);
  const playedEpMover = epForMover(playedEpWhite, color);
  const epLoss = Math.max(0, bestEpMover - playedEpMover);
  const sac = detectSacrificeOffer(args.fenBefore, args.playedUci);

  const phase = args.ply <= 14 ? 'opening' : 'middlegame';
  const res = classifyMove({
    fenBefore: args.fenBefore,
    playedUci: args.playedUci,
    prevUci: args.prevUci,
    prevEpLoss: args.prevEpLoss,
    prevWasOppError: args.prevEpLoss >= 0.1,
    epBeforeOppMoverPov: null,
    isBook: false,
    isForced: legalCount === 1,
    bestMoveUci: best?.uci ?? null,
    topPvs: args.bestLines,
    bestEpMover,
    playedEpMover,
    epLoss,
    mateBeforeMover: best?.mate != null ? (color === 'white' ? best.mate : -best.mate) : null,
    mateAfterMover: args.playedMateWhite != null ? (color === 'white' ? args.playedMateWhite : -args.playedMateWhite) : null,
    sacrifice: sac,
    policyPrior: null,
    firstDepthBest: args.firstDepthBest ?? null,
    moverRating: args.moverRating,
    phase,
  });

  return { cls: res.cls, epLoss, epWhiteAfter: playedEpWhite, reason: res.reason };
}

export function buildCoachCommentary(args: {
  fenBefore: string;
  fenAfter: string;
  mv: Move;
  isUserMove: boolean;
  cls?: MoveClass;
  epLoss?: number;
  bestSan?: string | null;
  ply: number;
}): { text: string; mood: CoachMood } {
  const { fenBefore, fenAfter, mv, isUserMove, cls, epLoss = 0, bestSan, ply } = args;
  const mover: Color = mv.color;
  const motifs = extractTacticalMotifs(fenBefore, `${mv.from}${mv.to}${mv.promotion || ''}`);
  const indirect = findIndirectDefenseLine(fenAfter, mover, isUserMove);
  const attacks = findFreshAttacks(fenBefore, fenAfter, mv.to as Square, mover);
  const hanging = findWorstHanging(fenAfter, mover);
  const subj = isUserMove ? 'Your' : 'My';
  const movedName = PIECE_NAME[mv.piece];

  if (motifs.includes('checkmate')) {
    return isUserMove
      ? { text: `Checkmate with ${mv.san}! Clean conversion — well played.`, mood: 'genius' }
      : { text: `Checkmate on ${mv.to}. Want to step back and review the turning point?`, mood: 'idle' };
  }

  // Reactions to user's move quality
  if (isUserMove && cls === 'genius') {
    return {
      text: `${mv.san} is a genius sacrifice — very hard to spot!${attacks[0] ? ` It puts real pressure on my ${PIECE_NAME[attacks[0].piece]} on ${attacks[0].sq}.` : ''}`,
      mood: 'genius',
    };
  }
  if (isUserMove && cls === 'brilliant') {
    return {
      text: `Brilliant find with ${mv.san}! Offering material here works because the initiative takes over.`,
      mood: 'happy',
    };
  }
  if (isUserMove && cls === 'great') {
    return {
      text: `Great move — ${mv.san} was the only move keeping the position together.`,
      mood: 'happy',
    };
  }
  if (isUserMove && (cls === 'blunder' || cls === 'miss')) {
    const hangTxt = hanging
      ? ` ${subj} ${PIECE_NAME[hanging.piece]} on ${hanging.sq} is now exposed to my ${PIECE_NAME[hanging.attacker]}.`
      : '';
    const altTxt = bestSan && bestSan !== mv.san ? ` ${bestSan} kept things solid.` : '';
    return {
      text: `${mv.san} drops too much (${Math.round(epLoss * 100)}% eval swing).${hangTxt}${altTxt} Tap undo if you want another try.`,
      mood: 'alert',
    };
  }
  if (isUserMove && cls === 'mistake') {
    const altTxt = bestSan && bestSan !== mv.san ? ` ${bestSan} was cleaner here.` : '';
    const hangTxt = hanging
      ? ` Watch the ${PIECE_NAME[hanging.piece]} on ${hanging.sq}.`
      : '';
    return {
      text: `A slight slip with ${mv.san}.${hangTxt}${altTxt}`,
      mood: 'alert',
    };
  }

  // Indirect tactical defense (matches the sharp, concrete coaching voice!)
  if (indirect) {
    const extra =
      attacks.length > 0
        ? ` The ${movedName} also attacks ${isUserMove ? 'my' : 'your'} ${PIECE_NAME[attacks[0].piece]} on ${attacks[0].sq}.`
        : '';
    return { text: `${indirect}${extra}`, mood: isUserMove ? 'happy' : 'idle' };
  }

  // Tactical motifs
  if (motifs.includes('fork') && attacks.length >= 2) {
    return {
      text: `${mv.san} forks ${isUserMove ? 'my' : 'your'} ${PIECE_NAME[attacks[0].piece]} on ${attacks[0].sq} and ${PIECE_NAME[attacks[1].piece]} on ${attacks[1].sq}.`,
      mood: isUserMove ? 'happy' : 'alert',
    };
  }
  if (motifs.includes('pin')) {
    return {
      text: `${mv.san} pins a piece along the line — check what's stuck defending the king.`,
      mood: 'idle',
    };
  }
  if (motifs.includes('skewer')) {
    return {
      text: `${mv.san} sets up a skewer. The piece behind the front target is now vulnerable.`,
      mood: isUserMove ? 'happy' : 'alert',
    };
  }
  if (motifs.includes('double_check')) {
    return {
      text: `Double check with ${mv.san}! Only king moves get out of this.`,
      mood: isUserMove ? 'happy' : 'alert',
    };
  }
  if (motifs.includes('castling')) {
    return {
      text: isUserMove
        ? `Nice — getting the king safe with ${mv.san} and bringing the rook toward the center.`
        : `I'll tuck my king away with ${mv.san} and connect the rooks.`,
      mood: 'idle',
    };
  }
  if (mv.captured) {
    const attackNote =
      attacks.length > 0
        ? ` ${subj} ${movedName} now eyes ${isUserMove ? 'my' : 'your'} ${PIECE_NAME[attacks[0].piece]} on ${attacks[0].sq}.`
        : '';
    return {
      text: `${cap(subj)} ${movedName} takes on ${mv.to}.${attackNote}`,
      mood: isUserMove ? 'idle' : 'thinking',
    };
  }
  if (mv.san.includes('+')) {
    return {
      text: `${mv.san} — check! ${isUserMove ? 'Forcing me to respond immediately.' : 'Your king needs to react first.'}`,
      mood: isUserMove ? 'happy' : 'alert',
    };
  }
  if (attacks.length > 0) {
    return {
      text: `${mv.san} puts pressure on ${isUserMove ? 'my' : 'your'} ${PIECE_NAME[attacks[0].piece]} on ${attacks[0].sq}.`,
      mood: 'idle',
    };
  }
  if (ply <= 4) {
    return {
      text: isUserMove
        ? `Solid opening choice with ${mv.san}. Fight for the center and develop smoothly.`
        : `I'll answer with ${mv.san}. Your turn.`,
      mood: 'idle',
    };
  }
  return {
    text: isUserMove
      ? `Quiet repositioning to ${mv.to}. Let's see the follow-up.`
      : `${mv.san} — improving my position. What's your plan here?`,
    mood: 'idle',
  };
}

export function buildProgressiveHint(fen: string, bestUci: string, stage: 1 | 2): {
  text: string;
  chip?: { san: string; piece: PieceSymbol; color: Color; uci: string };
  arrow: [string, string];
} | null {
  try {
    const ch = new Chess(fen);
    const from = bestUci.slice(0, 2) as Square;
    const to = bestUci.slice(2, 4) as Square;
    const mv = ch.move({ from, to, promotion: bestUci[4] || undefined });
    if (!mv) return null;

    if (stage === 1) {
      const pieceName = PIECE_NAME[mv.piece];
      return {
        text: `Look closely at your ${pieceName} on ${from}. It has a stronger square than it looks.`,
        arrow: [from, from],
      };
    }

    const motifs = extractTacticalMotifs(fen, bestUci);
    let why = `It improves your position and keeps control.`;
    if (motifs.includes('checkmate')) why = `It forces checkmate!`;
    else if (motifs.includes('fork')) why = `It creates a double attack.`;
    else if (motifs.includes('pin')) why = `It pins a key defender.`;
    else if (mv.captured) why = `It wins material or removes an important defender.`;
    else if (mv.san.includes('+')) why = `It lands with check and grabs the initiative.`;

    return {
      text: `Try ${mv.san}. ${why}`,
      chip: { san: mv.san, piece: mv.piece, color: mv.color, uci: bestUci },
      arrow: [from, to],
    };
  } catch {
    return null;
  }
}

export const IDLE_NUDGE_LINES = [
  'No rush at all. Tap the lightbulb anytime if you want a nudge.',
  'Take your time — check all checks, captures, and threats first.',
];

export const DEEP_THINK_LINES = [
  'Deep in the tank! Even grandmasters need a serious think sometimes.',
  'Good pause. Calculating one extra ply often saves a game.',
];
