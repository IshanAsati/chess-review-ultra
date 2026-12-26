// Dedicated browser Stockfish 19 WASM + Lc0 791556 Neural engine for all 36 bots, custom bots & Engine Arena!

import { Chess, type Move } from 'chess.js';
import { getSharedLc0BrowserOracle } from '../engine/lc0BrowserOracle';
import { StockfishWasmWorker } from '../engine/stockfishWorker';
import type { BotExpression, BotProfile, DialogueEvent } from './botsData';

const PIECE_VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

let botWorker: StockfishWasmWorker | null = null;
export function getBotWorker(): StockfishWasmWorker {
  if (!botWorker) botWorker = new StockfishWasmWorker();
  return botWorker;
}

export interface BotMoveChoice {
  uci: string;
  evalCpWhite: number | null;
  mateWhite: number | null;
  epWhite: number;
  depth?: number;
  nodes?: number;
  nps?: number;
  source?: 'stockfish' | 'lc0' | 'hybrid' | 'book' | 'random';
}

function cpToEpWhite(cp: number | null, mate: number | null): number {
  if (mate !== null) return mate > 0 ? 0.995 : 0.005;
  if (cp === null) return 0.5;
  return 1 / (1 + Math.exp(-0.0046 * Math.max(-1500, Math.min(1500, cp))));
}

function sampleFromPolicies(policies: Record<string, number>, legalUcis: string[], temp: number): string | null {
  const cands = legalUcis
    .map((u) => ({ u, p: Math.max(1e-6, policies[u] || 0) }))
    .filter((x) => x.p > 1e-5)
    .sort((a, b) => b.p - a.p)
    .slice(0, 8);
  if (cands.length === 0) return null;
  if (temp <= 0.08) return cands[0].u;
  const invT = 1 / Math.max(0.08, temp);
  const weights = cands.map((c) => Math.pow(c.p, invT));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < cands.length; i++) {
    r -= weights[i];
    if (r <= 0) return cands[i].u;
  }
  return cands[0].u;
}

export async function pickBotMove(
  bot: BotProfile,
  movesUci: string[],
  signal?: AbortSignal,
  startFen?: string
): Promise<BotMoveChoice> {
  const ch = startFen ? new Chess(startFen) : new Chess();
  const fenHistory: string[] = [ch.fen()];
  for (const u of movesUci) {
    ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
    fenHistory.push(ch.fen());
  }
  const legal = ch.moves({ verbose: true });
  if (legal.length === 0) throw new Error('No legal moves');
  if (legal.length === 1) {
    return {
      uci: `${legal[0].from}${legal[0].to}${legal[0].promotion || ''}`,
      evalCpWhite: null,
      mateWhite: null,
      epWhite: 0.5,
      source: 'stockfish',
    };
  }

  const legalUcis = legal.map((m) => `${m.from}${m.to}${m.promotion || ''}`);
  const sideIsWhite = ch.turn() === 'w';
  const s = bot.strength;

  // Follow configured forced opening moves when applicable!
  if (s.openingMoves && movesUci.length < s.openingMoves.length) {
    const nextBook = s.openingMoves[movesUci.length];
    if (nextBook && legalUcis.includes(nextBook)) {
      return { uci: nextBook, evalCpWhite: null, mateWhite: null, epWhite: 0.5, source: 'book' };
    }
  }

  // Ultra-beginner random slip (only in sf-skill / personality modes)
  if ((!s.engineMode || s.engineMode === 'sf-skill') && s.blunderRate > 0.45 && Math.random() < s.blunderRate * 0.45) {
    const caps = legal.filter((m) => m.captured);
    const pickPool = caps.length > 0 && Math.random() < 0.65 ? caps : legal;
    const mv = pickPool[Math.floor(Math.random() * pickPool.length)];
    return {
      uci: `${mv.from}${mv.to}${mv.promotion || ''}`,
      evalCpWhite: null,
      mateWhite: null,
      epWhite: 0.5,
      source: 'random',
    };
  }

  // Direct Lc0 791556 Neural Policy play (or Hybrid: Lc0 proposes, SF19 verifies!)
  if (s.engineMode === 'lc0' || s.engineMode === 'hybrid') {
    try {
      const oracle = getSharedLc0BrowserOracle();
      await oracle.init();
      const hist = fenHistory.slice(Math.max(0, fenHistory.length - 8));
      const insight = await oracle.query(hist, `${fenHistory.length}|${ch.fen()}`);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (insight) {
        const temp = s.lc0Temp ?? 0.25;

        if (s.engineMode === 'lc0') {
          const pickedUci = sampleFromPolicies(insight.policies, legalUcis, temp);
          if (pickedUci) {
            const epW = insight.ep_white;
            const approxCp = Math.round(Math.log(Math.max(0.005, epW) / Math.max(0.005, 1 - epW)) / 0.0046);
            return {
              uci: pickedUci,
              evalCpWhite: approxCp,
              mateWhite: null,
              epWhite: epW,
              depth: 1,
              nodes: 1,
              source: 'lc0',
            };
          }
        } else {
          // Hybrid: let Lc0 propose top-4 intuitive moves, let SF19 screen out tactical blunders!
          const lc0Top = legalUcis
            .map((u) => ({ u, p: insight.policies[u] || 0 }))
            .sort((a, b) => b.p - a.p)
            .slice(0, Math.min(4, legalUcis.length))
            .map((x) => x.u);
          const sfLines = await getBotWorker().analyse(movesUci, sideIsWhite, {
            fen: startFen,
            skillLevel: s.skill,
            depth: Math.max(6, Math.min(12, s.depth)),
            nodes: s.nodes,
            multipv: lc0Top.length,
            rootMoves: lc0Top,
            signal,
          });
          if (sfLines.length > 0 && sfLines[0].pv_uci[0]) {
            const top = sfLines[0];
            return {
              uci: top.pv_uci[0],
              evalCpWhite: top.cp,
              mateWhite: top.mate,
              epWhite: cpToEpWhite(top.cp, top.mate),
              depth: top.depth,
              nodes: top.nodes,
              nps: top.nps,
              source: 'hybrid',
            };
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      // Graceful fallback to Stockfish 19 WASM if WebGPU/ONNX fails!
      console.warn('Lc0 direct play unavailable, falling back to SF19:', err);
    }
  }

  const worker = getBotWorker();
  const useUciElo = s.engineMode === 'sf-elo' && s.uciElo !== undefined;
  const lines = await worker.analyse(movesUci, sideIsWhite, {
    fen: startFen,
    limitStrength: useUciElo,
    uciElo: useUciElo ? s.uciElo : undefined,
    skillLevel: useUciElo ? undefined : s.skill,
    movetime: s.movetime,
    depth: s.movetime ? undefined : s.depth,
    nodes: s.movetime ? undefined : s.nodes,
    multipv: Math.min(useUciElo ? 1 : s.multipv, legal.length),
    signal,
  });

  if (lines.length === 0) {
    const mv = legal[0];
    return { uci: `${mv.from}${mv.to}${mv.promotion || ''}`, evalCpWhite: null, mateWhite: null, epWhite: 0.5, source: 'stockfish' };
  }

  // Score candidate PV moves with personality bias + softmax temperature
  const sign = sideIsWhite ? 1 : -1;
  const scored = lines
    .filter((ln) => ln.pv_uci.length > 0)
    .map((ln) => {
      const uci = ln.pv_uci[0];
      const baseCp = ln.mate !== null ? (ln.mate > 0 ? 1800 : -1800) : ln.cp ?? 0;
      let moverScore = baseCp * sign;

      const mvObj = legal.find((m) => `${m.from}${m.to}${m.promotion || ''}` === uci);
      if (mvObj) {
        if (s.captureBias && mvObj.captured) moverScore += s.captureBias * (PIECE_VAL[mvObj.captured] >= 3 ? 1.2 : 0.7);
        if (s.checkBias && (mvObj.san.includes('+') || mvObj.san.includes('#'))) moverScore += s.checkBias;
      }
      return { uci, moverScore, cp: ln.cp, mate: ln.mate, depth: ln.depth, nodes: ln.nodes, nps: ln.nps };
    });

  let picked = scored[0];
  if (!useUciElo && scored.length > 1 && Math.random() < s.blunderRate) {
    const tail = scored.slice(1);
    picked = tail[Math.floor(Math.random() * tail.length)];
  } else if (!useUciElo && scored.length > 1 && s.temp > 0) {
    const maxS = Math.max(...scored.map((x) => x.moverScore));
    const weights = scored.map((x) => Math.exp((x.moverScore - maxS) / s.temp));
    const sumW = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * sumW;
    for (let i = 0; i < scored.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        picked = scored[i];
        break;
      }
    }
  }

  return {
    uci: picked.uci,
    evalCpWhite: picked.cp,
    mateWhite: picked.mate,
    epWhite: cpToEpWhite(picked.cp, picked.mate),
    depth: picked.depth,
    nodes: picked.nodes,
    nps: picked.nps,
    source: 'stockfish',
  };
}

export async function quickEvalPosition(
  movesUci: string[],
  startFen?: string
): Promise<{ cpWhite: number | null; mateWhite: number | null; epWhite: number; bestUci: string | null }> {
  const ch = startFen ? new Chess(startFen) : new Chess();
  for (const u of movesUci) {
    ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
  }
  if (ch.isCheckmate()) {
    const ep = ch.turn() === 'w' ? 0 : 1;
    return { cpWhite: ch.turn() === 'w' ? -10000 : 10000, mateWhite: 0, epWhite: ep, bestUci: null };
  }
  if (ch.isGameOver()) return { cpWhite: 0, mateWhite: null, epWhite: 0.5, bestUci: null };
  const sideIsWhite = ch.turn() === 'w';
  const lines = await getBotWorker().analyse(movesUci, sideIsWhite, { fen: startFen, skillLevel: 20, depth: 8, multipv: 1 });
  const top = lines[0];
  return {
    cpWhite: top?.cp ?? 0,
    mateWhite: top?.mate ?? null,
    epWhite: cpToEpWhite(top?.cp ?? 0, top?.mate ?? null),
    bestUci: top?.pv_uci[0] ?? null,
  };
}

// Instant smart event + expression detector for hilarious, spot-on bot commentary!
export function classifyMoveDialogue(args: {
  mv: Move;
  fenAfter: string;
  moverIsPlayer: boolean;
  ply: number;
  epLossMover: number;
  isCheckmate: boolean;
  isDraw: boolean;
}): { event: DialogueEvent; expression: BotExpression } {
  const { mv, fenAfter, moverIsPlayer, ply, epLossMover, isCheckmate, isDraw } = args;

  if (isCheckmate) {
    return moverIsPlayer
      ? { event: 'playerWin', expression: 'shocked' }
      : { event: 'botWin', expression: 'smug' };
  }
  if (isDraw) {
    return { event: 'draw', expression: 'neutral' };
  }

  // Captured a queen or rook? Instant dramatic line!
  if (mv.captured === 'q') {
    return moverIsPlayer
      ? { event: 'botQueenBlunder', expression: 'tilted' }
      : { event: 'playerQueenBlunder', expression: 'happy' };
  }
  if (mv.captured === 'r') {
    return moverIsPlayer
      ? { event: 'botMajorBlunder', expression: 'shocked' }
      : { event: 'playerMajorBlunder', expression: 'smug' };
  }

  // Did the mover just hang their own queen or rook directly en prise?
  const after = new Chess(fenAfter);
  const movedSq = mv.to;
  const oppColor = after.turn();
  const moverColor = oppColor === 'w' ? 'b' : 'w';
  const pieceAtTo = after.get(movedSq);
  if (pieceAtTo && pieceAtTo.type === 'q' && after.isAttacked(movedSq, oppColor) && !after.isAttacked(movedSq, moverColor)) {
    return moverIsPlayer
      ? { event: 'playerQueenBlunder', expression: 'happy' }
      : { event: 'botQueenBlunder', expression: 'tilted' };
  }
  if (pieceAtTo && pieceAtTo.type === 'r' && after.isAttacked(movedSq, oppColor) && !after.isAttacked(movedSq, moverColor)) {
    return moverIsPlayer
      ? { event: 'playerMajorBlunder', expression: 'smug' }
      : { event: 'botMajorBlunder', expression: 'shocked' };
  }

  // Huge eval drop blunder
  if (epLossMover >= 0.2) {
    return moverIsPlayer
      ? { event: 'playerBlunder', expression: 'smug' }
      : { event: 'botBlunder', expression: 'tilted' };
  }

  if (mv.san.includes('+')) {
    return moverIsPlayer
      ? { event: 'playerCheck', expression: 'shocked' }
      : { event: 'botCheck', expression: 'smug' };
  }
  if (mv.flags.includes('k') || mv.flags.includes('q')) {
    return { event: 'castle', expression: 'neutral' };
  }
  if (mv.captured) {
    return moverIsPlayer
      ? { event: 'playerCapture', expression: 'neutral' }
      : { event: 'botCapture', expression: 'happy' };
  }
  if (moverIsPlayer && epLossMover <= 0.004 && ply >= 12 && Math.random() < 0.18) {
    return { event: 'playerBrilliant', expression: 'shocked' };
  }
  if (ply <= 8) {
    return { event: 'opening', expression: 'neutral' };
  }
  return { event: 'quiet', expression: 'neutral' };
}

export function buildGamePgn(args: {
  whiteName: string;
  whiteElo: number;
  blackName: string;
  blackElo: number;
  result: string;
  timeControl: string;
  sanMoves: string[];
  startFen?: string;
}): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
  const startTurnIsBlack = args.startFen ? args.startFen.split(' ')[1] === 'b' : false;
  const startMoveNum = args.startFen ? Math.max(1, parseInt(args.startFen.split(' ')[5] || '1', 10) || 1) : 1;
  const hdr = [
    `[Event "Play vs Bots — Game Review ULTRA"]`,
    `[Site "https://chessfor.smartfools.in"]`,
    `[Date "${dateStr}"]`,
    `[White "${args.whiteName}"]`,
    `[Black "${args.blackName}"]`,
    `[WhiteElo "${args.whiteElo}"]`,
    `[BlackElo "${args.blackElo}"]`,
    `[Result "${args.result}"]`,
    args.timeControl ? `[TimeControl "${args.timeControl}"]` : null,
    args.startFen ? `[SetUp "1"]` : null,
    args.startFen ? `[FEN "${args.startFen}"]` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const tokens: string[] = [];
  args.sanMoves.forEach((san, idx) => {
    const absPly = (startTurnIsBlack ? 1 : 0) + idx;
    const mvNum = startMoveNum + Math.floor(absPly / 2);
    if (absPly % 2 === 0) tokens.push(`${mvNum}. ${san}`);
    else if (idx === 0) tokens.push(`${mvNum}... ${san}`);
    else tokens.push(san);
  });
  const body = tokens.join(' ');
  return `${hdr}\n\n${body} ${args.result}\n`;
}

// Bot W/L/D stats in localStorage
const STATS_KEY = 'crl_bot_records';
export interface BotRecord {
  w: number;
  l: number;
  d: number;
}
export function loadBotRecords(): Record<string, BotRecord> {
  try {
    return JSON.parse(localStorage.getItem(STATS_KEY) || '{}');
  } catch {
    return {};
  }
}
export function saveBotResult(botId: string, outcome: 'w' | 'l' | 'd'): Record<string, BotRecord> {
  const map = loadBotRecords();
  const cur = map[botId] || { w: 0, l: 0, d: 0 };
  cur[outcome] += 1;
  map[botId] = cur;
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
  return map;
}
