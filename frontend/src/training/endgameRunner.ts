// Endgame Practice Engine: uses Lichess 7-piece Syzygy TB7 API (CORS-open) for ≤ 7 pieces,
// and falls back seamlessly to Stockfish 19 WASM for > 7 pieces or offline play!
import { Chess } from 'chess.js';
import { analyzePositionBrowser } from '../engine/browserReview';
import type { EndgameProgress } from './types';

const ENDGAME_PROGRESS_KEY = 'chess_ultra_endgame_progress_v1';

export function loadEndgameProgress(): EndgameProgress {
  try {
    const raw = localStorage.getItem(ENDGAME_PROGRESS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as EndgameProgress;
      if (p && p.completed) return p;
    }
  } catch {
    // ignore
  }
  return { completed: {} };
}

export function saveEndgameProgress(p: EndgameProgress): void {
  try {
    localStorage.setItem(ENDGAME_PROGRESS_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

export function markEndgameComplete(id: string, stars: number, moves: number): EndgameProgress {
  const prev = loadEndgameProgress();
  const existing = prev.completed[id];
  const next: EndgameProgress = {
    completed: {
      ...prev.completed,
      [id]: {
        stars: Math.max(stars, existing?.stars || 0),
        bestMoves: existing ? Math.min(existing.bestMoves, moves) : moves,
        completedAt: Date.now(),
      },
    },
  };
  saveEndgameProgress(next);
  return next;
}

export function countPieces(fen: string): number {
  return (fen.split(' ')[0].match(/[pnbrqkPNBRQK]/g) || []).length;
}

export interface TablebaseEval {
  category: 'win' | 'loss' | 'draw' | 'maybe-win' | 'maybe-loss' | 'cursed-win' | 'blessed-loss' | 'unknown';
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  source: 'tb7' | 'sf19';
}

/** Query Lichess 7-piece Syzygy Tablebase (from side-to-move's perspective). */
export async function queryEndgameMove(fen: string): Promise<TablebaseEval> {
  if (countPieces(fen) <= 7) {
    try {
      const r = await fetch(`https://tablebase.lichess.ovh/standard?fen=${encodeURIComponent(fen)}`);
      if (r.ok) {
        const data = await r.json();
        const cat = (data?.category || 'unknown') as TablebaseEval['category'];
        const top = Array.isArray(data?.moves) && data.moves[0] ? data.moves[0] : null;
        return {
          category: cat,
          bestMoveUci: top?.uci || null,
          bestMoveSan: top?.san || null,
          source: 'tb7',
        };
      }
    } catch {
      // fall through to SF19 WASM
    }
  }

  // Fallback: Stockfish 19 WASM
  try {
    const ch = new Chess(fen);
    if (ch.isGameOver()) {
      return { category: 'unknown', bestMoveUci: null, bestMoveSan: null, source: 'sf19' };
    }
    const pvs = await analyzePositionBrowser([], 1, 220_000, 14, { fen });
    const top = pvs[0];
    if (!top) return { category: 'unknown', bestMoveUci: null, bestMoveSan: null, source: 'sf19' };
    const stmBlack = fen.split(' ')[1] === 'b';
    const cpWhite = top.mate !== null ? (top.mate > 0 ? 10000 : -10000) : top.cp ?? 0;
    const cpMover = stmBlack ? -cpWhite : cpWhite;
    const category: TablebaseEval['category'] =
      cpMover >= 220 ? 'win' : cpMover <= -220 ? 'loss' : 'draw';
    return {
      category,
      bestMoveUci: top.uci || null,
      bestMoveSan: top.san || null,
      source: 'sf19',
    };
  } catch {
    return { category: 'unknown', bestMoveUci: null, bestMoveSan: null, source: 'sf19' };
  }
}

export function isWinCategory(cat: TablebaseEval['category']): boolean {
  return cat === 'win' || cat === 'maybe-win' || cat === 'cursed-win';
}

export function isDrawCategory(cat: TablebaseEval['category']): boolean {
  return cat === 'draw' || cat === 'cursed-win' || cat === 'blessed-loss';
}
