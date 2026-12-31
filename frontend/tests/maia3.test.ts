import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  encodeMaia3History,
  getMaia3Vocab,
  MAIA3_CHANNELS,
  MAIA3_HISTORY_CHANNELS,
  MAIA3_VOCAB_SIZE,
  mirrorMove,
  mirrorSquare,
  softmaxLegalMoves,
  softmaxWdl,
  tokenizeMaia3Board,
} from '../src/humanReview/maia3';

describe('Maia-3 encoding parity', () => {
  it('builds the exact 4352-move vocabulary matching CSSLab/maia3', () => {
    const { moves, moveToIdx } = getMaia3Vocab();
    expect(moves.length).toBe(MAIA3_VOCAB_SIZE);
    expect(moveToIdx.size).toBe(MAIA3_VOCAB_SIZE);
    expect(moves[0]).toBe('a1a1');
    expect(moves[1]).toBe('a1b1');
    expect(moves[8]).toBe('a1a2');
    expect(moves[4095]).toBe('h8h8');
    expect(moves[4096]).toBe('a7a8q');
    expect(moves[4351]).toBe('h7h8n');
  });

  it('mirrors squares and promotion moves cleanly for Black', () => {
    expect(mirrorSquare('a1')).toBe('a8');
    expect(mirrorSquare('e7')).toBe('e2');
    expect(mirrorMove('e7e5')).toBe('e2e4');
    expect(mirrorMove('a2a1q')).toBe('a7a8q');
    expect(mirrorMove('g8f6')).toBe('g1f3');
  });

  it('tokenizes startpos identically from White and mirrored Black perspectives', () => {
    const startFen = new Chess().fen();
    const wTok = tokenizeMaia3Board(startFen);
    // White rook a1 -> sq 0, channel 3
    expect(wTok[0 * MAIA3_CHANNELS + 3]).toBe(1);
    // White king e1 -> sq 4, channel 5
    expect(wTok[4 * MAIA3_CHANNELS + 5]).toBe(1);
    // Black pawn e7 -> sq 6*8+4=52, channel 6
    expect(wTok[52 * MAIA3_CHANNELS + 6]).toBe(1);
    // Black rook h8 -> sq 63, channel 9
    expect(wTok[63 * MAIA3_CHANNELS + 9]).toBe(1);

    const ch = new Chess();
    ch.move('e4');
    const bTok = tokenizeMaia3Board(ch.fen());
    // Mirrored: Black king e8 -> sq 4, channel 5 (mover king!)
    expect(bTok[4 * MAIA3_CHANNELS + 5]).toBe(1);
    // Mirrored: White pawn moved to e4 -> mirrored rank 5, e5 -> sq 4*8+4=36, channel 6 (opponent pawn!)
    expect(bTok[36 * MAIA3_CHANNELS + 6]).toBe(1);
    // Mirrored: White e2 is now empty -> e7 (sq 52) has zero
    expect(bTok[52 * MAIA3_CHANNELS + 6]).toBe(0);
  });

  it('stacks history oldest-first with front-padding and per-slot mirroring', () => {
    const ch = new Chess();
    const fen0 = ch.fen();
    ch.move('e4');
    const fen1 = ch.fen();
    const h = encodeMaia3History([fen0], fen1);
    expect(h.length).toBe(64 * MAIA3_HISTORY_CHANNELS);

    const slot0 = tokenizeMaia3Board(fen0);
    const slot7 = tokenizeMaia3Board(fen1);
    // Front-padded slots 0..6 equal earliest position fen0
    for (let sq = 0; sq < 64; sq++) {
      expect(h[sq * MAIA3_HISTORY_CHANNELS + 0 * 12 + 3]).toBe(slot0[sq * 12 + 3]);
      expect(h[sq * MAIA3_HISTORY_CHANNELS + 6 * 12 + 3]).toBe(slot0[sq * 12 + 3]);
      // Current slot 7 equals fen1 (Black's own mirrored perspective)
      expect(h[sq * MAIA3_HISTORY_CHANNELS + 7 * 12 + 6]).toBe(slot7[sq * 12 + 6]);
    }
  });

  it('masks softmax strictly to legal moves and handles Black promotions', () => {
    const { moveToIdx } = getMaia3Vocab();
    const logits = new Float32Array(MAIA3_VOCAB_SIZE);
    const promoFen = '4k3/8/8/8/8/8/p7/4K3 b - - 0 1';
    const qIdx = moveToIdx.get('a7a8q')!; // mirrored a2a1q
    logits[qIdx] = 5.0;
    // Set huge logit on illegal move to confirm masking
    logits[moveToIdx.get('h7h8q')!] = 100.0;

    const { probabilities, topMove } = softmaxLegalMoves(
      logits,
      promoFen,
      ['a2a1q', 'a2a1r', 'e8f8'],
      moveToIdx,
    );
    expect(topMove).toBe('a2a1q');
    expect(probabilities['h7h8q']).toBeUndefined();
    const sum = Object.values(probabilities).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 5);
  });

  it('computes normalized [loss, draw, win] value probabilities', () => {
    const wdl = softmaxWdl([0, 0, 2]);
    expect(wdl.loss + wdl.draw + wdl.win).toBeCloseTo(1.0, 5);
    expect(wdl.win).toBeGreaterThan(wdl.draw);
    expect(wdl.draw).toBeCloseTo(wdl.loss, 5);
  });
});
