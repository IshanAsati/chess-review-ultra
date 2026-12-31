// Complete 100% browser-native 3-Pass Stockfish 19 WASM Game Review engine (Vercel-ready!).

import { Chess } from 'chess.js';
import type {
  BiasMode,
  EvalSnapshot,
  FullReview,
  GameMeta,
  MoveReview,
  PlayerSummary,
  PresetKey,
  PVLine,
  ReviewSettings,
  SacrificeInfo,
  Strictness,
} from '../types';
import { classifyBlunderType, classifyMove, EP_THRESHOLDS } from './classifier';
import { generateGameSummary, generateMoveComment, selectKeyMoments } from './coach';
import {
  caps2MoveAccuracy,
  computeClockStats,
  computePlayerAccuracies,
  computeSkillBadges,
  cpOrMateToEpWhite,
  detectGamePhases,
  epForMover,
  estimateGameRatingV2,
  formatTbLabel,
  isGarbageTimeEval,
  isTbSentinelCp,
  lichessMoveAccuracy,
  scoreToDisplayCp,
} from './evalMath';
import { getSharedLc0BrowserOracle, type BrowserNeuralInsight } from './lc0BrowserOracle';
import { classifyGameBook, loadOpeningsBook } from './openings';
import { StockfishWasmWorker, type RawEngineLine } from './stockfishWorker';
import { computeMaterialAndCaptures, detectSacrificeOffer, estimateMaterialLostVsBest, extractTacticalMotifs } from './tactics';

const ALL_CLASSES = [
  'genius',
  'brilliant',
  'great',
  'tricky',
  'best',
  'excellent',
  'good',
  'book',
  'forced',
  'inaccuracy',
  'mistake',
  'miss',
  'blunder',
];

const BROWSER_PRESETS: Record<
  PresetKey,
  { p1d: number; p1n: number; p2d: number; p2n: number; p3d: number; p3n: number; mpv: number }
> = {
  fast: { p1d: 11, p1n: 35000, p2d: 11, p2n: 30000, p3d: 13, p3n: 80000, mpv: 3 },
  balanced: { p1d: 14, p1n: 120000, p2d: 13, p2n: 100000, p3d: 16, p3n: 260000, mpv: 3 },
  deep: { p1d: 17, p1n: 350000, p2d: 16, p2n: 250000, p3d: 19, p3n: 750000, mpv: 4 },
  ultra: { p1d: 19, p1n: 900000, p2d: 18, p2n: 600000, p3d: 21, p3n: 1800000, mpv: 4 },
};

const CLOCK_RE = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/;
const HEADER_RE = /^\s*\[([A-Za-z0-9_]+)\s+"([^"]*)"\]\s*$/;

function parseClk(comment: string): number | null {
  const m = CLOCK_RE.exec(comment);
  if (!m) return null;
  return parseFloat(m[1]) * 3600 + parseFloat(m[2]) * 60 + parseFloat(m[3]);
}

function safeInt(val?: string | null): number | null {
  if (!val) return null;
  const n = parseInt(val.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parsePgnWithClocks(pgnText: string): {
  meta: GameMeta;
  movesUci: string[];
  clocks: Array<number | null>;
  timeSpent: Array<number | null>;
  ecoUrl: string | null;
  startFen: string | null;
} {
  const headers: Record<string, string> = {};
  const lines = (pgnText || '').replace(/\r\n/g, '\n').split('\n');
  let bodyStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const hm = HEADER_RE.exec(lines[i]);
    if (hm) {
      headers[hm[1]] = hm[2];
      bodyStart = i + 1;
    } else if (lines[i].trim() === '' && Object.keys(headers).length > 0) {
      bodyStart = i + 1;
      break;
    }
  }

  let body = lines.slice(bodyStart).join(' ').trim();
  // Remove variations in parentheses (simple non-nested / shallow strip)
  for (let pass = 0; pass < 4; pass++) {
    const next = body.replace(/\([^()]*\)/g, ' ');
    if (next === body) break;
    body = next;
  }

  const meta: GameMeta = {
    event: headers.Event || 'Browser Review',
    site: headers.Site || '',
    date: headers.Date || '',
    white: headers.White || 'White',
    black: headers.Black || 'Black',
    white_elo: safeInt(headers.WhiteElo),
    black_elo: safeInt(headers.BlackElo),
    result: headers.Result || '*',
    time_control: headers.TimeControl || '',
    eco: headers.ECO || null,
    opening_name: headers.Opening || null,
    termination: headers.Termination || '',
    link: headers.Link || '',
  };

  let baseTime: number | null = null;
  let incTime = 0;
  if (meta.time_control && meta.time_control !== '-' && meta.time_control !== '?') {
    const parts = meta.time_control.split('+');
    const b = parseFloat(parts[0]);
    if (Number.isFinite(b)) baseTime = b;
    if (parts.length > 1) {
      const inc = parseFloat(parts[1]);
      if (Number.isFinite(inc)) incTime = inc;
    }
  }

  const startFen = headers.SetUp === '1' && headers.FEN ? headers.FEN.trim() : null;
  const ch = startFen ? new Chess(startFen) : new Chess();
  const startTurn = ch.turn();
  const movesUci: string[] = [];
  const clocks: Array<number | null> = [];
  const timeSpent: Array<number | null> = [];
  const prevClk: Record<'w' | 'b', number | null> = { w: null, b: null };

  // Tokenize SAN tokens and { ... } comments in order
  const tokenRe = /\{([^}]*)\}|(\$\d+)|(\d+\.+)|(1-0|0-1|1\/2-1\/2|\*)|([A-Za-z0-9=+#\-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(body)) !== null) {
    const comment = match[1];
    const sanToken = match[5];
    if (comment !== undefined) {
      const clk = parseClk(comment);
      if (clk !== null && clocks.length > 0 && clocks[clocks.length - 1] === null) {
        const idx = clocks.length - 1;
        clocks[idx] = clk;
        const movedColor = (idx % 2 === 0) === (startTurn === 'w') ? 'w' : 'b';
        if (prevClk[movedColor] !== null) {
          timeSpent[idx] = Math.round(Math.max(0, prevClk[movedColor]! - clk + incTime) * 10) / 10;
        } else if (baseTime !== null) {
          timeSpent[idx] = Math.round(Math.max(0, baseTime - clk) * 10) / 10;
        }
        prevClk[movedColor] = clk;
      }
      continue;
    }
    if (!sanToken) continue;
    try {
      const cleanSan = sanToken.replace(/[!?]+$/, '');
      const mv = ch.move(cleanSan);
      if (mv) {
        movesUci.push(`${mv.from}${mv.to}${mv.promotion || ''}`);
        clocks.push(null);
        timeSpent.push(null);
      }
    } catch {
      // skip unknown tokens
    }
  }

  if (movesUci.length === 0) throw new Error('Could not parse any legal moves from that PGN.');
  return { meta, movesUci, clocks, timeSpent, ecoUrl: headers.ECOUrl || headers.Opening || null, startFen };
}

function terminalRaw(ch: Chess): RawEngineLine {
  if (ch.isCheckmate()) {
    const loserIsWhite = ch.turn() === 'w';
    return {
      cp: null,
      mate: 0,
      is_checkmate_terminal: true,
      loser_is_white: loserIsWhite,
      wdl_w: loserIsWhite ? 0 : 1000,
      wdl_d: 0,
      wdl_l: loserIsWhite ? 1000 : 0,
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      pv_uci: [],
      source: 'terminal',
    };
  }
  return {
    cp: 0,
    mate: null,
    wdl_w: 0,
    wdl_d: 1000,
    wdl_l: 0,
    depth: 0,
    seldepth: 0,
    nodes: 0,
    nps: 0,
    pv_uci: [],
    source: 'terminal',
  };
}

function countPieces(fen: string): number {
  return (fen.split(' ')[0].match(/[pnbrqkPNBRQK]/g) || []).length;
}

async function queryLichessTb7(fen: string, sideIsWhite: boolean): Promise<RawEngineLine | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 2200);
    const res = await fetch(`https://tablebase.lichess.ovh/standard?fen=${encodeURIComponent(fen)}`, {
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const tb = (await res.json()) as { category?: string; dtm?: number | null; moves?: Array<{ uci: string }> };
    const cat = tb.category;
    if (!cat) return null;
    let cpStm: number | null = 0;
    let mateStm: number | null = null;
    let wdlStm: [number, number, number] = [0, 1000, 0];
    if (cat === 'win') {
      mateStm = tb.dtm && tb.dtm > 0 ? Math.round(tb.dtm / 2) : null;
      cpStm = mateStm === null ? 1200 : null;
      wdlStm = [1000, 0, 0];
    } else if (cat === 'loss') {
      mateStm = tb.dtm && tb.dtm !== 0 ? -Math.round(Math.abs(tb.dtm) / 2) : null;
      cpStm = mateStm === null ? -1200 : null;
      wdlStm = [0, 0, 1000];
    } else if (cat === 'maybe-win' || cat === 'cursed-win') {
      cpStm = cat === 'cursed-win' ? 50 : 600;
      wdlStm = cat === 'cursed-win' ? [200, 800, 0] : [800, 200, 0];
    } else if (cat === 'maybe-loss' || cat === 'blessed-loss') {
      cpStm = cat === 'blessed-loss' ? -50 : -600;
      wdlStm = cat === 'blessed-loss' ? [0, 800, 200] : [0, 200, 800];
    }
    const sign = sideIsWhite ? 1 : -1;
    const bestUci = tb.moves?.[0]?.uci || null;
    return {
      cp: cpStm !== null ? cpStm * sign : null,
      mate: mateStm !== null ? mateStm * sign : null,
      wdl_w: sideIsWhite ? wdlStm[0] : wdlStm[2],
      wdl_d: wdlStm[1],
      wdl_l: sideIsWhite ? wdlStm[2] : wdlStm[0],
      depth: 99,
      seldepth: 99,
      nodes: 0,
      nps: 0,
      pv_uci: bestUci ? [bestUci] : [],
      source: 'lichess_tb7',
      best_uci: bestUci,
    };
  } catch {
    return null;
  }
}

function rawToEpWhite(raw: RawEngineLine, biasMode: BiasMode, avgRating: number): number {
  if (raw.is_checkmate_terminal) return raw.loser_is_white ? 0.0 : 1.0;
  return cpOrMateToEpWhite(raw.cp, raw.mate, raw.wdl_w, raw.wdl_d, raw.wdl_l, biasMode, avgRating);
}

function rawToSnapshot(raw: RawEngineLine, biasMode: BiasMode, avgRating: number): EvalSnapshot {
  const isCm = Boolean(raw.is_checkmate_terminal);
  const cpOut = isCm ? (raw.loser_is_white ? -10000 : 10000) : raw.cp;
  const mateOut = isCm ? null : raw.mate;
  const isTb = isTbSentinelCp(cpOut, mateOut, isCm);
  return {
    cp: cpOut,
    mate: mateOut,
    wdl_w: raw.wdl_w,
    wdl_d: raw.wdl_d,
    wdl_l: raw.wdl_l,
    ep_white: Math.round(rawToEpWhite(raw, biasMode, avgRating) * 10000) / 10000,
    depth: raw.depth,
    seldepth: raw.seldepth,
    nodes: raw.nodes,
    nps: raw.nps,
    is_tb_sentinel: isTb,
    tb_label: isTb && cpOut !== null ? formatTbLabel(cpOut) : null,
    source: raw.source,
  };
}

function pvUciToSan(fen: string, pvUci: string[], maxLen = 8): string[] {
  const ch = new Chess(fen);
  const out: string[] = [];
  for (const u of pvUci.slice(0, maxLen)) {
    try {
      const mv = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      if (!mv) break;
      out.push(mv.san);
    } catch {
      break;
    }
  }
  return out;
}

function computeAvgRating(w: number | null, b: number | null): number {
  if (w && b) return Math.round((w + b) / 2);
  return w || b || 1500;
}

function timeTag(clk: number | null, spent: number | null): string | null {
  if (clk !== null && clk <= 10) return 'flag';
  if (clk !== null && clk <= 30) return 'pressure';
  if (spent !== null && spent <= 2) return 'rushed';
  if (spent !== null && spent >= 15) return 'think';
  return null;
}

function buildPlayerSummary(
  moves: MoveReview[],
  color: 'white' | 'black',
  name: string,
  rating: number | null,
  oppRating: number | null,
  result: string,
  initEpWhite: number
): PlayerSummary {
  const counts: Record<string, number> = {};
  for (const c of ALL_CLASSES) counts[c] = 0;
  const taxonomy: Record<string, number> = {};
  let nonBook = 0;
  for (const m of moves) {
    if (m.color !== color) continue;
    counts[m.classification] = (counts[m.classification] || 0) + 1;
    if (!m.is_book) nonBook += 1;
    if (m.blunder_type) taxonomy[m.blunder_type] = (taxonomy[m.blunder_type] || 0) + 1;
  }
  const acc = computePlayerAccuracies(moves, color, initEpWhite);
  const [gr, purePerf, ci] = estimateGameRatingV2(moves, color, acc.caps, acc.activeAcpl, rating, oppRating, result);
  const skills = computeSkillBadges(moves, color);
  const clockStats = computeClockStats(moves, color);

    const compVals = moves.filter((m) => m.color === color && m.policy_entropy != null).map((m) => m.policy_entropy!);
    const sharpVals = moves.filter((m) => m.color === color && m.sharpness != null).map((m) => m.sharpness!);
    const surpHits = moves.filter((m) => m.color === color && m.secondary_flags?.includes('surprise_find')).length;
    const avgComp = compVals.length ? Math.round((compVals.reduce((a, b) => a + b, 0) / compVals.length) * 10) / 10 : 0;
    const avgSharp = sharpVals.length ? Math.round((sharpVals.reduce((a, b) => a + b, 0) / sharpVals.length) * 10) / 10 : 0;

    return {
    name,
    rating,
    caps_accuracy: acc.caps,
    lichess_accuracy: acc.lichess,
    acpl: acc.acpl,
    active_acpl: acc.activeAcpl,
    garbage_pct: acc.garbagePct,
    game_rating: gr,
    pure_perf_rating: purePerf,
    perf_ci: ci,
    phase_caps_accuracy: acc.phaseCaps,
    phase_lichess_accuracy: acc.phaseLichess,
    skills,
    clock_stats: clockStats,
    blunder_taxonomy: taxonomy,
    avg_complexity: avgComp,
    avg_sharpness: avgSharp,
    avg_surprise_hits: surpHits,
    counts: counts as PlayerSummary['counts'],
    non_book_moves: nonBook,
  };
}

let sharedWorker: StockfishWasmWorker | null = null;
export function getSharedWasmWorker(): StockfishWasmWorker {
  if (!sharedWorker) sharedWorker = new StockfishWasmWorker();
  return sharedWorker;
}

export async function analyzePositionBrowser(
  movesUci: string[],
  multipv = 3,
  nodes = 400000,
  depth = 18,
  opts?: { fen?: string; signal?: AbortSignal; onUpdate?: (pvs: PVLine[], meta: { depth: number; nodes: number; nps: number }) => void }
): Promise<PVLine[]> {
  const ch = opts?.fen ? new Chess(opts.fen) : new Chess();
  for (const u of movesUci) {
    ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
  }
  if (ch.isGameOver()) return [];
  const fen = ch.fen();
  const sideIsWhite = ch.turn() === 'w';
  const color: 'white' | 'black' = sideIsWhite ? 'white' : 'black';
  const w = getSharedWasmWorker();

  const mapLines = (raw: RawEngineLine[]): PVLine[] =>
    raw.map((ln, idx) => {
      const pvSan = pvUciToSan(fen, ln.pv_uci, 10);
      const epW = rawToEpWhite(ln, 'chesscom', 1500);
      return {
        rank: idx + 1,
        uci: ln.pv_uci[0] || '',
        san: pvSan[0] || ln.pv_uci[0] || '',
        cp: ln.cp,
        mate: ln.mate,
        wdl_w: ln.wdl_w,
        wdl_d: ln.wdl_d,
        wdl_l: ln.wdl_l,
        ep_mover: Math.round(epForMover(epW, color) * 10000) / 10000,
        pv_uci: ln.pv_uci.slice(0, 10),
        pv_san: pvSan,
        depth: ln.depth,
        nodes: ln.nodes,
      };
    });

  const lines = await w.analyse(movesUci, sideIsWhite, {
    fen: opts?.fen,
    multipv,
    nodes,
    depth,
    signal: opts?.signal,
    onUpdate: opts?.onUpdate
      ? (raw) => {
          const mapped = mapLines(raw);
          const lead = raw[0];
          opts.onUpdate!(mapped, { depth: lead?.depth || 0, nodes: lead?.nodes || 0, nps: lead?.nps || 0 });
        }
      : undefined,
  });
  return mapLines(lines);
}

export async function runBrowserReview(
  pgnText: string,
  settings: ReviewSettings,
  onProgress: (progress: number, message: string) => void,
  signal?: AbortSignal
): Promise<FullReview> {
  const t0 = performance.now();
  const cfg = BROWSER_PRESETS[settings.preset] || BROWSER_PRESETS.balanced;
  const { meta, movesUci, clocks, timeSpent, ecoUrl, startFen } = parsePgnWithClocks(pgnText);
  const n = movesUci.length;

  onProgress(0.03, 'Loading 3,865 ECO openings & Stockfish 19 WASM...');
  const bookMap = await loadOpeningsBook();
  const { isBook, ecoAfter, canonical } = startFen
    ? {
        isBook: movesUci.map(() => false),
        ecoAfter: movesUci.map(() => null),
        canonical: null,
      }
    : classifyGameBook(bookMap, movesUci, meta.eco, ecoUrl);
  const { phases, transitions } = detectGamePhases(movesUci, startFen || undefined);

  const fens: string[] = [];
  const forcedFlags: boolean[] = [];
  const sanMoves: string[] = [];
  const ch = startFen ? new Chess(startFen) : new Chess();
  fens.push(ch.fen());
  for (const u of movesUci) {
    forcedFlags.push(ch.moves().length === 1);
    const mv = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
    sanMoves.push(mv.san);
    fens.push(ch.fen());
  }

  // Dedicated ephemeral worker for Game Review so live Engine Lines / Bots / Endgames
  // can NEVER interleave UCI output with Pass 1/2/3 analysis!
  const worker = new StockfishWasmWorker();
  await worker.init();
  try {
  const posLines: Array<RawEngineLine[] | null> = new Array(n + 1).fill(null);

  // Pass 1: Backward ground-truth single-PV scan (warms TT!)
  for (let idx = n; idx >= 0; idx--) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const board = new Chess(fens[idx]);
    if (board.isGameOver()) {
      posLines[idx] = [terminalRaw(board)];
    } else if (settings.online_tb7 && countPieces(fens[idx]) <= 7) {
      const tb = await queryLichessTb7(fens[idx], board.turn() === 'w');
      posLines[idx] = tb ? [tb] : await worker.analyse(movesUci.slice(0, idx), board.turn() === 'w', { nodes: cfg.p1n, depth: cfg.p1d, multipv: 1, signal });
    } else {
      posLines[idx] = await worker.analyse(movesUci.slice(0, idx), board.turn() === 'w', { nodes: cfg.p1n, depth: cfg.p1d, multipv: 1, signal });
    }
    const done = n - idx + 1;
    if (done % 2 === 0 || done === n + 1) {
      onProgress(0.06 + 0.48 * (done / (n + 1)), `Pass 1/3 (SF19 WASM): Position ${done}/${n + 1}`);
    }
  }

  const avgRating = computeAvgRating(
    settings.white_rating_override ?? meta.white_elo,
    settings.black_rating_override ?? meta.black_elo
  );

  // Pass 2: Selective MultiPV on top moves, sacrifices, errors, and opponent replies after questionable moves
  const pass2Indices = new Set<number>();
  const sacCandidates: Array<SacrificeInfo | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (isBook[i] || forcedFlags[i]) continue;
    const before = posLines[i]?.[0];
    const after = posLines[i + 1]?.[0];
    if (!before || !after) continue;
    const color: 'white' | 'black' = i % 2 === 0 ? 'white' : 'black';
    const bestEp = epForMover(rawToEpWhite(before, settings.bias_mode, avgRating), color);
    const playedEp = epForMover(rawToEpWhite(after, settings.bias_mode, avgRating), color);
    const loss = Math.max(0, bestEp - playedEp);
    const bestUci = before.pv_uci[0] || null;

    if (loss <= 0.03) {
      const sac = detectSacrificeOffer(fens[i], movesUci[i]);
      if (sac) sacCandidates[i] = sac;
    }
    if (bestUci === movesUci[i] || loss <= 0.025 || sacCandidates[i] || loss >= 0.08) {
      pass2Indices.add(i);
    }
    if (loss >= 0.015 && loss <= 0.16 && i + 1 < n) {
      pass2Indices.add(i + 1);
    }
  }

  const p2List = Array.from(pass2Indices).sort((a, b) => a - b);
  for (let k = 0; k < p2List.length; k++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const idx = p2List[k];
    const board = new Chess(fens[idx]);
    if (board.isGameOver()) continue;
    if (posLines[idx]?.[0]?.source === 'lichess_tb7') continue;
    const res = await worker.analyse(movesUci.slice(0, idx), board.turn() === 'w', {
      nodes: cfg.p2n,
      depth: cfg.p2d,
      multipv: cfg.mpv,
      signal,
    });
    if (res.length > 0) posLines[idx] = res;
    onProgress(0.54 + 0.18 * ((k + 1) / Math.max(1, p2List.length)), `Pass 2/3 (MultiPV ${cfg.mpv}): ${k + 1}/${p2List.length}`);
  }

  // Pass 3: Deep sacrifice proofs & hysteresis checks
  const verifiedPass: number[] = new Array(n).fill(1);
  for (const idx of p2List) {
    if (idx < n) verifiedPass[idx] = 2;
  }
  const p3Tasks: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isBook[i] || forcedFlags[i]) continue;
    const before = posLines[i]?.[0];
    const after = posLines[i + 1]?.[0];
    if (!before || !after) continue;
    const color: 'white' | 'black' = i % 2 === 0 ? 'white' : 'black';
    const bestEp = epForMover(rawToEpWhite(before, settings.bias_mode, avgRating), color);
    const playedEp = epForMover(rawToEpWhite(after, settings.bias_mode, avgRating), color);
    const loss = Math.max(0, bestEp - playedEp);
    const nearCutoff = [0.02, 0.05, 0.1, 0.2].some((c) => Math.abs(loss - c) <= 0.012);
    if (sacCandidates[i] || nearCutoff) p3Tasks.push(i);
  }

  const playedOverride: Array<RawEngineLine | null> = new Array(n).fill(null);
  for (let k = 0; k < p3Tasks.length; k++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const i = p3Tasks[k];
    const bBefore = new Chess(fens[i]);
    const color: 'white' | 'black' = i % 2 === 0 ? 'white' : 'black';
    const sac = sacCandidates[i];
    if (sac && sac.opponent_capture_uci) {
      const bAfter = new Chess(fens[i + 1]);
      if (!bAfter.isGameOver()) {
        const capLines = await worker.analyse(movesUci.slice(0, i + 1), bAfter.turn() === 'w', {
          nodes: cfg.p3n,
          depth: cfg.p3d,
          multipv: 1,
          rootMoves: [sac.opponent_capture_uci],
          signal,
        });
        if (capLines[0]) {
          sac.accept_ep_mover = Math.round(epForMover(rawToEpWhite(capLines[0], settings.bias_mode, avgRating), color) * 10000) / 10000;
          sac.accept_depth = capLines[0].depth;
        }
      }
    } else if (!bBefore.isGameOver()) {
      const deepPlay = await worker.analyse(movesUci.slice(0, i), bBefore.turn() === 'w', {
        nodes: cfg.p3n,
        depth: cfg.p3d,
        multipv: 1,
        rootMoves: [movesUci[i]],
        signal,
      });
      if (deepPlay[0]) playedOverride[i] = deepPlay[0];
    }
    verifiedPass[i] = 3;
    const p3Span = settings.engine_type === 'hybrid-wasm' ? 0.12 : 0.26;
    onProgress(0.72 + p3Span * ((k + 1) / Math.max(1, p3Tasks.length)), `Pass 3/3 (Proofs): ${k + 1}/${p3Tasks.length}`);
  }

  let neuralInsights: Array<BrowserNeuralInsight | null> | null = null;
  let oracleBackendUsed: 'webgpu' | 'wasm' | null = null;

  if (settings.engine_type === 'hybrid-wasm') {
    onProgress(0.84, 'Loading Lc0 791556 neural oracle...');
    try {
      const oracle = getSharedLc0BrowserOracle();
      await oracle.init((msg) => onProgress(0.84, msg));
      oracleBackendUsed = oracle.activeBackend;
      neuralInsights = new Array(n + 1).fill(null);

      // Query all non-book positions (i and i+1) — fast on WebGPU, bounded cleanly on CPU WASM
      const needed = new Set<number>();
      for (let i = 0; i < n; i++) {
        if (!isBook[i] && !forcedFlags[i]) {
          needed.add(i);
          if (i + 1 <= n) needed.add(i + 1);
        }
      }
      const list = Array.from(needed).sort((a, b) => a - b);
      // Cap extreme 150-ply CPU-WASM runs smoothly so the browser stays responsive
      const capped = oracleBackendUsed === 'wasm' && list.length > 70 ? list.slice(0, 70) : list;
      for (let k = 0; k < capped.length; k++) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const idx = capped[k];
        const hist = fens.slice(Math.max(0, idx - 7), idx + 1);
        neuralInsights[idx] = await oracle.query(hist, `${idx}|${fens[idx]}`);
        onProgress(0.85 + 0.14 * ((k + 1) / Math.max(1, capped.length)), `Pass 4/4 (Lc0 791556 ${oracleBackendUsed.toUpperCase()}): ${k + 1}/${capped.length}`);
      }
    } catch (err) {
      // Graceful honest fallback — never fake neural metrics if WebGPU/WASM init fails!
      console.warn('Browser Lc0 oracle unavailable, continuing with SF19 WASM:', err);
      neuralInsights = null;
      oracleBackendUsed = null;
    }
  }
  onProgress(0.99, 'Finalizing report...');

  const initialEval = rawToSnapshot(posLines[0]![0], settings.bias_mode, avgRating);
  const lastBookIdx = isBook.reduce((last, b, idx) => (b ? idx : last), -1);
  const wRating = settings.white_rating_override ?? meta.white_elo;
  const bRating = settings.black_rating_override ?? meta.black_elo;

  const reviews: MoveReview[] = [];
  let prevUci: string | null = null;
  let prevEpLoss = 0;
  let prevWasOppError = false;
  let epBeforePrevForNext: number | null = null;

  for (let i = 0; i < n; i++) {
    const color: 'white' | 'black' = i % 2 === 0 ? 'white' : 'black';
    const oppColor: 'white' | 'black' = color === 'white' ? 'black' : 'white';
    const moverRating = (color === 'white' ? wRating : bRating) ?? avgRating;
    const beforeList = posLines[i] || [];
    const afterList = posLines[i + 1] || [];
    const beforeRaw = beforeList[0];
    const afterFinal = afterList[0];
    const playedRaw = playedOverride[i] || afterFinal;

    const evalBefore = rawToSnapshot(beforeRaw, settings.bias_mode, avgRating);
    const evalAfter = rawToSnapshot(playedRaw, settings.bias_mode, avgRating);

    const bestUci = beforeRaw.pv_uci[0] || null;
    let bestSan: string | null = null;
    if (bestUci) {
      bestSan = pvUciToSan(fens[i], [bestUci], 1)[0] || null;
    }

    let threatUci: string | null = afterFinal.pv_uci[0] || null;
    let threatSan: string | null = null;
    if (threatUci && !new Chess(fens[i + 1]).isGameOver()) {
      threatSan = pvUciToSan(fens[i + 1], [threatUci], 1)[0] || null;
      if (!threatSan) threatUci = null;
    }

    let oppGapAfter: number | null = null;
    if (afterList.length >= 2) {
      const ep1 = epForMover(rawToEpWhite(afterList[0], settings.bias_mode, avgRating), oppColor);
      const ep2 = epForMover(rawToEpWhite(afterList[1], settings.bias_mode, avgRating), oppColor);
      oppGapAfter = Math.round(Math.max(0, ep1 - ep2) * 10000) / 10000;
    }

    const topPvs: PVLine[] = beforeList
      .filter((ln) => ln.pv_uci.length > 0)
      .map((ln, idx) => {
        const pvSan = pvUciToSan(fens[i], ln.pv_uci, 8);
        return {
          rank: idx + 1,
          uci: ln.pv_uci[0],
          san: pvSan[0] || ln.pv_uci[0],
          cp: ln.cp,
          mate: ln.mate,
          wdl_w: ln.wdl_w,
          wdl_d: ln.wdl_d,
          wdl_l: ln.wdl_l,
          ep_mover: Math.round(epForMover(rawToEpWhite(ln, settings.bias_mode, avgRating), color) * 10000) / 10000,
          pv_uci: ln.pv_uci.slice(0, 8),
          pv_san: pvSan,
          depth: ln.depth,
          nodes: ln.nodes,
        };
      });

    const bestEpMover = epForMover(evalBefore.ep_white, color);
    let playedEpMover = bestEpMover;
    let epLoss = 0;
    let cpLoss = 0;
    if (bestUci !== movesUci[i] && !isBook[i] && !forcedFlags[i]) {
      playedEpMover = epForMover(evalAfter.ep_white, color);
      epLoss = Math.max(0, bestEpMover - playedEpMover);
      const cpB = scoreToDisplayCp(evalBefore.cp, evalBefore.mate);
      const cpA = scoreToDisplayCp(evalAfter.cp, evalAfter.mate);
      cpLoss = Math.max(0, (color === 'white' ? cpB : -cpB) - (color === 'white' ? cpA : -cpA));
    }

    const mateBM = evalBefore.mate !== null ? (color === 'white' ? evalBefore.mate : -evalBefore.mate) : null;
    const mateAM = playedRaw.is_checkmate_terminal
      ? playedRaw.loser_is_white === (color === 'white')
        ? -1
        : 1
      : evalAfter.mate !== null
      ? color === 'white'
        ? evalAfter.mate
        : -evalAfter.mate
      : null;

    const nBefore = neuralInsights && i < neuralInsights.length ? neuralInsights[i] : null;
    const nAfter = neuralInsights && i + 1 < neuralInsights.length ? neuralInsights[i + 1] : null;
    const polPlayed = nBefore ? (nBefore.policies[movesUci[i]] ?? 0.005) : null;
    const polBest = nBefore ? (bestUci && nBefore.policies[bestUci] != null ? nBefore.policies[bestUci] : nBefore.top_policy_prob) : null;
    const polOppBest = nAfter ? (threatUci && nAfter.policies[threatUci] != null ? nAfter.policies[threatUci] : nAfter.top_policy_prob) : null;
    const polEntropy = nBefore ? nBefore.policy_entropy : null;
    const sharpness = nBefore ? nBefore.sharpness : null;
    const lc0WdlW = nAfter ? nAfter.wdl_w : null;
    const lc0WdlD = nAfter ? nAfter.wdl_d : null;
    const lc0WdlL = nAfter ? nAfter.wdl_l : null;
    const lc0EpW = nAfter ? nAfter.ep_white : null;
    const engDisagree = lc0EpW !== null ? Math.round(Math.abs(evalAfter.ep_white - lc0EpW) * 10000) / 10000 : null;
    const isFortress = Boolean(engDisagree !== null && engDisagree >= 0.18 && nAfter && nAfter.wdl_d >= 350);

    const cpBeforeMover = evalBefore.cp !== null ? (color === 'white' ? evalBefore.cp : -evalBefore.cp) : null;
    const firstDepthBest = beforeRaw.first_depth_of_best?.[movesUci[i]] ?? null;
    const materialLost =
      bestUci !== movesUci[i] && !isBook[i] && !forcedFlags[i]
        ? estimateMaterialLostVsBest(fens[i], movesUci[i], beforeRaw.pv_uci, playedRaw.pv_uci)
        : 0;

    const { cls, secondary, reason } = classifyMove({
      fenBefore: fens[i],
      playedUci: movesUci[i],
      prevUci,
      prevEpLoss,
      prevWasOppError,
      epBeforeOppMoverPov: epBeforePrevForNext,
      isBook: isBook[i],
      isForced: forcedFlags[i],
      bestMoveUci: bestUci,
      topPvs,
      bestEpMover,
      playedEpMover,
      epLoss,
      cpLoss,
      mateBeforeMover: mateBM,
      mateAfterMover: mateAM,
      sacrifice: sacCandidates[i],
      oppGapAfter,
      policyPrior: polPlayed,
      oppBestPolicy: polOppBest,
      strictness: settings.strictness,
      moverRating,
      phase: phases[i],
      firstDepthBest,
      materialLost,
      cpBeforeMover,
    });

    const motifs = extractTacticalMotifs(fens[i], movesUci[i]);
    const bType = classifyBlunderType({
      cls,
      phase: phases[i],
      motifs,
      secondary,
      policyPrior: polPlayed,
      sharpness,
      timeSpent: timeSpent[i],
      clockSeconds: clocks[i],
      isFortressSuspect: isFortress,
    });
    const mat = computeMaterialAndCaptures(fens[i + 1]);
    const ecoObj = ecoAfter[i];
    const capsAcc = isBook[i] || forcedFlags[i] ? null : Math.round(caps2MoveAccuracy(bestEpMover, playedEpMover) * 10) / 10;
    const liAcc = isBook[i] || forcedFlags[i] ? null : Math.round(lichessMoveAccuracy(bestEpMover, playedEpMover) * 10) / 10;

    const mr: MoveReview = {
      ply: i + 1,
      move_number: Math.floor(i / 2) + 1,
      color,
      san: sanMoves[i],
      uci: movesUci[i],
      from_sq: movesUci[i].slice(0, 2),
      to_sq: movesUci[i].slice(2, 4),
      fen_before: fens[i],
      fen_after: fens[i + 1],
      phase: phases[i],
      is_book: isBook[i],
      is_forced: forcedFlags[i],
      is_garbage_time: isGarbageTimeEval(evalBefore.cp, evalBefore.mate),
      opening_eco: ecoObj?.eco || null,
      opening_name: ecoObj?.name || null,
      eval_before: evalBefore,
      eval_after: evalAfter,
      best_move_uci: bestUci,
      best_move_san: bestSan,
      threat_uci: threatUci,
      threat_san: threatSan,
      opp_gap_after: oppGapAfter,
      policy_prior: polPlayed,
      best_policy_prior: polBest,
      opp_best_policy: polOppBest,
      policy_entropy: polEntropy,
      sharpness,
      lc0_wdl_w: lc0WdlW,
      lc0_wdl_d: lc0WdlD,
      lc0_wdl_l: lc0WdlL,
      lc0_ep_white: lc0EpW,
      engine_disagreement: engDisagree,
      is_fortress_suspect: isFortress,
      blunder_type: bType,
      top_pvs: topPvs,
      played_ep_mover: Math.round(playedEpMover * 10000) / 10000,
      best_ep_mover: Math.round(bestEpMover * 10000) / 10000,
      ep_loss: Math.round(epLoss * 10000) / 10000,
      cp_loss: cpLoss,
      classification: cls,
      secondary_flags: secondary,
      classification_reason: reason,
      sacrifice: sacCandidates[i],
      motifs,
      material_diff_white: mat.materialDiffWhite,
      captured_by_white: mat.capturedByWhite,
      captured_by_black: mat.capturedByBlack,
      clock_seconds: clocks[i],
      time_spent_seconds: timeSpent[i],
      time_tag: timeTag(clocks[i], timeSpent[i]),
      caps_move_accuracy: capsAcc,
      lichess_move_accuracy: liAcc,
      is_key_moment: false,
      is_puzzle_candidate: false,
      coach_comment: '',
      verified_pass: nBefore ? 4 : verifiedPass[i],
      first_depth_best: firstDepthBest,
      material_lost: materialLost,
    };
    mr.coach_comment = generateMoveComment(mr, i === lastBookIdx);
    reviews.push(mr);

    epBeforePrevForNext = epForMover(evalBefore.ep_white, oppColor);
    prevEpLoss = epLoss;
    prevWasOppError = ['mistake', 'blunder', 'miss'].includes(cls) || epLoss >= EP_THRESHOLDS.inaccuracy_max;
    prevUci = movesUci[i];
  }

  const ws = buildPlayerSummary(reviews, 'white', meta.white, wRating, bRating, meta.result, initialEval.ep_white);
  const bs = buildPlayerSummary(reviews, 'black', meta.black, bRating, wRating, meta.result, initialEval.ep_white);
  const keyMoments = selectKeyMoments(reviews, 8);
  const coachSummary = generateGameSummary(
    ws,
    bs,
    meta.result,
    canonical?.name || meta.opening_name,
    canonical?.eco || meta.eco
  );

  return {
    id: crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : `${Date.now()}`,
    created_at: new Date().toISOString(),
    pgn: pgnText,
    meta,
    settings,
    engine_name:
      oracleBackendUsed
        ? `Hybrid Browser · SF19 WASM + Lc0 791556 (${oracleBackendUsed.toUpperCase()})`
        : 'Stockfish 19 WASM (Browser)',
    syzygy_files: 0,
    book_entries: Object.keys(bookMap).length,
    opening_eco: canonical?.eco || meta.eco,
    opening_name: canonical?.name || meta.opening_name,
    phase_transitions: transitions,
    initial_eval: initialEval,
    moves: reviews,
    white_summary: ws,
    black_summary: bs,
    key_moments: keyMoments,
    coach_summary: coachSummary,
    elapsed_seconds: Math.round(((performance.now() - t0) / 1000) * 10) / 10,
  };
  } finally {
    worker.terminate();
  }
}

export function reclassifyReviewBrowser(
  review: FullReview,
  biasMode: BiasMode,
  strictness: Strictness
): FullReview {
  const wR = review.settings.white_rating_override ?? review.meta.white_elo;
  const bR = review.settings.black_rating_override ?? review.meta.black_elo;
  const avgR = computeAvgRating(wR, bR);

  const reSnap = (snap: EvalSnapshot): EvalSnapshot => {
    const isCm = snap.source === 'terminal' && (snap.cp === -10000 || snap.cp === 10000);
    const isTb = isTbSentinelCp(snap.cp, snap.mate, isCm);
    let epW: number;
    if (isCm) {
      epW = snap.cp === -10000 ? 0.0 : 1.0;
    } else if (snap.source === 'lc0' && biasMode === 'chesscom' && snap.wdl_w != null && snap.wdl_d != null && snap.wdl_l != null) {
      const tot = snap.wdl_w + snap.wdl_d + snap.wdl_l;
      epW = tot > 0 ? Math.round(((snap.wdl_w + 0.5 * snap.wdl_d) / tot) * 10000) / 10000 : 0.5;
    } else {
      epW = Math.round(cpOrMateToEpWhite(snap.cp, snap.mate, snap.wdl_w, snap.wdl_d, snap.wdl_l, biasMode, avgR) * 10000) / 10000;
    }
    return { ...snap, ep_white: epW, is_tb_sentinel: isTb, tb_label: isTb && snap.cp != null ? formatTbLabel(snap.cp) : null };
  };

  const initEval = reSnap(review.initial_eval);
  const lastBookIdx = review.moves.reduce((last, m, idx) => (m.is_book ? idx : last), -1);
  let prevUci: string | null = null;
  let prevEpLoss = 0;
  let prevWasOppError = false;
  let epBeforePrevForNext: number | null = null;

  const moves = review.moves.map((m, idx) => {
    const evB = reSnap(m.eval_before);
    const evA = reSnap(m.eval_after);
    const moverR = (m.color === 'white' ? wR : bR) ?? avgR;
    const rePvs = m.top_pvs.map((pv) => ({
      ...pv,
      ep_mover: Math.round(epForMover(cpOrMateToEpWhite(pv.cp, pv.mate, pv.wdl_w, pv.wdl_d, pv.wdl_l, biasMode, avgR), m.color) * 10000) / 10000,
    }));
    const bestEpM = epForMover(evB.ep_white, m.color);
    const playedEpM = m.best_move_uci === m.uci || m.is_book || m.is_forced ? bestEpM : epForMover(evA.ep_white, m.color);
    const epLoss = Math.max(0, bestEpM - playedEpM);
    const mateBM = evB.mate !== null ? (m.color === 'white' ? evB.mate : -evB.mate) : null;
    const mateAM = evA.mate !== null ? (m.color === 'white' ? evA.mate : -evA.mate) : null;

    const cpBeforeMover = evB.cp !== null ? (m.color === 'white' ? evB.cp : -evB.cp) : null;
    const matLost =
      m.material_lost !== undefined
        ? m.material_lost
        : m.best_move_uci !== m.uci && !m.is_book && !m.is_forced
        ? estimateMaterialLostVsBest(m.fen_before, m.uci, m.top_pvs?.[0]?.pv_uci, undefined)
        : 0;
    const { cls, secondary, reason } = classifyMove({
      fenBefore: m.fen_before,
      playedUci: m.uci,
      prevUci,
      prevEpLoss,
      prevWasOppError,
      epBeforeOppMoverPov: epBeforePrevForNext,
      isBook: m.is_book,
      isForced: m.is_forced,
      bestMoveUci: m.best_move_uci,
      topPvs: rePvs,
      bestEpMover: bestEpM,
      playedEpMover: playedEpM,
      epLoss,
      cpLoss: m.cp_loss,
      mateBeforeMover: mateBM,
      mateAfterMover: mateAM,
      sacrifice: m.sacrifice,
      oppGapAfter: m.opp_gap_after,
      policyPrior: m.policy_prior,
      oppBestPolicy: m.opp_best_policy,
      strictness,
      moverRating: moverR,
      phase: m.phase,
      firstDepthBest: m.first_depth_best,
      materialLost: matLost,
      cpBeforeMover,
    });
    const bType = classifyBlunderType({
      cls,
      phase: m.phase,
      motifs: m.motifs,
      secondary,
      policyPrior: m.policy_prior,
      sharpness: m.sharpness,
      timeSpent: m.time_spent_seconds,
      clockSeconds: m.clock_seconds,
      isFortressSuspect: m.is_fortress_suspect,
    });

    const updated: MoveReview = {
      ...m,
      eval_before: evB,
      eval_after: evA,
      top_pvs: rePvs,
      best_ep_mover: Math.round(bestEpM * 10000) / 10000,
      played_ep_mover: Math.round(playedEpM * 10000) / 10000,
      ep_loss: Math.round(epLoss * 10000) / 10000,
      classification: cls,
      secondary_flags: secondary,
      classification_reason: reason,
      blunder_type: bType,
      is_garbage_time: isGarbageTimeEval(evB.cp, evB.mate),
      caps_move_accuracy: m.is_book || m.is_forced ? null : Math.round(caps2MoveAccuracy(bestEpM, playedEpM) * 10) / 10,
      lichess_move_accuracy: m.is_book || m.is_forced ? null : Math.round(lichessMoveAccuracy(bestEpM, playedEpM) * 10) / 10,
    };
    updated.coach_comment = generateMoveComment(updated, idx === lastBookIdx);

    const nextColor = m.color === 'white' ? 'black' : 'white';
    epBeforePrevForNext = epForMover(evB.ep_white, nextColor);
    prevEpLoss = epLoss;
    prevWasOppError = ['mistake', 'blunder', 'miss'].includes(cls) || epLoss >= EP_THRESHOLDS.inaccuracy_max;
    prevUci = m.uci;
    return updated;
  });

  const ws = buildPlayerSummary(moves, 'white', review.meta.white, wR, bR, review.meta.result, initEval.ep_white);
  const bs = buildPlayerSummary(moves, 'black', review.meta.black, bR, wR, review.meta.result, initEval.ep_white);
  const kms = selectKeyMoments(moves, 8);
  return {
    ...review,
    settings: { ...review.settings, bias_mode: biasMode, strictness },
    initial_eval: initEval,
    moves,
    white_summary: ws,
    black_summary: bs,
    key_moments: kms,
    coach_summary: generateGameSummary(ws, bs, review.meta.result, review.opening_name, review.opening_eco),
  };
}

export function exportAnnotatedPgnBrowser(review: FullReview): string {
  const hdr = [
    `[Event "${review.meta.event}"]`,
    review.meta.site ? `[Site "${review.meta.site}"]` : null,
    review.meta.date ? `[Date "${review.meta.date}"]` : null,
    `[White "${review.meta.white}"]`,
    `[Black "${review.meta.black}"]`,
    review.meta.white_elo ? `[WhiteElo "${review.meta.white_elo}"]` : null,
    review.meta.black_elo ? `[BlackElo "${review.meta.black_elo}"]` : null,
    `[Result "${review.meta.result}"]`,
    review.opening_eco ? `[ECO "${review.opening_eco}"]` : null,
    review.opening_name ? `[Opening "${review.opening_name}"]` : null,
    `[Annotator "Local Game Review ULTRA (${review.engine_name})"]`,
  ]
    .filter(Boolean)
    .join('\n');

  const nags: Record<string, string> = {
    genius: '$3',
    brilliant: '$3',
    great: '$1',
    tricky: '$5',
    inaccuracy: '$6',
    mistake: '$2',
    miss: '$2',
    blunder: '$4',
  };
  const body = review.moves
    .map((m) => {
      const prefix = m.color === 'white' ? `${m.move_number}. ` : '';
      const ev = m.eval_after;
      const evTag = ev.is_tb_sentinel && ev.tb_label ? ev.tb_label : ev.mate != null ? `#${ev.mate}` : ev.cp != null ? (ev.cp / 100).toFixed(2) : '0.00';
      const nag = nags[m.classification] ? ` ${nags[m.classification]}` : '';
      const best = m.best_move_san && m.best_move_uci !== m.uci && ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(m.classification) ? ` Best: ${m.best_move_san}` : '';
      return `${prefix}${m.san}${nag} {[%eval ${evTag}] [${m.classification.toUpperCase()}] ${m.coach_comment}${best}}`;
    })
    .join(' ');
  return `${hdr}\n\n${body} ${review.meta.result}\n`;
}
