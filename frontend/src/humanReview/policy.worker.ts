// Vite module Web Worker: Maia-3 ONNX (bqrio/maia3-onnx, AGPL-3.0) human policy server.
// Default model: maia3-79m.fp16.history.onnx (78.9M params, real 8-ply history).
// Persists downloaded weights in the browser Cache API so each user downloads only once.
import * as ort from 'onnxruntime-web';
import type { PolicySource } from './types';
import { computeHeuristicPolicy } from './humanPolicy';
import {
  clampMaia3Elo,
  DEFAULT_MAIA3_MODEL_ID,
  encodeMaia3History,
  getMaia3Vocab,
  MAIA3_CACHE_NAME,
  MAIA3_CHANNELS,
  MAIA3_HISTORY_CHANNELS,
  MAIA3_MODELS,
  MAIA3_SQUARES,
  softmaxLegalMoves,
  softmaxWdl,
  tokenizeMaia3Board,
  type Maia3ModelId,
} from './maia3';

type Incoming =
  | {
      type: 'policy';
      id: number;
      fen: string;
      elo: number;
      legalMoves: string[];
      historyFens?: string[];
    }
  | { type: 'status' }
  | { type: 'init'; modelId?: Maia3ModelId; forceDownload?: boolean }
  | { type: 'setModel'; modelId: Maia3ModelId; autoLoad?: boolean };

type Outgoing =
  | {
      type: 'status';
      provider: PolicySource;
      crossOriginIsolated: boolean;
      modelId: Maia3ModelId;
      modelLabel: string;
      cached: boolean;
      loading: boolean;
      error?: string | null;
    }
  | {
      type: 'progress';
      modelId: Maia3ModelId;
      loaded: number;
      total: number;
      stage: 'downloading' | 'compiling' | 'ready';
    }
  | {
      type: 'policy';
      id: number;
      probabilities: Record<string, number>;
      source: PolicySource;
      modelLabel?: string;
      wdl?: { loss: number; draw: number; win: number };
    }
  | { type: 'error'; id?: number; message: string };

const ctx = self as unknown as {
  postMessage: (message: unknown) => void;
  onmessage: ((event: MessageEvent) => void) | null;
};

const crossOriginIsolated =
  (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;

// Keep single-threaded inside our worker so ORT works with zero COOP/COEP headers.
ort.env.wasm.wasmPaths = '/ort/';
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

interface SessionBundle {
  modelId: Maia3ModelId;
  session: ort.InferenceSession;
  provider: 'webgpu' | 'wasm';
  hasHistoryInput: boolean;
}

let activeModelId: Maia3ModelId = DEFAULT_MAIA3_MODEL_ID;
let provider: PolicySource = 'heuristic-fallback';
let bundle: SessionBundle | null = null;
let loadPromise: Promise<SessionBundle | null> | null = null;
let isLoading = false;
let lastError: string | null = null;
let cachedFlag = false;
let loadEpoch = 0;

const { moveToIdx } = getMaia3Vocab();

function post(message: Outgoing): void {
  ctx.postMessage(message);
}

async function checkCached(modelId: Maia3ModelId): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(MAIA3_CACHE_NAME);
    const match = await cache.match(MAIA3_MODELS[modelId].url);
    return Boolean(match);
  } catch {
    return false;
  }
}

async function broadcastStatus(): Promise<void> {
  const spec = MAIA3_MODELS[activeModelId];
  cachedFlag = await checkCached(activeModelId);
  post({
    type: 'status',
    provider,
    crossOriginIsolated,
    modelId: activeModelId,
    modelLabel: spec.label,
    cached: cachedFlag,
    loading: isLoading,
    error: lastError,
  });
}

async function fetchModelBytes(modelId: Maia3ModelId, epoch: number): Promise<Uint8Array> {
  const spec = MAIA3_MODELS[modelId];

  // Try browser Cache API first (instant local disk hit, 0 network bytes).
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MAIA3_CACHE_NAME);
      const hit = await cache.match(spec.url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > 100_000) {
          cachedFlag = true;
          return new Uint8Array(buf);
        }
      }
    } catch {
      // continue to network fetch
    }
  }

  const res = await fetch(spec.url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) {
    throw new Error(`Failed to download ${spec.shortLabel} (HTTP ${res.status})`);
  }

  const headerLen = Number(res.headers.get('content-length') || 0);
  const total = headerLen > 0 ? headerLen : spec.approxBytes;

  let bytes: Uint8Array;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    let lastEmit = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (epoch !== loadEpoch) {
        reader.cancel().catch(() => {});
        throw new Error('Model load superseded');
      }
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const now = Date.now();
        if (now - lastEmit >= 120 || loaded >= total) {
          lastEmit = now;
          post({
            type: 'progress',
            modelId,
            loaded,
            total: Math.max(loaded, total),
            stage: 'downloading',
          });
        }
      }
    }

    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    const buf = await res.arrayBuffer();
    bytes = new Uint8Array(buf);
    post({
      type: 'progress',
      modelId,
      loaded: bytes.byteLength,
      total: bytes.byteLength,
      stage: 'downloading',
    });
  }

  // Persist into Cache API for instant future loads (best effort — quota may be lower on some phones).
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MAIA3_CACHE_NAME);
      await cache.put(
        spec.url,
        new Response(bytes.slice().buffer, {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      );
      cachedFlag = true;
    } catch {
      // ignore storage quota errors; in-memory session still works
    }
  }

  return bytes;
}

async function createSessionForModel(modelId: Maia3ModelId, epoch: number): Promise<SessionBundle> {
  const bytes = await fetchModelBytes(modelId, epoch);
  if (epoch !== loadEpoch) throw new Error('Model load superseded');

  post({
    type: 'progress',
    modelId,
    loaded: bytes.byteLength,
    total: bytes.byteLength,
    stage: 'compiling',
  });

  // Per bqrio/maia3-onnx README: MUST use graphOptimizationLevel 'basic' to avoid
  // SimplifiedLayerNormFusion crashes on fp16 cast boundaries.
  const hasWebGpu =
    typeof navigator !== 'undefined' && Boolean((navigator as { gpu?: unknown }).gpu);

  let session: ort.InferenceSession;
  let actualProvider: 'webgpu' | 'wasm' = 'wasm';

  if (hasWebGpu) {
    try {
      session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'basic',
      });
      actualProvider = 'webgpu';
    } catch {
      session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'basic',
      });
      actualProvider = 'wasm';
    }
  } else {
    session = await ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'basic',
    });
    actualProvider = 'wasm';
  }

  const hasHistoryInput = session.inputNames.includes('history');
  return { modelId, session, provider: actualProvider, hasHistoryInput };
}

function ensureLoaded(modelId: Maia3ModelId = activeModelId): Promise<SessionBundle | null> {
  if (bundle && bundle.modelId === modelId) return Promise.resolve(bundle);
  if (loadPromise && activeModelId === modelId) return loadPromise;

  const epoch = ++loadEpoch;
  activeModelId = modelId;
  isLoading = true;
  lastError = null;
  void broadcastStatus();

  const p = createSessionForModel(modelId, epoch)
    .then(async (created) => {
      if (epoch !== loadEpoch) {
        try {
          await created.session.release();
        } catch {
          /* ignore */
        }
        return null;
      }
      if (bundle && bundle.session !== created.session) {
        try {
          await bundle.session.release();
        } catch {
          /* ignore */
        }
      }
      bundle = created;
      provider = created.provider;
      isLoading = false;
      lastError = null;
      post({
        type: 'progress',
        modelId,
        loaded: MAIA3_MODELS[modelId].approxBytes,
        total: MAIA3_MODELS[modelId].approxBytes,
        stage: 'ready',
      });
      await broadcastStatus();
      return created;
    })
    .catch(async (err) => {
      if (epoch !== loadEpoch) return null;
      isLoading = false;
      lastError = err instanceof Error ? err.message : String(err);
      if (!bundle) provider = 'heuristic-fallback';
      await broadcastStatus();
      return null;
    })
    .finally(() => {
      if (loadPromise === p) loadPromise = null;
    });

  loadPromise = p;
  return p;
}

async function runMaia3Policy(
  fen: string,
  elo: number,
  legalMoves: string[],
  historyFens: string[] | undefined,
): Promise<{
  probabilities: Record<string, number>;
  source: PolicySource;
  modelLabel?: string;
  wdl?: { loss: number; draw: number; win: number };
}> {
  // Never block the game sweep indefinitely if the 149MB model is still downloading:
  // use already-loaded session, or heuristic fallback until ready.
  const activeBundle = bundle;
  if (!activeBundle) {
    return {
      probabilities: computeHeuristicPolicy(fen, elo),
      source: 'heuristic-fallback',
    };
  }

  try {
    const tokens = tokenizeMaia3Board(fen);
    const clampedElo = clampMaia3Elo(elo);
    const feeds: Record<string, ort.Tensor> = {
      tokens: new ort.Tensor('float32', tokens, [1, MAIA3_SQUARES, MAIA3_CHANNELS]),
      elo_self: new ort.Tensor('float32', new Float32Array([clampedElo]), [1]),
      elo_oppo: new ort.Tensor('float32', new Float32Array([clampedElo]), [1]),
    };
    if (activeBundle.hasHistoryInput) {
      const history = encodeMaia3History(historyFens, fen);
      feeds.history = new ort.Tensor('float32', history, [1, MAIA3_SQUARES, MAIA3_HISTORY_CHANNELS]);
    }

    const outputs = await activeBundle.session.run(feeds);
    const moveTensor = outputs.logits_move ?? outputs[Object.keys(outputs)[0]];
    const moveLogits = moveTensor?.data as Float32Array | number[] | undefined;
    if (!moveLogits || moveLogits.length < 4352) {
      throw new Error('Unexpected Maia-3 logits_move shape');
    }

    const { probabilities } = softmaxLegalMoves(moveLogits, fen, legalMoves, moveToIdx);
    if (Object.keys(probabilities).length === 0) {
      throw new Error('No legal moves mapped from Maia-3 output');
    }

    let wdl: { loss: number; draw: number; win: number } | undefined;
    const valTensor = outputs.logits_value;
    if (valTensor?.data) {
      wdl = softmaxWdl(valTensor.data as Float32Array);
    }

    return {
      probabilities,
      source: activeBundle.provider,
      modelLabel: MAIA3_MODELS[activeBundle.modelId].shortLabel,
      wdl,
    };
  } catch (err) {
    post({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
    return {
      probabilities: computeHeuristicPolicy(fen, elo),
      source: 'heuristic-fallback',
    };
  }
}

ctx.onmessage = (event: MessageEvent<Incoming>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'status') {
    void broadcastStatus();
    return;
  }

  if (msg.type === 'setModel') {
    if (msg.modelId in MAIA3_MODELS) {
      activeModelId = msg.modelId;
      if (msg.autoLoad) {
        void ensureLoaded(msg.modelId);
      } else {
        void checkCached(msg.modelId).then((isCached) => {
          if (isCached) void ensureLoaded(msg.modelId);
          else void broadcastStatus();
        });
      }
    }
    return;
  }

  if (msg.type === 'init') {
    const target = msg.modelId && msg.modelId in MAIA3_MODELS ? msg.modelId : activeModelId;
    if (msg.forceDownload) {
      void ensureLoaded(target);
    } else {
      void checkCached(target).then((isCached) => {
        if (isCached) {
          void ensureLoaded(target);
        } else {
          // Report status without silently burning 149 MB before the user starts or downloads.
          void broadcastStatus();
        }
      });
    }
    return;
  }

  if (msg.type === 'policy') {
    void (async () => {
      // If cached on disk and not yet loaded, load automatically before first prediction.
      if (!bundle && !loadPromise && (await checkCached(activeModelId))) {
        await ensureLoaded(activeModelId);
      }
      const res = await runMaia3Policy(msg.fen, msg.elo, msg.legalMoves, msg.historyFens);
      post({
        type: 'policy',
        id: msg.id,
        probabilities: res.probabilities,
        source: res.source,
        modelLabel: res.modelLabel,
        wdl: res.wdl,
      });
    })();
  }
};

// On worker boot, immediately report cache status (and auto-warm if already cached locally).
void checkCached(activeModelId).then((isCached) => {
  if (isCached) void ensureLoaded(activeModelId);
  else void broadcastStatus();
});
