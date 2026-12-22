// Browser-local IndexedDB persistence for saved game reviews & client-side analytics (zero server needed).

import type { FullReview, HistoryItem } from '../types';

const DB_NAME = 'chess_review_ultra_db';
const STORE = 'reviews';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalReview(review: FullReview): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(review);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore storage quota errors gracefully
  }
}

export async function getLocalReview(id: string): Promise<FullReview | null> {
  try {
    const db = await openDb();
    const res = await new Promise<FullReview | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve((req.result as FullReview) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return null;
  }
}

export async function deleteLocalReview(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function listAllLocalReviews(): Promise<FullReview[]> {
  try {
    const db = await openDb();
    const items = await new Promise<FullReview[]>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as FullReview[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  } catch {
    return [];
  }
}

export async function listLocalHistory(limit = 40): Promise<HistoryItem[]> {
  const all = await listAllLocalReviews();
  return all.slice(0, limit).map((r) => ({
    id: r.id,
    white: r.meta.white,
    black: r.meta.black,
    result: r.meta.result,
    opening_name: r.opening_name || '',
    white_acc: r.white_summary.caps_accuracy,
    black_acc: r.black_summary.caps_accuracy,
    preset: r.settings.preset,
    created_at: r.created_at,
  }));
}

export async function computeLocalAnalytics() {
  const all = await listAllLocalReviews();
  const openings: Record<string, { name: string; games: number; accSum: number }> = {};
  const totals: Record<string, number> = {};
  const trend: Array<{
    id: string;
    label: string;
    white_acc: number;
    black_acc: number;
    white_gr: number;
    black_gr: number;
  }> = [];

  for (const full of all.slice().reverse()) {
    const ws = full.white_summary;
    const bs = full.black_summary;
    const op = full.opening_name || 'Unknown';
    if (!openings[op]) openings[op] = { name: op, games: 0, accSum: 0 };
    openings[op].games += 1;
    openings[op].accSum += (ws.caps_accuracy + bs.caps_accuracy) / 2;
    for (const s of [ws, bs]) {
      for (const [k, v] of Object.entries(s.counts || {})) {
        totals[k] = (totals[k] || 0) + Number(v || 0);
      }
    }
    trend.push({
      id: full.id,
      label: `${full.meta.white.slice(0, 10)} vs ${full.meta.black.slice(0, 10)}`,
      white_acc: ws.caps_accuracy,
      black_acc: bs.caps_accuracy,
      white_gr: ws.game_rating,
      black_gr: bs.game_rating,
    });
  }

  return {
    games_count: trend.length,
    trend,
    openings: Object.values(openings)
      .map((v) => ({ name: v.name, games: v.games, avg_acc: Math.round((v.accSum / v.games) * 10) / 10 }))
      .sort((a, b) => b.games - a.games)
      .slice(0, 10),
    totals,
  };
}
