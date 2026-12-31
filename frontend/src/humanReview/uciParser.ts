import type { EngineLine, RawScore } from './types';

export interface ParsedInfo {
  depth?: number;
  multipv: number;
  nodes?: number;
  score?: RawScore;
  pv?: string[];
}

const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

export function parseInfoLine(line: string): ParsedInfo | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== 'info') return null;
  let depth: number | undefined;
  let multipv = 1;
  let nodes: number | undefined;
  let score: RawScore | undefined;
  let pv: string[] | undefined;

  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === 'depth') {
      const n = Number(tokens[++i]);
      if (Number.isFinite(n)) depth = n;
    } else if (t === 'multipv') {
      const n = Number(tokens[++i]);
      if (Number.isFinite(n)) multipv = n;
    } else if (t === 'nodes') {
      const n = Number(tokens[++i]);
      if (Number.isFinite(n)) nodes = n;
    } else if (t === 'score') {
      const kind = tokens[++i];
      const value = Number(tokens[++i]);
      if ((kind === 'cp' || kind === 'mate') && Number.isFinite(value)) {
        score = { type: kind, value };
      }
    } else if (t === 'wdl') {
      const w = Number(tokens[++i]);
      const d = Number(tokens[++i]);
      const l = Number(tokens[++i]);
      if (score && [w, d, l].every(Number.isFinite)) {
        score.wdl = [w, d, l];
      }
    } else if (t === 'pv') {
      pv = tokens
        .slice(i + 1)
        .map((m) => m.trim())
        .filter((m) => UCI_MOVE.test(m));
      break;
    }
  }

  if (!score && (!pv || pv.length === 0)) return null;
  return { depth, multipv, nodes, score, pv };
}

export function parseBestMove(line: string): string | null {
  const m = /^bestmove\s+(\S+)/.exec(line.trim());
  if (!m) return null;
  const mv = m[1];
  if (mv === '(none)' || mv === 'none') return null;
  return mv;
}

/**
 * Collapse streamed MultiPV info lines into final EngineLine entries.
 * Each multipv slot keeps its deepest PV; if the same multipv appears again at
 * the same depth the later (more searched) line wins.
 */
export function collectEngineLines(infos: ParsedInfo[]): EngineLine[] {
  const bySlot = new Map<number, EngineLine>();
  for (const info of infos) {
    if (!info.pv || info.pv.length === 0 || !info.score) continue;
    const prev = bySlot.get(info.multipv);
    if (prev && typeof prev.depth === 'number' && typeof info.depth === 'number' && info.depth < prev.depth) {
      continue;
    }
    bySlot.set(info.multipv, {
      multipv: info.multipv,
      uci: info.pv[0],
      pvUci: info.pv,
      score: info.score,
      depth: info.depth,
      nodes: info.nodes,
    });
  }
  return [...bySlot.values()].sort((a, b) => a.multipv - b.multipv);
}
