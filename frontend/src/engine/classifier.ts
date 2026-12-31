// Classification V2 + ULTRA V3 waterfall & blunder taxonomy (browser-native TypeScript port).

import { Chess } from 'chess.js';
import type { GamePhase, MoveClass, PVLine, SacrificeInfo, Strictness } from '../types';
import { isFreeMaterialCapture, isPoisonedOffer, isSimpleRecapture, wasPieceAlreadyTrapped } from './tactics';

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

function greatGap(strictness: Strictness, moverRating = 1500): number {
  if (strictness === 'strict') return 0.2;
  if (strictness === 'generous') return 0.12;
  // Chess.com is slightly more generous with Great (!) for lower-rated players
  if (moverRating < 1000) return 0.13;
  if (moverRating < 1600) return 0.15;
  return 0.16;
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
  phase?: GamePhase;
  firstDepthBest?: number | null;
  materialLost?: number | null;
  cpBeforeMover?: number | null;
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
  if (isTopMove && args.firstDepthBest != null && args.firstDepthBest >= 7) {
    secondary.push('deep_find');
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
  const gGap = greatGap(strictness, moverRating);
  if (pvGap >= gGap && isTopMove) secondary.push('only_move');

  const chBefore = new Chess(args.fenBefore);
  const inCheckBefore = chBefore.inCheck();
  const isQueenPromo = args.playedUci.length >= 5 && args.playedUci[4].toLowerCase() === 'q';
  const hadForcedMateBefore = args.mateBeforeMover !== null && args.mateBeforeMover > 0;
  const alreadyGettingMated = args.mateBeforeMover !== null && args.mateBeforeMover < 0;

  // 3. Brilliant (!!) — Verified Chess.com / WintrChess / Chessigma gates:
  // not in check, not queen promotion, not already trapped, not poisoned, endgame must be only good move.
  const bp = brilliantParams(strictness, moverRating);
  if (args.sacrifice && !inCheckBefore && !isQueenPromo && args.epLoss <= bp.maxEpLoss) {
    const acceptOk = args.sacrifice.accept_ep_mover === null || args.sacrifice.accept_ep_mover >= bp.minAcceptEp;
    const notAlreadyCrushing =
      (pv2Ep === null && args.bestEpMover < 0.94) || (pv2Ep !== null && pv2Ep < bp.maxPv2Ep);
    const endgameOk = args.phase !== 'endgame' || pv2Ep === null || pvGap >= 0.08;
    const trapped = wasPieceAlreadyTrapped(args.fenBefore, args.sacrifice.square) ||
      wasPieceAlreadyTrapped(args.fenBefore, args.playedUci.slice(0, 2));
    const poisoned = (() => {
      try {
        const after = new Chess(args.fenBefore);
        after.move({
          from: args.playedUci.slice(0, 2),
          to: args.playedUci.slice(2, 4),
          promotion: args.playedUci[4] || undefined,
        });
        return isPoisonedOffer(after.fen(), args.sacrifice!.opponent_capture_uci);
      } catch {
        return false;
      }
    })();
    if (args.playedEpMover >= bp.minEpAfter && notAlreadyCrushing && acceptOk && endgameOk && !trapped && !poisoned) {
      // Genius (!!!): a sound sacrifice that's very hard to spot.
      const isGenius =
        args.epLoss <= Math.min(bp.maxEpLoss, 0.008) &&
        args.playedEpMover >= 0.5 &&
        ((args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior <= 0.04) ||
          (args.firstDepthBest != null && args.firstDepthBest >= 10) ||
          (args.sacrifice.value >= 5 && args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior <= 0.08) ||
          (pvGap >= 0.25 &&
            ((args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior <= 0.07) ||
              (args.policyPrior == null && args.firstDepthBest != null && args.firstDepthBest >= 8))));

      if (isGenius) {
        const gNote =
          args.policyPrior !== null && args.policyPrior !== undefined
            ? ` (prior: ${Math.round(args.policyPrior * 100)}%)`
            : args.firstDepthBest != null && args.firstDepthBest >= 8
            ? ` (hidden until depth ${args.firstDepthBest})`
            : '';
        return {
          cls: 'genius',
          secondary,
          reason: `Genius — a sacrifice that's very hard to spot: ${args.sacrifice.reason} (${Math.round(
            args.playedEpMover * 100
          )}% EP).${gNote}`,
        };
      }

      const pNote =
        args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior < 0.28
          ? ` (Lc0 prior: ${Math.round(args.policyPrior * 100)}%)`
          : args.firstDepthBest != null && args.firstDepthBest >= 7
          ? ` (hidden until depth ${args.firstDepthBest})`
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

  // 4. Great (!) — Reject simple recaptures, free hanging captures, in-check escapes, queen promos & existing mates.
  const trivialRecap = isSimpleRecapture(args.fenBefore, args.playedUci, args.prevUci);
  const freeCap = isFreeMaterialCapture(args.fenBefore, args.playedUci);
  const obviousShallow =
    args.policyPrior === null || args.policyPrior === undefined
      ? args.firstDepthBest != null && args.firstDepthBest <= 2 && pvGap < 0.25
      : args.policyPrior >= 0.8 && pvGap < 0.3;
  const tooObvious = trivialRecap || freeCap || inCheckBefore || isQueenPromo || hadForcedMateBefore || obviousShallow;
  if (isTopMove && !tooObvious && pv2Ep !== null) {
    if (pvGap >= gGap && args.playedEpMover >= 0.3 && pv2Ep < 0.85) {
      const pNote =
        args.policyPrior !== null && args.policyPrior !== undefined && args.policyPrior < 0.22
          ? ` Only ${Math.round(args.policyPrior * 100)}% intuition!`
          : args.firstDepthBest != null && args.firstDepthBest >= 6
          ? ` Surfaced at depth ${args.firstDepthBest}!`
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

  // 5. Best (including delayed mate when still forcing mate!)
  if (isTopMove) return { cls: 'best', secondary, reason: "Engine's top choice in this position." };
  const stillForcedMate =
    hadForcedMateBefore && args.mateAfterMover !== null && args.mateAfterMover > 0;
  if (stillForcedMate) {
    return { cls: 'good', secondary, reason: `Maintains forced checkmate (M+${args.mateAfterMover}).` };
  }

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
    !trivialRecap &&
    args.epLoss >= 0.015 &&
    args.epLoss <= tp.maxEpLoss &&
    args.playedEpMover >= tp.minEpAfter &&
    args.bestEpMover < 0.9 &&
    (narrowTrap || neuralHard || (args.sacrifice !== null && args.epLoss <= 0.1))
  ) {
    secondary.push('trap');
    if (
      args.oppBestPolicy !== null &&
      args.oppBestPolicy !== undefined &&
      args.oppGapAfter !== null &&
      args.oppGapAfter !== undefined &&
      args.oppBestPolicy <= tp.oppHardP
    ) {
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

  const droppedMate = hadForcedMateBefore && (args.mateAfterMover === null || args.mateAfterMover <= 0);
  const allowedMate = !alreadyGettingMated && args.mateAfterMover !== null && args.mateAfterMover < 0;

  // 7. Miss (tightened to Chess.com V2: missed mate OR failing to punish an opponent's error)
  if (args.epLoss >= EP_THRESHOLDS.inaccuracy_max) {
    const hadOppGift = args.prevWasOppError && args.prevEpLoss >= 0.1 && args.bestEpMover >= 0.7;
    const didntCollapse =
      (args.epBeforeOppMoverPov === null || args.playedEpMover >= args.epBeforeOppMoverPov - 0.12) && !allowedMate;
    if (droppedMate && !allowedMate && args.playedEpMover >= 0.5) {
      secondary.push('missed_mate');
      return { cls: 'miss', secondary, reason: `Missed a forced checkmate (M+${args.mateBeforeMover}).` };
    }
    if (hadOppGift && didntCollapse && args.epLoss >= 0.12) {
      return {
        cls: 'miss',
        secondary,
        reason: `Missed a chance to punish opponent's error (${(args.epLoss * 100).toFixed(1)} EP left on board).`,
      };
    }
  }

  // 8. Forced mate allowed — Lichess-calibrated severity when already lost!
  if (allowedMate && args.epLoss >= 0.1) {
    if (args.cpBeforeMover != null && args.cpBeforeMover <= -999) {
      return { cls: 'inaccuracy', secondary, reason: `Checkmate is now unavoidable (already lost before move).` };
    }
    if (args.cpBeforeMover != null && args.cpBeforeMover <= -700) {
      return { cls: 'mistake', secondary, reason: `Allowed a forced checkmate (M-${Math.abs(args.mateAfterMover!)}) from a badly lost position.` };
    }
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
  // 9. Chess.com V2 Blunder gate: must lose material (>= 1 pawn) or allow mate when real material delta is known.
  if (args.materialLost !== undefined && args.materialLost !== null && args.materialLost < 1 && !allowedMate && !droppedMate) {
    return {
      cls: 'mistake',
      secondary,
      reason: `Severe positional mistake (${(args.epLoss * 100).toFixed(1)} EP lost without immediate material drop).`,
    };
  }
  return { cls: 'blunder', secondary, reason: `Major blunder causing a massive swing (${(args.epLoss * 100).toFixed(1)} EP lost).` };
}
