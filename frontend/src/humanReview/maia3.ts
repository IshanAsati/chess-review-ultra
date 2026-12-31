// Official Maia-3 (CSSLab/maia3) board tokenization, 8-ply history stack,
// 4352-move vocabulary, and legal-move softmax for browser ONNX Runtime inference.
// Model weights: bqrio/maia3-onnx (AGPL-3.0, derived from UofTCSSLab/Maia3-*).
import { Chess } from 'chess.js';

export type Maia3ModelId = '79m-history' | '23m' | '5m';

export interface Maia3ModelSpec {
  id: Maia3ModelId;
  label: string;
  shortLabel: string;
  url: string;
  approxBytes: number;
  sizeLabel: string;
  hasHistory: boolean;
  description: string;
}

export const MAIA3_CACHE_NAME = 'maia3-onnx-cache-v1';
export const MAIA3_MODEL_PREF_KEY = 'crl_maia3_model_v1';
export const DEFAULT_MAIA3_MODEL_ID: Maia3ModelId = '79m-history';

export const MAIA3_MODELS: Record<Maia3ModelId, Maia3ModelSpec> = {
  '79m-history': {
    id: '79m-history',
    label: 'Maia-3 79M + History (fp16)',
    shortLabel: 'Maia-3 79M',
    url: 'https://huggingface.co/bqrio/maia3-onnx/resolve/main/maia3-79m.fp16.history.onnx',
    approxBytes: 156_141_348,
    sizeLabel: '149 MB',
    hasHistory: true,
    description: 'Best accuracy — 78.9M params with real 8-ply move history.',
  },
  '23m': {
    id: '23m',
    label: 'Maia-3 23M (fp16)',
    shortLabel: 'Maia-3 23M',
    url: 'https://huggingface.co/bqrio/maia3-onnx/resolve/main/maia3-23m.fp16.onnx',
    approxBytes: 48_024_000,
    sizeLabel: '46 MB',
    hasHistory: false,
    description: 'Balanced speed and accuracy (22.9M params).',
  },
  '5m': {
    id: '5m',
    label: 'Maia-3 5M (fp16)',
    shortLabel: 'Maia-3 5M',
    url: 'https://huggingface.co/bqrio/maia3-onnx/resolve/main/maia3-5m.fp16.onnx',
    approxBytes: 11_325_000,
    sizeLabel: '11 MB',
    hasHistory: false,
    description: 'Smallest and fastest for phones or slow CPUs.',
  },
};

export const MAIA3_MODEL_ORDER: Maia3ModelId[] = ['79m-history', '23m', '5m'];
export const MAIA3_SQUARES = 64;
export const MAIA3_CHANNELS = 12;
export const MAIA3_HISTORY_SLOTS = 8;
export const MAIA3_HISTORY_CHANNELS = MAIA3_HISTORY_SLOTS * MAIA3_CHANNELS; // 96
export const MAIA3_VOCAB_SIZE = 4352;
export const MAIA3_ELO_MIN = 600;
export const MAIA3_ELO_MAX = 2600;

const FILES = 'abcdefgh';
const PROMOS = ['q', 'r', 'b', 'n'] as const;
const PIECE_MAP: Record<string, number> = {
  p: 0,
  n: 1,
  b: 2,
  r: 3,
  q: 4,
  k: 5,
};

let cachedVocab: { moves: string[]; moveToIdx: Map<string, number> } | null = null;

/** Matches CSSLab/maia3/maia3/utils.py::get_all_possible_moves() exactly (4096 + 256 = 4352). */
export function getMaia3Vocab(): { moves: string[]; moveToIdx: Map<string, number> } {
  if (cachedVocab) return cachedVocab;
  const moves: string[] = [];
  for (let fromRank = 0; fromRank < 8; fromRank++) {
    for (let fromFile = 0; fromFile < 8; fromFile++) {
      const fromSq = `${FILES[fromFile]}${fromRank + 1}`;
      for (let toRank = 0; toRank < 8; toRank++) {
        for (let toFile = 0; toFile < 8; toFile++) {
          moves.push(`${fromSq}${FILES[toFile]}${toRank + 1}`);
        }
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      for (const p of PROMOS) {
        moves.push(`${FILES[i]}7${FILES[j]}8${p}`);
      }
    }
  }
  const moveToIdx = new Map<string, number>();
  for (let i = 0; i < moves.length; i++) moveToIdx.set(moves[i], i);
  cachedVocab = { moves, moveToIdx };
  return cachedVocab;
}

export function mirrorSquare(sq: string): string {
  return `${sq[0]}${9 - parseInt(sq[1], 10)}`;
}

export function mirrorMove(uci: string): string {
  if (uci.length < 4) return uci;
  return `${mirrorSquare(uci.slice(0, 2))}${mirrorSquare(uci.slice(2, 4))}${uci.slice(4)}`;
}

export function clampMaia3Elo(elo: number): number {
  if (!Number.isFinite(elo)) return 1500;
  return Math.max(MAIA3_ELO_MIN, Math.min(MAIA3_ELO_MAX, elo));
}

/**
 * Matches CSSLab/maia3/maia3/dataset.py::tokenize_board() exactly.
 * - Shape: [64, 12] flattened row-major (sq * 12 + ch), sq = rank * 8 + file (a1=0 .. h8=63).
 * - When Black is to move, ranks are flipped (r -> 7 - r) and piece colors are swapped (w <-> b).
 * - Channels 0..5 = mover P,N,B,R,Q,K; channels 6..11 = opponent p,n,b,r,q,k.
 */
export function tokenizeMaia3Board(fen: string): Float32Array {
  const out = new Float32Array(MAIA3_SQUARES * MAIA3_CHANNELS);
  const chess = new Chess(fen);
  const mirror = chess.turn() === 'b';
  const board = chess.board(); // board[0] = rank 8 .. board[7] = rank 1

  for (let br = 0; br < 8; br++) {
    const rank = 7 - br; // 0 = rank 1 .. 7 = rank 8
    for (let file = 0; file < 8; file++) {
      const cell = board[br][file];
      if (!cell) continue;
      const typeIdx = PIECE_MAP[cell.type];
      if (typeIdx === undefined) continue;
      const outRank = mirror ? 7 - rank : rank;
      const isBlackPiece = mirror ? cell.color === 'w' : cell.color === 'b';
      const channel = typeIdx + (isBlackPiece ? 6 : 0);
      const sq = outRank * 8 + file;
      out[sq * MAIA3_CHANNELS + channel] = 1.0;
    }
  }
  return out;
}

/**
 * Build the [64, 96] history tensor for maia3-79m.fp16.history.onnx.
 * - historyFens: prior positions oldest-first (NOT required to include currentFen).
 * - Slot order: oldest first (channels 0..11), current last (channels 84..95).
 * - Each slot is tokenized from its OWN side to move.
 * - Games shorter than 8 plies pad at the front by repeating the earliest slot.
 */
export function encodeMaia3History(historyFens: string[] | undefined, currentFen: string): Float32Array {
  const raw = [...(historyFens ?? [])];
  // Append currentFen unless it already matches the final entry.
  if (raw.length === 0 || raw[raw.length - 1] !== currentFen) {
    raw.push(currentFen);
  }
  const windowFens = raw.slice(-MAIA3_HISTORY_SLOTS);
  const tokenizedSlots = windowFens.map((f) => tokenizeMaia3Board(f));
  while (tokenizedSlots.length < MAIA3_HISTORY_SLOTS) {
    tokenizedSlots.unshift(tokenizedSlots[0]);
  }

  const out = new Float32Array(MAIA3_SQUARES * MAIA3_HISTORY_CHANNELS);
  for (let slot = 0; slot < MAIA3_HISTORY_SLOTS; slot++) {
    const src = tokenizedSlots[slot];
    const chOffset = slot * MAIA3_CHANNELS;
    for (let sq = 0; sq < MAIA3_SQUARES; sq++) {
      const dstBase = sq * MAIA3_HISTORY_CHANNELS + chOffset;
      const srcBase = sq * MAIA3_CHANNELS;
      for (let c = 0; c < MAIA3_CHANNELS; c++) {
        out[dstBase + c] = src[srcBase + c];
      }
    }
  }
  return out;
}

/** Compute normalized legal-move probabilities from raw [4352] logits_move. */
export function softmaxLegalMoves(
  logits: ArrayLike<number>,
  fen: string,
  requestedLegalMoves: string[] | undefined,
  moveToIdx: Map<string, number>,
): { probabilities: Record<string, number>; topMove: string | null } {
  const isBlack = fen.split(' ')[1] === 'b';
  let candidates = requestedLegalMoves && requestedLegalMoves.length > 0 ? requestedLegalMoves : [];
  if (candidates.length === 0) {
    try {
      candidates = new Chess(fen)
        .moves({ verbose: true })
        .map((m) => `${m.from}${m.to}${m.promotion || ''}`);
    } catch {
      return { probabilities: {}, topMove: null };
    }
  }

  const scored: Array<{ uci: string; logit: number }> = [];
  const seen = new Set<string>();
  let maxLogit = -Infinity;

  for (const uci of candidates) {
    if (!uci || seen.has(uci)) continue;
    seen.add(uci);
    const key = isBlack ? mirrorMove(uci) : uci;
    const idx = moveToIdx.get(key);
    if (idx === undefined) continue;
    const val = Number(logits[idx]);
    if (!Number.isFinite(val)) continue;
    scored.push({ uci, logit: val });
    if (val > maxLogit) maxLogit = val;
  }

  if (scored.length === 0) return { probabilities: {}, topMove: null };

  let sum = 0;
  const exps = scored.map((s) => {
    const e = Math.exp(s.logit - maxLogit);
    sum += e;
    return e;
  });

  const probabilities: Record<string, number> = {};
  let topMove: string | null = null;
  let topProb = -1;
  for (let i = 0; i < scored.length; i++) {
    const p = sum > 0 ? exps[i] / sum : 1 / scored.length;
    probabilities[scored[i].uci] = p;
    if (p > topProb) {
      topProb = p;
      topMove = scored[i].uci;
    }
  }
  return { probabilities, topMove };
}

/** Convert raw [loss, draw, win] value logits to normalized probabilities (mover perspective). */
export function softmaxWdl(logits: ArrayLike<number>): { loss: number; draw: number; win: number } {
  const l = Number(logits[0] ?? 0);
  const d = Number(logits[1] ?? 0);
  const w = Number(logits[2] ?? 0);
  const m = Math.max(l, d, w);
  const el = Math.exp(l - m);
  const ed = Math.exp(d - m);
  const ew = Math.exp(w - m);
  const sum = el + ed + ew || 1;
  return { loss: el / sum, draw: ed / sum, win: ew / sum };
}

export function loadPreferredMaia3ModelId(): Maia3ModelId {
  try {
    const saved = localStorage.getItem(MAIA3_MODEL_PREF_KEY);
    if (saved === '79m-history' || saved === '23m' || saved === '5m') return saved;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_MAIA3_MODEL_ID;
}

export function savePreferredMaia3ModelId(id: Maia3ModelId): void {
  try {
    localStorage.setItem(MAIA3_MODEL_PREF_KEY, id);
  } catch {
    // ignore storage errors
  }
}
