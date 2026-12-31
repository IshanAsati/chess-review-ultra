import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { classifyMove as classifyProMove } from '../src/engine/classifier';
import { classifyMove as classifyHumanMove } from '../src/humanReview/evalMath';
import type { PVLine, SacrificeInfo } from '../src/types';

function makePv(uci: string, ep: number): PVLine {
  return {
    rank: 1,
    uci,
    san: uci,
    cp: Math.round((ep - 0.5) * 400),
    mate: null,
    wdl_w: null,
    wdl_d: null,
    wdl_l: null,
    ep_mover: ep,
    pv_uci: [uci],
    pv_san: [uci],
    depth: 18,
    nodes: 100000,
  };
}

const OPERA_BEFORE_NXB5 = (() => {
  const ch = new Chess();
  const seq = [
    'e4', 'e5', 'Nf3', 'd6', 'd4', 'Bg4', 'dxe5', 'Bxf3', 'Qxf3', 'dxe5',
    'Bc4', 'Nf6', 'Qb3', 'Qe7', 'Nc3', 'c6', 'Bg5', 'b5',
  ];
  for (const s of seq) ch.move(s);
  return ch.fen();
})();

const KNIGHT_SAC: SacrificeInfo = {
  piece: 'N',
  square: 'b5',
  value: 3,
  is_direct_offer: true,
  is_en_prise_offer: true,
  opponent_capture_uci: 'c6b5',
  opponent_capture_san: 'cxb5',
  see_loss: 2,
  accept_ep_mover: 0.85,
  accept_depth: 18,
  reason: 'offers knight on b5',
};

describe('Genius (!!!) move classification', () => {
  it('promotes a very hard-to-spot sound sacrifice (<=4% prior) to genius', () => {
    const res = classifyProMove({
      fenBefore: OPERA_BEFORE_NXB5,
      playedUci: 'c3b5',
      prevUci: 'b7b5',
      prevEpLoss: 0.16,
      prevWasOppError: true,
      epBeforeOppMoverPov: 0.25,
      isBook: false,
      isForced: false,
      bestMoveUci: 'c3b5',
      topPvs: [makePv('c3b5', 0.84), makePv('c4e2', 0.55)],
      bestEpMover: 0.84,
      playedEpMover: 0.84,
      epLoss: 0,
      mateBeforeMover: null,
      mateAfterMover: null,
      sacrifice: KNIGHT_SAC,
      policyPrior: 0.02,
      firstDepthBest: 6,
      phase: 'middlegame',
    });
    expect(res.cls).toBe('genius');
    expect(res.reason).toContain("very hard to spot");
  });

  it('keeps an ordinary sound sacrifice as brilliant (not genius)', () => {
    const res = classifyProMove({
      fenBefore: OPERA_BEFORE_NXB5,
      playedUci: 'c3b5',
      prevUci: 'b7b5',
      prevEpLoss: 0.16,
      prevWasOppError: true,
      epBeforeOppMoverPov: 0.25,
      isBook: false,
      isForced: false,
      bestMoveUci: 'c3b5',
      topPvs: [makePv('c3b5', 0.84), makePv('c4e2', 0.65)],
      bestEpMover: 0.84,
      playedEpMover: 0.84,
      epLoss: 0,
      mateBeforeMover: null,
      mateAfterMover: null,
      sacrifice: KNIGHT_SAC,
      policyPrior: 0.24,
      firstDepthBest: 3,
      phase: 'middlegame',
    });
    expect(res.cls).toBe('brilliant');
  });

  it('promotes a deep-horizon sacrifice (depth >= 10) to genius even without prior', () => {
    const res = classifyProMove({
      fenBefore: OPERA_BEFORE_NXB5,
      playedUci: 'c3b5',
      prevUci: 'b7b5',
      prevEpLoss: 0.16,
      prevWasOppError: true,
      epBeforeOppMoverPov: 0.25,
      isBook: false,
      isForced: false,
      bestMoveUci: 'c3b5',
      topPvs: [makePv('c3b5', 0.84), makePv('c4e2', 0.52)],
      bestEpMover: 0.84,
      playedEpMover: 0.84,
      epLoss: 0,
      mateBeforeMover: null,
      mateAfterMover: null,
      sacrifice: KNIGHT_SAC,
      policyPrior: null,
      firstDepthBest: 11,
      phase: 'middlegame',
    });
    expect(res.cls).toBe('genius');
  });

  it('promotes a major rook/queen sacrifice with <=8% prior to genius', () => {
    const res = classifyProMove({
      fenBefore: OPERA_BEFORE_NXB5,
      playedUci: 'c3b5',
      prevUci: 'b7b5',
      prevEpLoss: 0.16,
      prevWasOppError: true,
      epBeforeOppMoverPov: 0.25,
      isBook: false,
      isForced: false,
      bestMoveUci: 'c3b5',
      topPvs: [makePv('c3b5', 0.82), makePv('c4e2', 0.6)],
      bestEpMover: 0.82,
      playedEpMover: 0.82,
      epLoss: 0,
      mateBeforeMover: null,
      mateAfterMover: null,
      sacrifice: { ...KNIGHT_SAC, piece: 'R', value: 5 },
      policyPrior: 0.06,
      firstDepthBest: 5,
      phase: 'middlegame',
    });
    expect(res.cls).toBe('genius');
  });

  it('distinguishes genius vs brilliant in Coach Mode (Maia-3 gate)', () => {
    expect(
      classifyHumanMove({
        deltaEP: 0.004,
        sharpness: 0.24,
        pHumanPlayed: 0.018,
        matchesHumanBest: false,
        sacrificeOrTacticMotif: true,
        isSacrifice: true,
        throwsAwayForcedMate: false,
        opponentBlunderedPrevious: false,
      }),
    ).toBe('genius');

    // Non-sacrifice tactic stays brilliant
    expect(
      classifyHumanMove({
        deltaEP: 0.004,
        sharpness: 0.24,
        pHumanPlayed: 0.018,
        matchesHumanBest: false,
        sacrificeOrTacticMotif: true,
        isSacrifice: false,
        throwsAwayForcedMate: false,
        opponentBlunderedPrevious: false,
      }),
    ).toBe('brilliant');

    // Higher probability sacrifice stays brilliant
    expect(
      classifyHumanMove({
        deltaEP: 0.004,
        sharpness: 0.24,
        pHumanPlayed: 0.06,
        matchesHumanBest: false,
        sacrificeOrTacticMotif: true,
        isSacrifice: true,
        throwsAwayForcedMate: false,
        opponentBlunderedPrevious: false,
      }),
    ).toBe('brilliant');
  });
});
