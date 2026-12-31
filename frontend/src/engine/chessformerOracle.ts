// Custom Chessformer analysis oracle (ml/model.py -> ONNX) for browser Game Review.
// Mirrors ml/encoding.py feature layout exactly: [64 squares x 28 channels], a1=0..h8=63.

import { Chess, type PieceSymbol } from 'chess.js';
import * as ort from 'onnxruntime-web';

export type ChessformerConceptName =
  | 'material'
  | 'king_safety'
  | 'piece_activity'
  | 'pawn_structure'
  | 'space'
  | 'initiative';

export interface ChessformerConcepts {
  material: number;
  king_safety: number;
  piece_activity: number;
  pawn_structure: number;
  space: number;
  initiative: number;
  [key: string]: number;
}

export interface ChessformerInsight {
  wdl_stm: [number, number, number]; // STM POV probabilities [win, draw, loss]
  wdl_white: [number, number, number]; // white POV probabilities
  ep_stm: number;
  ep_white: number;
  policies: Record<string, number>; // uci -> P(move)
  top_move_uci: string | null;
  top_move_prob: number;
  policy_entropy: number; // 0..100 normalized
  blunder_prob: number; // P(STM blunders >= 0.15 EP at this position, Elo-conditioned)
  concepts: ChessformerConcepts; // STM POV, each in [0, 1]
  backend: 'webgpu' | 'wasm';
}

const MODEL_URL = '/models/chessformer-analysis.onnx';
const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

const N_SQUARES = 64;
const N_CHANNELS = 28;
const ELO_MIN = 600;
const ELO_MAX = 2400;
const ELO_STEP = 100;
const NUM_ELO_BUCKETS = 19;

const PIECE_ORDER: PieceSymbol[] = ['p', 'n', 'b', 'r', 'q', 'k'];
const PROMO_ORDER = ['q', 'r', 'b', 'n'] as const;
const CONCEPT_NAMES: ChessformerConceptName[] = [
  'material',
  'king_safety',
  'piece_activity',
  'pawn_structure',
  'space',
  'initiative',
];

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
 * 26 repetition, 27 rule50 halfmove clock.
 */
export function encodeBoardFeatures(fen: string, fensHistory?: string[]): Float32Array {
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

function computeEntropy(policies: Record<string, number>): number {
  const probs = Object.values(policies).filter((p) => p > 1e-6);
  if (probs.length <= 1) return 0;
  const total = probs.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  const h = -probs.reduce((acc, p) => {
    const q = p / total;
    return acc + q * Math.log(q);
  }, 0);
  const hMax = Math.log(Math.min(probs.length, 16));
  return hMax > 0 ? Math.round(Math.max(0, Math.min(100, (h / hMax) * 100)) * 10) / 10 : 0;
}

export class ChessformerOracle {
  private session: ort.InferenceSession | null = null;
  private initPromise: Promise<void> | null = null;
  private backend: 'webgpu' | 'wasm' = 'wasm';
  private cache = new Map<string, ChessformerInsight>();

  get activeBackend(): 'webgpu' | 'wasm' {
    return this.backend;
  }

  get ready(): boolean {
    return this.session !== null;
  }

  async init(onStatus?: (msg: string) => void): Promise<void> {
    if (this.session) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        ort.env.wasm.wasmPaths = ORT_WASM_CDN;
        ort.env.wasm.numThreads = 1;

        let preferWebGpu = false;
        try {
          const nav = navigator as unknown as {
            gpu?: {
              requestAdapter: () => Promise<{ features?: { has: (f: string) => boolean } } | null>;
            };
          };
          if (nav.gpu) {
            const adapter = await nav.gpu.requestAdapter();
            if (adapter?.features?.has('shader-f16')) preferWebGpu = true;
          }
        } catch {
          preferWebGpu = false;
        }

        onStatus?.('Downloading Chessformer analysis weights (5.3M params)...');
        const eps: Array<'webgpu' | 'wasm'> = preferWebGpu ? ['webgpu', 'wasm'] : ['wasm'];
        let lastErr: unknown = null;
        for (const ep of eps) {
          try {
            onStatus?.(`Initializing Chessformer neural oracle (${ep.toUpperCase()})...`);
            this.session = await ort.InferenceSession.create(MODEL_URL, {
              executionProviders: [ep],
              graphOptimizationLevel: 'all',
            });
            this.backend = ep;
            return;
          } catch (err) {
            lastErr = err;
          }
        }
        throw lastErr ?? new Error('Unable to initialize ONNX Runtime session for Chessformer.');
      } catch (err) {
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  async query(
    fen: string,
    selfElo: number,
    oppoElo: number,
    fensHistory?: string[],
    cacheKey?: string
  ): Promise<ChessformerInsight | null> {
    if (!this.session) return null;
    const ch = new Chess(fen);
    if (ch.isGameOver()) return null;

    const selfBucket = eloToBucket(selfElo);
    const oppoBucket = eloToBucket(oppoElo);
    const reps = repetitionCount(fensHistory, fen);
    const key = cacheKey || `${positionKey(fen)}|${selfBucket}|${oppoBucket}|${reps}`;
    if (this.cache.has(key)) return this.cache.get(key)!;

    const boardFeat = encodeBoardFeatures(fen, fensHistory);
    const legalMask = new Float32Array(4096);
    const legal = ch.moves({ verbose: true });
    for (const mv of legal) {
      const fromIdx = squareIndex(mv.from);
      const toIdx = squareIndex(mv.to);
      legalMask[fromIdx * 64 + toIdx] = 1.0;
    }

    const feeds: Record<string, ort.Tensor> = {
      board_feat: new ort.Tensor('float32', boardFeat, [1, N_SQUARES, N_CHANNELS]),
      self_elo: new ort.Tensor('int32', Int32Array.from([selfBucket]), [1]),
      oppo_elo: new ort.Tensor('int32', Int32Array.from([oppoBucket]), [1]),
      legal_mask: new ort.Tensor('float32', legalMask, [1, 4096]),
    };
    const outputs = await this.session.run(feeds);
    const wdlData = outputs['wdl_probs']?.data as Float32Array | undefined;
    const polData = outputs['policy_probs']?.data as Float32Array | undefined;
    const promoData = outputs['promo_probs']?.data as Float32Array | undefined;
    const blunderData = outputs['blunder_prob']?.data as Float32Array | undefined;
    const conceptData = outputs['concepts']?.data as Float32Array | undefined;
    if (!wdlData || !polData || !promoData || !blunderData || !conceptData) return null;

    const wStm = wdlData[0] ?? 1 / 3;
    const dStm = wdlData[1] ?? 1 / 3;
    const lStm = wdlData[2] ?? 1 / 3;
    const sideIsWhite = ch.turn() === 'w';
    const wdlStm: [number, number, number] = [wStm, dStm, lStm];
    const wdlWhite: [number, number, number] = sideIsWhite ? wdlStm : [lStm, dStm, wStm];

    const policies: Record<string, number> = {};
    let topUci: string | null = null;
    let topP = 0;
    for (const mv of legal) {
      const fromIdx = squareIndex(mv.from);
      const toIdx = squareIndex(mv.to);
      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      let p = polData[fromIdx * 64 + toIdx] ?? 0;
      if (mv.promotion) {
        const promoIdx = PROMO_ORDER.indexOf(mv.promotion as (typeof PROMO_ORDER)[number]);
        if (promoIdx >= 0) p *= promoData[toIdx * 4 + promoIdx] ?? 0;
      }
      p = Number.isFinite(p) ? p : 0;
      policies[uci] = Math.round(p * 100000) / 100000;
      if (p > topP) {
        topP = p;
        topUci = uci;
      }
    }

    const concepts = {} as ChessformerConcepts;
    for (let i = 0; i < CONCEPT_NAMES.length; i++) {
      concepts[CONCEPT_NAMES[i]] = Math.round((conceptData[i] ?? 0) * 10000) / 10000;
    }

    const epStm = wStm + 0.5 * dStm;
    const epWhite = sideIsWhite ? epStm : 1 - epStm;
    const insight: ChessformerInsight = {
      wdl_stm: wdlStm,
      wdl_white: wdlWhite,
      ep_stm: Math.round(epStm * 10000) / 10000,
      ep_white: Math.round(epWhite * 10000) / 10000,
      policies,
      top_move_uci: topUci,
      top_move_prob: Math.round(topP * 100000) / 100000,
      policy_entropy: computeEntropy(policies),
      blunder_prob: Math.round((blunderData[0] ?? 0) * 10000) / 10000,
      concepts,
      backend: this.backend,
    };

    if (this.cache.size > 3000) this.cache.clear();
    this.cache.set(key, insight);
    return insight;
  }
}

let sharedChessformer: ChessformerOracle | null = null;
export function getSharedChessformerOracle(): ChessformerOracle {
  if (!sharedChessformer) sharedChessformer = new ChessformerOracle();
  return sharedChessformer;
}

export function chessformerConceptNames(): ChessformerConceptName[] {
  return CONCEPT_NAMES.slice();
}
