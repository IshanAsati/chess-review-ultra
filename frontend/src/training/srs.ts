// Listudy-inspired + FSRS DSR Spaced Repetition Engine for Opening Repertoires.
// Seamlessly migrates existing Leitner cards while adding Stability, Difficulty, Retrievability,
// desiredRetention, 7-day forecast, leech tracking, and full EPD transposition recognition.
import type { FsrsRating, RepNode, Repertoire, SrsCardState, SrsStore } from './types';

const SRS_STORAGE_KEY = 'chess_ultra_srs_v1';
const CUSTOM_REPS_KEY = 'chess_ultra_custom_reps_v1';
const DAY_MS = 24 * 60 * 60 * 1000;

// Leitner baseline stability seed (days) for migrating legacy box-only cards
const BOX_SEED_STABILITY = [0.007, 0.25, 1.0, 3.2, 8.5, 24.0];

export function fsrsRetrievability(elapsedDays: number, stability: number): number {
  if (elapsedDays <= 0 || stability <= 0) return 1.0;
  // Smooth FSRS power forgetting curve: R = (1 + t / (9 * S))^-1 (R = 0.9 when t = S)
  return 1.0 / (1.0 + elapsedDays / (9.0 * Math.max(0.05, stability)));
}

export function fsrsNextIntervalDays(stability: number, desiredRetention = 0.9): number {
  const dr = Math.max(0.75, Math.min(0.97, desiredRetention));
  // Inverse of R = (1 + t / (9 * S))^-1
  const rawDays = 9.0 * Math.max(0.05, stability) * (1.0 / dr - 1.0);
  return Math.max(0.007, rawDays); // min ~10 minutes for immediate reinforcement
}

export function previewFsrsIntervals(
  card: SrsCardState | null | undefined,
  desiredRetention = 0.9
): Record<FsrsRating, string> {
  const formatDur = (days: number): string => {
    if (days < 1 / 24) return `${Math.max(1, Math.round(days * 1440))}m`;
    if (days < 1) return `${Math.max(1, Math.round(days * 24))}h`;
    if (days < 30) return `${Math.round(days)}d`;
    return `${(days / 30).toFixed(1)}mo`;
  };
  const out = {} as Record<FsrsRating, string>;
  ([1, 2, 3, 4] as FsrsRating[]).forEach((r) => {
    const { intervalDays } = computeFsrsTransition(card ?? null, r, desiredRetention);
    out[r] = formatDur(intervalDays);
  });
  return out;
}

function computeFsrsTransition(
  prev: SrsCardState | null,
  rating: FsrsRating,
  desiredRetention = 0.9
): { stability: number; difficulty: number; intervalDays: number; box: number } {
  const now = Date.now();
  const baseS =
    prev?.stability !== undefined && prev.stability > 0
      ? prev.stability
      : BOX_SEED_STABILITY[Math.max(0, Math.min(5, prev?.box ?? 0))] || 0.25;
  const baseD = prev?.difficulty !== undefined ? prev.difficulty : 5.0;
  const elapsedDays = prev && prev.lastReviewedAt > 0 ? Math.max(0, (now - prev.lastReviewedAt) / DAY_MS) : 0;
  const R = prev ? fsrsRetrievability(elapsedDays, baseS) : 1.0;

  // Mean-reverting difficulty update clamped in [1, 10]
  const nextD = Math.max(1.0, Math.min(10.0, 0.85 * baseD + 0.15 * 5.0 - 0.72 * (rating - 3)));

  let nextS: number;
  if (!prev || prev.seen === 0) {
    nextS = rating === 1 ? 0.007 : rating === 2 ? 0.5 : rating === 3 ? 1.5 : 4.2;
  } else if (rating === 1) {
    // Again / lapse — reset sharply so it comes right back
    nextS = Math.max(0.007, Math.min(0.4, baseS * 0.22 * Math.pow(Math.max(1, nextD), -0.15)));
  } else {
    // Recall boost proportional to spacing (1 - R) and inverse difficulty
    const gradeMult = rating === 2 ? 1.18 : rating === 3 ? 1.85 : 2.85;
    const diffFactor = 0.7 + (11.0 - nextD) * 0.085;
    const spacingFactor = Math.exp(0.42 * (1.0 - R));
    nextS = Math.max(0.08, Math.min(365, baseS * gradeMult * diffFactor * spacingFactor));
  }

  const intervalDays = rating === 1 ? 0.007 : fsrsNextIntervalDays(nextS, desiredRetention);
  const box =
    rating === 1
      ? 0
      : intervalDays >= 21
      ? 5
      : intervalDays >= 7
      ? 4
      : intervalDays >= 3
      ? 3
      : intervalDays >= 0.9
      ? 2
      : 1;
  return { stability: Math.round(nextS * 1000) / 1000, difficulty: Math.round(nextD * 100) / 100, intervalDays, box };
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function epdFromFen(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

export function cardKey(repId: string, positionFen: string, expectedUci: string): string {
  return `${repId}:${epdFromFen(positionFen)}:${expectedUci}`;
}

export function loadSrsStore(): SrsStore {
  try {
    const raw = localStorage.getItem(SRS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SrsStore;
      if (parsed && parsed.cards) return parsed;
    }
  } catch {
    // ignore corrupt storage
  }
  return {
    cards: {},
    dailyStreak: 0,
    lastPracticeDay: '',
    todayReviews: 0,
    desiredRetention: 0.9,
    dailyCap: 0,
  };
}

export function saveSrsStore(store: SrsStore): void {
  try {
    localStorage.setItem(SRS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore quota issues
  }
}

export function updateSrsPrefs(store: SrsStore, patch: { desiredRetention?: number; dailyCap?: number }): SrsStore {
  const next: SrsStore = { ...store, ...patch };
  saveSrsStore(next);
  return next;
}

export function recordSrsAttempt(
  store: SrsStore,
  repId: string,
  positionFen: string,
  expectedUci: string,
  cleanFirstTry: boolean,
  explicitRating?: FsrsRating
): SrsStore {
  const now = Date.now();
  const key = cardKey(repId, positionFen, expectedUci);
  const prev: SrsCardState | null = store.cards[key] || null;
  const rating: FsrsRating = explicitRating ?? (cleanFirstTry ? 3 : 1);
  const dr = store.desiredRetention ?? 0.9;
  const { stability, difficulty, intervalDays, box } = computeFsrsTransition(prev, rating, dr);
  const passed = rating >= 2;

  const nextCard: SrsCardState = {
    key,
    repId,
    box,
    dueAt: now + Math.round(intervalDays * DAY_MS),
    seen: (prev?.seen ?? 0) + 1,
    correct: (prev?.correct ?? 0) + (passed ? 1 : 0),
    lapses: (prev?.lapses ?? 0) + (passed ? 0 : 1),
    streak: passed ? (prev?.streak ?? 0) + 1 : 0,
    lastReviewedAt: now,
    stability,
    difficulty,
    intervalDays: Math.round(intervalDays * 100) / 100,
  };

  const today = todayKey();
  const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
  let dailyStreak = store.dailyStreak;
  let todayReviews = store.todayReviews;
  if (store.lastPracticeDay !== today) {
    dailyStreak = store.lastPracticeDay === yesterday ? dailyStreak + 1 : 1;
    todayReviews = 1;
  } else {
    todayReviews += 1;
  }

  const next: SrsStore = {
    ...store,
    cards: { ...store.cards, [key]: nextCard },
    dailyStreak,
    lastPracticeDay: today,
    todayReviews,
  };
  saveSrsStore(next);
  return next;
}

export interface RepDrillItem {
  key: string;
  chapterId: string;
  chapterTitle: string;
  orientation: 'white' | 'black';
  positionFen: string;
  path: Array<{ san: string; uci: string; fen: string; comment: string }>;
  expectedNode: RepNode;
  acceptedUcis: string[]; // all valid player replies at this node
}

/** Collect every player decision node across a repertoire (or single chapter). */
export function collectDrillItems(rep: Repertoire, onlyChapterId?: string): RepDrillItem[] {
  const items: RepDrillItem[] = [];
  const seenKeys = new Set<string>();
  const chapters = onlyChapterId ? rep.chapters.filter((c) => c.id === onlyChapterId) : rep.chapters;

  for (const ch of chapters) {
    const orient = ch.orientation || rep.orientation;
    const isPlayerTurn = (fen: string) => {
      const turn = fen.split(' ')[1] === 'b' ? 'black' : 'white';
      return turn === orient;
    };

    const walk = (node: RepNode, path: Array<{ san: string; uci: string; fen: string; comment: string }>) => {
      if (node.children.length === 0) return;
      if (isPlayerTurn(node.fen)) {
        const accepted = node.children.map((c) => c.uci);
        const primary = node.children[0];
        const k = cardKey(rep.id, node.fen, primary.uci);
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          items.push({
            key: k,
            chapterId: ch.id,
            chapterTitle: ch.title,
            orientation: orient,
            positionFen: node.fen,
            path,
            expectedNode: primary,
            acceptedUcis: accepted,
          });
        }
      }
      for (const child of node.children) {
        walk(child, [...path, { san: child.san, uci: child.uci, fen: child.fen, comment: child.comment }]);
      }
    };

    walk(ch.root, []);
  }
  return items;
}

export interface RepLine {
  id: string;
  chapterId: string;
  chapterTitle: string;
  orientation: 'white' | 'black';
  startFen: string;
  label: string;
  moves: RepNode[]; // Full root->leaf sequence (alternating White/Black)
}

function formatLinePreview(moves: RepNode[], startFen: string, branchIdx: number): string {
  const startWhite = startFen.split(' ')[1] !== 'b';
  const startMvNum = parseInt(startFen.split(' ')[5] || '1', 10) || 1;
  const from = Math.max(0, branchIdx - 1);
  const slice = moves.slice(from, from + 4);
  return slice
    .map((m, i) => {
      const absIdx = from + i;
      const isW = startWhite ? absIdx % 2 === 0 : absIdx % 2 === 1;
      const mn = startMvNum + Math.floor((absIdx + (startWhite ? 0 : 1)) / 2);
      if (isW) return `${mn}. ${m.san}`;
      if (i === 0) return `${mn}... ${m.san}`;
      return m.san;
    })
    .join(' ');
}

/** Collect root-to-leaf main lines and sidelines across a repertoire (round-robin across chapters so later chapters are never dropped!). */
export function collectChapterLines(rep: Repertoire, onlyChapterId?: string, maxLines = 600): RepLine[] {
  const chapters = onlyChapterId ? rep.chapters.filter((c) => c.id === onlyChapterId) : rep.chapters;
  if (chapters.length === 0) return [];

  const perChapter: RepLine[][] = chapters.map((ch) => {
    const orient = ch.orientation || rep.orientation;
    const chLines: RepLine[] = [];
    const cap = onlyChapterId ? maxLines : Math.max(40, Math.ceil(maxLines / Math.max(1, chapters.length)) * 3);
    const walk = (node: RepNode, acc: RepNode[], lastBranchIdx: number) => {
      if (chLines.length >= cap) return;
      if (node.children.length === 0) {
        if (acc.length > 0) {
          const isMain = lastBranchIdx === -1;
          chLines.push({
            id: `${ch.id}-L${chLines.length + 1}`,
            chapterId: ch.id,
            chapterTitle: ch.title,
            orientation: orient,
            startFen: ch.root.fen,
            label: isMain
              ? `Main Line (${acc.length} ply)`
              : `Sideline: ${formatLinePreview(acc, ch.root.fen, lastBranchIdx)} (${acc.length}p)`,
            moves: acc,
          });
        }
        return;
      }
      node.children.forEach((child, ci) => {
        const nextBranchIdx = ci > 0 ? acc.length : lastBranchIdx;
        walk(child, [...acc, child], nextBranchIdx);
      });
    };
    walk(ch.root, [], -1);
    return chLines;
  });

  if (perChapter.length === 1) return perChapter[0].slice(0, maxLines);

  // Interleave round-robin so every chapter (e.g. Ch 1..35) gets covered cleanly!
  const out: RepLine[] = [];
  let round = 0;
  while (out.length < maxLines) {
    let added = false;
    for (const chLines of perChapter) {
      if (round < chLines.length) {
        out.push(chLines[round]);
        added = true;
        if (out.length >= maxLines) break;
      }
    }
    if (!added) break;
    round++;
  }
  return out;
}

/** Check if a played UCI move exists at posFen anywhere across the ENTIRE repertoire (full transposition awareness!). */
export function hasSiblingMoveInChapter(rep: Repertoire, chapterId: string, posFen: string, uci: string): { matched: boolean; crossChapterTitle?: string } {
  const targetEpd = epdFromFen(posFen);
  const activeCh = rep.chapters.find((c) => c.id === chapterId);
  if (activeCh) {
    const stack: RepNode[] = [activeCh.root];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (epdFromFen(n.fen) === targetEpd && n.children.some((c) => c.uci === uci)) {
        return { matched: true };
      }
      for (const c of n.children) stack.push(c);
    }
  }
  for (const ch of rep.chapters) {
    if (ch.id === chapterId) continue;
    const stack: RepNode[] = [ch.root];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (epdFromFen(n.fen) === targetEpd && n.children.some((c) => c.uci === uci)) {
        return { matched: true, crossChapterTitle: ch.title };
      }
      for (const c of n.children) stack.push(c);
    }
  }
  return { matched: false };
}

/** Build an EPD -> Set<uci> transposition lookup for the entire repertoire (for Gap Finder vs real games!). */
export function buildRepertoireTranspositionMap(rep: Repertoire): Map<string, { expectedUcis: string[]; chapterId: string; chapterTitle: string }> {
  const map = new Map<string, { expectedUcis: string[]; chapterId: string; chapterTitle: string }>();
  for (const ch of rep.chapters) {
    const orient = ch.orientation || rep.orientation;
    const stack: RepNode[] = [ch.root];
    while (stack.length > 0) {
      const n = stack.pop()!;
      const turn = n.fen.split(' ')[1] === 'b' ? 'black' : 'white';
      if (turn === orient && n.children.length > 0) {
        const epd = epdFromFen(n.fen);
        const existing = map.get(epd);
        const ucis = n.children.map((c) => c.uci);
        if (!existing) {
          map.set(epd, { expectedUcis: ucis, chapterId: ch.id, chapterTitle: ch.title });
        } else {
          for (const u of ucis) {
            if (!existing.expectedUcis.includes(u)) existing.expectedUcis.push(u);
          }
        }
      }
      for (const c of n.children) stack.push(c);
    }
  }
  return map;
}

/** Compute 7-day FSRS review forecast + leech count across a repertoire (or all cards). */
export function computeFsrsForecast(store: SrsStore, repId?: string): { days: Array<{ label: string; count: number }>; leeches: number; avgRetention: number } {
  const now = Date.now();
  const labels = ['Today', '+1d', '+2d', '+3d', '+4d', '+5d', '+6d'];
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let leeches = 0;
  let rSum = 0;
  let rN = 0;

  for (const c of Object.values(store.cards)) {
    if (repId && c.repId !== repId) continue;
    if (c.lapses >= 2) leeches++;
    const daysLeft = (c.dueAt - now) / DAY_MS;
    if (daysLeft <= 0.5) counts[0]++;
    else if (daysLeft <= 6.5) counts[Math.min(6, Math.round(daysLeft))]++;
    if (c.stability && c.stability > 0 && c.lastReviewedAt > 0) {
      rSum += fsrsRetrievability((now - c.lastReviewedAt) / DAY_MS, c.stability);
      rN++;
    }
  }

  return {
    days: labels.map((label, i) => ({ label, count: counts[i] })),
    leeches,
    avgRetention: rN > 0 ? Math.round((rSum / rN) * 100) : 100,
  };
}

export function getLineSrsStatus(
  line: RepLine,
  repId: string,
  store: SrsStore
): { playerMoves: number; due: number; mastered: number; unseen: number } {
  const now = Date.now();
  let playerMoves = 0;
  let due = 0;
  let mastered = 0;
  let unseen = 0;
  for (let i = 0; i < line.moves.length; i++) {
    const prevFen = i === 0 ? line.startFen : line.moves[i - 1].fen;
    const turn = prevFen.split(' ')[1] === 'b' ? 'black' : 'white';
    if (turn !== line.orientation) continue;
    playerMoves++;
    const k = cardKey(repId, prevFen, line.moves[i].uci);
    const c = store.cards[k];
    if (!c) {
      unseen++;
      due++;
    } else {
      if (c.dueAt <= now) due++;
      if (c.box >= 4) mastered++;
    }
  }
  return { playerMoves, due, mastered, unseen };
}

export function getRepStats(rep: Repertoire, store: SrsStore, onlyChapterId?: string) {
  const items = collectDrillItems(rep, onlyChapterId);
  const now = Date.now();
  let due = 0;
  let learned = 0;
  let mastered = 0;
  let unseen = 0;

  for (const it of items) {
    const c = store.cards[it.key];
    if (!c) {
      unseen++;
      due++;
    } else {
      if (c.box >= 1) learned++;
      if (c.box >= 4) mastered++;
      if (c.dueAt <= now) due++;
    }
  }
  return { total: items.length, due, learned, mastered, unseen };
}

export function getLineLeechCount(line: RepLine, repId: string, store: SrsStore): number {
  let n = 0;
  for (let i = 0; i < line.moves.length; i++) {
    const prevFen = i === 0 ? line.startFen : line.moves[i - 1].fen;
    const turn = prevFen.split(' ')[1] === 'b' ? 'black' : 'white';
    if (turn !== line.orientation) continue;
    const c = store.cards[cardKey(repId, prevFen, line.moves[i].uci)];
    if (c && c.lapses >= 2) n++;
  }
  return n;
}

const REP_IDB_NAME = 'chess_ultra_reps_v1';
const REP_IDB_STORE = 'reps';

function openRepDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(REP_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(REP_IDB_STORE)) db.createObjectStore(REP_IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadCustomRepertoiresAsync(): Promise<Repertoire[]> {
  try {
    const db = await openRepDb();
    const fromIdb = await new Promise<Repertoire[] | null>((resolve) => {
      const tx = db.transaction(REP_IDB_STORE, 'readonly');
      const req = tx.objectStore(REP_IDB_STORE).get('all');
      req.onsuccess = () => resolve((req.result as Repertoire[]) ?? null);
      req.onerror = () => resolve(null);
    });
    if (Array.isArray(fromIdb) && fromIdb.length > 0) return fromIdb;
  } catch {
    // fallback to localStorage
  }
  return loadCustomRepertoires();
}

export function loadCustomRepertoires(): Repertoire[] {
  try {
    const raw = localStorage.getItem(CUSTOM_REPS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as Repertoire[];
      if (Array.isArray(arr)) return arr;
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveCustomRepertoires(reps: Repertoire[]): boolean {
  // Always persist to IndexedDB (virtually unlimited space for big custom studies!)
  openRepDb()
    .then((db) => {
      const tx = db.transaction(REP_IDB_STORE, 'readwrite');
      tx.objectStore(REP_IDB_STORE).put(reps, 'all');
    })
    .catch(() => {
      // ignore
    });
  try {
    localStorage.setItem(CUSTOM_REPS_KEY, JSON.stringify(reps));
    return true;
  } catch {
    return false;
  }
}

export function boxLabel(box: number): string {
  return ['New', '10m', '1d', '3d', '7d', '21d'][Math.max(0, Math.min(5, box))];
}
