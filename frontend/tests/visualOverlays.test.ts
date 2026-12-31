import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  PALETTE,
  applyOverlayToggles,
  buildOverlayModel,
  computeCheckmateCage,
  computePunishmentTrio,
  computeTacticalGeometry,
  squareToCenter,
} from '../src/humanReview/visualOverlays';

function afterFen(before: string, uci: string): string {
  const chess = new Chess(before);
  const mv = chess.move({
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length > 4 ? uci.slice(4, 5) : undefined,
  });
  return mv.after;
}

describe('Checkmate Cage', () => {
  it('shows checker arrow, blocked friendly squares, and attacks through the king (back-rank mate)', () => {
    const after = afterFen('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1', 'e1e8');
    const cage = computeCheckmateCage(after);
    expect(cage).not.toBeNull();
    expect(cage?.mode).toBe('checkmate-cage');

    const check = cage?.arrows.find((a) => a.kind === 'check');
    expect(check).toMatchObject({ from: 'e8', to: 'g8', color: PALETTE.check });
    expect((check?.width ?? 0)).toBeGreaterThanOrEqual(0.12);

    for (const sq of ['f7', 'g7', 'h7']) {
      expect(cage?.tints.find((t) => t.kind === 'blocked' && t.square === sq)).toBeTruthy();
    }
    // Rook covers h8 once the mated king's own square is vacated.
    expect(
      cage?.arrows.find((a) => a.kind === 'cage-attack' && a.from === 'e8' && a.to === 'h8'),
    ).toBeTruthy();
    expect(
      cage?.arrows.find((a) => a.kind === 'cage-attack' && a.from === 'e8' && a.to === 'f8'),
    ).toBeTruthy();
    expect(cage?.arrows.some((a) => a.kind === 'cage-defender')).toBe(false);
  });

  it('shows dashed defender arrows when the checker is adjacent and defended', () => {
    const fen = '7k/6Qp/8/8/8/8/1B6/7K b - - 0 1';
    expect(new Chess(fen).isCheckmate()).toBe(true);
    const cage = computeCheckmateCage(fen);
    expect(cage).not.toBeNull();

    expect(cage?.arrows.find((a) => a.kind === 'check' && a.from === 'g7' && a.to === 'h8')).toBeTruthy();
    expect(
      cage?.arrows.find((a) => a.kind === 'cage-attack' && a.from === 'g7' && a.to === 'g8'),
    ).toBeTruthy();
    expect(cage?.tints.find((t) => t.kind === 'blocked' && t.square === 'h7')).toBeTruthy();
    const defender = cage?.arrows.find(
      (a) => a.kind === 'cage-defender' && a.from === 'b2' && a.to === 'g7',
    );
    expect(defender).toMatchObject({ dashed: true, color: PALETTE.cageDefender });
  });

  it('returns null for non-checkmate positions', () => {
    expect(computeCheckmateCage('4k3/8/8/8/8/8/8/4K3 w - - 0 1')).toBeNull();
  });
});

describe('Blunder Punishment Trio', () => {
  it('renders played (red), pulsing refutation (orange), and best (green) arrows', () => {
    const trio = computePunishmentTrio({
      playedUci: 'b1a3',
      refutationUci: 'b4a3',
      humanBestUci: 'b1c3',
    });
    const played = trio.arrows.find((a) => a.kind === 'played');
    const refutation = trio.arrows.find((a) => a.kind === 'refutation');
    const best = trio.arrows.find((a) => a.kind === 'best');
    expect(played).toMatchObject({ from: 'b1', to: 'a3', color: PALETTE.played, layer: 'base' });
    expect(refutation).toMatchObject({
      from: 'b4',
      to: 'a3',
      color: PALETTE.refutation,
      pulsing: true,
      layer: 'threats',
    });
    expect(best).toMatchObject({
      from: 'b1',
      to: 'c3',
      color: PALETTE.best,
      layer: 'best',
    });
  });

  it('builds the automatic punishment-trio mode for blunders and respects layer toggles', () => {
    const before = '4k3/8/8/8/1p6/8/8/1N2K3 w - - 0 1';
    const after = afterFen(before, 'b1a3');
    const model = buildOverlayModel({
      fenAfter: after,
      playedUci: 'b1a3',
      classification: 'blunder',
      motifHits: [{ type: 'hanging_piece', squares: ['b4', 'a3'], side: 'b' }],
      refutationUci: 'b4a3',
      humanBestUci: 'b1c3',
      deltaEP: 0.3,
    });
    expect(model.mode).toBe('punishment-trio');
    expect(model.arrows.map((a) => a.kind)).toEqual(
      expect.arrayContaining(['played', 'refutation', 'best']),
    );
    expect(model.rings.find((r) => r.square === 'a3' && r.kind === 'hanging')).toBeTruthy();

    const noThreatsNoBest = applyOverlayToggles(model, {
      cage: true,
      threats: false,
      best: false,
    });
    expect(noThreatsNoBest.arrows.some((a) => a.kind === 'played')).toBe(true);
    expect(noThreatsNoBest.arrows.some((a) => a.kind === 'refutation')).toBe(false);
    expect(noThreatsNoBest.arrows.some((a) => a.kind === 'best')).toBe(false);
    expect(noThreatsNoBest.rings.length).toBe(0);

    const allOn = applyOverlayToggles(model, { cage: true, threats: true, best: true });
    expect(allOn.arrows.some((a) => a.kind === 'refutation')).toBe(true);
    expect(allOn.arrows.some((a) => a.kind === 'best')).toBe(true);
  });
});

describe('Tactical geometry', () => {
  it('draws a continuous pin ray through attacker, pinned piece, and target', () => {
    const geo = computeTacticalGeometry([
      { type: 'pin', squares: ['c4', 'f7', 'g8'], side: 'w' },
    ]);
    const ray = geo.rays.find((r) => r.kind === 'pin');
    expect(ray?.squares).toEqual(['c4', 'f7', 'g8']);
    expect(ray?.layer).toBe('threats');
    expect(geo.rings.find((r) => r.square === 'f7' && r.kind === 'pinned')).toBeTruthy();
  });

  it('draws dual V-arrows from the forker to both targets', () => {
    const geo = computeTacticalGeometry([
      { type: 'fork', squares: ['d6', 'c8', 'e8'], side: 'w' },
    ]);
    const arms = geo.arrows.filter((a) => a.kind === 'fork');
    expect(arms).toHaveLength(2);
    expect(arms.map((a) => `${a.from}-${a.to}`).sort()).toEqual(['d6-c8', 'd6-e8']);
  });

  it('draws overloaded-defender ring and dotted guard lines', () => {
    const geo = computeTacticalGeometry([
      { type: 'overloaded_defender', squares: ['f3', 'd4', 'g5'], side: 'w' },
    ]);
    expect(geo.rings.find((r) => r.square === 'f3' && r.kind === 'overloaded')).toBeTruthy();
    const lines = geo.rays.filter((r) => r.kind === 'overload');
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.dashed)).toBe(true);
  });

  it('auto-triggers checkmate cage over tactical geometry', () => {
    const after = afterFen('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1', 'e1e8');
    const model = buildOverlayModel({
      fenAfter: after,
      playedUci: 'e1e8',
      classification: 'practical_best',
      motifHits: [],
    });
    expect(model.mode).toBe('checkmate-cage');
    expect(model.arrows.some((a) => a.kind === 'check')).toBe(true);
  });

  it('adds a best arrow for non-best non-blunder moves when humanBest differs', () => {
    const model = buildOverlayModel({
      fenAfter: '4k3/8/8/8/8/8/8/4K3 w - - 0 1',
      playedUci: 'e1d1',
      classification: 'good',
      motifHits: [],
      humanBestUci: 'e1f1',
      deltaEP: 0.06,
    });
    expect(model.arrows.find((a) => a.kind === 'best' && a.to === 'f1')).toBeTruthy();
  });
});

describe('SVG coordinate mapping', () => {
  it('maps squares correctly for both board orientations', () => {
    expect(squareToCenter('a1', 'white')).toEqual({ x: 0.5, y: 7.5 });
    expect(squareToCenter('h8', 'white')).toEqual({ x: 7.5, y: 0.5 });
    expect(squareToCenter('a1', 'black')).toEqual({ x: 7.5, y: 0.5 });
    expect(squareToCenter('h8', 'black')).toEqual({ x: 0.5, y: 7.5 });
    expect(squareToCenter('e4', 'white')).toEqual({ x: 4.5, y: 4.5 });
  });
});
