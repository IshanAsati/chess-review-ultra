// REAL in-browser Lc0 791556 Neural Oracle powered by ONNX Runtime Web (WebGPU FP16 -> WASM fallback)!
// Uses the exact official Lc0 INPUT_CLASSICAL_112_PLANE encoding and kMoveStrs 1858-move policy map.

import { Chess, type PieceSymbol } from 'chess.js';
import * as ort from 'onnxruntime-web';

export interface BrowserNeuralInsight {
  policies: Record<string, number>; // uci -> [0..1]
  top_policy_uci: string | null;
  top_policy_prob: number;
  policy_entropy: number; // 0..100 normalized Shannon entropy (decision complexity)
  wdl_w: number; // white POV 0..1000
  wdl_d: number;
  wdl_l: number;
  ep_white: number; // white POV 0..1
  sharpness: number; // 0..100 (4 * W * L * 100)
  backend: 'webgpu' | 'wasm';
}

const MODEL_URL = '/models/lc0-791556-f16.onnx';
const POLICY_MAP_URL = '/lc0_policy_map.json';
const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

const FILES = 'abcdefgh';
const PIECE_ORDER: PieceSymbol[] = ['p', 'n', 'b', 'r', 'q', 'k'];

// IEEE-754 float32 -> float16 (binary16) encoder (works on all browsers even without Float16Array)
const _f32Buf = new Float32Array(1);
const _u32Buf = new Uint32Array(_f32Buf.buffer);

function floatToHalf(val: number): number {
  _f32Buf[0] = val;
  const x = _u32Buf[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((mant + 0x00001000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | ((mant + 0x00001000) >>> 13);
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >>> 15;
  const e = (h & 0x7c00) >>> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -1 : 1) * Infinity;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function readHalfOrFloat(data: unknown, idx: number): number {
  if (data instanceof Uint16Array) return halfToFloat(data[idx]);
  if (typeof Float16Array !== 'undefined' && data instanceof Float16Array) return Number(data[idx]);
  return Number((data as Float32Array)[idx]);
}

function flipUciRank(uci: string): string {
  const r1 = 9 - parseInt(uci[1], 10);
  const r2 = 9 - parseInt(uci[3], 10);
  return `${uci[0]}${r1}${uci[2]}${r2}${uci[4] || ''}`;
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

function computeSharpness(w: number, d: number, l: number): number {
  const tot = w + d + l;
  if (tot <= 0) return 0;
  return Math.round(Math.max(0, Math.min(100, 4 * (w / tot) * (l / tot) * 100)) * 10) / 10;
}

export class Lc0BrowserOracle {
  private session: ort.InferenceSession | null = null;
  private initPromise: Promise<void> | null = null;
  private uciToIdx = new Map<string, number>();
  private backend: 'webgpu' | 'wasm' = 'wasm';
  private cache = new Map<string, BrowserNeuralInsight>();

  get activeBackend(): 'webgpu' | 'wasm' {
    return this.backend;
  }

  async init(onStatus?: (msg: string) => void): Promise<void> {
    if (this.session) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        onStatus?.('Loading Lc0 791556 neural policy map...');
        const mapRes = await fetch(POLICY_MAP_URL);
        if (!mapRes.ok) throw new Error('Failed to load Lc0 policy map.');
        const moves = (await mapRes.json()) as string[];
        this.uciToIdx.clear();
        moves.forEach((m, idx) => this.uciToIdx.set(m, idx));

        // Configure WASM runtime CDN so Vercel stays lean
        ort.env.wasm.wasmPaths = ORT_WASM_CDN;
        ort.env.wasm.numThreads = 1;

        onStatus?.('Downloading Lc0 791556 FP16 weights (21.8 MB, cached by browser)...');
        // Check WebGPU + shader-f16 availability
        let preferWebGpu = false;
        try {
          const nav = navigator as unknown as { gpu?: { requestAdapter: () => Promise<{ features?: { has: (f: string) => boolean } } | null> } };
          if (nav.gpu) {
            const adapter = await nav.gpu.requestAdapter();
            if (adapter?.features?.has('shader-f16')) preferWebGpu = true;
          }
        } catch {
          preferWebGpu = false;
        }

        const eps: Array<'webgpu' | 'wasm'> = preferWebGpu ? ['webgpu', 'wasm'] : ['wasm'];
        let lastErr: unknown = null;
        for (const ep of eps) {
          try {
            onStatus?.(`Initializing Lc0 791556 neural engine (${ep.toUpperCase()})...`);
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
        throw lastErr ?? new Error('Unable to initialize ONNX Runtime session for Lc0.');
      } catch (err) {
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  private encodeClassical112(fens: string[], sideIsWhite: boolean, rule50: number): Uint16Array {
    // 112 * 8 * 8 = 7168 values in NCHW float16
    const f32 = new Float32Array(112 * 64);
    const ours = sideIsWhite ? 'w' : 'b';
    const theirs = sideIsWhite ? 'b' : 'w';

    // Track repetitions across full provided history
    const posCounts = new Map<string, number>();
    const countsAt: number[] = [];
    for (const f of fens) {
      const k = f.split(' ').slice(0, 4).join(' ');
      const c = (posCounts.get(k) || 0) + 1;
      posCounts.set(k, c);
      countsAt.push(c);
    }

    const lastIdx = fens.length - 1;
    for (let h = 0; h < 8; h++) {
      const idx = lastIdx - h;
      if (idx < 0) continue;
      const ch = new Chess(fens[idx]);
      const board = ch.board();
      const base = h * 13;

      for (let r = 0; r < 8; r++) {
        // chess.js row 0 = rank 8, row 7 = rank 1
        const boardRank = 7 - r;
        const planeRank = sideIsWhite ? boardRank : 7 - boardRank;
        for (let f = 0; f < 8; f++) {
          const p = board[r][f];
          if (!p) continue;
          const ptIdx = PIECE_ORDER.indexOf(p.type);
          if (ptIdx < 0) continue;
          const plane = base + (p.color === ours ? ptIdx : 6 + ptIdx);
          f32[plane * 64 + planeRank * 8 + f] = 1.0;
        }
      }
      if (countsAt[idx] >= 2) {
        f32.fill(1.0, (base + 12) * 64, (base + 13) * 64);
      }
    }

    // Castling planes (104: our 0-0-0, 105: our 0-0, 106: their 0-0-0, 107: their 0-0)
    const castleStr = fens[lastIdx].split(' ')[2] || '-';
    const weQ = sideIsWhite ? castleStr.includes('Q') : castleStr.includes('q');
    const weK = sideIsWhite ? castleStr.includes('K') : castleStr.includes('k');
    const theyQ = sideIsWhite ? castleStr.includes('q') : castleStr.includes('Q');
    const theyK = sideIsWhite ? castleStr.includes('k') : castleStr.includes('K');
    if (weQ) f32.fill(1.0, 104 * 64, 105 * 64);
    if (weK) f32.fill(1.0, 105 * 64, 106 * 64);
    if (theyQ) f32.fill(1.0, 106 * 64, 107 * 64);
    if (theyK) f32.fill(1.0, 107 * 64, 108 * 64);

    // 108: side to move is black
    if (!sideIsWhite) f32.fill(1.0, 108 * 64, 109 * 64);
    // 109: rule50 halfmove clock (raw integer in classical 112-plane)
    f32.fill(rule50, 109 * 64, 110 * 64);
    // 110: all zeros
    // 111: all ones (edge detection)
    f32.fill(1.0, 111 * 64, 112 * 64);

    // Convert to IEEE-754 float16 Uint16Array (universal across all browsers & TS targets)
    const out = new Uint16Array(f32.length);
    for (let i = 0; i < f32.length; i++) out[i] = floatToHalf(f32[i]);
    return out;
  }

  async query(fensHistory: string[], cacheKey?: string): Promise<BrowserNeuralInsight | null> {
    if (!this.session) return null;
    const fen = fensHistory[fensHistory.length - 1];
    const key = cacheKey || fen;
    if (this.cache.has(key)) return this.cache.get(key)!;

    const ch = new Chess(fen);
    if (ch.isGameOver()) return null;

    const sideIsWhite = ch.turn() === 'w';
    const rule50 = parseInt(fen.split(' ')[4] || '0', 10) || 0;
    const halfBuf = this.encodeClassical112(fensHistory, sideIsWhite, rule50);

    const inputTensor = new ort.Tensor('float16', halfBuf as unknown as Uint16Array, [1, 112, 8, 8]);
    const outputs = await this.session.run({ '/input/planes': inputTensor });

    const wdlData = outputs['/output/wdl']?.data;
    const polData = outputs['/output/policy']?.data;
    if (!wdlData || !polData) return null;

    // Decode WDL (STM perspective -> White perspective)
    let wStm = readHalfOrFloat(wdlData, 0);
    let dStm = readHalfOrFloat(wdlData, 1);
    let lStm = readHalfOrFloat(wdlData, 2);
    const wdlSum = wStm + dStm + lStm;
    if (wdlSum < 0.9 || wdlSum > 1.1 || wStm < -0.01 || lStm < -0.01) {
      const mx = Math.max(wStm, dStm, lStm);
      wStm = Math.exp(wStm - mx);
      dStm = Math.exp(dStm - mx);
      lStm = Math.exp(lStm - mx);
      const s = wStm + dStm + lStm;
      wStm /= s;
      dStm /= s;
      lStm /= s;
    }
    const wW = Math.round((sideIsWhite ? wStm : lStm) * 1000);
    const wD = Math.round(dStm * 1000);
    const wL = Math.max(0, 1000 - wW - wD);
    const epWhite = (wW + 0.5 * wD) / 1000;

    // Decode Policy over legal moves ONLY via softmax
    const legal = ch.moves({ verbose: true });
    const rawLogits: Array<{ uci: string; logit: number }> = [];
    for (const mv of legal) {
      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      let nnUci = sideIsWhite ? uci : flipUciRank(uci);
      // Lc0 encodes castling as king-captures-rook (e1h1 / e1a1) inside kMoveStrs
      if (mv.flags.includes('k')) nnUci = 'e1h1';
      else if (mv.flags.includes('q')) nnUci = 'e1a1';
      // Lc0 encodes knight underpromotion without 'n' suffix in kMoveStrs
      else if (nnUci.length === 5 && nnUci[4] === 'n') nnUci = nnUci.slice(0, 4);
      const idx = this.uciToIdx.get(nnUci);
      if (idx !== undefined) {
        const val = readHalfOrFloat(polData, idx);
        rawLogits.push({ uci, logit: Number.isFinite(val) ? val : -10 });
      }
    }

    const policies: Record<string, number> = {};
    let topUci: string | null = null;
    let topP = 0;
    if (rawLogits.length > 0) {
      const maxL = Math.max(...rawLogits.map((x) => x.logit));
      const exps = rawLogits.map((x) => ({ uci: x.uci, e: Math.exp(x.logit - maxL) }));
      const sumE = exps.reduce((a, b) => a + b.e, 0);
      for (const item of exps) {
        const p = sumE > 0 ? item.e / sumE : 0;
        policies[item.uci] = Math.round(p * 10000) / 10000;
        if (p > topP) {
          topP = p;
          topUci = item.uci;
        }
      }
    }

    const insight: BrowserNeuralInsight = {
      policies,
      top_policy_uci: topUci,
      top_policy_prob: Math.round(topP * 10000) / 10000,
      policy_entropy: computeEntropy(policies),
      wdl_w: wW,
      wdl_d: wD,
      wdl_l: wL,
      ep_white: Math.round(epWhite * 10000) / 10000,
      sharpness: computeSharpness(wW, wD, wL),
      backend: this.backend,
    };

    if (this.cache.size > 4000) this.cache.clear();
    this.cache.set(key, insight);
    return insight;
  }
}

let sharedOracle: Lc0BrowserOracle | null = null;
export function getSharedLc0BrowserOracle(): Lc0BrowserOracle {
  if (!sharedOracle) sharedOracle = new Lc0BrowserOracle();
  return sharedOracle;
}

export const BOARD_FILES = FILES;
