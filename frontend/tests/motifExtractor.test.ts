import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { extractMotifs, isSacrificeOrTacticMotif } from '../src/humanReview/motifExtractor';
import type { MoveRef } from '../src/humanReview/types';

function afterFen(before: string, uci: string): string {
  const chess = new Chess(before);
  const mv = chess.move({
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length > 4 ? uci.slice(4, 5) : undefined,
  });
  return mv.after;
}

function moveRef(before: string, uci: string, san?: string): MoveRef {
  const chess = new Chess(before);
  const mv = chess.move({
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length > 4 ? uci.slice(4, 5) : undefined,
  });
  return {
    uci,
    san: san ?? mv.san,
    from: mv.from,
    to: mv.to,
    promotion: mv.promotion,
    piece: mv.piece,
    captured: mv.captured,
  };
}

describe('deterministic motif extraction', () => {
  it('detects checkmate and back-rank threat (back-rank mate)', () => {
    const before = '6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1';
    const after = afterFen(before, 'e1e8');
    const played = moveRef(before, 'e1e8');
    expect(played.san).toBe('Re8#');
    const result = extractMotifs({
      fenBefore: before,
      fenAfter: after,
      played,
    });
    expect(result.tags).toContain('checkmate');
    expect(result.tags).toContain('back_rank_threat');
    const mateHit = result.hits.find((h) => h.type === 'checkmate');
    expect(mateHit?.squares[0]).toBe('g8');
    expect(mateHit?.squares).toContain('e8');
    const br = result.hits.find((h) => h.type === 'back_rank_threat');
    expect(br?.squares).toEqual(['g8', 'e8']);
    expect(isSacrificeOrTacticMotif(result.tags)).toBe(true);
  });

  it('detects a knight fork on king and rook', () => {
    const before = '2r1k3/8/8/1N6/8/8/8/4K3 w - - 0 1';
    const after = afterFen(before, 'b5d6');
    const played = moveRef(before, 'b5d6');
    expect(played.san).toBe('Nd6+');
    const result = extractMotifs({ fenBefore: before, fenAfter: after, played });
    expect(result.tags).toContain('fork');
    const fork = result.hits.find((h) => h.type === 'fork');
    expect(fork?.squares[0]).toBe('d6');
    expect(fork?.squares).toEqual(expect.arrayContaining(['c8', 'e8']));
    expect(fork?.side).toBe('w');
  });

  it('detects an absolute pin through the moved bishop', () => {
    const before = '6k1/5n2/8/8/8/8/4B3/4K3 w - - 0 1';
    const after = afterFen(before, 'e2c4');
    const played = moveRef(before, 'e2c4');
    const result = extractMotifs({ fenBefore: before, fenAfter: after, played });
    expect(result.tags).toContain('pin');
    const pin = result.hits.find((h) => h.type === 'pin');
    expect(pin?.squares).toEqual(['c4', 'f7', 'g8']);
    expect(pin?.side).toBe('w');
  });

  it('detects a hanging piece left on a3', () => {
    const before = '4k3/8/8/8/1p6/8/8/1N2K3 w - - 0 1';
    const after = afterFen(before, 'b1a3');
    const played = moveRef(before, 'b1a3');
    const result = extractMotifs({
      fenBefore: before,
      fenAfter: after,
      played,
      refutationUci: ['b4a3'],
    });
    expect(result.tags).toContain('hanging_piece');
    const hanging = result.hits.find((h) => h.type === 'hanging_piece');
    expect(hanging?.squares).toEqual(['b4', 'a3']);
    expect(hanging?.side).toBe('b');
    expect(result.tags).toContain('sacrifice');
  });

  it('detects a discovered attack opened by the moved knight', () => {
    const before = '4q2k/8/8/8/8/8/4N3/4RK2 w - - 0 1';
    const after = afterFen(before, 'e2d4');
    const played = moveRef(before, 'e2d4');
    const result = extractMotifs({
      fenBefore: before,
      fenAfter: after,
      played,
      refutationUci: [],
    });
    expect(result.tags).toContain('discovered_attack');
    const hit = result.hits.find((h) => h.type === 'discovered_attack');
    expect(hit?.squares).toEqual(['e1', 'e2', 'e8']);
  });

  it('flags missed_mate only when the forced mate disappears', () => {
    const before = '6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1';
    const after = afterFen(before, 'e1e2');
    const played = moveRef(before, 'e1e2');
    const missed = extractMotifs({
      fenBefore: before,
      fenAfter: after,
      played,
      forcedMateBefore: 1,
      forcedMateAfterForMover: null,
    });
    expect(missed.tags).toContain('missed_mate');
    const kept = extractMotifs({
      fenBefore: before,
      fenAfter: after,
      played,
      forcedMateBefore: 1,
      forcedMateAfterForMover: 3,
    });
    expect(kept.tags).not.toContain('missed_mate');
  });

  it('detects an overloaded defender newly created after the move', () => {
    const before = '7k/8/7p/4p1B1/3N4/8/7N/7K w - - 0 1';
    const after = '7k/8/7p/4p1B1/3N4/5N2/8/7K b - - 1 1';
    const played: MoveRef = {
      uci: 'h2f3',
      san: 'Nf3',
      from: 'h2',
      to: 'f3',
      piece: 'n',
    };
    const result = extractMotifs({
      fenBefore: before,
      fenAfter: after,
      played,
    });
    expect(result.tags).toContain('overloaded_defender');
    const hit = result.hits.find((h) => h.type === 'overloaded_defender');
    expect(hit?.squares[0]).toBe('f3');
    expect(hit?.squares).toEqual(expect.arrayContaining(['d4', 'g5']));
  });
});
