import type { PolicyResult, PolicySource } from './types';

export interface PolicyStatus {
  provider: PolicySource;
  crossOriginIsolated: boolean;
  ready: boolean;
}

type Outgoing =
  | { type: 'status'; provider: PolicySource; crossOriginIsolated: boolean }
  | {
      type: 'policy';
      id: number;
      probabilities: Record<string, number>;
      source: PolicySource;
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
  private status: PolicyStatus = {
    provider: 'heuristic-fallback',
    crossOriginIsolated: false,
    ready: false,
  };
  private readyWaiters: Array<(status: PolicyStatus) => void> = [];

  init(timeoutMs = 12000): Promise<PolicyStatus> {
    if (this.status.ready) return Promise.resolve({ ...this.status });
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('./policy.worker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (event: MessageEvent<Outgoing>) => this.handleMessage(event.data);
        this.worker.onerror = () => {
          this.updateStatus({
            provider: 'heuristic-fallback',
            crossOriginIsolated: this.status.crossOriginIsolated,
            ready: true,
          });
          for (const [, p] of this.pending) p.reject(new Error('Policy worker error'));
          this.pending.clear();
        };
      } catch {
        this.updateStatus({ ...this.status, ready: true });
      }
    }
    return new Promise<PolicyStatus>((resolve) => {
      if (this.status.ready) {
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

  onStatus(listener: (status: PolicyStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  policy(
    fen: string,
    elo: number,
    legalMoves: string[],
    historyFens: string[] = [],
  ): Promise<PolicyResult> {
    if (!this.worker) {
      return Promise.reject(new Error('Policy worker unavailable'));
    }
    const id = this.nextId++;
    return new Promise<PolicyResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker?.postMessage({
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
    this.updateStatus({ ...this.status, ready: true });
  }

  private handleMessage(msg: Outgoing): void {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'status') {
      this.updateStatus({
        provider: msg.provider,
        crossOriginIsolated: msg.crossOriginIsolated,
        ready: true,
      });
      return;
    }
    if (msg.type === 'policy') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      p.resolve({ probabilities: msg.probabilities, source: msg.source });
      return;
    }
    if (msg.type === 'error') {
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          p.reject(new Error(msg.message));
        }
      }
    }
  }

  private updateStatus(next: PolicyStatus): void {
    this.status = next;
    for (const listener of this.listeners) listener({ ...this.status });
    if (next.ready) {
      const waiters = this.readyWaiters;
      this.readyWaiters = [];
      for (const resolve of waiters) resolve({ ...this.status });
    }
  }
}
