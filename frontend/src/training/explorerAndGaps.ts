// Real-data helpers for Lichess Opening Explorer (Masters/Lichess) and Personal Game Gap Finder.
import { Chess } from 'chess.js';
import { getChessComArchives, getChessComMonthlyGames } from '../engine/chesscomApi';
import { buildRepertoireTranspositionMap, epdFromFen } from './srs';
import type { Repertoire } from './types';

export interface ExplorerMove {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  games: number;
  avgRating: number | null;
}

export interface ExplorerResponse {
  openingName: string | null;
  openingEco: string | null;
  white: number;
  draws: number;
  black: number;
  total: number;
  moves: ExplorerMove[];
}

const explorerCache = new Map<string, ExplorerResponse>();

export async function fetchLichessExplorer(
  fen: string,
  source: 'masters' | 'lichess' = 'lichess'
): Promise<ExplorerResponse> {
  const key = `${source}:${epdFromFen(fen)}`;
  const cached = explorerCache.get(key);
  if (cached) return cached;

  const url =
    source === 'masters'
      ? `https://explorer.lichess.ovh/masters?fen=${encodeURIComponent(fen)}&moves=10&topGames=0`
      : `https://explorer.lichess.ovh/lichess?fen=${encodeURIComponent(fen)}&ratings=1600,1800,2000,2200,2500&speeds=blitz,rapid,classical&moves=10&topGames=0`;

  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  if (r.status === 401 && source === 'lichess') {
    // Lichess player explorer may require auth from browser origins; fall back seamlessly to free Masters DB!
    return fetchLichessExplorer(fen, 'masters');
  }
  if (!r.ok) throw new Error(`Lichess Explorer HTTP ${r.status}`);
  const data = await r.json();
  const moves: ExplorerMove[] = Array.isArray(data?.moves)
    ? data.moves.map((m: Record<string, unknown>) => {
        const w = Number(m.white || 0);
        const d = Number(m.draws || 0);
        const b = Number(m.black || 0);
        return {
          uci: String(m.uci || ''),
          san: String(m.san || ''),
          white: w,
          draws: d,
          black: b,
          games: w + d + b,
          avgRating: typeof m.averageRating === 'number' ? m.averageRating : null,
        };
      })
    : [];
  const wTot = Number(data?.white || 0);
  const dTot = Number(data?.draws || 0);
  const bTot = Number(data?.black || 0);
  const resp: ExplorerResponse = {
    openingName: data?.opening?.name || null,
    openingEco: data?.opening?.eco || null,
    white: wTot,
    draws: dTot,
    black: bTot,
    total: wTot + dTot + bTot,
    moves,
  };
  explorerCache.set(key, resp);
  return resp;
}

export interface RepertoireGap {
  id: string;
  gameUrl?: string;
  opponent: string;
  date: string;
  result: 'win' | 'loss' | 'draw';
  color: 'white' | 'black';
  ply: number;
  moveNum: number;
  fenBefore: string;
  playedSan: string;
  playedUci: string;
  expectedUci: string | null;
  expectedSan: string | null;
  chapterId: string;
  chapterTitle: string;
  kind: 'deviation' | 'opponent_surprise';
}

export interface GapScanReport {
  gamesScanned: number;
  gamesMatchedRep: number;
  deviationCount: number;
  surpriseCount: number;
  gaps: RepertoireGap[];
}

function extractMovesFromPgn(pgn: string): string[] {
  const cleaned = pgn
    .replace(/\r\n/g, '\n')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\([^)]*\)/g, ' ');
  return cleaned
    .split(/\s+/)
    .filter((t) => t && !/^\d+\.+$/.test(t) && !/^\$\d+$/.test(t) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));
}

export async function scanGamesForRepertoireGaps(
  rep: Repertoire,
  platform: 'chesscom' | 'lichess',
  username: string,
  maxGames = 25
): Promise<GapScanReport> {
  const user = username.trim();
  if (!user) throw new Error('Enter a Chess.com or Lichess username.');

  const rawGames: Array<{
    pgn: string;
    white: string;
    black: string;
    result: string;
    date: string;
    url?: string;
  }> = [];

  if (platform === 'chesscom') {
    const archives = await getChessComArchives(user);
    if (archives.length === 0) throw new Error('No Chess.com game archives found for this user.');
    const first = archives[0];
    const items = await getChessComMonthlyGames(user, first.year, first.month, maxGames);
    for (const g of items) {
      if (!g.pgn) continue;
      rawGames.push({
        pgn: g.pgn,
        white: g.white,
        black: g.black,
        result: g.white_result === 'win' ? '1-0' : g.black_result === 'win' ? '0-1' : '1/2-1/2',
        date: g.end_time ? new Date(g.end_time * 1000).toISOString().slice(0, 10) : '',
        url: g.url,
      });
    }
  } else {
    const url = `https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=${maxGames}&pgnInJson=true&clocks=false&evals=false`;
    const r = await fetch(url, { headers: { Accept: 'application/x-ndjson' } });
    if (!r.ok) throw new Error(`Lichess API HTTP ${r.status}`);
    const text = await r.text();
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const g = JSON.parse(trimmed);
        if (!g.pgn) continue;
        const wName = g.players?.white?.user?.name || 'White';
        const bName = g.players?.black?.user?.name || 'Black';
        const res = g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '1/2-1/2';
        rawGames.push({
          pgn: String(g.pgn),
          white: wName,
          black: bName,
          result: res,
          date: g.createdAt ? new Date(g.createdAt).toISOString().slice(0, 10) : '',
          url: g.id ? `https://lichess.org/${g.id}` : undefined,
        });
      } catch {
        // skip malformed ndjson line
      }
    }
  }

  const transMap = buildRepertoireTranspositionMap(rep);
  const allRepEpds = new Set<string>();
  const oppMoveMap = new Map<string, { chapterId: string; chapterTitle: string; ucis: string[] }>();
  for (const ch of rep.chapters) {
    const orient = ch.orientation || rep.orientation;
    const stack = [ch.root];
    while (stack.length > 0) {
      const n = stack.pop()!;
      const epd = epdFromFen(n.fen);
      allRepEpds.add(epd);
      const turn = n.fen.split(' ')[1] === 'b' ? 'black' : 'white';
      if (turn !== orient && n.children.length > 0) {
        const prev = oppMoveMap.get(epd);
        if (!prev) oppMoveMap.set(epd, { chapterId: ch.id, chapterTitle: ch.title, ucis: n.children.map((c) => c.uci) });
        else {
          for (const c of n.children) if (!prev.ucis.includes(c.uci)) prev.ucis.push(c.uci);
        }
      }
      for (const c of n.children) stack.push(c);
    }
  }

  const uLower = user.toLowerCase();
  const gaps: RepertoireGap[] = [];
  let gamesMatchedRep = 0;
  let deviationCount = 0;
  let surpriseCount = 0;

  for (let gi = 0; gi < rawGames.length; gi++) {
    const g = rawGames[gi];
    const isWhite = g.white.toLowerCase() === uLower;
    const isBlack = g.black.toLowerCase() === uLower;
    if (!isWhite && !isBlack) continue;
    const userColor: 'white' | 'black' = isWhite ? 'white' : 'black';
    // Only scan games where the user played the repertoire's side
    if (userColor !== rep.orientation) continue;

    const outcome: 'win' | 'loss' | 'draw' =
      (userColor === 'white' && g.result === '1-0') || (userColor === 'black' && g.result === '0-1')
        ? 'win'
        : g.result === '1/2-1/2'
        ? 'draw'
        : 'loss';

    const sans = extractMovesFromPgn(g.pgn);
    const ch = new Chess();
    let touchedRep = false;

    for (let ply = 0; ply < Math.min(sans.length, 32); ply++) {
      const fenBefore = ch.fen();
      const epd = epdFromFen(fenBefore);
      const turnColor: 'white' | 'black' = ch.turn() === 'w' ? 'white' : 'black';
      let mv = null;
      try {
        mv = ch.move(sans[ply].replace(/[!?]+$/g, ''));
      } catch {
        break;
      }
      if (!mv) break;
      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;

      if (turnColor === userColor) {
        const expected = transMap.get(epd);
        if (expected) {
          touchedRep = true;
          if (!expected.expectedUcis.includes(uci)) {
            let expSan: string | null = null;
            const expUci = expected.expectedUcis[0] || null;
            if (expUci) {
              try {
                const probe = new Chess(fenBefore);
                const pm = probe.move({ from: expUci.slice(0, 2), to: expUci.slice(2, 4), promotion: expUci[4] || undefined });
                if (pm) expSan = pm.san;
              } catch {
                // ignore
              }
            }
            deviationCount++;
            gaps.push({
              id: `gap-${gi}-${ply}`,
              gameUrl: g.url,
              opponent: userColor === 'white' ? g.black : g.white,
              date: g.date,
              result: outcome,
              color: userColor,
              ply: ply + 1,
              moveNum: Math.floor(ply / 2) + 1,
              fenBefore,
              playedSan: mv.san,
              playedUci: uci,
              expectedUci: expUci,
              expectedSan: expSan,
              chapterId: expected.chapterId,
              chapterTitle: expected.chapterTitle,
              kind: 'deviation',
            });
            break;
          }
        }
      } else if (touchedRep) {
        const knownOpp = oppMoveMap.get(epd);
        if (knownOpp && !knownOpp.ucis.includes(uci)) {
          surpriseCount++;
          gaps.push({
            id: `surp-${gi}-${ply}`,
            gameUrl: g.url,
            opponent: userColor === 'white' ? g.black : g.white,
            date: g.date,
            result: outcome,
            color: userColor,
            ply: ply + 1,
            moveNum: Math.floor(ply / 2) + 1,
            fenBefore,
            playedSan: mv.san,
            playedUci: uci,
            expectedUci: knownOpp.ucis[0] || null,
            expectedSan: null,
            chapterId: knownOpp.chapterId,
            chapterTitle: knownOpp.chapterTitle,
            kind: 'opponent_surprise',
          });
          break;
        }
        if (!allRepEpds.has(epdFromFen(ch.fen()))) break;
      }
    }
    if (touchedRep) gamesMatchedRep++;
  }

  return {
    gamesScanned: rawGames.length,
    gamesMatchedRep,
    deviationCount,
    surpriseCount,
    gaps: gaps.slice(0, 40),
  };
}
