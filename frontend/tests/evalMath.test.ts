import { describe, expect, it } from 'vitest';
import {
  classifyMove,
  computeAccuracy,
  computeDeltaEP,
  computeDifficulty,
  computeSharpness,
  epFromCp,
  epFromMate,
  epFromWdl,
  isMissedTactic,
  moveAccuracy,
  normalizeScoreToWhite,
  scoreToSideEP,
  selectBestMoves,
  throwsAwayForcedMate,
  whiteEP,
  type ClassifyParams,
} from '../src/humanReview/evalMath';

const baseClassify: ClassifyParams = {
  deltaEP: 0,
  sharpness: 0,
  pHumanPlayed: 0.5,
  matchesHumanBest: false,
  sacrificeOrTacticMotif: false,
  throwsAwayForcedMate: false,
  opponentBlunderedPrevious: false,
  isBook: false,
};

describe('EP calibration and mate safety', () => {
  it('maps centipawns to expected points in [0,1]', () => {
    expect(epFromCp(0)).toBeCloseTo(0.5, 6);
    expect(epFromCp(100)).toBeGreaterThan(0.55);
    expect(epFromCp(-100)).toBeLessThan(0.45);
    expect(epFromCp(10000)).toBeLessThanOrEqual(1);
    expect(epFromCp(-10000)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(epFromCp(NaN))).toBe(true);
  });

  it('handles mate scores explicitly before any sigmoid math', () => {
    expect(epFromMate(3)).toBe(1);
    expect(epFromMate(-2)).toBe(0);
    expect(epFromMate(0)).toBe(0.5);
    expect(epFromMate(NaN)).toBe(0.5);
    expect(scoreToSideEP({ type: 'mate', value: 1, wdl: [0, 0, 1000] })).toBe(1);
    expect(scoreToSideEP({ type: 'mate', value: -1, wdl: [1000, 0, 0] })).toBe(0);
    expect(epFromMate(1)).not.toBeNaN();
  });

  it('uses WDL when present and falls back to centipawns otherwise', () => {
    expect(scoreToSideEP({ type: 'cp', value: 0, wdl: [800, 200, 0] })).toBeCloseTo(0.9, 6);
    expect(scoreToSideEP({ type: 'cp', value: 0, wdl: [0, 1000, 0] })).toBeCloseTo(0.5, 6);
    expect(scoreToSideEP({ type: 'cp', value: 100, wdl: [100, 800, 100] })).toBeCloseTo(0.5, 6);
    expect(scoreToSideEP({ type: 'cp', value: 100 })).toBeCloseTo(epFromCp(100), 10);
  });

  it('normalizes UCI scores to White perspective', () => {
    const white = normalizeScoreToWhite({ type: 'cp', value: 250, wdl: [600, 300, 100] }, 'w');
    expect(white.value).toBe(250);
    expect(white.wdl).toEqual([600, 300, 100]);
    const black = normalizeScoreToWhite({ type: 'cp', value: 250, wdl: [600, 300, 100] }, 'b');
    expect(black.value).toBe(-250);
    expect(black.wdl).toEqual([100, 300, 600]);
    const mate = normalizeScoreToWhite({ type: 'mate', value: 4 }, 'b');
    expect(mate.value).toBe(-4);
    expect(whiteEP({ type: 'cp', value: 300 }, 'b')).toBeLessThan(0.5);
    expect(whiteEP({ type: 'mate', value: 2 }, 'b')).toBe(0);
  });

  it('computes deltaEP from before/after side-to-move scores', () => {
    const before = { type: 'cp', value: 300 } as const;
    const afterOpponentBlunder = { type: 'cp', value: 300 } as const;
    // Mover starts ~0.75; after the move the opponent has ~0.75, so mover has ~0.25.
    expect(computeDeltaEP(before, afterOpponentBlunder)).toBeCloseTo(
      epFromCp(300) - epFromCp(-300),
      6,
    );
    // Delivering checkmate loses nothing.
    expect(computeDeltaEP({ type: 'mate', value: 2 }, { type: 'mate', value: -1 })).toBe(0);
    expect(computeDeltaEP({ type: 'cp', value: 0 }, { type: 'cp', value: 0 })).toBe(0);
  });

  it('detects throwing away a forced mate', () => {
    expect(throwsAwayForcedMate({ type: 'mate', value: 2 }, { type: 'cp', value: 0 })).toBe(true);
    expect(throwsAwayForcedMate({ type: 'mate', value: 2 }, { type: 'mate', value: 3 })).toBe(true);
    expect(throwsAwayForcedMate({ type: 'mate', value: 2 }, { type: 'mate', value: -4 })).toBe(false);
    expect(throwsAwayForcedMate({ type: 'cp', value: 500 }, { type: 'cp', value: 0 })).toBe(false);
    expect(throwsAwayForcedMate(null, { type: 'cp', value: 0 })).toBe(false);
  });
});

describe('human-accessible best move and sharpness', () => {
  it('surfaces #2 when #1 is computer-only', () => {
    const result = selectBestMoves([
      { uci: 'e2e4', ep: 0.8, pHuman: 0.02 },
      { uci: 'd2d4', ep: 0.77, pHuman: 0.2 },
    ]);
    expect(result.engineBest?.uci).toBe('e2e4');
    expect(result.humanBest?.uci).toBe('d2d4');
  });

  it('keeps #1 when the gap, probability, or human probability fails a gate', () => {
    expect(
      selectBestMoves([
        { uci: 'a', ep: 0.8, pHuman: 0.02 },
        { uci: 'b', ep: 0.74, pHuman: 0.3 },
      ]).humanBest?.uci,
    ).toBe('a');
    expect(
      selectBestMoves([
        { uci: 'a', ep: 0.8, pHuman: 0.02 },
        { uci: 'b', ep: 0.79, pHuman: 0.1 },
      ]).humanBest?.uci,
    ).toBe('a');
    expect(
      selectBestMoves([
        { uci: 'a', ep: 0.8, pHuman: 0.05 },
        { uci: 'b', ep: 0.79, pHuman: 0.3 },
      ]).humanBest?.uci,
    ).toBe('a');
    expect(
      selectBestMoves([
        { uci: 'a', ep: 0.8, pHuman: 0.5 },
        { uci: 'b', ep: 0.6, pHuman: 0.3 },
      ]).humanBest?.uci,
    ).toBe('a');
  });

  it('computes sharpness from the top two line EPs', () => {
    expect(computeSharpness([0.8, 0.6, 0.4])).toBeCloseTo(0.2, 6);
    expect(computeSharpness([0.7])).toBe(0);
    expect(computeSharpness([])).toBe(0);
    expect(computeSharpness([0.5, 0.5])).toBe(0);
  });

  it('computes difficulty from the human probability mass on good moves', () => {
    expect(computeDifficulty({ a: 0.5, b: 0.3, c: 0.2 }, ['a', 'b'])).toBeCloseTo(0.2, 6);
    expect(computeDifficulty({ a: 0.6, b: 0.5, c: 0.1 }, ['a', 'b'])).toBe(0);
    expect(computeDifficulty({ a: 0.1 }, ['b'])).toBe(1);
  });
});

describe('classification gates', () => {
  it('labels book moves as good regardless of metrics', () => {
    expect(classifyMove({ ...baseClassify, isBook: true, deltaEP: 0.5 })).toBe('good');
  });
  it('blunder at >=0.20 or when throwing away mate', () => {
    expect(classifyMove({ ...baseClassify, deltaEP: 0.2 })).toBe('blunder');
    expect(classifyMove({ ...baseClassify, deltaEP: 0.01, throwsAwayForcedMate: true })).toBe(
      'blunder',
    );
  });
  it('missed tactic when opponent blundered, position is sharp, and the refutation is missed', () => {
    const p = {
      ...baseClassify,
      deltaEP: 0.06,
      sharpness: 0.15,
      opponentBlunderedPrevious: true,
    };
    expect(isMissedTactic(p)).toBe(true);
    expect(classifyMove(p)).toBe('missed_tactic');
    expect(classifyMove({ ...p, sharpness: 0.14 })).toBe('inaccuracy');
    expect(classifyMove({ ...p, opponentBlunderedPrevious: false })).toBe('inaccuracy');
  });
  it('mistake and inaccuracy bands', () => {
    expect(classifyMove({ ...baseClassify, deltaEP: 0.1 })).toBe('mistake');
    expect(classifyMove({ ...baseClassify, deltaEP: 0.19 })).toBe('mistake');
    expect(classifyMove({ ...baseClassify, deltaEP: 0.05 })).toBe('inaccuracy');
    expect(classifyMove({ ...baseClassify, deltaEP: 0.099 })).toBe('inaccuracy');
  });
  it('brilliant requires all four gates; dropping the motif yields great', () => {
    const brilliant = {
      ...baseClassify,
      deltaEP: 0.01,
      sharpness: 0.16,
      pHumanPlayed: 0.05,
      sacrificeOrTacticMotif: true,
    };
    expect(classifyMove(brilliant)).toBe('brilliant');
    expect(classifyMove({ ...brilliant, sacrificeOrTacticMotif: false })).toBe('great');
    expect(classifyMove({ ...brilliant, pHumanPlayed: 0.09 })).toBe('great');
    expect(classifyMove({ ...brilliant, sharpness: 0.14 })).toBe('great');
    expect(classifyMove({ ...brilliant, deltaEP: 0.03 })).toBe('good');
    expect(
      classifyMove({ ...brilliant, deltaEP: 0.03, matchesHumanBest: true }),
    ).toBe('practical_best');
  });
  it('great, practical best, and good', () => {
    expect(classifyMove({ ...baseClassify, deltaEP: 0.02, sharpness: 0.12 })).toBe('great');
    expect(
      classifyMove({ ...baseClassify, deltaEP: 0.03, matchesHumanBest: true }),
    ).toBe('practical_best');
    expect(
      classifyMove({ ...baseClassify, deltaEP: 0.04, matchesHumanBest: true }),
    ).toBe('good');
    expect(classifyMove(baseClassify)).toBe('good');
  });
});

describe('difficulty-weighted accuracy', () => {
  it('penalizes an easy miss harder than a computer-only miss', () => {
    const easy = moveAccuracy(0.12, 0.1);
    const hard = moveAccuracy(0.12, 0.9);
    expect(hard).toBeGreaterThan(easy);
    expect(moveAccuracy(0, 0.9)).toBeCloseTo(100, 1);
    expect(moveAccuracy(1, 0)).toBeGreaterThanOrEqual(0);
    expect(moveAccuracy(0.2, 0.5)).not.toBeNaN();
  });

  it('produces overall and phase-split accuracy', () => {
    const summary = computeAccuracy([
      { deltaEP: 0.1, difficulty: 0.2, phase: 'opening' },
      { deltaEP: 0, difficulty: 0.8, phase: 'middlegame' },
      { deltaEP: 0.2, difficulty: 0.9, phase: 'endgame' },
      { deltaEP: 0, difficulty: 0.1, phase: 'middlegame' },
    ]);
    expect(summary.overall).toBeGreaterThan(0);
    expect(summary.overall).toBeLessThanOrEqual(100);
    expect(summary.opening).toBeCloseTo(moveAccuracy(0.1, 0.2), 6);
    expect(summary.endgame).toBeCloseTo(moveAccuracy(0.2, 0.9), 6);
    expect(summary.middlegame).toBeGreaterThan(90);
  });

  it('returns null for phases with no moves', () => {
    const summary = computeAccuracy([{ deltaEP: 0, difficulty: 0, phase: 'opening' }]);
    expect(summary.opening).toBeCloseTo(100, 1);
    expect(summary.middlegame).toBeNull();
    expect(summary.endgame).toBeNull();
  });
});
