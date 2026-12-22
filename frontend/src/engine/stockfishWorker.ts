// Web Worker UCI wrapper for Stockfish 19 Lite Single-Threaded WASM (works on Vercel with zero COOP/COEP headers).

export interface RawEngineLine {
  cp: number | null;
  mate: number | null;
  wdl_w: number | null;
  wdl_d: number | null;
  wdl_l: number | null;
  depth: number;
  seldepth: number;
  nodes: number;
  nps: number;
  pv_uci: string[];
  source: 'stockfish' | 'lichess_tb7' | 'terminal';
  is_checkmate_terminal?: boolean;
  loser_is_white?: boolean;
  best_uci?: string | null;
  first_depth_of_best?: Record<string, number>;
}

const DEPTH_RE = /\bdepth\s+(\d+)/;
const SELDEPTH_RE = /\bseldepth\s+(\d+)/;
const MULTIPV_RE = /\bmultipv\s+(\d+)/;
const CP_RE = /\bscore\s+cp\s+(-?\d+)/;
const MATE_RE = /\bscore\s+mate\s+(-?\d+)/;
const WDL_RE = /\bwdl\s+(\d+)\s+(\d+)\s+(\d+)/;
const NODES_RE = /\bnodes\s+(\d+)/;
const NPS_RE = /\bnps\s+(\d+)/;
const PV_RE = /\bpv\s+(.+)$/;

export class StockfishWasmWorker {
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  private lineListeners = new Set<(line: string) => void>();
  private aborted = false;
  // Strict FIFO mutex so concurrent callers (Engine Lines, Review, Bots, Endgames) can NEVER
  // interleave `info` / `bestmove` UCI lines or flip White/Black signs across positions!
  private chain: Promise<void> = Promise.resolve();
  private busy = false;
  private waitingBestmove = false;

  async init(): Promise<void> {
    if (this.worker && this.readyPromise) return this.readyPromise;
    this.aborted = false;
    this.worker = new Worker('/stockfish/stockfish-19-lite-single.js');
    this.worker.onmessage = (ev: MessageEvent) => {
      const msg = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
      for (const part of msg.split(/\r?\n/)) {
        const line = part.trim();
        if (!line) continue;
        for (const fn of Array.from(this.lineListeners)) fn(line);
      }
    };

    this.readyPromise = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Stockfish WASM init timed out.')), 25000);
      let sawUciOk = false;
      const listener = (line: string) => {
        if (line === 'uciok' && !sawUciOk) {
          sawUciOk = true;
          this.send('setoption name UCI_ShowWDL value true');
          this.send('setoption name Hash value 32');
          this.send('isready');
        } else if (line === 'readyok' && sawUciOk) {
          window.clearTimeout(timer);
          this.lineListeners.delete(listener);
          resolve();
        }
      };
      this.lineListeners.add(listener);
      this.send('uci');
    });
    return this.readyPromise;
  }

  private send(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  stop(): void {
    this.aborted = true;
    this.send('stop');
  }

  terminate(): void {
    this.aborted = true;
    this.lineListeners.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.readyPromise = null;
  }

  private waitReady(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this.worker || this.aborted) {
        resolve();
        return;
      }
      const timer = window.setTimeout(() => {
        this.lineListeners.delete(listener);
        resolve();
      }, 3000);
      const listener = (line: string) => {
        if (line === 'readyok') {
          window.clearTimeout(timer);
          this.lineListeners.delete(listener);
          resolve();
        }
      };
      this.lineListeners.add(listener);
      this.send('isready');
    });
  }

  private waitBestmove(): Promise<void> {
    if (!this.waitingBestmove) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = window.setTimeout(() => {
        this.lineListeners.delete(listener);
        this.waitingBestmove = false;
        resolve();
      }, 2500);
      const listener = (line: string) => {
        if (line.startsWith('bestmove')) {
          window.clearTimeout(timer);
          this.lineListeners.delete(listener);
          this.waitingBestmove = false;
          resolve();
        }
      };
      this.lineListeners.add(listener);
      this.send('stop');
    });
  }

  async analyse(
    movesUci: string[],
    sideIsWhite: boolean,
    opts: {
      nodes?: number;
      depth?: number;
      multipv?: number;
      skillLevel?: number;
      limitStrength?: boolean;
      uciElo?: number;
      movetime?: number;
      rootMoves?: string[];
      fen?: string;
      signal?: AbortSignal;
      onUpdate?: (lines: RawEngineLine[]) => void;
    }
  ): Promise<RawEngineLine[]> {
    // If another search is actively running on this worker, tell it to stop right away
    // so the queued caller doesn't wait for a deep 20-ply search to finish!
    if (this.busy && this.waitingBestmove) {
      this.send('stop');
    }
    let release!: () => void;
    const prev = this.chain;
    this.chain = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      this.busy = true;
      return await this.runSingleAnalyse(movesUci, sideIsWhite, opts);
    } finally {
      this.busy = false;
      release();
    }
  }

  private async runSingleAnalyse(
    movesUci: string[],
    sideIsWhite: boolean,
    opts: {
      nodes?: number;
      depth?: number;
      multipv?: number;
      skillLevel?: number;
      limitStrength?: boolean;
      uciElo?: number;
      movetime?: number;
      rootMoves?: string[];
      fen?: string;
      signal?: AbortSignal;
      onUpdate?: (lines: RawEngineLine[]) => void;
    }
  ): Promise<RawEngineLine[]> {
    await this.init();
    if (this.aborted || opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    // Sync barrier: drain any lingering `bestmove` from an aborted search and wait for `readyok`
    // so ZERO stale `info score cp` or `bestmove` lines can EVER contaminate this position!
    await this.waitBestmove();
    await this.waitReady();
    if (this.aborted || opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const mpv = Math.max(1, opts.multipv ?? 1);
    const posCmd = opts.fen
      ? `position fen ${opts.fen}${movesUci.length > 0 ? ` moves ${movesUci.join(' ')}` : ''}`
      : movesUci.length === 0
      ? 'position startpos'
      : `position startpos moves ${movesUci.join(' ')}`;
    const limits: string[] = [];
    if (opts.movetime && opts.movetime > 0) {
      limits.push(`movetime ${Math.max(30, Math.round(opts.movetime))}`);
    } else {
      if (opts.depth && opts.depth > 0) limits.push(`depth ${opts.depth}`);
      if (opts.nodes && opts.nodes > 0) limits.push(`nodes ${opts.nodes}`);
    }
    if (limits.length === 0) limits.push('depth 12');
    const searchMoves = opts.rootMoves && opts.rootMoves.length > 0 ? ` searchmoves ${opts.rootMoves.join(' ')}` : '';
    const goCmd = `go ${limits.join(' ')}${searchMoves}`;

    return new Promise<RawEngineLine[]>((resolve, reject) => {
      const byRank = new Map<number, RawEngineLine>();
      // Track the earliest search depth at which each move first appears as rank-1 PV
      // (Scid / Lucas Chess zero-cost "hard to find" difficulty signal).
      const firstDepthOfBest: Record<string, number> = {};
      const sign = sideIsWhite ? 1 : -1;
      let done = false;
      let lastEmit = 0;

      const sortedLines = () =>
        Array.from(byRank.entries())
          .sort((a, b) => a[0] - b[0])
          .map((e, i) => (i === 0 ? { ...e[1], first_depth_of_best: { ...firstDepthOfBest } } : e[1]));

      const finish = (err?: unknown) => {
        if (done) return;
        done = true;
        this.lineListeners.delete(onLine);
        opts.signal?.removeEventListener('abort', onAbort);
        if (err) {
          reject(err);
          return;
        }
        this.waitingBestmove = false;
        const finalLines = sortedLines();
        opts.onUpdate?.(finalLines);
        resolve(finalLines);
      };

      const onAbort = () => {
        // Keep waitingBestmove = true so the next call drains Stockfish's `bestmove` ack before sending `go`!
        this.send('stop');
        finish(new DOMException('Aborted', 'AbortError'));
      };
      opts.signal?.addEventListener('abort', onAbort);

      const onLine = (line: string) => {
        if (line.startsWith('info ')) {
          if (line.includes('lowerbound') || line.includes('upperbound')) return;
          const pvMatch = PV_RE.exec(line);
          if (!pvMatch) return;
          const rank = parseInt(MULTIPV_RE.exec(line)?.[1] || '1', 10);
          const cpM = CP_RE.exec(line);
          const mateM = MATE_RE.exec(line);
          const wdlM = WDL_RE.exec(line);
          const wRaw = wdlM ? parseInt(wdlM[1], 10) : null;
          const dRaw = wdlM ? parseInt(wdlM[2], 10) : null;
          const lRaw = wdlM ? parseInt(wdlM[3], 10) : null;

          const pvTokens = pvMatch[1].trim().split(/\s+/).filter(Boolean);
          const lineDepth = parseInt(DEPTH_RE.exec(line)?.[1] || '0', 10);
          if (rank === 1 && pvTokens[0] && lineDepth > 0 && firstDepthOfBest[pvTokens[0]] === undefined) {
            firstDepthOfBest[pvTokens[0]] = lineDepth;
          }
          byRank.set(rank, {
            cp: cpM ? parseInt(cpM[1], 10) * sign : null,
            mate: mateM ? parseInt(mateM[1], 10) * sign : null,
            wdl_w: wRaw !== null && lRaw !== null ? (sideIsWhite ? wRaw : lRaw) : null,
            wdl_d: dRaw,
            wdl_l: wRaw !== null && lRaw !== null ? (sideIsWhite ? lRaw : wRaw) : null,
            depth: lineDepth,
            seldepth: parseInt(SELDEPTH_RE.exec(line)?.[1] || '0', 10),
            nodes: parseInt(NODES_RE.exec(line)?.[1] || '0', 10),
            nps: parseInt(NPS_RE.exec(line)?.[1] || '0', 10),
            pv_uci: pvTokens,
            source: 'stockfish',
          });
          if (opts.onUpdate) {
            const now = performance.now();
            if (now - lastEmit >= 95) {
              lastEmit = now;
              opts.onUpdate(sortedLines());
            }
          }
        } else if (line.startsWith('bestmove')) {
          finish();
        }
      };

      this.lineListeners.add(onLine);
      this.waitingBestmove = true;
      if (opts.limitStrength && opts.uciElo !== undefined) {
        const clampedElo = Math.max(1320, Math.min(3190, Math.round(opts.uciElo)));
        this.send('setoption name UCI_LimitStrength value true');
        this.send(`setoption name UCI_Elo value ${clampedElo}`);
      } else {
        this.send('setoption name UCI_LimitStrength value false');
        if (opts.skillLevel !== undefined) {
          this.send(`setoption name Skill Level value ${Math.max(0, Math.min(20, Math.round(opts.skillLevel)))}`);
        } else {
          this.send('setoption name Skill Level value 20');
        }
      }
      this.send(`setoption name MultiPV value ${mpv}`);
      this.send(posCmd);
      this.send(goCmd);
    });
  }
}
