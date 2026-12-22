// Classification V2 + ULTRA V3 waterfall & blunder taxonomy (browser-native TypeScript port).

import type { MoveClass, PVLine, SacrificeInfo, Strictness } from '../types';
import { isSimpleRecapture } from './tactics';

export const EP_THRESHOLDS = {
  excellent_max: 0.02,
  good_max: 0.05,
  inaccuracy_max: 0.1,
  mistake_max: 0.2,
};

function brilliantParams(strictness: Strictness, moverRating: number) {
  if (strictness === 'strict') {
    return { maxEpLoss: 0.004, minEpAfter: 0.48, maxPv2Ep: 0.85, minAcceptEp: 0.48 };
  }
  if (strictness === 'generous') {
    return { maxEpLoss: 0.025, minEpAfter: 0.4, maxPv2Ep: 0.93, minAcceptEp: 0.4 };
  }
  if (moverRating < 1000) {
    return { maxEpLoss: 0.02, minEpAfter: 0.42, maxPv2Ep: 0.92, minAcceptEp: 0.42 };
  }
  if (moverRating < 1600) {
    return { maxEpLoss: 0.014, minEpAfter: 0.45, maxPv2Ep: 0.89, minAcceptEp: 0.45 };
  }
  return { maxEpLoss: 0.008, minEpAfter: 0.47, maxPv2Ep: 0.87, minAcceptEp: 0.47 };
}

function greatGap(strictness: Strictness): number {
  return strictness === 'strict' ? 0.2 : strictness === 'generous' ? 0.13 : 0.16;
}

function trickyParams(strictness: Strictness) {
  if (strictness === 'strict') {
    return { minOppGap: 0.21, maxEpLoss: 0.11, minEpAfter: 0.35, oppHardP: 0.22 };
  }
  if (strictness === 'generous') {
    return { minOppGap: 0.12, maxEpLoss: 0.16, minEpAfter: 0.25, oppHardP: 0.36 };
  }
  return { minOppGap: 0.15, maxEpLoss: 0.14, minEpAfter: 0.3, oppHardP: 0.28 };
}

export function classifyBlunderType(args: {
  cls: MoveClass;
  phase: string;
  motifs: string[];
  secondary: string[];
  policyPrior?: number | null;
  sharpness?: number | null;
  timeSpent?: number | null;
  clockSeconds?: number | null;
  isFortressSuspect?: boolean;
}): string | null {
  if (!['inaccuracy', 'mistake', 'miss', 'blunder'].includes(args.cls)) return null;
  if (args.secondary.includes('allowed_mate')) return 'walked_into_mate';
  if (args.secondary.includes('missed_mate')) return 'missed_mate';
  if (args.motifs.some((m) => m.startsWith('leaves_') && m.endsWith('_hanging'))) return 'hanging_piece';
  if (args.isFortressSuspect && args.phase === 'endgame') return 'fortress_break';
  if (args.cls === 'miss') return 'missed_tactic';
  if ((args.timeSpent !== null && args.timeSpent !== undefined && args.timeSpent <= 2.2) ||
      (args.clockSeconds !== null && args.clockSeconds !== undefined && args.clockSeconds <= 20.0)) {
    return 'time_trouble';
  }
  if (args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior >= 0.24) {
    return 'instinctive_trap';
  }
  if (args.phase === 'opening') return 'opening_slip';
  if (args.phase === 'endgame') return 'endgame_technique';
  if (args.sharpness !== null && args.sharpness !== undefined && args.sharpness < 20.0) {
    return 'positional_drift';
  }
  return 'missed_tactic';
}

export function classifyMove(args: {
  fenBefore: string;
  playedUci: string;
  prevUci: string | null;
  prevEpLoss: number;
  prevWasOppError: boolean;
  epBeforeOppMoverPov: number | null;
  isBook: boolean;
  isForced: boolean;
  bestMoveUci: string | null;
  topPvs: PVLine[];
  bestEpMover: number;
  playedEpMover: number;
  epLoss: number;
  cpLoss?: number;
  mateBeforeMover: number | null;
  mateAfterMover: number | null;
  sacrifice: SacrificeInfo | null;
  oppGapAfter?: number | null;
  policyPrior?: number | null;
  oppBestPolicy?: number | null;
  strictness?: Strictness;
  moverRating?: number;
}): { cls: MoveClass; secondary: string[]; reason: string } {
  const strictness = args.strictness ?? 'chesscom';
  const moverRating = args.moverRating ?? 1500;
  const secondary: string[] = [];
  const isTopMove =
    args.bestMoveUci === args.playedUci ||
    (args.epLoss <= 0.0005 && (args.cpLoss === undefined || args.cpLoss <= 15));

  if (isTopMove) secondary.push('best');
  if (args.sacrifice) secondary.push('piece_sacrifice');
  if (isTopMove && args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior < 0.18) {
    secondary.push('surprise_find');
  }

  if (args.isBook) return { cls: 'book', secondary, reason: 'Standard opening theory move.' };
  if (args.isForced) return { cls: 'forced', secondary, reason: 'Only legal move in the position.' };

  let pv2Ep: number | null = null;
  if (args.topPvs.length >= 2) {
    for (const pv of args.topPvs) {
      if (pv.uci !== args.playedUci && pv.uci !== args.bestMoveUci) {
        pv2Ep = pv.ep_mover;
        break;
      }
    }
    if (pv2Ep === null) pv2Ep = args.topPvs[1].ep_mover;
  }

  const pvGap = pv2Ep !== null ? args.bestEpMover - pv2Ep : 0.0;
  if (pvGap >= greatGap(strictness) && isTopMove) secondary.push('only_move');

  // 3. Brilliant (!!)
  const bp = brilliantParams(strictness, moverRating);
  if (args.sacrifice && args.epLoss <= bp.maxEpLoss) {
    const acceptOk = args.sacrifice.accept_ep_mover === null || args.sacrifice.accept_ep_mover >= bp.minAcceptEp;
    const notAlreadyCrushing =
      (pv2Ep === null && args.bestEpMover < 0.94) || (pv2Ep !== null && pv2Ep < bp.maxPv2Ep);
    if (args.playedEpMover >= bp.minEpAfter && notAlreadyCrushing && acceptOk) {
      const pNote =
        args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior < 0.28
          ? ` (Lc0 intuition: only ${Math.round(args.policyPrior * 100)}%!)`
          : '';
      return {
        cls: 'brilliant',
        secondary,
        reason: `Brilliant piece sacrifice: ${args.sacrifice.reason}. Position stays strong (${Math.round(
          args.playedEpMover * 100
        )}% EP).${pNote}`,
      };
    }
  }

  // 4. Great (!)
  const gGap = greatGap(strictness);
  const trivialRecap = isSimpleRecapture(args.fenBefore, args.playedUci, args.prevUci);
  const tooObvious =
    trivialRecap ||
    (args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior >= 0.8 && pvGap < 0.3);
  if (isTopMove && !tooObvious && pv2Ep !== null) {
    if (pvGap >= gGap && args.playedEpMover >= 0.3 && pv2Ep < 0.85) {
      const pNote =
        args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior < 0.22
          ? ` Only ${Math.round(args.policyPrior * 100)}% intuition!`
          : '';
      return {
        cls: 'great',
        secondary,
        reason: `Only strong move — alternatives drop ${Math.round(pvGap * 100)} EP.${pNote}`,
      };
    }
    if (
      args.prevWasOppError &&
      args.epBeforeOppMoverPov !== null &&
      args.epBeforeOppMoverPov <= 0.56 &&
      args.playedEpMover >= 0.72 &&
      pvGap >= 0.11
    ) {
      return { cls: 'great', secondary, reason: 'Critical punishment that turned the game winning.' };
    }
    if (
      args.prevWasOppError &&
      args.epBeforeOppMoverPov !== null &&
      args.epBeforeOppMoverPov <= 0.32 &&
      args.playedEpMover >= 0.45 &&
      pvGap >= 0.11
    ) {
      return { cls: 'great', secondary, reason: 'Crucial defensive save that salvaged equality.' };
    }
  }

  // 5. Best
  if (isTopMove) return { cls: 'best', secondary, reason: "Engine's top choice in this position." };

  // 6. Tricky (!?)
  const tp = trickyParams(strictness);
  const narrowTrap = args.oppGapAfter !== null && args.oppGapAfter !== undefined && args.oppGapAfter >= tp.minOppGap;
  const neuralHard =
    args.oppGapAfter !== null &&
    args.oppGapAfter !== undefined &&
    args.oppGapAfter >= 0.1 &&
    args.oppBestPolicy !== null &&
    args.oppBestPolicy !== undefined &&
    args.oppBestPolicy <= tp.oppHardP;
  if (
    args.epLoss >= 0.015 &&
    args.epLoss <= tp.maxEpLoss &&
    args.playedEpMover >= tp.minEpAfter &&
    args.bestEpMover < 0.9 &&
    (narrowTrap || neuralHard || (args.sacrifice !== null && args.epLoss <= 0.1))
  ) {
    secondary.push('trap');
    if (args.oppBestPolicy !== null && args.oppBestPolicy !== undefined && args.oppGapAfter !== null && args.oppGapAfter !== undefined && args.oppBestPolicy <= tp.oppHardP) {
      return {
        cls: 'tricky',
        secondary,
        reason: `Practical trap: opponent's only refutation has just ${Math.round(args.oppBestPolicy * 100)}% intuition (alternatives drop ${Math.round(args.oppGapAfter * 100)} EP)!`,
      };
    }
    if (narrowTrap && args.oppGapAfter !== null && args.oppGapAfter !== undefined) {
      return {
        cls: 'tricky',
        secondary,
        reason: `Practical trap: slight ${(args.epLoss * 100).toFixed(1)} EP concession, but opponent's 2nd-best reply loses ${Math.round(args.oppGapAfter * 100)} EP!`,
      };
    }
    return {
      cls: 'tricky',
      secondary,
      reason: `Tricky sacrifice setting practical problems (${(args.epLoss * 100).toFixed(1)} EP concession).`,
    };
  }

  const droppedMate =
    args.mateBeforeMover !== null &&
    args.mateBeforeMover > 0 &&
    (args.mateAfterMover === null || args.mateAfterMover <= 0);
  const allowedMate =
    (args.mateBeforeMover === null || args.mateBeforeMover > -1) &&
    args.mateAfterMover !== null &&
    args.mateAfterMover < 0;

  // 7. Miss
  if (args.epLoss >= EP_THRESHOLDS.inaccuracy_max) {
    const hadOppGift = args.prevWasOppError && args.prevEpLoss >= 0.1;
    const hadBigWin = args.bestEpMover >= 0.78;
    const didntCollapse =
      (args.epBeforeOppMoverPov === null || args.playedEpMover >= args.epBeforeOppMoverPov - 0.1) && !allowedMate;
    if (droppedMate && !allowedMate && args.playedEpMover >= 0.5) {
      secondary.push('missed_mate');
      return { cls: 'miss', secondary, reason: `Missed a forced checkmate (M+${args.mateBeforeMover}).` };
    }
    if ((hadOppGift || hadBigWin) && didntCollapse && args.epLoss >= 0.14) {
      return {
        cls: 'miss',
        secondary,
        reason: hadOppGift
          ? `Missed a chance to punish opponent's error (${(args.epLoss * 100).toFixed(1)} EP left on board).`
          : `Missed a winning opportunity (${(args.epLoss * 100).toFixed(1)} EP lost without collapsing).`,
      };
    }
  }

  // 8. Allowed mate -> Blunder
  if (allowedMate && args.epLoss >= 0.15) {
    secondary.push('allowed_mate');
    return { cls: 'blunder', secondary, reason: `Allowed a forced checkmate (M-${Math.abs(args.mateAfterMover!)}).` };
  }

  if (args.epLoss <= EP_THRESHOLDS.excellent_max) {
    return { cls: 'excellent', secondary, reason: `Nearly as good as the best move (${(args.epLoss * 100).toFixed(1)} EP lost).` };
  }
  if (args.epLoss <= EP_THRESHOLDS.good_max) {
    return { cls: 'good', secondary, reason: `Solid, playable move (${(args.epLoss * 100).toFixed(1)} EP lost).` };
  }
  if (args.epLoss <= EP_THRESHOLDS.inaccuracy_max) {
    return { cls: 'inaccuracy', secondary, reason: `Slight inaccuracy (${(args.epLoss * 100).toFixed(1)} EP lost).` };
  }
  if (args.epLoss <= EP_THRESHOLDS.mistake_max) {
    return { cls: 'mistake', secondary, reason: `Mistake that worsens your chances (${(args.epLoss * 100).toFixed(1)} EP lost).` };
  }
  return { cls: 'blunder', secondary, reason: `Major blunder causing a massive swing (${(args.epLoss * 100).toFixed(1)} EP lost).` };
}
