// Vite module Web Worker: Chessformer ONNX human policy server.
// encodeBoardFeatures / eloToBucket / squareIndex / repetitionCount below mirror
// frontend/src/engine/chessformerOracle.ts and ml/encoding.py exactly.
import { Chess } from 'chess.js';
import * as ort from 'onnxruntime-web';
import type { PolicySource } from './types';
import { computeHeuristicPolicy } from './humanPolicy';

const MODEL_URL = '/models/chessformer-analysis.onnx';
const N_SQUARES = 64;
const N_CHANNELS = 28;
const LEGAL_MASK_SIZE = 4096; // 64 * 64 from-to plane
const ELO_MIN = 600;
const ELO_MAX = 2400;
const ELO_STEP = 100;
const NUM_ELO_BUCKETS = 19;

const PIECE_ORDER: string[] = ['p', 'n', 'b', 'r', 'q', 'k'];
const PROMO_ORDER: string[] = ['q', 'r', 'b', 'n'];
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

interface PolicyRequest {
  type: 'policy';
  id: number;
  fen: string;
  elo: number;
  legalMoves: string[];
  historyFens?: string[];
}

interface StatusRequest {
  type: 'status';
}

type Incoming = PolicyRequest | StatusRequest;

type Outgoing =
  | { type: 'status'; provider: PolicySource; crossOriginIsolated: boolean }
  | {
      type: 'policy';
      id: number;
      probabilities: Record<string, number>;
      source: PolicySource;
    }
  | { type: 'error'; id?: number; message: string };

// No WebWorker lib in this tsconfig: cast self explicitly.
const ctx = self as unknown as {
  postMessage: (message: unknown) => void;
  onmessage: ((event: MessageEvent) => void) | null;
};
const crossOriginIsolated =
  (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;

interface SessionBundle {
  session: ort.InferenceSession;
  provider: 'webgpu' | 'wasm';
}

let provider: PolicySource = 'heuristic-fallback';
let bundle: SessionBundle | null = null;
let bundlePromise: Promise<SessionBundle | null> | null = null;

// --- ORT configuration: self-hosted wasm under /ort/ ---
// Keep single-threaded inside our worker so ORT never tries to spawn its own
// pthread helper relative to the bundled worker chunk (which is absent under Vite).
ort.env.wasm.wasmPaths = '/ort/';
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

function post(message: Outgoing): void {
  ctx.postMessage(message);
}

function broadcastStatus(): void {
  post({ type: 'status', provider, crossOriginIsolated });
}

async function createBundle(): Promise<SessionBundle | null> {
  try {
    const session = await ort.InferenceSession.create(MODEL_URL, {
      executionProviders: ['webgpu', 'wasm'],
      graphOptimizationLevel: 'all',
    });
    const hasGpu =
      typeof navigator !== 'undefined' &&
      Boolean((navigator as { gpu?: unknown }).gpu);
    return { session, provider: hasGpu ? 'webgpu' : 'wasm' };
  } catch {
    try {
      const session = await ort.InferenceSession.create(MODEL_URL, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      return { session, provider: 'wasm' };
    } catch {
      return null;
    }
  }
}

function loadBundle(): Promise<SessionBundle | null> {
  if (!bundlePromise) {
    bundlePromise = createBundle()
      .then((created) => {
        bundle = created;
        provider = created ? created.provider : 'heuristic-fallback';
        broadcastStatus();
        return created;
      })
      .catch(() => {
        bundle = null;
        provider = 'heuristic-fallback';
        broadcastStatus();
        return null;
      });
  }
  return bundlePromise;
}

// --- Encoding helpers (mirrors chessformerOracle.ts / ml/encoding.py) ---

function eloToBucket(elo: number): number {
  const clamped = Math.max(ELO_MIN, Math.min(ELO_MAX, Math.round(elo || 1200)));
  return Math.max(0, Math.min(NUM_ELO_BUCKETS - 1, Math.floor((clamped - ELO_MIN) / ELO_STEP)));
}

function squareIndex(sq: string): number {
  const file = sq.charCodeAt(0) - 97; // a..h -> 0..7
  const rank = parseInt(sq[1], 10) - 1; // 1..8 -> 0..7
  return rank * 8 + file;
}

function positionKey(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

function repetitionCount(fensHistory: string[] | undefined, currentFen: string): number {
  if (!fensHistory || fensHistory.length === 0) return 1;
  const key = positionKey(currentFen);
  let count = 0;
  for (const f of fensHistory) {
    if (positionKey(f) === key) count += 1;
  }
  return Math.max(1, count);
}

/**
 * Encode a position into the [64, 28] float32 board token tensor used by ml/model.py.
 * Channels: 0..11 pieces (white P,N,B,R,Q,K then black), 12 side-to-move black,
 * 13..16 castling WK/WQ/BK/BQ, 17..24 en-passant file one-hot, 25 ep active,
 * 26 repetition (capped at 2), 27 rule50 halfmove clock / 100. a1 = square 0 .. h8 = 63.
 */
function encodeBoardFeatures(fen: string, fensHistory?: string[]): Float32Array {
  const feat = new Float32Array(N_SQUARES * N_CHANNELS);
  const ch = new Chess(fen);
  const board = ch.board(); // board[0] = rank 8, board[7] = rank 1
  const parts = fen.split(' ');

  for (let r = 0; r < 8; r++) {
    const rankIndex = 7 - r; // 0 = rank 1 .. 7 = rank 8
    for (let f = 0; f < 8; f++) {
      const piece = board[r][f];
      if (!piece) continue;
      const typeIdx = PIECE_ORDER.indexOf(piece.type);
      if (typeIdx < 0) continue;
      const colorOffset = piece.color === 'w' ? 0 : 6;
      const sq = rankIndex * 8 + f;
      feat[sq * N_CHANNELS + colorOffset + typeIdx] = 1.0;
    }
  }

  const stmBlack = ch.turn() === 'b' ? 1.0 : 0.0;
  const castling = parts[2] || '-';
  const castleBits = [
    castling.includes('K') ? 1.0 : 0.0,
    castling.includes('Q') ? 1.0 : 0.0,
    castling.includes('k') ? 1.0 : 0.0,
    castling.includes('q') ? 1.0 : 0.0,
  ];
  const epSq = parts[3] || '-';
  const epFile = epSq !== '-' ? epSq.charCodeAt(0) - 97 : -1;
  const rep = Math.min(Math.max(repetitionCount(fensHistory, fen) - 1, 0), 2) / 2;
  const rule50 = Math.min(100, Math.max(0, parseInt(parts[4] || '0', 10) || 0)) / 100;

  for (let sq = 0; sq < N_SQUARES; sq++) {
    const base = sq * N_CHANNELS;
    feat[base + 12] = stmBlack;
    feat[base + 13] = castleBits[0];
    feat[base + 14] = castleBits[1];
    feat[base + 15] = castleBits[2];
    feat[base + 16] = castleBits[3];
    if (epFile >= 0 && epFile < 8) {
      feat[base + 17 + epFile] = 1.0;
      feat[base + 25] = 1.0;
    }
    feat[base + 26] = rep;
    feat[base + 27] = rule50;
  }
  return feat;
}

interface SimpleMove {
  from: string;
  to: string;
  promotion?: string;
}

function legalMoveList(requested: string[], fen: string): SimpleMove[] {
  const valid: SimpleMove[] = [];
  const seen = new Set<string>();
  for (const uci of requested) {
    if (typeof uci !== 'string' || !UCI_MOVE.test(uci) || seen.has(uci)) continue;
    seen.add(uci);
    valid.push({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci.slice(4, 5) : undefined,
    });
  }
  if (valid.length > 0) return valid;
  try {
    return new Chess(fen)
      .moves({ verbose: true })
      .map((mv) => ({ from: mv.from, to: mv.to, promotion: mv.promotion }));
  } catch {
    return [];
  }
}

function heuristicPolicy(fen: string, elo: number): Record<string, number> {
  try {
    return computeHeuristicPolicy(fen, elo);
  } catch {
    return {};
  }
}

function probabilitiesAreValid(probabilities: Record<string, number>): boolean {
  const values = Object.values(probabilities);
  const sum = values.reduce((a, b) => a + b, 0);
  return values.length > 0 && Number.isFinite(sum) && sum > 0;
}

async function runChessformerPolicy(
  moveList: SimpleMove[],
  fen: string,
  elo: number,
  historyFens?: string[],
): Promise<Record<string, number> | null> {
  if (!bundle) return null;
  const bucket = eloToBucket(elo);
  const boardFeat = encodeBoardFeatures(fen, historyFens);
  const legalMask = new Float32Array(LEGAL_MASK_SIZE);
  for (const mv of moveList) {
    const fromIdx = squareIndex(mv.from);
    const toIdx = squareIndex(mv.to);
    if (fromIdx < 0 || fromIdx >= N_SQUARES || toIdx < 0 || toIdx >= N_SQUARES) continue;
    legalMask[fromIdx * 64 + toIdx] = 1.0;
  }

  const feeds: Record<string, ort.Tensor> = {
    board_feat: new ort.Tensor('float32', boardFeat, [1, N_SQUARES, N_CHANNELS]),
    self_elo: new ort.Tensor('int32', Int32Array.from([bucket]), [1]),
    oppo_elo: new ort.Tensor('int32', Int32Array.from([bucket]), [1]),
    legal_mask: new ort.Tensor('float32', legalMask, [1, LEGAL_MASK_SIZE]),
  };
  const outputs = await bundle.session.run(feeds);
  const polData = outputs['policy_probs']?.data as Float32Array | undefined;
  const promoData = outputs['promo_probs']?.data as Float32Array | undefined;
  if (!polData || !promoData) return null;

  const probabilities: Record<string, number> = {};
  for (const mv of moveList) {
    const fromIdx = squareIndex(mv.from);
    const toIdx = squareIndex(mv.to);
    if (fromIdx < 0 || fromIdx >= N_SQUARES || toIdx < 0 || toIdx >= N_SQUARES) continue;
    let p = polData[fromIdx * 64 + toIdx] ?? 0;
    if (mv.promotion) {
      const promoIdx = PROMO_ORDER.indexOf(mv.promotion);
      if (promoIdx >= 0) p *= promoData[toIdx * 4 + promoIdx] ?? 0;
    }
    if (!Number.isFinite(p) || p < 0) p = 0;
    const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    probabilities[uci] = Math.round(p * 100000) / 100000;
  }
  if (!probabilitiesAreValid(probabilities)) return null;
  return probabilities;
}

async function handlePolicy(msg: PolicyRequest): Promise<void> {
  let result: { probabilities: Record<string, number>; source: PolicySource } = {
    probabilities: heuristicPolicy(msg.fen, msg.elo),
    source: 'heuristic-fallback',
  };

  try {
    const moveList = legalMoveList(Array.isArray(msg.legalMoves) ? msg.legalMoves : [], msg.fen);
    if (moveList.length > 0) {
      const created = await loadBundle();
      if (created) {
        const onnxPolicy = await runChessformerPolicy(
          moveList,
          msg.fen,
          msg.elo,
          msg.historyFens,
        ).catch(() => null);
        if (onnxPolicy) {
          result = { probabilities: onnxPolicy, source: created.provider };
        }
      }
    }
  } catch {
    /* fall through with whatever result we have (starts as heuristic) */
  }

  if (!probabilitiesAreValid(result.probabilities)) {
    result = {
      probabilities: heuristicPolicy(msg.fen, msg.elo),
      source: 'heuristic-fallback',
    };
  }

  if (probabilitiesAreValid(result.probabilities)) {
    post({
      type: 'policy',
      id: msg.id,
      probabilities: result.probabilities,
      source: result.source,
    });
    return;
  }

  // Even the heuristic failed catastrophically — only now surface an error.
  post({
    type: 'error',
    id: msg.id,
    message: 'Policy computation failed (ONNX and heuristic fallback unavailable)',
  });
}

ctx.onmessage = (event: MessageEvent) => {
  const msg = event.data as Incoming | null;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'status') {
    broadcastStatus();
    return;
  }
  if (msg.type !== 'policy') return;
  void handlePolicy(msg);
};

// Kick off session creation immediately so init() sees the real provider.
void loadBundle();
