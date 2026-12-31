import type {
  Color,
  MoveClassification,
  Phase,
  RawScore,
} from './types';

export const clamp = (n: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, n));

export const clamp01 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  return clamp(n, 0, 1);
};

/**
 * Lichess win-probability curve:
 * Win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)
 * EP = Win% / 100, returned in [0, 1].
 */
export function epFromCp(cp: number): number {
  if (!Number.isFinite(cp)) return 0.5;
  const x = 0.00368208 * cp;
  const win = 50 + 50 * (2 / (1 + Math.exp(-x)) - 1);
  return clamp01(win / 100);
}

/** Mate scores are handled before any sigmoid math so NaN can never occur. */
export function epFromMate(mateForSide: number): number {
  if (!Number.isFinite(mateForSide)) return 0.5;
  if (mateForSide > 0) return 1;
  if (mateForSide < 0) return 0;
  return 0.5;
}

/** WDL is [win, draw, loss] in per-mille for the side to move. */
export function epFromWdl(wdl: [number, number, number]): number {
  const [w, d] = wdl;
  if (!Number.isFinite(w) || !Number.isFinite(d)) return 0.5;
  return clamp01((w + 0.5 * d) / 1000);
}

/** Expected points for the side to move from a raw UCI score (mate handled first). */
export function scoreToSideEP(score: RawScore): number {
  if (score.type === 'mate') return epFromMate(score.value);
  if (score.wdl) return epFromWdl(score.wdl);
  return epFromCp(score.value);
}

/** Normalize a side-to-move UCI score to White's perspective (invert for Black). */
export function normalizeScoreToWhite(score: RawScore, sideToMove: Color): RawScore {
  if (sideToMove === 'w') {
    return {
      type: score.type,
      value: score.value,
      wdl: score.wdl ? [...score.wdl] as [number, number, number] : undefined,
    };
  }
  return {
    type: score.type,
    value: -score.value,
    wdl: score.wdl
      ? [score.wdl[2], score.wdl[1], score.wdl[0]]
      : undefined,
  };
}

/** Expected points for White from a raw side-to-move score. */
export function whiteEP(score: RawScore, sideToMove: Color): number {
  return scoreToSideEP(normalizeScoreToWhite(score, sideToMove));
}

/**
 * Expected-point loss for the player who just moved.
 * `bestBefore` is the root side-to-move score before the move (mover's perspective).
 * `after` is the root side-to-move score after the move (opponent's perspective).
 */
export function computeDeltaEP(bestBefore: RawScore, afterOpponent: RawScore): number {
  const before = scoreToSideEP(bestBefore);
  const afterForMover = 1 - scoreToSideEP(afterOpponent);
  return clamp01(before - afterForMover);
}

/**
 * True when the mover had a forced mate before moving and no longer has one
 * after playing the move. `afterOpponent` is from the opponent's perspective,
 * so a negative mate value there means the mover still mates.
 */
export function throwsAwayForcedMate(
  bestBefore: RawScore | undefined | null,
  afterOpponent: RawScore | undefined | null,
): boolean {
  if (!bestBefore || bestBefore.type !== 'mate' || bestBefore.value <= 0) return false;
  if (!afterOpponent) return false;
  return !(afterOpponent.type === 'mate' && afterOpponent.value < 0);
}

export interface CandidateMoveView {
  uci: string;
  ep: number;
  pHuman: number;
}

/**
 * Human-accessible best move rule:
 * If Stockfish #1 has P_human < 0.03 while #2 is within 0.04 EP of #1 and has
 * P_human >= 0.15, surface #2 as humanBestMove and keep #1 as engineBestMove.
 */
export function selectBestMoves(candidates: CandidateMoveView[]): {
  engineBest: CandidateMoveView | null;
  humanBest: CandidateMoveView | null;
} {
  if (candidates.length === 0) return { engineBest: null, humanBest: null };
  const sorted = [...candidates].sort((a, b) => b.ep - a.ep);
  const engineBest = sorted[0];
  const second = sorted[1];
  if (
    second &&
    engineBest.pHuman < 0.03 &&
    engineBest.ep - second.ep <= 0.04 + 1e-9 &&
    second.pHuman >= 0.15
  ) {
    return { engineBest, humanBest: second };
  }
  return { engineBest, humanBest: engineBest };
}

/** Gap in expected points between the best and second-best engine lines. */
export function computeSharpness(epsForSideToMove: number[]): number {
  if (epsForSideToMove.length < 2) return 0;
  const sorted = [...epsForSideToMove].sort((a, b) => b - a);
  return clamp01(sorted[0] - sorted[1]);
}

/** difficulty = 1 - sum(P_human(m) for m in goodMoves). */
export function computeDifficulty(
  probabilities: Record<string, number>,
  goodMoveUcis: string[],
): number {
  let sum = 0;
  for (const uci of goodMoveUcis) {
    const p = probabilities[uci];
    if (Number.isFinite(p) && p > 0) sum += p;
  }
  return clamp01(1 - sum);
}

export interface ClassifyParams {
  deltaEP: number;
  sharpness: number;
  /** P_human of the played move (fallback: engine best move's probability). */
  pHumanPlayed: number;
  matchesHumanBest: boolean;
  sacrificeOrTacticMotif: boolean;
  isSacrifice?: boolean;
  throwsAwayForcedMate: boolean;
  opponentBlunderedPrevious: boolean;
  isBook?: boolean;
}

export function isMissedTactic(p: ClassifyParams): boolean {
  return (
    !p.isBook &&
    p.opponentBlunderedPrevious &&
    p.sharpness >= 0.15 &&
    p.deltaEP >= 0.05
  );
}

/** Explicit, non-gimmicky classification gates. Order matters. */
export function classifyMove(p: ClassifyParams): MoveClassification {
  const delta = clamp01(p.deltaEP);
  if (p.isBook) return 'good';
  if (p.throwsAwayForcedMate || delta >= 0.2) return 'blunder';
  if (isMissedTactic(p)) return 'missed_tactic';
  if (delta >= 0.1) return 'mistake';
  if (delta >= 0.05) return 'inaccuracy';
  // Genius (!!!): a sound sacrifice that's very hard to spot.
  if (
    delta <= 0.01 &&
    p.sharpness >= 0.2 &&
    p.pHumanPlayed <= 0.025 &&
    (p.isSacrifice ?? p.sacrificeOrTacticMotif)
  ) {
    return 'genius';
  }
  if (
    delta <= 0.02 &&
    p.sharpness >= 0.15 &&
    p.pHumanPlayed <= 0.08 &&
    p.sacrificeOrTacticMotif
  ) {
    return 'brilliant';
  }
  if (delta <= 0.02 && p.sharpness >= 0.12) return 'great';
  if (delta <= 0.03 && p.matchesHumanBest) return 'practical_best';
  return 'good';
}

export interface AccuracyMove {
  deltaEP: number;
  difficulty: number;
  phase: Phase;
}

/**
 * Accuracy for one move. The EP loss is scaled by human accessibility
 * (1 - 0.5 * difficulty), so missing a computer-only 10-ply line is softened,
 * while a big blunder still meaningfully lowers the score.
 */
export function moveAccuracy(deltaEP: number, difficulty: number): number {
  const loss = clamp01(deltaEP) * (1 - 0.5 * clamp01(difficulty));
  const acc = 103.1668 * Math.exp(-4.354 * loss) - 3.1669;
  return clamp(acc, 0, 100);
}

/** Weight of a move in the game average: hard errors weigh less, good moves weigh fully. */
export function moveAccuracyWeight(deltaEP: number, difficulty: number): number {
  const meaningful = clamp01(clamp01(deltaEP) / 0.05);
  return 1 - 0.35 * clamp01(difficulty) * meaningful;
}

export interface AccuracySummary {
  overall: number;
  opening: number | null;
  middlegame: number | null;
  endgame: number | null;
}

export function computeAccuracy(moves: AccuracyMove[]): AccuracySummary {
  const weightedMean = (list: AccuracyMove[]): number | null => {
    if (list.length === 0) return null;
    let wSum = 0;
    let aSum = 0;
    for (const m of list) {
      const w = moveAccuracyWeight(m.deltaEP, m.difficulty);
      wSum += w;
      aSum += w * moveAccuracy(m.deltaEP, m.difficulty);
    }
    return wSum > 0 ? aSum / wSum : null;
  };
  return {
    overall: weightedMean(moves) ?? 0,
    opening: weightedMean(moves.filter((m) => m.phase === 'opening')),
    middlegame: weightedMean(moves.filter((m) => m.phase === 'middlegame')),
    endgame: weightedMean(moves.filter((m) => m.phase === 'endgame')),
  };
}

export const CLASSIFICATION_LABELS: Record<
  MoveClassification,
  { symbol: string; label: string; color: string; tone: 'good' | 'ok' | 'warn' | 'bad' | 'great' }
> = {
  genius: { symbol: '!!!', label: 'Genius', color: '#a864ff', tone: 'great' },
  brilliant: { symbol: '!!', label: 'Brilliant', color: '#22d3ee', tone: 'great' },
  great: { symbol: '!', label: 'Great', color: '#34d399', tone: 'great' },
  practical_best: { symbol: '★', label: 'Best', color: '#4ade80', tone: 'good' },
  good: { symbol: '✓', label: 'Good', color: '#94a3b8', tone: 'ok' },
  inaccuracy: { symbol: '?!', label: 'Inaccuracy', color: '#fbbf24', tone: 'warn' },
  mistake: { symbol: '?', label: 'Mistake', color: '#fb923c', tone: 'bad' },
  blunder: { symbol: '??', label: 'Blunder', color: '#f87171', tone: 'bad' },
  missed_tactic: { symbol: '!?', label: 'Missed tactic', color: '#f472b6', tone: 'bad' },
};

export const MOVE_SYMBOL: Record<MoveClassification, string> = Object.fromEntries(
  Object.entries(CLASSIFICATION_LABELS).map(([k, v]) => [k, v.symbol]),
) as Record<MoveClassification, string>;
