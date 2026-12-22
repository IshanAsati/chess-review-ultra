// IndexedDB local puzzle database vault ("download a rated puzzles db onto the user's computer").
// Loads official CC0 Lichess starter pack (1,565 puzzles, 224 KB) automatically,
// and supports 1-click local download of the 20,000-puzzle pack OR custom Lichess CSV/JSON import!
import { Chess } from 'chess.js';
import type { PuzzleItem, PuzzleTuple } from './types';

const DB_NAME = 'chess_ultra_puzzles_v1';
const DB_VERSION = 1;
const STORE_NAME = 'meta';
const KEY_TUPLES = 'tuples_all';
const KEY_INFO = 'pack_info';

export interface PuzzlePackInfo {
  count: number;
  sourceLabel: string;
  updatedAt: number;
  isFullPack: boolean;
}

let memTuples: PuzzleTuple[] | null = null;
let memInfo: PuzzlePackInfo | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function idbSet<T>(key: string, val: T): Promise<void> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore storage quota errors gracefully
  }
}

export function tupleToPuzzle(t: PuzzleTuple): PuzzleItem {
  return {
    id: t[0],
    fen: t[1],
    moves: t[2].split(' ').filter(Boolean),
    rating: t[3],
    themes: t[4].split(' ').filter(Boolean),
    source: 'lichess',
    sourceUrl: `https://lichess.org/training/${t[0]}`,
  };
}

export async function ensureStarterPuzzlesLoaded(): Promise<{ tuples: PuzzleTuple[]; info: PuzzlePackInfo }> {
  if (memTuples && memInfo) return { tuples: memTuples, info: memInfo };

  const storedInfo = await idbGet<PuzzlePackInfo>(KEY_INFO);
  const storedTuples = await idbGet<PuzzleTuple[]>(KEY_TUPLES);
  if (storedInfo && storedTuples && storedTuples.length >= 500) {
    memTuples = storedTuples;
    memInfo = storedInfo;
    return { tuples: storedTuples, info: storedInfo };
  }

  const res = await fetch('/puzzles.json');
  if (!res.ok) throw new Error(`Failed to load /puzzles.json (${res.status})`);
  const tuples = (await res.json()) as PuzzleTuple[];
  const info: PuzzlePackInfo = {
    count: tuples.length,
    sourceLabel: 'Lichess CC0 Starter DB',
    updatedAt: Date.now(),
    isFullPack: false,
  };
  memTuples = tuples;
  memInfo = info;
  await idbSet(KEY_TUPLES, tuples);
  await idbSet(KEY_INFO, info);
  return { tuples, info };
}

export async function downloadExtendedPuzzlePack(onProgress?: (label: string) => void): Promise<PuzzlePackInfo> {
  onProgress?.('Downloading 20,000 Lichess CC0 rated puzzles (2.6 MB)...');
  const res = await fetch('/puzzles_pack.json');
  if (!res.ok) throw new Error(`Failed to download puzzle pack (${res.status})`);
  const tuples = (await res.json()) as PuzzleTuple[];
  onProgress?.(`Saving ${tuples.length.toLocaleString()} puzzles to your computer (IndexedDB)...`);
  const info: PuzzlePackInfo = {
    count: tuples.length,
    sourceLabel: 'Lichess CC0 Rated Pack (Local DB)',
    updatedAt: Date.now(),
    isFullPack: true,
  };
  memTuples = tuples;
  memInfo = info;
  await idbSet(KEY_TUPLES, tuples);
  await idbSet(KEY_INFO, info);
  return info;
}

export async function importLichessPuzzleCsv(file: File): Promise<PuzzlePackInfo> {
  const text = await file.text();
  const parsed: PuzzleTuple[] = [];
  if (file.name.endsWith('.json')) {
    const raw = JSON.parse(text);
    if (Array.isArray(raw)) {
      for (const it of raw) {
        if (Array.isArray(it) && it.length >= 5) parsed.push(it as PuzzleTuple);
      }
    }
  } else {
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('PuzzleId')) continue;
      const cols = line.split(',');
      if (cols.length < 8) continue;
      const rating = parseInt(cols[3], 10);
      if (!Number.isFinite(rating)) continue;
      parsed.push([cols[0], cols[1], cols[2], rating, cols[7]]);
      if (parsed.length >= 50_000) break;
    }
  }
  if (parsed.length < 10) throw new Error('File must contain valid Lichess CSV or Chess Ultra JSON puzzles.');
  parsed.sort((a, b) => a[3] - b[3]);
  const info: PuzzlePackInfo = {
    count: parsed.length,
    sourceLabel: `Custom DB (${file.name})`,
    updatedAt: Date.now(),
    isFullPack: parsed.length >= 10_000,
  };
  memTuples = parsed;
  memInfo = info;
  await idbSet(KEY_TUPLES, parsed);
  await idbSet(KEY_INFO, info);
  return info;
}

export function pickNextPuzzle(
  tuples: PuzzleTuple[],
  targetRating: number,
  opts?: { theme?: string | null; excludeIds?: Set<string>; band?: number }
): PuzzleItem | null {
  if (tuples.length === 0) return null;
  const exclude = opts?.excludeIds || new Set<string>();
  const theme = opts?.theme || null;
  const baseBand = opts?.band ?? 140;

  let pool = theme ? tuples.filter((t) => t[4].split(' ').includes(theme)) : tuples;
  if (pool.length === 0) pool = tuples;

  for (const mult of [1, 2, 3.5, 8, 99]) {
    const lo = targetRating - baseBand * mult;
    const hi = targetRating + baseBand * mult;
    const cands = pool.filter((t) => t[3] >= lo && t[3] <= hi && !exclude.has(t[0]));
    if (cands.length > 0) {
      return tupleToPuzzle(cands[Math.floor(Math.random() * cands.length)]);
    }
  }
  return tupleToPuzzle(pool[Math.floor(Math.random() * pool.length)]);
}

export function countByTheme(tuples: PuzzleTuple[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const t of tuples) {
    for (const th of t[4].split(' ')) {
      if (th) counts[th] = (counts[th] || 0) + 1;
    }
  }
  return counts;
}

export function fetchDailyPuzzle(): Promise<PuzzleItem> {
  const parseLichessApi = (data: any): PuzzleItem => {
    const pgnMoves: string[] = (data?.game?.pgn || '').trim().split(/\s+/).filter(Boolean);
    const initialPly = Number(data?.puzzle?.initialPly ?? pgnMoves.length - 1);
    const ch = new Chess();
    // Apply moves up to initialPly (excluding the triggering move so moves[0] animates it!)
    const upto = Math.max(0, Math.min(pgnMoves.length, initialPly));
    let triggerUci = '';
    for (let i = 0; i < upto; i++) {
      try {
        const mv = ch.move(pgnMoves[i]);
        if (!mv) break;
      } catch {
        break;
      }
    }
    const fenBeforeTrigger = ch.fen();
    if (pgnMoves[upto]) {
      try {
        const mv = ch.move(pgnMoves[upto]);
        if (mv) triggerUci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      } catch {
        // ignore
      }
    }
    const sol: string[] = data?.puzzle?.solution || [];
    const moves = triggerUci ? [triggerUci, ...sol] : sol;
    return {
      id: data?.puzzle?.id || 'daily',
      fen: fenBeforeTrigger,
      moves,
      rating: data?.puzzle?.rating || 1500,
      themes: data?.puzzle?.themes || ['daily'],
      source: 'daily',
      sourceUrl: `https://lichess.org/training/${data?.puzzle?.id || 'daily'}`,
      note: 'Official Lichess Daily Puzzle',
    };
  };

  return fetch('/api/puzzle-daily')
    .then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return parseLichessApi(await r.json());
    })
    .catch(async () => {
      const { tuples } = await ensureStarterPuzzlesLoaded();
      const daySeed = Number(new Date().toISOString().slice(0, 10).replace(/-/g, ''));
      const pick = tuples[daySeed % tuples.length];
      return { ...tupleToPuzzle(pick), source: 'daily', note: `Daily CC0 Puzzle (${new Date().toISOString().slice(0, 10)})` };
    });
}
