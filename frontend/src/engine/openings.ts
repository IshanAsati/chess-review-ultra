// Client-side Lichess ECO A-E opening book (3,865 entries loaded from /openings.json).

import { Chess } from 'chess.js';

export interface OpeningInfo {
  eco: string;
  name: string;
}

export interface OpeningLineEntry {
  eco: string;
  name: string;
  pgn: string;
  epd: string;
}

let cachedMap: Record<string, [string, string]> | null = null;
let loadPromise: Promise<Record<string, [string, string]>> | null = null;
let cachedLines: Record<string, [string, string, string]> | null = null;
let linesPromise: Promise<Record<string, [string, string, string]>> | null = null;

export function loadEcoLines(): Promise<Record<string, [string, string, string]>> {
  if (cachedLines) return Promise.resolve(cachedLines);
  if (!linesPromise) {
    linesPromise = fetch('/eco_lines.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then((data: Record<string, [string, string, string]>) => {
        cachedLines = data || {};
        return cachedLines;
      })
      .catch(() => {
        linesPromise = null;
        return {};
      });
  }
  return linesPromise;
}

export function loadOpeningsBook(): Promise<Record<string, [string, string]>> {
  if (cachedMap) return Promise.resolve(cachedMap);
  if (!loadPromise) {
    loadPromise = fetch('/openings.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then((data: Record<string, [string, string]>) => {
        cachedMap = data || {};
        return cachedMap;
      })
      .catch(() => {
        cachedMap = {};
        return cachedMap;
      });
  }
  return loadPromise;
}

function epdKey(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

export function parseEcoUrlName(ecoUrl?: string | null): string | null {
  if (!ecoUrl) return null;
  if (!ecoUrl.startsWith('http')) return ecoUrl.trim() || null;
  const slug = ecoUrl.replace(/\/+$/, '').split('/').pop() || '';
  const text = slug.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  return text || null;
}

export function classifyGameBook(
  bookMap: Record<string, [string, string]>,
  movesUci: string[],
  headerEco?: string | null,
  headerOpeningUrl?: string | null
): {
  isBook: boolean[];
  ecoAfter: Array<OpeningInfo | null>;
  canonical: OpeningInfo | null;
} {
  const ch = new Chess();
  const isBook: boolean[] = [];
  const ecoAfter: Array<OpeningInfo | null> = [];
  let deepest: OpeningInfo | null = null;
  let stillInBook = true;

  for (const uci of movesUci) {
    ch.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    const entry = bookMap[epdKey(ch.fen())];
    const info: OpeningInfo | null = entry ? { eco: entry[0], name: entry[1] } : null;
    if (info) deepest = info;
    if (stillInBook && info) {
      isBook.push(true);
    } else {
      stillInBook = false;
      isBook.push(false);
    }
    ecoAfter.push(deepest);
  }

  const parsedHeader = parseEcoUrlName(headerOpeningUrl);
  let canonical: OpeningInfo | null = null;
  if (parsedHeader && headerEco) canonical = { eco: headerEco, name: parsedHeader };
  else if (parsedHeader) canonical = { eco: deepest?.eco || headerEco || '', name: parsedHeader };
  else canonical = deepest;

  return { isBook, ecoAfter, canonical };
}
