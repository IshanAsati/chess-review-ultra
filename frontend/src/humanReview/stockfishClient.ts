import { collectEngineLines, parseBestMove, parseInfoLine, type ParsedInfo } from './uciParser';
import type { Color, EngineAnalysis } from './types';

export interface StockfishSearchOptions {
  multiPv?: number;
  nodes?: number;
  timeoutMs?: number;
}

export interface StockfishInitResult {
  uciok: boolean;
  wdl: boolean;
}

interface ActiveSearch {
  fen: string;
  infos: ParsedInfo[];
  resolve: (analysis: EngineAnalysis) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface InitState {
  phase: 'wait-uciok' | 'wait-readyok';
  resolve: (result: StockfishInitResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_WORKER_URL = '/stockfish/stockfish-19-lite-single.js';

export class StockfishClient {
  private worker: Worker | null = null;
  private initState: InitState | null = null;
  private initPromise: Promise<StockfishInitResult> | null = null;
  private active: ActiveSearch | null = null;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly workerUrl: string = DEFAULT_WORKER_URL, private readonly hashMB = 64) {}

  init(): Promise<StockfishInitResult> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = new Promise<StockfishInitResult>((resolve, reject) => {
      try {
        this.worker = new Worker(this.workerUrl);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.worker.onmessage = (event: MessageEvent<unknown>) => {
        if (typeof event.data === 'string') this.handleLine(event.data);
      };
      this.worker.onerror = (event) => {
        const err = new Error(event.message || 'Stockfish worker error');
        this.failAll(err);
      };
      const timer = setTimeout(() => {
        const err = new Error('Stockfish did not answer uci/readyok in time');
        this.failAll(err);
      }, 20000);
      this.initState = { phase: 'wait-uciok', resolve, reject, timer };
      this.post('uci');
    });
    return this.initPromise;
  }

  search(fen: string, options: StockfishSearchOptions = {}): Promise<EngineAnalysis> {
    const multiPv = Math.max(1, options.multiPv ?? 3);
    const nodes = Math.max(1000, options.nodes ?? 60000);
    const timeoutMs = options.timeoutMs ?? 120000;
    const run = this.queue.then(() => this.runSearch(fen, multiPv, nodes, timeoutMs));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  dispose(): void {
    this.disposed = true;
    const err = new Error('Stockfish client disposed');
    this.failAll(err);
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
  }

  private runSearch(
    fen: string,
    multiPv: number,
    nodes: number,
    timeoutMs: number,
  ): Promise<EngineAnalysis> {
    return new Promise<EngineAnalysis>((resolve, reject) => {
      if (this.disposed || !this.worker) {
        reject(new Error('Stockfish worker is not ready'));
        return;
      }
      const timer = setTimeout(() => {
        const err = new Error('Stockfish search timed out');
        this.failAll(err);
      }, timeoutMs);
      this.active = { fen, infos: [], resolve, reject, timer };
      this.post(`setoption name MultiPV value ${multiPv}`);
      this.post(`position fen ${fen}`);
      this.post(`go nodes ${nodes}`);
    });
  }

  private handleLine(line: string): void {
    if (this.initState) {
      const state = this.initState;
      if (state.phase === 'wait-uciok' && line.includes('uciok')) {
        state.phase = 'wait-readyok';
        this.post('setoption name UCI_ShowWDL value true');
        this.post('setoption name Threads value 1');
        this.post(`setoption name Hash value ${this.hashMB}`);
        this.post('isready');
        return;
      }
      if (state.phase === 'wait-readyok' && line.includes('readyok')) {
        clearTimeout(state.timer);
        this.initState = null;
        state.resolve({ uciok: true, wdl: true });
        return;
      }
    }

    if (!this.active) return;
    if (line.startsWith('info')) {
      const parsed = parseInfoLine(line);
      if (parsed) this.active.infos.push(parsed);
      return;
    }
    if (line.startsWith('bestmove')) {
      const search = this.active;
      this.active = null;
      clearTimeout(search.timer);
      const best = parseBestMove(line);
      const lines = collectEngineLines(search.infos);
      if (lines.length === 0 && best) {
        lines.push({
          multipv: 1,
          uci: best,
          pvUci: [best],
          score: { type: 'cp', value: 0 },
        });
      }
      const sideToMove: Color = search.fen.split(' ')[1] === 'b' ? 'b' : 'w';
      search.resolve({
        fen: search.fen,
        sideToMove,
        lines,
        nodes: best ? lines[0]?.nodes : undefined,
      });
    }
  }

  private failAll(err: Error): void {
    if (this.initState) {
      clearTimeout(this.initState.timer);
      const state = this.initState;
      this.initState = null;
      state.reject(err);
    }
    if (this.active) {
      clearTimeout(this.active.timer);
      const search = this.active;
      this.active = null;
      search.reject(err);
    }
    this.initPromise = null;
  }

  private post(command: string): void {
    try {
      this.worker?.postMessage(command);
    } catch (err) {
      this.failAll(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
