import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  buildProOverlays,
  DEFAULT_PRO_OVERLAY_TOGGLES,
} from '../src/engine/proOverlays';
import type { EvalSnapshot, MoveReview, PVLine } from '../src/types';

function makeEval(cp: number | null, mate: number | null = null, ep_white = 0.5): EvalSnapshot {
  return {
    cp,
    mate,
    wdl_w: null,
    wdl_d: null,
    wdl_l: null,
    ep_white,
    depth: 18,
    seldepth: 22,
    nodes: 100000,
    nps: 50000,
    source: 'stockfish',
  };
}

function makeMove(overrides: Partial<MoveReview> & { fen_before: string; uci: string; san: string }): MoveReview {
  const ch = new Chess(overrides.fen_before);
  const mv = ch.move(overrides.san);
  if (!mv) throw new Error(`Invalid SAN ${overrides.san} on ${overrides.fen_before}`);
  return {
    ply: overrides.ply ?? 1,
    move_number: overrides.move_number ?? 1,
    color: mv.color === 'w' ? 'white' : 'black',
    san: overrides.san,
    uci: overrides.uci,
    from_sq: mv.from,
    to_sq: mv.to,
    fen_before: overrides.fen_before,
    fen_after: ch.fen(),
    phase: 'middlegame',
    is_book: false,
    is_forced: false,
    opening_eco: null,
    opening_name: null,
    eval_before: overrides.eval_before ?? makeEval(20, null, 0.52),
    eval_after: overrides.eval_after ?? makeEval(20, null, 0.52),
    best_move_uci: overrides.best_move_uci ?? overrides.uci,
    best_move_san: overrides.best_move_san ?? overrides.san,
    threat_uci: overrides.threat_uci ?? null,
    threat_san: overrides.threat_san ?? null,
    top_pvs: overrides.top_pvs ?? [],
    played_ep_mover: 0.52,
    best_ep_mover: 0.52,
    ep_loss: 0,
    cp_loss: 0,
    classification: overrides.classification ?? 'best',
    secondary_flags: [],
    classification_reason: 'test',
    sacrifice: overrides.sacrifice ?? null,
    motifs: overrides.motifs ?? [],
    clock_seconds: null,
    time_spent_seconds: null,
    caps_move_accuracy: 100,
    lichess_move_accuracy: 100,
    is_key_moment: false,
    is_puzzle_candidate: false,
    coach_comment: '',
    verified_pass: 3,
  };
}

const OPERA_MOVES = [
  'e4', 'e5', 'Nf3', 'd6', 'd4', 'Bg4', 'dxe5', 'Bxf3', 'Qxf3', 'dxe5',
  'Bc4', 'Nf6', 'Qb3', 'Qe7', 'Nc3', 'c6', 'Bg5', 'b5', 'Nxb5', 'cxb5',
  'Bxb5+', 'Nbd7', 'O-O-O', 'Rd8', 'Rxd7', 'Rxd7', 'Rd1', 'Qe6',
  'Bxd7+', 'Nxd7', 'Qb8+', 'Nxb8', 'Rd8#',
];

function fenBeforePly(plyIndex: number): { fen: string; san: string; uci: string } {
  const ch = new Chess();
  for (let i = 0; i < plyIndex; i++) ch.move(OPERA_MOVES[i]);
  const fen = ch.fen();
  const mv = ch.move(OPERA_MOVES[plyIndex]);
  return { fen, san: mv.san, uci: `${mv.from}${mv.to}${mv.promotion || ''}` };
}

describe('buildProOverlays', () => {
  it('renders full checkmate cage and escape control ticks on Opera Game 17. Rd8#', () => {
    const info = fenBeforePly(OPERA_MOVES.length - 1);
    const mv = makeMove({
      fen_before: info.fen,
      san: info.san,
      uci: info.uci,
      ply: 33,
      move_number: 17,
      eval_after: makeEval(null, 0, 1.0),
      classification: 'best',
    });
    const out = buildProOverlays({
      move: mv,
      fen: mv.fen_after,
      showAll: true,
      toggles: DEFAULT_PRO_OVERLAY_TOGGLES,
    });
    expect(out.model.mode).toBe('checkmate-cage');
    expect(out.model.tints.some((t) => t.kind === 'mated-king' && t.square === 'e8')).toBe(true);
    expect(out.model.arrows.some((a) => a.kind === 'check' && a.from === 'd8' && a.to === 'e8')).toBe(true);
    expect(out.escapeTicks.length).toBeGreaterThan(0);
    expect(out.legend.some((l) => l.label.includes('Mate cage'))).toBe(true);
  });

  it('adds a light check cage on non-mate checks like 11. Bxb5+', () => {
    const info = fenBeforePly(20); // 11. Bxb5+
    const mv = makeMove({
      fen_before: info.fen,
      san: info.san,
      uci: info.uci,
      ply: 21,
      move_number: 11,
      classification: 'great',
    });
    const out = buildProOverlays({
      move: mv,
      fen: mv.fen_after,
      showAll: true,
      toggles: DEFAULT_PRO_OVERLAY_TOGGLES,
    });
    expect(out.model.mode).toBe('checkmate-cage');
    expect(out.modeLabel).toBe('Check cage');
    expect(out.model.arrows.some((a) => a.kind === 'check' && a.from === 'b5' && a.to === 'e8')).toBe(true);
  });

  it('adds a gold sacrifice corner box on 10. Nxb5!!', () => {
    const info = fenBeforePly(18); // 10. Nxb5
    const mv = makeMove({
      fen_before: info.fen,
      san: info.san,
      uci: info.uci,
      ply: 19,
      move_number: 10,
      classification: 'brilliant',
      sacrifice: {
        piece: 'N',
        square: 'b5',
        value: 3,
        is_direct_offer: true,
        is_en_prise_offer: true,
        opponent_capture_uci: 'c6b5',
        opponent_capture_san: 'cxb5',
        see_loss: 2,
        accept_ep_mover: 0.9,
        accept_depth: 18,
        reason: 'test',
      },
    });
    const out = buildProOverlays({
      move: mv,
      fen: mv.fen_after,
      showAll: true,
      toggles: DEFAULT_PRO_OVERLAY_TOGGLES,
    });
    expect(out.boxes.some((b) => b.kind === 'sacrifice' && b.square === 'b5')).toBe(true);
    expect(out.legend.some((l) => l.label.includes('Sacrifice on b5'))).toBe(true);
  });

  it('builds a numbered 1-2-3 better line and threat arrow on blunders', () => {
    const info = fenBeforePly(5); // 3... Bg4
    const topPv: PVLine = {
      rank: 1,
      uci: 'e5d4',
      san: 'exd4',
      cp: 30,
      mate: null,
      wdl_w: null,
      wdl_d: null,
      wdl_l: null,
      ep_mover: 0.5,
      pv_uci: ['e5d4', 'f3d4', 'b8c6'],
      pv_san: ['exd4', 'Nxd4', 'Nc6'],
      depth: 18,
      nodes: 120000,
    };
    const mv = makeMove({
      fen_before: info.fen,
      san: info.san,
      uci: info.uci,
      ply: 6,
      move_number: 3,
      classification: 'blunder',
      best_move_uci: 'e5d4',
      best_move_san: 'exd4',
      threat_uci: 'd4e5',
      threat_san: 'dxe5',
      top_pvs: [topPv],
    });
    const out = buildProOverlays({
      move: mv,
      fen: mv.fen_after,
      showAll: true,
      toggles: DEFAULT_PRO_OVERLAY_TOGGLES,
    });
    expect(out.model.mode).toBe('punishment-trio');
    expect(out.sequence.map((s) => s.step)).toEqual([1, 2, 3]);
    expect(out.model.arrows.some((a) => a.kind === 'refutation' && a.from === 'd4' && a.to === 'e5')).toBe(true);
    expect(out.legend.some((l) => l.label.includes('Better line'))).toBe(true);
  });

  it('shows live 1-2-3-4 PV sequence when hovering a PV line', () => {
    const pv: PVLine = {
      rank: 1,
      uci: 'e2e4',
      san: 'e4',
      cp: 35,
      mate: null,
      wdl_w: null,
      wdl_d: null,
      wdl_l: null,
      ep_mover: 0.53,
      pv_uci: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'],
      pv_san: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'],
      depth: 20,
      nodes: 500000,
    };
    const out = buildProOverlays({
      move: null,
      fen: new Chess().fen(),
      showAll: true,
      toggles: DEFAULT_PRO_OVERLAY_TOGGLES,
      hoverPvLine: pv,
    });
    expect(out.modeLabel).toBe('PV sequence');
    expect(out.sequence).toHaveLength(4);
    expect(out.sequence[0].side).toBe('mover');
    expect(out.sequence[1].side).toBe('reply');
    expect(out.boxes.some((b) => b.kind === 'destination' && b.square === 'c6')).toBe(true);
  });

  it('suppresses all spoiler boxes, cages, and lines during unsolved Retry puzzles', () => {
    const info = fenBeforePly(OPERA_MOVES.length - 1);
    const mv = makeMove({
      fen_before: info.fen,
      san: info.san,
      uci: info.uci,
      ply: 33,
      move_number: 17,
      classification: 'blunder',
      best_move_uci: 'd1d8',
      threat_uci: 'e6e8',
    });
    const out = buildProOverlays({
      move: mv,
      fen: mv.fen_after,
      showAll: true,
      toggles: DEFAULT_PRO_OVERLAY_TOGGLES,
      isPuzzleUnsolved: true,
      hoverPvLine: {
        rank: 1,
        uci: 'e2e4',
        san: 'e4',
        cp: 35,
        mate: null,
        wdl_w: null,
        wdl_d: null,
        wdl_l: null,
        ep_mover: 0.53,
        pv_uci: ['e2e4', 'e7e5'],
        pv_san: ['e4', 'e5'],
        depth: 18,
        nodes: 1000,
      },
    });
    expect(out.model.arrows).toHaveLength(0);
    expect(out.boxes).toHaveLength(0);
    expect(out.escapeTicks).toHaveLength(0);
    expect(out.sequence).toHaveLength(0);
    expect(out.legend).toHaveLength(0);
  });
});
