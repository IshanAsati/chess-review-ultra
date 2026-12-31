// V2 evaluation math calibrated against real Chess.com Game Reviews (100% browser-native).

import { Chess } from 'chess.js';
import type {
  BiasMode,
  ClockStats,
  GamePhase,
  MoveReview,
  PlayerPhaseStats,
  SkillBadge,
  SkillVerdict,
} from '../types';

export const LICHESS_K = 0.00368208;
export const CHESSCOM_V2_K = 0.0046;
export const CHESSCOM_V2_DECAY = 0.0445;
export const CHESSCOM_V2_POWER_P = -0.5;
export const CHESSCOM_V2_PM_FLOOR = 10.0;
export const CHESSCOM_V2_HW = 0.5;
export const CHESSCOM_V2_HM_FLOOR = 2.0;

const MATE_EPS = 0.0001;
export const CP_CLAMP = 1000;
export const TB_SENTINEL_ABS = 5000;

function sigmoid(x: number): number {
  if (x >= 40) return 1.0;
  if (x <= -40) return 0.0;
  return 1.0 / (1.0 + Math.exp(-x));
}

export function isTbSentinelCp(cp: number | null, mate: number | null, isTerminal = false): boolean {
  if (isTerminal || mate !== null || cp === null) return false;
  return Math.abs(cp) >= TB_SENTINEL_ABS;
}

export function formatTbLabel(cp: number): string {
  return cp > 0 ? 'TB Win' : 'TB Loss';
}

export function sanitizeCpForMath(cp: number | null): number | null {
  if (cp === null) return null;
  if (cp >= TB_SENTINEL_ABS) return 1400;
  if (cp <= -TB_SENTINEL_ABS) return -1400;
  return cp;
}

export function ratingToLogisticK(rating: number): number {
  const r = Math.max(400, Math.min(3500, rating));
  return Math.max(0.00435, Math.min(0.005, 0.0043 + 0.00022 * (r / 1000.0)));
}

export function lichessWinPctFromCp(cp: number): number {
  const c = Math.max(-CP_CLAMP, Math.min(CP_CLAMP, cp));
  return 50.0 + 50.0 * (2.0 / (1.0 + Math.exp(-LICHESS_K * c)) - 1.0);
}

export function cpOrMateToEpWhite(
  cp: number | null,
  mate: number | null,
  wdlW: number | null,
  wdlD: number | null,
  wdlL: number | null,
  biasMode: BiasMode = 'chesscom',
  avgRating = 1500
): number {
  if (mate !== null) {
    if (mate > 0) return Math.max(0.99, 1.0 - MATE_EPS * Math.min(mate, 25));
    if (mate < 0) return Math.min(0.01, MATE_EPS * Math.min(Math.abs(mate), 25));
    return 0.5;
  }
  if (cp !== null && Math.abs(cp) >= 9500) {
    return cp > 0 ? 1.0 : 0.0;
  }
  const safeCp = sanitizeCpForMath(cp);
  if (biasMode === 'engine' && wdlW !== null && wdlD !== null && wdlL !== null) {
    const total = wdlW + wdlD + wdlL;
    if (total > 0) {
      const wdlEp = (wdlW + 0.5 * wdlD) / total;
      if (safeCp === null) return wdlEp;
      const k = ratingToLogisticK(avgRating);
      const cpEp = sigmoid(k * Math.max(-1500, Math.min(1500, safeCp)));
      // Stockfish's 3600-Elo WDL saturates near ±250cp, collapsing suboptimal moves to epLoss=0 ("Best").
      // Smoothly blend into cp logistic between |wdlEp - 0.5| in [0.40, 0.48] so there is zero discontinuity.
      const dist = Math.abs(wdlEp - 0.5);
      if (dist <= 0.40) return wdlEp;
      if (dist >= 0.48) return cpEp;
      const t = (dist - 0.40) / 0.08;
      const smooth = t * t * (3 - 2 * t);
      return wdlEp * (1 - smooth) + cpEp * smooth;
    }
  }
  if (safeCp === null) return 0.5;
  if (biasMode === 'lichess') return lichessWinPctFromCp(safeCp) / 100.0;
  const k = ratingToLogisticK(avgRating);
  const c = Math.max(-1500, Math.min(1500, safeCp));
  return sigmoid(k * c);
}

export function epForMover(epWhite: number, color: 'white' | 'black'): number {
  return color === 'white' ? epWhite : 1.0 - epWhite;
}

export function scoreToDisplayCp(cp: number | null, mate: number | null): number {
  if (mate !== null) return mate > 0 ? 1000 : -1000;
  const safeCp = sanitizeCpForMath(cp);
  if (safeCp === null) return 0;
  return Math.max(-CP_CLAMP, Math.min(CP_CLAMP, safeCp));
}

export function lichessMoveAccuracy(epBeforeMover: number, epAfterMover: number): number {
  const wb = epBeforeMover * 100.0;
  const wa = epAfterMover * 100.0;
  if (wa >= wb) return 100.0;
  const raw = 103.1668 * Math.exp(-0.04354 * (wb - wa)) - 3.1669 + 1.0;
  return Math.max(0.0, Math.min(100.0, raw));
}

export function caps2MoveAccuracy(epBeforeMover: number, epAfterMover: number): number {
  const wb = epBeforeMover * 100.0;
  const wa = epAfterMover * 100.0;
  if (wa >= wb) return 100.0;
  const raw = 103.1668 * Math.exp(-CHESSCOM_V2_DECAY * (wb - wa)) - 3.1669 + 0.5;
  return Math.max(0.0, Math.min(100.0, raw));
}

function popStd(vals: number[]): number {
  const n = vals.length;
  if (n < 2) return 0.0;
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  return Math.sqrt(vals.reduce((a, x) => a + (x - mean) ** 2, 0) / n);
}

function computeWindowWeights(winPctsWhite: number[], minW: number, maxW: number): number[] {
  const n = winPctsWhite.length;
  if (n === 0) return [];
  const winSize = Math.max(2, Math.min(8, Math.round(n / 10.0)));
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let start = Math.max(0, i - Math.floor(winSize / 2));
    const end = Math.min(n, start + winSize);
    if (end - start < winSize) start = Math.max(0, end - winSize);
    out.push(Math.max(minW, Math.min(maxW, popStd(winPctsWhite.slice(start, end)))));
  }
  return out;
}

export function fisherWeight(epMover: number): number {
  const p = Math.max(0.0, Math.min(1.0, epMover));
  return Math.max(0.04, 4.0 * p * (1.0 - p));
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

export function aggregateLichessAccuracy(moveAccs: number[], moveWeights: number[]): number {
  if (moveAccs.length === 0) return 100.0;
  const wSum = moveWeights.reduce((a, b) => a + b, 0);
  const wm =
    wSum > 0
      ? moveAccs.reduce((acc, a, i) => acc + a * moveWeights[i], 0) / wSum
      : moveAccs.reduce((a, b) => a + b, 0) / moveAccs.length;
  const denom = moveAccs.reduce((acc, a) => acc + 1.0 / Math.max(a, 0.5), 0);
  const hm = denom > 0 ? moveAccs.length / denom : 0.0;
  return Math.max(0.0, Math.min(100.0, round1(0.5 * (wm + hm))));
}

export function aggregateCaps2Accuracy(moveAccs: number[], moveWeights: number[]): number {
  if (moveAccs.length === 0) return 100.0;
  const wSum = moveWeights.reduce((a, b) => a + b, 0);
  if (wSum <= 0) return round1(moveAccs.reduce((a, b) => a + b, 0) / moveAccs.length);
  // Calibrated Fisher-weighted generalized power mean (p = -0.5, floor = 10.0).
  // Validated against Backrank's 928-game Chess.com CAPS2 study & real local games:
  // avoids pure harmonic over-punishment while keeping blunders meaningful.
  const p = CHESSCOM_V2_POWER_P;
  let accSum = 0;
  for (let i = 0; i < moveAccs.length; i++) {
    const x = Math.max(CHESSCOM_V2_PM_FLOOR, moveAccs[i]);
    accSum += moveWeights[i] * Math.pow(x, p);
  }
  const pm = Math.pow(accSum / wSum, 1.0 / p);
  return Math.max(0.0, Math.min(100.0, round1(pm)));
}

export function isGarbageTimeEval(cp: number | null, mate: number | null): boolean {
  if (mate !== null) return true;
  if (cp !== null && Math.abs(cp) >= 500) return true;
  return false;
}

function scoreToVerdict(score: number, hasCatastrophic = false): SkillVerdict {
  if (hasCatastrophic && score < 62.0) return 'blunder';
  if (score >= 90.0) return 'best';
  if (score >= 80.0) return 'excellent';
  if (score >= 66.0) return 'good';
  if (score >= 52.0) return 'inaccuracy';
  if (score >= 38.0) return 'mistake';
  return 'blunder';
}

export function computeSkillBadges(moves: MoveReview[], color: 'white' | 'black'): SkillBadge[] {
  const pm = moves.filter((m) => m.color === color && !m.is_book && !m.is_forced);

  const bucketScore = (items: MoveReview[], isOpening = false): [number, number, boolean] => {
    if (items.length === 0) return [75.0, 0, false];
    let num = 0;
    let den = 0;
    let catastrophic = false;
    for (const m of items) {
      const a = m.caps_move_accuracy ?? 100.0;
      const w = isOpening ? Math.max(0.25, fisherWeight(m.best_ep_mover)) : fisherWeight(m.best_ep_mover);
      num += a * w;
      den += w;
      if (m.classification === 'blunder' && m.ep_loss >= 0.25 && !m.is_garbage_time) {
        catastrophic = true;
      }
    }
    let meanAcc = den > 0 ? num / den : 75.0;
    if (isOpening && catastrophic) {
      const blCnt = items.filter((m) => m.classification === 'blunder' && !m.is_garbage_time).length;
      meanAcc = Math.max(15.0, meanAcc - 16.0 * blCnt);
    }
    return [meanAcc, items.length, catastrophic];
  };

  const opItems = pm.filter((m) => m.phase === 'opening');
  const egActive = pm.filter((m) => m.phase === 'endgame' && !m.is_garbage_time);
  const egItems = egActive.length >= 4 ? egActive : pm.filter((m) => m.phase === 'endgame');
  const taItems = pm.filter(
    (m) =>
      !m.is_garbage_time &&
      (['genius', 'brilliant', 'great', 'tricky', 'miss', 'blunder'].includes(m.classification) ||
        (m.sharpness !== null && m.sharpness !== undefined && m.sharpness >= 22.0) ||
        m.cp_loss >= 80 ||
        m.eval_before.mate !== null ||
        (m.top_pvs.length >= 2 && m.top_pvs[0].ep_mover - m.top_pvs[1].ep_mover >= 0.08))
  );
  const taPlies = new Set(taItems.map((m) => m.ply));
  const stItems = pm.filter((m) => !m.is_garbage_time && !taPlies.has(m.ply));

  const defs: Array<['Opening' | 'Tactics' | 'Strategy' | 'Endgame', MoveReview[], boolean]> = [
    ['Opening', opItems, true],
    ['Tactics', taItems, false],
    ['Strategy', stItems, false],
    ['Endgame', egItems, false],
  ];

  return defs.map(([category, items, isOp]) => {
    const [sc, count, catFlag] = bucketScore(items, isOp);
    let verdict = scoreToVerdict(sc, isOp ? catFlag : false);
    let detail = `${Math.round(sc)}% weighted precision across ${count} moves`;
    if (count === 0) {
      verdict = 'good';
      detail = 'Not enough moves in this category.';
    }
    return { category, verdict, score: round1(sc), count, detail };
  });
}

export function computeClockStats(moves: MoveReview[], color: 'white' | 'black'): ClockStats {
  const pm = moves.filter((m) => m.color === color && !m.is_book);
  const withClk = pm.filter((m) => m.time_spent_seconds !== null && m.clock_seconds !== null);
  if (withClk.length === 0) {
    return {
      has_clocks: false,
      avg_sec_per_move: null,
      low_clock_moves: 0,
      rushed_blunders: 0,
      deep_think_blunders: 0,
      calm_accuracy: null,
      pressure_accuracy: null,
    };
  }
  const avgS = withClk.reduce((a, m) => a + (m.time_spent_seconds ?? 0), 0) / withClk.length;
  const lowMoves = withClk.filter((m) => (m.clock_seconds ?? 999) <= 30.0);
  const calmMoves = withClk.filter((m) => (m.clock_seconds ?? 999) > 30.0 && m.caps_move_accuracy !== null);
  const pressMoves = lowMoves.filter((m) => m.caps_move_accuracy !== null);

  const rushedBl = withClk.filter(
    (m) =>
      ['blunder', 'miss', 'mistake'].includes(m.classification) &&
      !m.is_garbage_time &&
      (m.time_spent_seconds ?? 999) <= 2.5
  ).length;
  const deepBl = withClk.filter(
    (m) =>
      ['blunder', 'miss', 'mistake'].includes(m.classification) &&
      !m.is_garbage_time &&
      (m.time_spent_seconds ?? 0) >= 12.0
  ).length;

  return {
    has_clocks: true,
    avg_sec_per_move: round1(avgS),
    low_clock_moves: lowMoves.length,
    rushed_blunders: rushedBl,
    deep_think_blunders: deepBl,
    calm_accuracy:
      calmMoves.length > 0
        ? round1(calmMoves.reduce((a, m) => a + (m.caps_move_accuracy ?? 0), 0) / calmMoves.length)
        : null,
    pressure_accuracy:
      pressMoves.length > 0
        ? round1(pressMoves.reduce((a, m) => a + (m.caps_move_accuracy ?? 0), 0) / pressMoves.length)
        : null,
  };
}

export function computePlayerAccuracies(
  moves: MoveReview[],
  color: 'white' | 'black',
  initialEpWhite: number
): {
  caps: number;
  lichess: number;
  acpl: number;
  activeAcpl: number;
  garbagePct: number;
  phaseCaps: PlayerPhaseStats;
  phaseLichess: PlayerPhaseStats;
} {
  const winSeriesWhite = [initialEpWhite * 100.0, ...moves.map((m) => m.eval_after.ep_white * 100.0)];
  const liWeightsAll = computeWindowWeights(winSeriesWhite, 0.5, 12.0);

  const liAccs: number[] = [];
  const liW: number[] = [];
  const caAccs: number[] = [];
  const caW: number[] = [];
  const cpLosses: number[] = [];
  const activeCpLosses: number[] = [];
  let garbageCount = 0;
  let totalNb = 0;

  const phaseLi: Record<GamePhase, [number[], number[]]> = {
    opening: [[], []],
    middlegame: [[], []],
    endgame: [[], []],
  };
  const phaseCa: Record<GamePhase, [number[], number[]]> = {
    opening: [[], []],
    middlegame: [[], []],
    endgame: [[], []],
  };

  moves.forEach((m, idx) => {
    if (m.color !== color || m.is_book || m.is_forced) return;
    totalNb += 1;
    const la = m.lichess_move_accuracy ?? 100.0;
    const ca = m.caps_move_accuracy ?? 100.0;
    const lw = liWeightsAll[Math.min(idx + 1, liWeightsAll.length - 1)];
    const cw = fisherWeight(m.best_ep_mover);

    liAccs.push(la);
    liW.push(lw);
    caAccs.push(ca);
    caW.push(cw);

    const cappedCp = Math.max(0, Math.min(CP_CLAMP, m.cp_loss));
    cpLosses.push(cappedCp);
    if (m.is_garbage_time) garbageCount += 1;
    else activeCpLosses.push(cappedCp);

    phaseLi[m.phase][0].push(la);
    phaseLi[m.phase][1].push(lw);
    phaseCa[m.phase][0].push(ca);
    phaseCa[m.phase][1].push(cw);
  });

  const acpl = cpLosses.length ? round1(cpLosses.reduce((a, b) => a + b, 0) / cpLosses.length) : 0.0;
  const activeAcpl = activeCpLosses.length
    ? round1(activeCpLosses.reduce((a, b) => a + b, 0) / activeCpLosses.length)
    : acpl;
  const garbagePct = totalNb > 0 ? round1((100.0 * garbageCount) / totalNb) : 0.0;

  return {
    caps: aggregateCaps2Accuracy(caAccs, caW),
    lichess: aggregateLichessAccuracy(liAccs, liW),
    acpl,
    activeAcpl,
    garbagePct,
    phaseCaps: {
      opening: phaseCa.opening[0].length ? aggregateCaps2Accuracy(phaseCa.opening[0], phaseCa.opening[1]) : null,
      middlegame: phaseCa.middlegame[0].length
        ? aggregateCaps2Accuracy(phaseCa.middlegame[0], phaseCa.middlegame[1])
        : null,
      endgame: phaseCa.endgame[0].length ? aggregateCaps2Accuracy(phaseCa.endgame[0], phaseCa.endgame[1]) : null,
    },
    phaseLichess: {
      opening: phaseLi.opening[0].length ? aggregateLichessAccuracy(phaseLi.opening[0], phaseLi.opening[1]) : null,
      middlegame: phaseLi.middlegame[0].length
        ? aggregateLichessAccuracy(phaseLi.middlegame[0], phaseLi.middlegame[1])
        : null,
      endgame: phaseLi.endgame[0].length ? aggregateLichessAccuracy(phaseLi.endgame[0], phaseLi.endgame[1]) : null,
    },
  };
}

// Lichess Divider.scala phase split
function majorsAndMinors(ch: Chess): number {
  let c = 0;
  for (const row of ch.board()) {
    for (const p of row) {
      if (p && p.type !== 'p' && p.type !== 'k') c++;
    }
  }
  return c;
}

function hasQueens(ch: Chess): boolean {
  for (const row of ch.board()) {
    for (const p of row) {
      if (p && p.type === 'q') return true;
    }
  }
  return false;
}

function backrankSparse(ch: Chess): boolean {
  const b = ch.board();
  let wb = 0;
  let bb = 0;
  for (let f = 0; f < 8; f++) {
    if (b[7][f]?.color === 'w') wb++;
    if (b[0][f]?.color === 'b') bb++;
  }
  return wb < 4 || bb < 4;
}

function mixednessScore(ch: Chess): number {
  const b = ch.board();
  let total = 0;
  for (let r = 0; r < 7; r++) {
    for (let f = 0; f < 7; f++) {
      let wc = 0;
      let bc = 0;
      for (const dr of [0, 1]) {
        for (const df of [0, 1]) {
          const p = b[r + dr][f + df];
          if (p) {
            if (p.color === 'w') wc++;
            else bc++;
          }
        }
      }
      if (wc > 0 && bc > 0) {
        const yFromBottom = 7 - (r + 1);
        total += (wc === 1 && bc === 1 ? 2 : 1) + Math.abs(yFromBottom - 3);
      }
    }
  }
  return total;
}

export function detectGamePhases(movesUci: string[], startFen?: string): {
  phases: GamePhase[];
  transitions: { middlegame_ply: number | null; endgame_ply: number | null };
} {
  const ch = startFen ? new Chess(startFen) : new Chess();
  let middlegamePly: number | null = null;
  let endgamePly: number | null = null;
  const phases: GamePhase[] = [];

  movesUci.forEach((uci, idx) => {
    const ply = idx + 1;
    ch.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    const mm = majorsAndMinors(ch);
    if (middlegamePly === null && (mm <= 10 || backrankSparse(ch) || mixednessScore(ch) > 150)) {
      middlegamePly = ply;
    }
    if (endgamePly === null && mm <= 6 && (!hasQueens(ch) || mm <= 4)) {
      endgamePly = ply;
    }
    if (endgamePly !== null && ply >= endgamePly) phases.push('endgame');
    else if (middlegamePly !== null && ply >= middlegamePly) phases.push('middlegame');
    else phases.push('opening');
  });

  return { phases, transitions: { middlegame_ply: middlegamePly, endgame_ply: endgamePly } };
}

export function estimateGameRatingV2(
  moves: MoveReview[],
  color: 'white' | 'black',
  capsAccuracy: number,
  activeAcpl: number,
  knownRating: number | null,
  oppRating: number | null,
  result: string
): [number, number, number] {
  const pm = moves.filter((m) => m.color === color && !m.is_book && !m.is_forced);
  const n = pm.length;
  if (n === 0) {
    const base = knownRating ?? 1200;
    return [base, base, 400];
  }
  const active = pm.filter((m) => !m.is_garbage_time);
  const denom = Math.max(10, active.length, Math.floor(0.65 * n));

  const bl = active.filter((m) => m.classification === 'blunder').length;
  const mi = active.filter((m) => m.classification === 'miss').length;
  const mk = active.filter((m) => m.classification === 'mistake').length;
  const inacc = active.filter((m) => m.classification === 'inaccuracy').length;
  const clean = pm.filter((m) => ['genius', 'brilliant', 'great', 'best', 'excellent', 'good'].includes(m.classification)).length;
  const cleanRatio = clean / n;
  const errRate = (bl * 1.0 + mi * 0.7 + mk * 0.45 + inacc * 0.18) / denom;

  const avgAllCp = pm.reduce((a, m) => a + m.cp_loss, 0) / n;
  const effAcpl = active.length >= 10 ? activeAcpl : Math.max(8.0, Math.min(activeAcpl, 0.35 * activeAcpl + 0.65 * avgAllCp));
  const acplR = effAcpl <= 5 ? 2900.0 : 2950.0 - 520.0 * Math.log10(Math.max(5.0, effAcpl));
  // GM Larry Kaufman rapid anchor (Acc ≈ 64 + Elo/100; White averages +1.12 pts over Black)
  const colorAdj = color === 'white' ? 0.56 : -0.56;
  const adjAcc = Math.max(20.0, Math.min(99.5, capsAccuracy - colorAdj));
  const kaufmanR =
    adjAcc >= 68
      ? (adjAcc - 64.0) * 100.0
      : 400.0 - (68.0 - adjAcc) * 12.0;
  const capsR = Math.max(100.0, Math.min(3100.0, kaufmanR));
  const cleanR = 100.0 + cleanRatio * 2400.0;
  const purePerf = Math.max(100, Math.min(3200, Math.round(0.45 * capsR + 0.35 * acplR + 0.2 * cleanR)));
  const ci = Math.max(90, Math.round(650.0 / Math.sqrt(Math.max(1, active.length || n))));

  const won = (color === 'white' && result === '1-0') || (color === 'black' && result === '0-1');
  const lost = (color === 'white' && result === '0-1') || (color === 'black' && result === '1-0');

  if (knownRating === null && oppRating === null) {
    return [purePerf, purePerf, ci];
  }

  const baseElo = oppRating ?? knownRating ?? 1200;
  const eloNorm = Math.max(0, Math.min(1, (baseElo - 400) / 2000));
  const expectedClean = 0.54 + 0.22 * eloNorm;
  // Fitted to Kaufman's 10+0 rapid means: 400→68.8%, 1000→75.7%, 1600→80.6%, 2000→83.9%, 2400→89.2%
  const expectedCaps = 68.5 + 20.5 * eloNorm + colorAdj;
  const expectedErr = 0.26 - 0.16 * eloNorm;
  const qualityDelta =
    (cleanRatio - expectedClean) * 1600.0 -
    (errRate - expectedErr) * 1250.0 +
    (capsAccuracy - expectedCaps) * 16.0;
  const resDelta = won ? 105.0 : lost ? -75.0 : 0.0;
  let anchored = baseElo + 0.55 * qualityDelta + resDelta;
  if (baseElo >= 1600) anchored = 0.45 * anchored + 0.55 * purePerf;
  const rounded = Math.round(Math.max(100, Math.min(3200, anchored)) / 50.0) * 50;
  return [rounded, purePerf, ci];
}
