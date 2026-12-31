import { Chess } from 'chess.js';
import {
  CLASSIFICATION_LABELS,
  classifyMove,
  computeAccuracy,
  computeDifficulty,
  computeSharpness,
  isMissedTactic,
  scoreToSideEP,
  selectBestMoves,
  throwsAwayForcedMate,
  clamp01,
  type AccuracySummary,
  type CandidateMoveView,
  type ClassifyParams,
} from './evalMath';
import {
  MOTIF_LABELS,
  extractMotifs,
  isSacrificeOrTacticMotif,
} from './motifExtractor';
import { buildFactPacket, verbalizeFactPacket } from './factPacket';
import { computeHeuristicPolicy } from './humanPolicy';
import { StockfishClient } from './stockfishClient';
import { HumanPolicyClient } from './policyClient';
import type {
  Color,
  EngineAnalysis,
  FactPacket,
  MotifTag,
  MoveClassification,
  MoveRef,
  Phase,
  PlyReport,
  PolicyResult,
  PolicySource,
  RawScore,
} from './types';

export interface EngineClient {
  init(): Promise<{ uciok: boolean }>;
  search(
    fen: string,
    options: { multiPv: number; nodes: number },
  ): Promise<EngineAnalysis>;
  dispose(): void;
}

export interface PolicyClient {
  init(): Promise<{ provider: PolicySource; crossOriginIsolated?: boolean }>;
  policy(
    fen: string,
    elo: number,
    legalMoves: string[],
    historyFens?: string[],
  ): Promise<PolicyResult>;
  onStatus?(
    listener: (status: { provider: PolicySource; crossOriginIsolated?: boolean }) => void,
  ): () => void;
  dispose(): void;
}

export interface AnalysisHealth {
  crossOriginIsolated: boolean;
  stockfishUciok: boolean;
  policyProvider: PolicySource;
}

export interface AnalysisProgress {
  stage: 'init' | 'sweep' | 'deep' | 'done';
  pass: 1 | 2;
  ply?: number;
  report?: PlyReport;
  completed: number;
  total: number;
}

export interface AnalysisResult {
  reports: PlyReport[];
  playerMoves: PlyReport[];
  turningPoints: PlyReport[];
  accuracy: AccuracySummary;
  diagnosis: string;
  health: AnalysisHealth;
  headers: Record<string, string>;
  playerColor: Color;
  playerElo: number;
}

export interface AnalyzeOptions {
  pgn: string;
  playerColor: Color;
  playerElo: number;
  onPly?: (report: PlyReport) => void;
  onPlyUpdate?: (report: PlyReport) => void;
  onProgress?: (progress: AnalysisProgress) => void;
  onHealth?: (health: AnalysisHealth) => void;
  signal?: AbortSignal;
  stockfishUrl?: string;
  maxNodesPass1?: number;
  maxNodesPass2?: number;
  bookFlags?: boolean[];
  openings?: Array<{ eco: string; name: string } | null>;
  engineFactory?: () => EngineClient;
  policyFactory?: () => PolicyClient;
}

const BOOK_BY_PLY: Record<number, Set<string>> = {
  1: new Set(['e2e4', 'd2d4', 'g1f3', 'c2c4', 'e2e3', 'd2d3', 'g2g3', 'b2b3', 'b1c3', 'f2f4']),
  2: new Set(['e7e5', 'c7c5', 'e7e6', 'c7c6', 'd7d5', 'g8f6', 'd7d6', 'g7g6', 'b8c6', 'f7f5']),
  3: new Set(['g1f3', 'b1c3', 'f1c4', 'f1b5', 'd2d4', 'c2c4', 'd2d3', 'f2f4', 'g1e2', 'c2c3']),
  4: new Set(['b8c6', 'g8f6', 'd7d5', 'd7d6', 'e7e6', 'c7c5', 'g7g6', 'f8b4', 'f8e7', 'f7f5']),
  5: new Set(['d2d4', 'g1f3', 'b1c3', 'f1c4', 'd2d3', 'f1b5', 'c2c3', 'g1e2', 'f2f4', 'c2c4']),
  6: new Set(['g8f6', 'd7d5', 'd7d6', 'c7c5', 'e7e6', 'g7g6', 'b8c6', 'f8e7', 'f8b4', 'c7c6']),
};

export function isBookMove(ply: number, uci: string): boolean {
  return BOOK_BY_PLY[ply]?.has(uci) ?? false;
}

export function phaseOfFen(ply: number, fen: string): Phase {
  if (ply <= 20) return 'opening';
  const chess = new Chess(fen);
  let nonPawnMaterial = 0;
  let hasQueens = false;
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      if (cell.type === 'q') hasQueens = true;
      if (cell.type === 'n' || cell.type === 'b') nonPawnMaterial += 3;
      else if (cell.type === 'r') nonPawnMaterial += 5;
      else if (cell.type === 'q') nonPawnMaterial += 9;
    }
  }
  if (!hasQueens || nonPawnMaterial <= 12) return 'endgame';
  return 'middlegame';
}

export interface ParsedGame {
  moves: MoveRef[];
  fens: string[];
  headers: Record<string, string>;
}

export function parsePgn(pgn: string): ParsedGame {
  const chess = new Chess();
  try {
    chess.loadPgn(pgn.trim());
  } catch (err) {
    throw new Error(
      `Invalid PGN: ${err instanceof Error ? err.message : 'could not parse PGN'}`,
    );
  }
  const history = chess.history({ verbose: true });
  if (history.length === 0) throw new Error('PGN contains no moves');
  const moves: MoveRef[] = history.map((mv) => ({
    uci: `${mv.from}${mv.to}${mv.promotion ?? ''}`,
    san: mv.san,
    from: mv.from,
    to: mv.to,
    promotion: mv.promotion,
    piece: mv.piece,
    captured: mv.captured,
  }));
  const fens: string[] = [history[0].before];
  for (const mv of history) fens.push(mv.after);
  const headers: Record<string, string> = {};
  const rawHeaders = chess.header();
  for (const key of Object.keys(rawHeaders)) {
    const value = rawHeaders[key];
    if (typeof value === 'string') headers[key] = value;
  }
  return { moves, fens, headers };
}

function analyzeTerminal(fen: string): EngineAnalysis | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  if (!chess.isGameOver()) return null;
  const sideToMove: Color = chess.turn();
  if (chess.isCheckmate()) {
    return { fen, sideToMove, lines: [], terminal: 'checkmate' };
  }
  if (chess.isStalemate()) {
    return { fen, sideToMove, lines: [], terminal: 'stalemate' };
  }
  return { fen, sideToMove, lines: [], terminal: 'draw' };
}

async function searchPosition(
  engine: EngineClient,
  fen: string,
  multiPv: number,
  nodes: number,
): Promise<EngineAnalysis> {
  const terminal = analyzeTerminal(fen);
  if (terminal) return terminal;
  return engine.search(fen, { multiPv, nodes });
}

function sideEP(analysis: EngineAnalysis): number {
  if (analysis.lines.length > 0) return scoreToSideEP(analysis.lines[0].score);
  if (analysis.terminal === 'checkmate') return 0;
  return 0.5;
}

function bestScoreForSide(analysis: EngineAnalysis): RawScore | undefined {
  if (analysis.lines.length > 0) return analysis.lines[0].score;
  if (analysis.terminal === 'checkmate') return { type: 'mate', value: -1 };
  if (analysis.terminal === 'stalemate' || analysis.terminal === 'draw') {
    return { type: 'cp', value: 0, wdl: [0, 1000, 0] };
  }
  return undefined;
}

function moveRefForUci(fen: string, uci: string): MoveRef | null {
  try {
    const chess = new Chess(fen);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci.slice(4, 5) : undefined;
    const mv = chess.move({ from, to, promotion });
    return {
      uci,
      san: mv.san,
      from: mv.from,
      to: mv.to,
      promotion: mv.promotion,
      piece: mv.piece,
      captured: mv.captured,
    };
  } catch {
    return null;
  }
}

function pvToSan(fen: string, pv: string[], max = 5): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const uci of pv.slice(0, max)) {
    try {
      const mv = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci.slice(4, 5) : undefined,
      });
      out.push(mv.san);
    } catch {
      break;
    }
  }
  return out;
}

function legalUciList(fen: string): string[] {
  try {
    return new Chess(fen)
      .moves({ verbose: true })
      .map((mv) => `${mv.from}${mv.to}${mv.promotion ?? ''}`);
  } catch {
    return [];
  }
}

function abortError(): Error {
  const err = new Error('Analysis aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function safePolicy(
  client: PolicyClient,
  fen: string,
  elo: number,
  legalMoves: string[],
  historyFens: string[],
): Promise<PolicyResult> {
  try {
    const result = await client.policy(fen, elo, legalMoves, historyFens);
    const values = Object.values(result.probabilities);
    const sum = values.reduce((a, b) => a + b, 0);
    if (values.length > 0 && Number.isFinite(sum) && sum > 0) return result;
  } catch {
    /* fall through to the heuristic */
  }
  return {
    probabilities: computeHeuristicPolicy(fen, elo),
    source: 'heuristic-fallback',
  };
}

interface BuildReportArgs {
  index: number;
  moves: MoveRef[];
  fens: string[];
  engines: Map<number, EngineAnalysis>;
  policy: PolicyResult;
  isBook: boolean;
  opening?: { eco: string; name: string } | null;
  playerColor: Color;
  playerElo: number;
  pass: 1 | 2;
  prevDeltaEP: number;
}

function buildReport(args: BuildReportArgs): PlyReport {
  const {
    index,
    moves,
    fens,
    engines,
    policy,
    isBook,
    opening,
    playerColor,
    playerElo,
    pass,
    prevDeltaEP,
  } = args;
  const move = moves[index];
  const ply = index + 1;
  const moveNumber = Math.ceil(ply / 2);
  const fenBefore = fens[index];
  const fenAfter = fens[index + 1];
  const engineBefore = engines.get(index);
  const engineAfter = engines.get(index + 1);
  if (!engineBefore || !engineAfter) {
    throw new Error('Missing engine analysis for ply');
  }

  const color = engineBefore.sideToMove;
  const phase = phaseOfFen(ply, fenAfter);
  const epBefore = sideEP(engineBefore);
  const epAfter = 1 - sideEP(engineAfter);
  const deltaEP = clamp01(epBefore - epAfter);
  const bestBefore = bestScoreForSide(engineBefore);
  const bestAfter = bestScoreForSide(engineAfter);
  const throwsAway = throwsAwayForcedMate(bestBefore, bestAfter);
  const sharpness = computeSharpness(
    engineBefore.lines.map((line) => scoreToSideEP(line.score)),
  );

  const seenUci = new Set<string>();
  const candidateViews: CandidateMoveView[] = [];
  const refByUci = new Map<string, MoveRef>();
  for (const line of engineBefore.lines) {
    if (seenUci.has(line.uci)) continue;
    seenUci.add(line.uci);
    candidateViews.push({
      uci: line.uci,
      ep: scoreToSideEP(line.score),
      pHuman: isBook ? 0 : (policy.probabilities[line.uci] ?? 0),
    });
    const ref = moveRefForUci(fenBefore, line.uci);
    if (ref) refByUci.set(line.uci, ref);
  }

  let engineBestView: CandidateMoveView | null = null;
  let humanBestView: CandidateMoveView | null = null;
  if (candidateViews.length > 0) {
    if (isBook) {
      const sorted = [...candidateViews].sort((a, b) => b.ep - a.ep);
      engineBestView = sorted[0];
      humanBestView = sorted[0];
    } else {
      const selected = selectBestMoves(candidateViews);
      engineBestView = selected.engineBest;
      humanBestView = selected.humanBest;
    }
  }

  const refForView = (view: CandidateMoveView | null): MoveRef | null => {
    if (!view) return null;
    const ref = refByUci.get(view.uci);
    if (ref) return ref;
    return moveRefForUci(fenBefore, view.uci) ?? {
      uci: view.uci,
      san: view.uci,
      from: view.uci.slice(0, 2),
      to: view.uci.slice(2, 4),
      promotion: view.uci.length > 4 ? view.uci.slice(4, 5) : undefined,
    };
  };
  const engineBestMove = refForView(engineBestView);
  const humanBestMove = refForView(humanBestView);

  let difficulty = 0;
  if (!isBook && policy.source !== 'none' && engineBestView) {
    const goodUcis = candidateViews
      .filter((c) => c.ep >= engineBestView.ep - 0.03 - 1e-9)
      .map((c) => c.uci);
    if (deltaEP <= 0.03 && !goodUcis.includes(move.uci)) goodUcis.push(move.uci);
    difficulty = computeDifficulty(policy.probabilities, goodUcis);
  }

  const pHumanPlayed = isBook ? 1 : (policy.probabilities[move.uci] ?? 0);
  const matchesHumanBest = Boolean(humanBestMove && humanBestMove.uci === move.uci);

  const forcedMateBefore =
    engineBefore.lines[0]?.score.type === 'mate' &&
    engineBefore.lines[0].score.value > 0
      ? engineBefore.lines[0].score.value
      : null;
  const forcedMateAfterForMover =
    bestAfter?.type === 'mate' && bestAfter.value < 0 ? -bestAfter.value : null;

  const refutationUci = engineAfter.lines[0]?.pvUci ?? [];
  const refutationPV = pvToSan(fenAfter, refutationUci, 5);

  const motifResult = extractMotifs({
    fenBefore,
    fenAfter,
    played: move,
    refutationUci,
    forcedMateBefore,
    forcedMateAfterForMover,
  });
  const motifHits = motifResult.hits;
  const motifs = motifResult.tags;

  const opponentBlunderedPrevious = index > 0 && prevDeltaEP >= 0.1;
  const classifyParams: ClassifyParams = {
    deltaEP,
    sharpness,
    pHumanPlayed,
    matchesHumanBest,
    sacrificeOrTacticMotif: isSacrificeOrTacticMotif(motifs),
    isSacrifice: motifs.includes('sacrifice'),
    throwsAwayForcedMate: throwsAway,
    opponentBlunderedPrevious,
    isBook,
  };
  const classification = classifyMove(classifyParams);
  const missedTactic = isMissedTactic(classifyParams);
  const critical =
    !isBook && (deltaEP >= 0.08 || sharpness >= 0.12 || motifs.includes('sacrifice'));

  const factPacket: FactPacket = buildFactPacket({
    ply,
    moveNumber,
    playerElo,
    playerColor,
    phase,
    playedMove: move.san,
    humanBestMove: humanBestMove?.san ?? null,
    engineBestMove: engineBestMove?.san ?? null,
    deltaEP,
    difficulty,
    sharpness,
    classification,
    motifs,
    refutationPV,
  });
  const coachText = isBook
    ? opening?.name
      ? `Standard theory in the ${opening.name}${opening.eco ? ` (${opening.eco})` : ''}.`
      : 'Recognized opening book move.'
    : verbalizeFactPacket(factPacket);

  const notes: string[] = [];
  if (
    classification === 'blunder' ||
    classification === 'mistake' ||
    classification === 'inaccuracy' ||
    classification === 'missed_tactic'
  ) {
    notes.push(CLASSIFICATION_LABELS[classification].label);
  }
  for (const motif of motifs) {
    if (motif !== 'checkmate' && motif !== 'sacrifice') notes.push(MOTIF_LABELS[motif]);
  }
  if (
    humanBestMove &&
    engineBestMove &&
    humanBestMove.uci !== engineBestMove.uci
  ) {
    notes.push(
      `Human-accessible ${humanBestMove.san} chosen over engine ${engineBestMove.san}`,
    );
  }

  return {
    ply,
    moveNumber,
    color,
    playerColor,
    isPlayerMove: color === playerColor,
    isBook,
    openingEco: opening?.eco ?? null,
    openingName: opening?.name ?? null,
    phase,
    fenBefore,
    fenAfter,
    played: move,
    engineBefore,
    engineAfter,
    policy,
    epBefore,
    epAfter,
    deltaEP,
    sharpness,
    difficulty,
    engineBestMove,
    humanBestMove,
    classification,
    motifs,
    motifHits,
    refutationPV,
    refutationUci,
    factPacket,
    coachText,
    pass,
    critical,
    missedTactic,
    opponentBlunderedPrevious,
    inaccuracies: notes,
  };
}

const DIAGNOSIS_PRIORITY: MotifTag[] = [
  'hanging_piece',
  'missed_mate',
  'fork',
  'pin',
  'skewer',
  'back_rank_threat',
  'overloaded_defender',
  'discovered_attack',
];

const DIAGNOSIS_TEMPLATES: Partial<Record<MotifTag, (n: number) => string>> = {
  hanging_piece: (n) =>
    `Your most frequent error was leaving pieces hanging (${n} ${n === 1 ? 'time' : 'times'}) — check every moved piece for defenders.`,
  missed_mate: (n) =>
    `You missed forced mates (${n} ${n === 1 ? 'time' : 'times'}) — scan forcing checks first when the king is exposed.`,
  fork: (n) =>
    `Forks were your recurring blind spot (${n} ${n === 1 ? 'time' : 'times'}) — look for loose pairs before moving.`,
  pin: (n) =>
    `Pins caused most of your errors (${n} ${n === 1 ? 'time' : 'times'}) — watch lines through your king and queen.`,
  skewer: (n) =>
    `Skewers were your recurring weakness (${n} ${n === 1 ? 'time' : 'times'}) — avoid lining up valuable pieces.`,
  back_rank_threat: (n) =>
    `Back-rank threats cost you (${n} ${n === 1 ? 'time' : 'times'}) — give your king luft before trouble arrives.`,
  overloaded_defender: (n) =>
    `Overloaded defenders were your recurring problem (${n} ${n === 1 ? 'time' : 'times'}) — don't rely on one piece to guard everything.`,
  discovered_attack: (n) =>
    `Discovered attacks were your blind spot (${n} ${n === 1 ? 'time' : 'times'}) — check what opens when a piece moves.`,
};

export function diagnoseGame(playerMoves: PlyReport[]): string {
  const errorReports = playerMoves.filter((r) =>
    ['blunder', 'mistake', 'inaccuracy', 'missed_tactic'].includes(r.classification),
  );
  if (errorReports.length === 0) {
    return 'No recurring error pattern — you kept the position together for the whole game.';
  }
  const counts = new Map<MotifTag, number>();
  for (const report of errorReports) {
    for (const motif of report.motifs) {
      if (motif === 'checkmate' || motif === 'sacrifice') continue;
      counts.set(motif, (counts.get(motif) ?? 0) + 1);
    }
  }
  let topMotif: MotifTag | null = null;
  let topCount = 0;
  for (const motif of DIAGNOSIS_PRIORITY) {
    const c = counts.get(motif) ?? 0;
    if (c > topCount) {
      topMotif = motif;
      topCount = c;
    }
  }
  if (topMotif && topCount > 0 && DIAGNOSIS_TEMPLATES[topMotif]) {
    return DIAGNOSIS_TEMPLATES[topMotif]!(topCount);
  }
  const classCounts = new Map<MoveClassification, number>();
  for (const report of errorReports) {
    classCounts.set(report.classification, (classCounts.get(report.classification) ?? 0) + 1);
  }
  let topClass: MoveClassification = 'mistake';
  let topClassCount = 0;
  for (const [cls, count] of classCounts) {
    if (count > topClassCount) {
      topClass = cls;
      topClassCount = count;
    }
  }
  return `Your errors were mostly ${CLASSIFICATION_LABELS[topClass].label.toLowerCase()} moves (${topClassCount}) — no single tactical motif dominated.`;
}

export function selectTurningPoints(playerMoves: PlyReport[]): PlyReport[] {
  const errorReports = playerMoves.filter((r) =>
    ['blunder', 'mistake', 'inaccuracy', 'missed_tactic'].includes(r.classification),
  );
  const scored = errorReports
    .map((report) => {
      const classBonus =
        report.classification === 'missed_tactic'
          ? 0.08
          : report.classification === 'blunder'
            ? 0.06
            : report.classification === 'mistake'
              ? 0.03
              : 0;
      const severity = report.deltaEP + classBonus + report.sharpness * 0.03;
      return { report, severity };
    })
    .sort((a, b) => b.severity - a.severity || a.report.ply - b.report.ply);
  return scored.slice(0, 3).map((entry) => entry.report);
}

function reportFingerprint(report: PlyReport): string {
  return [
    report.pass,
    report.classification,
    report.deltaEP.toFixed(4),
    report.difficulty.toFixed(4),
    report.sharpness.toFixed(4),
    report.engineBestMove?.uci ?? '',
    report.humanBestMove?.uci ?? '',
    report.motifs.join(','),
    report.coachText,
  ].join('|');
}

export async function analyzeGame(options: AnalyzeOptions): Promise<AnalysisResult> {
  const { pgn, playerColor, playerElo, signal } = options;
  throwIfAborted(signal);

  const parsed = parsePgn(pgn);
  const { moves, fens } = parsed;
  const N = moves.length;
  const pass1Nodes = options.maxNodesPass1 ?? 60000;
  const pass2Nodes = options.maxNodesPass2 ?? 300000;

  const engine: EngineClient = options.engineFactory
    ? options.engineFactory()
    : options.stockfishUrl !== undefined
      ? new StockfishClient(options.stockfishUrl)
      : new StockfishClient();
  const policyClient: PolicyClient = options.policyFactory
    ? options.policyFactory()
    : new HumanPolicyClient();

  const emitHealth = (health: AnalysisHealth) => options.onHealth?.({ ...health });
  let health: AnalysisHealth = {
    crossOriginIsolated:
      typeof globalThis !== 'undefined' &&
      (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true,
    stockfishUciok: false,
    policyProvider: 'heuristic-fallback',
  };
  emitHealth(health);

  const unsubscribeStatus = policyClient.onStatus?.((status) => {
    health = { ...health, policyProvider: status.provider };
    emitHealth(health);
  });

  try {
    options.onProgress?.({
      stage: 'init',
      pass: 1,
      completed: 0,
      total: N,
    });
    const policyInitPromise = policyClient.init().catch(() => ({
      provider: 'heuristic-fallback' as PolicySource,
      crossOriginIsolated: false,
    }));
    const [engineInit, policyInit] = await withAbort(
      Promise.all([engine.init(), policyInitPromise]),
      signal,
    );
    health = {
      ...health,
      stockfishUciok: Boolean(engineInit.uciok),
      policyProvider: policyInit.provider,
      crossOriginIsolated: health.crossOriginIsolated || Boolean(policyInit.crossOriginIsolated),
    };
    emitHealth(health);

    const bookFlags =
      options.bookFlags && options.bookFlags.length === N
        ? options.bookFlags
        : moves.map((mv, i) => isBookMove(i + 1, mv.uci));
    const openings = options.openings ?? [];
    const engines = new Map<number, EngineAnalysis>();
    const policies = new Map<number, PolicyResult>();
    const reportsByIndex: PlyReport[] = new Array(N);

    options.onProgress?.({ stage: 'sweep', pass: 1, completed: 0, total: N });

    // Pass 1: fast full-game sweep, streaming each ply as soon as the position
    // after it has been evaluated.
    for (let pos = 0; pos <= N; pos++) {
      throwIfAborted(signal);
      const fen = fens[pos];
      const enginePromise = searchPosition(engine, fen, 3, pass1Nodes);
      let policyPromise: Promise<PolicyResult> = Promise.resolve({
        probabilities: {},
        source: 'none',
      });
      if (pos < N && !bookFlags[pos]) {
        const legalMoves = legalUciList(fen);
        const historyFens = fens.slice(Math.max(0, pos - 7), pos);
        policyPromise = safePolicy(policyClient, fen, playerElo, legalMoves, historyFens);
      }
      const [engineAnalysis, policyResult] = await withAbort(
        Promise.all([enginePromise, policyPromise]),
        signal,
      );
      engines.set(pos, engineAnalysis);
      if (pos < N) policies.set(pos, policyResult);

      if (pos >= 1) {
        const index = pos - 1;
        const prevDelta = index > 0 ? reportsByIndex[index - 1]?.deltaEP ?? 0 : 0;
        const report = buildReport({
          index,
          moves,
          fens,
          engines,
          policy: policies.get(index) ?? { probabilities: {}, source: 'none' },
          isBook: bookFlags[index],
          opening: openings[index] ?? null,
          playerColor,
          playerElo,
          pass: 1,
          prevDeltaEP: prevDelta,
        });
        reportsByIndex[index] = report;
        options.onPly?.(report);
        options.onProgress?.({
          stage: 'sweep',
          pass: 1,
          ply: index + 1,
          report,
          completed: index + 1,
          total: N,
        });
      }
    }

    // Pass 2: deep MultiPV 5 verification of flagged plies.
    const criticalIndices: number[] = [];
    for (let i = 0; i < N; i++) {
      if (reportsByIndex[i]?.critical) criticalIndices.push(i);
    }
    const criticalSet = new Set(criticalIndices);
    const deepCache = new Map<string, EngineAnalysis>();
    const deepSearch = async (fen: string, multiPv: number, nodes: number) => {
      const terminal = analyzeTerminal(fen);
      if (terminal) return terminal;
      const key = `${fen}|${multiPv}|${nodes}`;
      const cached = deepCache.get(key);
      if (cached) return cached;
      const analysis = await engine.search(fen, { multiPv, nodes });
      deepCache.set(key, analysis);
      return analysis;
    };

    options.onProgress?.({
      stage: 'deep',
      pass: 2,
      completed: 0,
      total: criticalIndices.length,
    });
    for (let k = 0; k < criticalIndices.length; k++) {
      throwIfAborted(signal);
      const index = criticalIndices[k];
      const [deepBefore, deepAfter] = await withAbort(
        Promise.all([
          deepSearch(fens[index], 5, pass2Nodes),
          deepSearch(fens[index + 1], 5, pass2Nodes),
        ]),
        signal,
      );
      engines.set(index, deepBefore);
      engines.set(index + 1, deepAfter);
      options.onProgress?.({
        stage: 'deep',
        pass: 2,
        ply: index + 1,
        completed: k + 1,
        total: criticalIndices.length,
      });
    }

    // Final rebuild with deep data, keeping neighbor-dependent missed_tactic
    // classification consistent in ply order.
    const finalReports: PlyReport[] = [];
    let prevDelta = 0;
    for (let index = 0; index < N; index++) {
      throwIfAborted(signal);
      const report = buildReport({
        index,
        moves,
        fens,
        engines,
        policy: policies.get(index) ?? { probabilities: {}, source: 'none' },
        isBook: bookFlags[index],
        opening: openings[index] ?? null,
        playerColor,
        playerElo,
        pass: criticalSet.has(index) ? 2 : 1,
        prevDeltaEP: prevDelta,
      });
      finalReports.push(report);
      prevDelta = report.deltaEP;
      const previous = reportsByIndex[index];
      if (
        criticalSet.has(index) ||
        !previous ||
        reportFingerprint(previous) !== reportFingerprint(report)
      ) {
        options.onPlyUpdate?.(report);
      }
    }

    const playerMoves = finalReports.filter((r) => r.isPlayerMove);
    const accuracy = computeAccuracy(
      playerMoves.map((r) => ({
        deltaEP: r.deltaEP,
        difficulty: r.difficulty,
        phase: r.phase,
      })),
    );
    const turningPoints = selectTurningPoints(playerMoves);
    const diagnosis = diagnoseGame(playerMoves);

    options.onProgress?.({
      stage: 'done',
      pass: 2,
      completed: N,
      total: N,
    });

    return {
      reports: finalReports,
      playerMoves,
      turningPoints,
      accuracy,
      diagnosis,
      health,
      headers: parsed.headers,
      playerColor,
      playerElo,
    };
  } finally {
    unsubscribeStatus?.();
    engine.dispose();
    policyClient.dispose();
  }
}
