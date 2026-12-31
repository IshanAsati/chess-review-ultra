import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { computeHeuristicPolicy } from '../src/humanReview/humanPolicy';

describe('heuristic human policy fallback', () => {
  it('returns a normalized probability for every legal move', () => {
    const fen = new Chess().fen();
    const legal = new Chess(fen)
      .moves({ verbose: true })
      .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
    const probs = computeHeuristicPolicy(fen, 1200);
    expect(Object.keys(probs).sort()).toEqual([...legal].sort());
    const values = Object.values(probs);
    expect(values.every((p) => Number.isFinite(p) && p >= 0 && p <= 1)).toBe(true);
    expect(values.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });

  it('is deterministic and sharper at higher Elo', () => {
    const fen = new Chess().fen();
    const low = computeHeuristicPolicy(fen, 600);
    const high = computeHeuristicPolicy(fen, 2400);
    expect(computeHeuristicPolicy(fen, 600)).toEqual(low);
    const maxLow = Math.max(...Object.values(low));
    const maxHigh = Math.max(...Object.values(high));
    expect(maxHigh).toBeGreaterThan(maxLow);
  });

  it('assigns a lone legal move probability 1', () => {
    const fen = '7k/8/8/8/8/8/6q1/7K w - - 0 1';
    const legal = new Chess(fen)
      .moves({ verbose: true })
      .map((m) => `${m.from}${m.to}`);
    expect(legal).toEqual(['h1g2']);
    const probs = computeHeuristicPolicy(fen, 1000);
    expect(probs).toEqual({ h1g2: 1 });
  });
});
