// Direct browser-to-Chess.com Public API client (CORS-enabled, zero backend needed).

import type { ChessComGameItem } from '../types';

const GAME_ID_RE = /\/game\/(?:live|daily)\/(\d+)/;

export function extractGameId(url: string): string | null {
  const m = GAME_ID_RE.exec(url);
  if (m) return m[1];
  const digits = /\b(\d{8,14})\b/.exec(url);
  return digits ? digits[1] : null;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) throw new Error(`Chess.com resource not found: ${url}`);
  if (!res.ok) throw new Error(`Chess.com API error ${res.status}`);
  return (await res.json()) as T;
}

export async function getChessComArchives(
  username: string
): Promise<Array<{ year: string; month: string; label: string; url: string }>> {
  const clean = encodeURIComponent(username.trim().toLowerCase());
  const data = await fetchJson<{ archives?: string[] }>(`https://api.chess.com/pub/player/${clean}/games/archives`);
  const urls = (data.archives || []).slice().reverse();
  const out: Array<{ year: string; month: string; label: string; url: string }> = [];
  for (const url of urls) {
    const parts = url.replace(/\/+$/, '').split('/');
    if (parts.length >= 2) {
      const year = parts[parts.length - 2];
      const month = parts[parts.length - 1];
      out.push({ year, month, label: `${year}-${month}`, url });
    }
  }
  return out;
}

interface RawChessComGame {
  url?: string;
  rules?: string;
  time_class?: string;
  time_control?: string;
  end_time?: number;
  rated?: boolean;
  eco?: string;
  pgn?: string;
  white?: { username?: string; rating?: number; result?: string };
  black?: { username?: string; rating?: number; result?: string };
}

export async function getChessComMonthlyGames(
  username: string,
  year: string,
  month: string,
  limit = 40
): Promise<ChessComGameItem[]> {
  const clean = encodeURIComponent(username.trim().toLowerCase());
  const m = String(month).padStart(2, '0');
  const data = await fetchJson<{ games?: RawChessComGame[] }>(
    `https://api.chess.com/pub/player/${clean}/games/${year}/${m}`
  );
  const out: ChessComGameItem[] = [];
  for (const g of (data.games || []).slice().reverse()) {
    if (!g.pgn || (g.rules && g.rules !== 'chess')) continue;
    out.push({
      url: g.url || '',
      time_class: g.time_class || '',
      time_control: g.time_control || '',
      end_time: g.end_time || 0,
      rated: Boolean(g.rated),
      white: g.white?.username || 'White',
      white_rating: g.white?.rating ?? null,
      white_result: g.white?.result || '',
      black: g.black?.username || 'Black',
      black_rating: g.black?.rating ?? null,
      black_result: g.black?.result || '',
      eco_url: g.eco || '',
      pgn: g.pgn,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function fetchChessComPgnByUrl(
  url: string,
  username?: string | null
): Promise<{ game_id: string; url: string; pgn: string; white: string; black: string }> {
  const gid = extractGameId(url);
  if (!gid) throw new Error('Could not find a Chess.com game ID in that URL.');
  if (!username || !username.trim()) {
    throw new Error('Enter the Chess.com username of either player so we can look up this game via the public API.');
  }
  const archives = await getChessComArchives(username);
  for (const arch of archives.slice(0, 6)) {
    const data = await fetchJson<{ games?: RawChessComGame[] }>(arch.url);
    for (const g of data.games || []) {
      if ((g.url || '').replace(/\/+$/, '').endsWith(`/${gid}`) && g.pgn) {
        return {
          game_id: gid,
          url: g.url || url,
          pgn: g.pgn,
          white: g.white?.username || 'White',
          black: g.black?.username || 'Black',
        };
      }
    }
  }
  throw new Error(`Game ${gid} was not found in ${username}'s recent 6 months of public archives.`);
}
