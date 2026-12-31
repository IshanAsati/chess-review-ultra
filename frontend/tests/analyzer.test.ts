import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  analyzeGame,
  parsePgn,
  type AnalysisHealth,
  type AnalysisProgress,
  type EngineClient,
  type PolicyClient,
} from '../src/humanReview/analyzer';
import type {
  Color,
  EngineAnalysis,
  EngineLine,
  PlyReport,
  PolicyResult,
  RawScore,
} from '../src/humanReview/types';

const PGN = `[Event "Fake client test"]
[White "White"]
[Black "Black"]
[Result "*"]

1. e4 e5 2. Qh5 Nc6 *`;

function legalUcis(fen: string): string[] {
  return new Chess(fen)
    .moves({ verbose: true })
    .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
}

function line(uci: string, cp: number, multipv: number): EngineLine {
  const score: RawScore = { type: 'cp', value: cp };
  return { multipv, uci, pvUci: [uci], score };
}

function analysis(
  fen: string,
  pairs: Array<[string, number]>,
): EngineAnalysis {
  const sideToMove: Color = fen.split(' ')[1] === 'b' ? 'b' : 'w';
  return {
    fen,
    sideToMove,
    lines: pairs.map(([uci, cp], i) => line(uci, cp, i + 1)),
    nodes: 60000,
  };
}

class FakeEngine implements EngineClient {
  calls: Array<{ fen: string; multiPv: number; nodes: number }> = [];
  disposed = false;
  constructor(private readonly map: Map<string, EngineAnalysis>) {}
  async init() {
    return { uciok: true };
  }
  async search(fen: string, opts: { multiPv: number; nodes: number }) {
    this.calls.push({ fen, multiPv: opts.multiPv, nodes: opts.nodes });
    const found = this.map.get(fen);
    if (!found) throw new Error(`No fake analysis for ${fen}`);
    return found;
  }
  dispose() {
    this.disposed = true;
  }
}

class FakePolicy implements PolicyClient {
  calls: string[] = [];
  disposed = false;
  async init() {
    return { provider: 'heuristic-fallback' as const, crossOriginIsolated: false };
  }
  async policy(fen: string, _elo: number, legalMoves: string[]): Promise<PolicyResult> {
    this.calls.push(fen);
    const probs: Record<string, number> = {};
    if (legalMoves.length === 0) return { probabilities: {}, source: 'heuristic-fallback' };
    const p = 1 / legalMoves.length;
    for (const uci of legalMoves) probs[uci] = p;
    return { probabilities: probs, source: 'heuristic-fallback' };
  }
  dispose() {
    this.disposed = true;
  }
}

describe('two-pass analyzer orchestration (fake clients)', () => {
  it('streams pass 1, deep-verifies critical plies at 300k/MultiPV5, and classifies a blunder', async () => {
    const parsed = parsePgn(PGN);
    expect(parsed.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Qh5', 'Nc6']);
    const [f0, f1, f2, f3, f4] = parsed.fens;

    const map = new Map<string, EngineAnalysis>();
    map.set(f0, analysis(f0, [
      ['e2e4', 20],
      ['d2d4', 15],
      ['g1f3', 10],
    ]));
    map.set(f1, analysis(f1, [
      ['e7e5', 0],
      ['c7c5', -5],
      ['e7e6', -10],
    ]));
    map.set(f2, analysis(f2, [
      ['g1f3', 20],
      ['d2d4', 15],
      ['f1c4', 10],
    ]));
    map.set(f3, analysis(f3, [
      ['b8c6', 800],
      ['g8f6', 780],
      ['f8c5', 760],
    ]));
    const f4First = legalUcis(f4)[0];
    map.set(f4, analysis(f4, [[f4First, -800]]));

    const engine = new FakeEngine(map);
    const policy = new FakePolicy();
    const streamed: PlyReport[] = [];
    const updated: PlyReport[] = [];
    const progress: AnalysisProgress[] = [];
    const healthEvents: AnalysisHealth[] = [];

    const result = await analyzeGame({
      pgn: PGN,
      playerColor: 'w',
      playerElo: 1500,
      engineFactory: () => engine,
      policyFactory: () => policy,
      maxNodesPass1: 60000,
      maxNodesPass2: 300000,
      onPly: (r) => streamed.push(r),
      onPlyUpdate: (r) => updated.push(r),
      onProgress: (p) => progress.push(p),
      onHealth: (h) => healthEvents.push(h),
    });

    expect(result.reports).toHaveLength(4);
    expect(streamed).toHaveLength(4);
    expect(streamed.every((r) => r.pass === 1)).toBe(true);

    // Book plies skip policy inference; Qh5 is the only non-book ply here.
    expect(policy.calls).toEqual([f2]);

    // Pass 1 searches all 5 positions at 60k / MultiPV 3.
    const pass1Calls = engine.calls.filter((c) => c.nodes === 60000);
    expect(pass1Calls).toHaveLength(5);
    expect(pass1Calls.every((c) => c.multiPv === 3)).toBe(true);

    // Pass 2 deep-verifies the flagged Qh5 ply with 300k / MultiPV 5.
    const deepCalls = engine.calls.filter((c) => c.nodes === 300000);
    expect(deepCalls.length).toBeGreaterThanOrEqual(1);
    expect(deepCalls.every((c) => c.multiPv === 5)).toBe(true);
    expect(deepCalls.some((c) => c.fen === f2)).toBe(true);

    // Deep report replaces the streamed one for ply 3.
    expect(updated.some((r) => r.ply === 3 && r.pass === 2 && r.critical)).toBe(true);
    expect(progress.some((p) => p.stage === 'sweep')).toBe(true);
    expect(progress.some((p) => p.stage === 'deep' && p.pass === 2)).toBe(true);
    expect(progress.some((p) => p.stage === 'done')).toBe(true);

    const qh5 = result.reports[2];
    expect(qh5.played.san).toBe('Qh5');
    expect(qh5.isBook).toBe(false);
    expect(qh5.deltaEP).toBeGreaterThan(0.4);
    expect(qh5.classification).toBe('blunder');
    expect(qh5.critical).toBe(true);
    expect(qh5.pass).toBe(2);
    expect(qh5.humanBestMove?.san).toBe('Nf3');
    expect(qh5.engineBestMove?.san).toBe('Nf3');
    expect(qh5.refutationPV[0]).toBe('Nc6');
    expect(qh5.factPacket).toMatchObject({
      playedMove: 'Qh5',
      humanBestMove: 'Nf3',
      engineBestMove: 'Nf3',
      playerElo: 1500,
      classification: 'blunder',
    });
    expect(qh5.factPacket.refutationPV[0]).toBe('Nc6');
    expect(qh5.coachText).toContain('Qh5');

    expect(result.turningPoints.map((r) => r.played.san)).toEqual(['Qh5']);
    expect(result.diagnosis.length).toBeGreaterThan(10);
    expect(Number.isFinite(result.accuracy.overall)).toBe(true);
    expect(result.accuracy.overall).toBeGreaterThan(0);
    expect(result.accuracy.middlegame).toBeNull();
    expect(result.health.stockfishUciok).toBe(true);
    expect(result.health.policyProvider).toBe('heuristic-fallback');
    expect(healthEvents.length).toBeGreaterThan(0);
    expect(result.headers.Event).toBe('Fake client test');
    expect(engine.disposed).toBe(true);
    expect(policy.disposed).toBe(true);
  });

  it('supports aborting an analysis', async () => {
    const controller = new AbortController();
    controller.abort();
    const engine = new FakeEngine(new Map());
    const policy = new FakePolicy();
    await expect(
      analyzeGame({
        pgn: PGN,
        playerColor: 'w',
        playerElo: 1200,
        engineFactory: () => engine,
        policyFactory: () => policy,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/aborted/i);
  });

  it('rejects malformed or empty PGNs', () => {
    expect(() => parsePgn('not a pgn at all')).toThrow(/Invalid PGN|no moves/i);
    expect(() => parsePgn('')).toThrow(/Invalid PGN|no moves/i);
  });
});
