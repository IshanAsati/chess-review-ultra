// Local Account (Chess.com / Lichess username baseline) + Chess Ultra Puzzle Elo calculator.
import type { LinkedAccount, PuzzleProfile } from './types';

const PROFILE_STORAGE_KEY = 'chess_ultra_puzzle_profile_v1';

export function defaultProfile(): PuzzleProfile {
  return {
    account: null,
    baselineRating: 1200,
    rating: 1200,
    rd: 180,
    peakRating: 1200,
    solved: 0,
    attempted: 0,
    streak: 0,
    bestStreak: 0,
    rushBest: 0,
    streakModeBest: 0,
    history: [{ t: Date.now(), r: 1200, d: 0, ok: true, pid: 'start' }],
    recentIds: [],
    bookmarks: [],
    themeStats: {},
  };
}

export function loadPuzzleProfile(): PuzzleProfile {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<PuzzleProfile>;
      return { ...defaultProfile(), ...p, themeStats: p.themeStats || {}, history: p.history || [], recentIds: p.recentIds || [], bookmarks: p.bookmarks || [] };
    }
  } catch {
    // ignore
  }
  return defaultProfile();
}

export function savePuzzleProfile(p: PuzzleProfile): void {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

/**
 * Glicko-inspired Elo update for puzzle rating vs rated Lichess puzzle.
 * Starts more responsive (higher RD) and settles around K~24-40 as RD shrinks.
 */
export function applyPuzzleResult(
  profile: PuzzleProfile,
  puzzleId: string,
  puzzleRating: number,
  themes: string[],
  solved: boolean
): { next: PuzzleProfile; delta: number } {
  const expected = 1 / (1 + Math.pow(10, (puzzleRating - profile.rating) / 400));
  const actual = solved ? 1 : 0;
  const k = Math.max(18, Math.min(48, Math.round(profile.rd * 0.24)));
  const rawDelta = Math.round(k * (actual - expected));
  // Guarantee clear directional feedback (+1 min on solve, -1 min on miss)
  const delta = solved ? Math.max(2, rawDelta) : Math.min(-2, rawDelta);
  const nextRating = Math.max(400, Math.min(3200, profile.rating + delta));
  const nextRd = Math.max(55, Math.round(profile.rd * 0.96));

  const nextThemes = { ...profile.themeStats };
  for (const th of themes) {
    const prev = nextThemes[th] || { attempts: 0, solved: 0 };
    nextThemes[th] = { attempts: prev.attempts + 1, solved: prev.solved + (solved ? 1 : 0) };
  }

  const nextStreak = solved ? profile.streak + 1 : 0;
  const next: PuzzleProfile = {
    ...profile,
    rating: nextRating,
    rd: nextRd,
    peakRating: Math.max(profile.peakRating, nextRating),
    solved: profile.solved + (solved ? 1 : 0),
    attempted: profile.attempted + 1,
    streak: nextStreak,
    bestStreak: Math.max(profile.bestStreak, nextStreak),
    history: [...profile.history.slice(-49), { t: Date.now(), r: nextRating, d: delta, ok: solved, pid: puzzleId }],
    recentIds: [puzzleId, ...profile.recentIds.filter((id) => id !== puzzleId)].slice(0, 120),
    themeStats: nextThemes,
  };
  savePuzzleProfile(next);
  return { next, delta };
}

export async function fetchLinkedAccount(platform: 'chesscom' | 'lichess', usernameRaw: string): Promise<LinkedAccount> {
  const username = usernameRaw.trim();
  if (!username) throw new Error('Enter a username first.');

  if (platform === 'chesscom') {
    const clean = encodeURIComponent(username.toLowerCase());
    const [statsRes, profRes] = await Promise.all([
      fetch(`https://api.chess.com/pub/player/${clean}/stats`, { headers: { Accept: 'application/json' } }),
      fetch(`https://api.chess.com/pub/player/${clean}`, { headers: { Accept: 'application/json' } }),
    ]);
    if (statsRes.status === 404) throw new Error(`Chess.com player "${username}" not found.`);
    if (!statsRes.ok) throw new Error(`Chess.com API error ${statsRes.status}`);
    const stats = await statsRes.json();
    const prof = profRes.ok ? await profRes.json() : {};
    const puzzleRating = stats?.tactics?.highest?.rating ?? stats?.tactics?.lowest?.rating ?? null;
    const rapidRating = stats?.chess_rapid?.last?.rating ?? null;
    const blitzRating = stats?.chess_blitz?.last?.rating ?? null;
    return {
      platform: 'chesscom',
      username: prof?.username || username,
      fetchedAt: Date.now(),
      puzzleRating,
      rushBest: stats?.puzzle_rush?.best?.score ?? null,
      rapidRating,
      blitzRating,
      avatarUrl: prof?.avatar || null,
    };
  }

  // Lichess: try CORS directly first, fallback to our Vercel /api/player-stats proxy!
  let data: Record<string, any> | null = null;
  try {
    const direct = await fetch(`https://lichess.org/api/user/${encodeURIComponent(username)}`, {
      headers: { Accept: 'application/json' },
    });
    if (direct.status === 404) throw new Error(`Lichess player "${username}" not found.`);
    if (direct.ok) data = await direct.json();
  } catch (err) {
    if (err instanceof Error && err.message.includes('not found')) throw err;
    const proxy = await fetch(`/api/player-stats?username=${encodeURIComponent(username)}`);
    if (proxy.status === 404) throw new Error(`Lichess player "${username}" not found.`);
    if (!proxy.ok) throw new Error(`Could not fetch Lichess profile (${proxy.status}).`);
    data = await proxy.json();
  }
  if (!data) {
    const proxy = await fetch(`/api/player-stats?username=${encodeURIComponent(username)}`);
    if (!proxy.ok) throw new Error(`Could not fetch Lichess profile (${proxy.status}).`);
    data = await proxy.json();
  }

  const puz = data?.perfs?.puzzle;
  return {
    platform: 'lichess',
    username: data?.username || username,
    fetchedAt: Date.now(),
    puzzleRating: puz?.rating ?? null,
    puzzleRd: puz?.rd ?? null,
    rushBest: data?.perfs?.storm?.score ?? null,
    rapidRating: data?.perfs?.rapid?.rating ?? null,
    blitzRating: data?.perfs?.blitz?.rating ?? null,
    avatarUrl: null,
  };
}
