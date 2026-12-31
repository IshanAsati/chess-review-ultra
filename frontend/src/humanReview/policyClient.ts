import type { PolicyResult, PolicySource } from './types';
import {
  DEFAULT_MAIA3_MODEL_ID,
  loadPreferredMaia3ModelId,
  MAIA3_MODELS,
  savePreferredMaia3ModelId,
  type Maia3ModelId,
} from './maia3';

export interface PolicyDownloadProgress {
  modelId: Maia3ModelId;
  loaded: number;
  total: number;
  stage: 'downloading' | 'compiling' | 'ready';
}

export interface PolicyStatus {
  provider: PolicySource;
  crossOriginIsolated: boolean;
  ready: boolean;
  modelId: Maia3ModelId;
  modelLabel: string;
  cached: boolean;
  loading: boolean;
  error?: string | null;
}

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

interface Pending {
  resolve: (result: PolicyResult) => void;
  reject: (err: Error) => void;
}

export class HumanPolicyClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(status: PolicyStatus) => void>();
  private progressListeners = new Set<(progress: PolicyDownloadProgress | null) => void>();
  private status: PolicyStatus;
  private readyWaiters: Array<(status: PolicyStatus) => void> = [];

  constructor(initialModelId?: Maia3ModelId) {
    const modelId = initialModelId ?? loadPreferredMaia3ModelId() ?? DEFAULT_MAIA3_MODEL_ID;
    this.status = {
      provider: 'heuristic-fallback',
      crossOriginIsolated: false,
      ready: false,
      modelId,
      modelLabel: MAIA3_MODELS[modelId].label,
      cached: false,
      loading: false,
      error: null,
    };
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    try {
      this.worker = new Worker(new URL('./policy.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (event: MessageEvent<Outgoing>) => this.handleMessage(event.data);
      this.worker.onerror = () => {
        this.updateStatus({
          ...this.status,
          provider: 'heuristic-fallback',
          loading: false,
          ready: true,
          error: 'Policy worker error',
        });
        for (const [, p] of this.pending) p.reject(new Error('Policy worker error'));
        this.pending.clear();
      };
      this.worker.postMessage({ type: 'setModel', modelId: this.status.modelId, autoLoad: false });
      return this.worker;
    } catch {
      this.updateStatus({ ...this.status, ready: true });
      return null;
    }
  }

  init(timeoutMs = 15000): Promise<PolicyStatus> {
    if (this.status.ready && !this.status.loading) return Promise.resolve({ ...this.status });
    const w = this.ensureWorker();
    if (!w) return Promise.resolve({ ...this.status, ready: true });
    w.postMessage({ type: 'init', modelId: this.status.modelId, forceDownload: false });
    return new Promise<PolicyStatus>((resolve) => {
      if (this.status.ready && !this.status.loading) {
        resolve({ ...this.status });
        return;
      }
      const timer = setTimeout(() => {
        resolve({ ...this.status, ready: true });
      }, timeoutMs);
      this.readyWaiters.push((status) => {
        clearTimeout(timer);
        resolve({ ...status });
      });
    });
  }

  /** Explicitly download & compile the chosen Maia-3 model (persisted in Cache API). */
  preloadModel(modelId?: Maia3ModelId): void {
    const target = modelId ?? this.status.modelId;
    savePreferredMaia3ModelId(target);
    const w = this.ensureWorker();
    if (!w) return;
    this.updateStatus({
      ...this.status,
      modelId: target,
      modelLabel: MAIA3_MODELS[target].label,
      loading: true,
      error: null,
    });
    w.postMessage({ type: 'init', modelId: target, forceDownload: true });
  }

  setModel(modelId: Maia3ModelId, autoLoad = false): void {
    savePreferredMaia3ModelId(modelId);
    const w = this.ensureWorker();
    this.updateStatus({
      ...this.status,
      modelId,
      modelLabel: MAIA3_MODELS[modelId].label,
      error: null,
    });
    w?.postMessage({ type: 'setModel', modelId, autoLoad });
  }

  onStatus(listener: (status: PolicyStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onProgress(listener: (progress: PolicyDownloadProgress | null) => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  getStatus(): PolicyStatus {
    return { ...this.status };
  }

  policy(
    fen: string,
    elo: number,
    legalMoves: string[],
    historyFens: string[] = [],
  ): Promise<PolicyResult> {
    const w = this.ensureWorker();
    if (!w) {
      return Promise.reject(new Error('Policy worker unavailable'));
    }
    const id = this.nextId++;
    return new Promise<PolicyResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        w.postMessage({
          type: 'policy',
          id,
          fen,
          elo,
          legalMoves,
          historyFens,
        });
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  dispose(): void {
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    for (const [, p] of this.pending) p.reject(new Error('Policy client disposed'));
    this.pending.clear();
    this.updateStatus({ ...this.status, ready: true, loading: false });
  }

  private handleMessage(msg: Outgoing): void {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'progress') {
      const val = msg.stage === 'ready' ? null : msg;
      for (const listener of this.progressListeners) listener(val);
      return;
    }
    if (msg.type === 'status') {
      this.updateStatus({
        provider: msg.provider,
        crossOriginIsolated: msg.crossOriginIsolated,
        modelId: msg.modelId,
        modelLabel: msg.modelLabel,
        cached: msg.cached,
        loading: msg.loading,
        error: msg.error ?? null,
        ready: true,
      });
      return;
    }
    if (msg.type === 'policy') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      p.resolve({
        probabilities: msg.probabilities,
        source: msg.source,
        modelLabel: msg.modelLabel,
        wdl: msg.wdl,
      });
      return;
    }
    if (msg.type === 'error') {
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          p.reject(new Error(msg.message));
        }
      } else {
        this.updateStatus({ ...this.status, error: msg.message, loading: false });
      }
    }
  }

  private updateStatus(next: PolicyStatus): void {
    this.status = next;
    for (const listener of this.listeners) listener({ ...this.status });
    if (next.ready && !next.loading) {
      const waiters = this.readyWaiters;
      this.readyWaiters = [];
      for (const resolve of waiters) resolve({ ...this.status });
    }
  }
}
