import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  Bookmark,
  BookOpen,
  Calendar,
  Compass,
  Database,
  Download,
  ExternalLink,
  Flame,
  Lightbulb,
  Link2,
  Puzzle,
  RefreshCw,
  Shield,
  Sparkles,
  Target,
  Timer,
  TrendingUp,
  Trophy,
  Upload,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import { ChessBoardView } from './ChessBoardView';
import { PromotionModal } from './PromotionModal';
import { RepertoiresView } from './RepertoiresView';
import { EndgamesPanel } from './EndgamesPanel';
import { PracticeLessonsPanel } from './PracticeLessonsPanel';
import { CoordinatesPanel } from './CoordinatesPanel';
import { getLocalReview, listAllLocalReviews } from '../engine/storage';
import { analyzePositionBrowser } from '../engine/browserReview';
import { playMoveSound } from '../sound';
import {
  countByTheme,
  downloadExtendedPuzzlePack,
  ensureStarterPuzzlesLoaded,
  fetchDailyPuzzle,
  importLichessPuzzleCsv,
  pickNextPuzzle,
  type PuzzlePackInfo,
} from '../training/puzzlesDb';
import {
  applyPuzzleResult,
  fetchLinkedAccount,
  loadPuzzleProfile,
  savePuzzleProfile,
} from '../training/rating';
import {
  PUZZLE_THEME_LABELS,
  TACTIC_MOTIFS,
  type PuzzleItem,
  type PuzzleProfile,
  type PuzzleTuple,
  type TrainSubTab,
} from '../training/types';
import { formatEvalText, type PVLine } from '../types';
import type { UserPrefs } from './SettingsModal';

interface Props {
  prefs: UserPrefs;
  initialSubTab?: TrainSubTab;
  onToast: (msg: string) => void;
}

type DiffFilter = 'auto' | 'all' | 'easy' | 'med' | 'hard' | 'master';

const DIFF_RANGE: Record<DiffFilter, [number, number] | null> = {
  auto: null,
  all: [400, 2900],
  easy: [400, 1150],
  med: [1150, 1650],
  hard: [1650, 2150],
  master: [2150, 2900],
};

function targetRatingForDiff(diff: DiffFilter, userRating: number): { target: number; band: number } {
  if (diff === 'auto') return { target: userRating, band: 130 };
  const r = DIFF_RANGE[diff];
  if (!r) return { target: userRating, band: 130 };
  return { target: Math.round((r[0] + r[1]) / 2), band: Math.round((r[1] - r[0]) / 2) };
}

export const TrainView: React.FC<Props> = ({ prefs, initialSubTab = 'puzzles', onToast }) => {
  const [subTab, setSubTab] = useState<TrainSubTab>(initialSubTab);

  // Local puzzle vault
  const [tuples, setTuples] = useState<PuzzleTuple[]>([]);
  const [packInfo, setPackInfo] = useState<PuzzlePackInfo | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [packMsg, setPackMsg] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Profile & Local Account link
  const [profile, setProfile] = useState<PuzzleProfile>(() => loadPuzzleProfile());
  const [accountOpen, setAccountOpen] = useState(false);
  const [linkPlatform, setLinkPlatform] = useState<'chesscom' | 'lichess'>('chesscom');
  const [linkUsername, setLinkUsername] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkErr, setLinkErr] = useState('');

  // Shared Puzzle Board state
  const [puzzle, setPuzzle] = useState<PuzzleItem | null>(null);
  const [puzzleOwnerTab, setPuzzleOwnerTab] = useState<TrainSubTab | 'daily' | null>(null);
  const [moveIdx, setMoveIdx] = useState(0); // index into puzzle.moves waiting for player (odd: 1,3,5...)
  const [fen, setFen] = useState(new Chess().fen());
  const [orient, setOrient] = useState<'white' | 'black'>('white');
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [pStatus, setPStatus] = useState<'playing' | 'wrong' | 'solved' | 'failed'>('playing');
  const [madeMistake, setMadeMistake] = useState(false);
  const [hintStep, setHintStep] = useState<0 | 1 | 2>(0); // 0 none, 1 piece square, 2 arrow
  const [lastDelta, setLastDelta] = useState<number | null>(null);
  const [wrongMsg, setWrongMsg] = useState('');
  const [snapKey, setSnapKey] = useState(0);
  const [clearPremoveKey, setClearPremoveKey] = useState(0);
  const premoveRef = useRef<{ orig: string; dest: string } | null>(null);
  const [oppAnimating, setOppAnimating] = useState(false);
  const handlePlayerMoveRef = useRef<
    (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n', fenOverride?: string, moveIdxOverride?: number) => void
  >(() => {});
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const [postPvs, setPostPvs] = useState<PVLine[] | null>(null);
  const [postBusy, setPostBusy] = useState(false);

  // Tactics motif state
  const [selectedMotif, setSelectedMotif] = useState<string | null>(null);
  const [diffFilter, setDiffFilter] = useState<DiffFilter>('auto');

  // Rush & Streak mode state
  const [rushActive, setRushActive] = useState(false);
  const [rushDone, setRushDone] = useState(false);
  const [rushTimeLeft, setRushTimeLeft] = useState(180);
  const [rushStrikes, setRushStrikes] = useState(0);
  const [rushScore, setRushScore] = useState(0);
  const [rushLog, setRushLog] = useState<Array<{ id: string; rating: number; ok: boolean }>>([]);
  const [streakActive, setStreakActive] = useState(false);
  const [streakDone, setStreakDone] = useState(false);
  const [streakScore, setStreakScore] = useState(0);
  const rushUsedRef = useRef<Set<string>>(new Set());

  // My Mistakes (pulled from IndexedDB reviewed games!)
  const [mistakePool, setMistakePool] = useState<PuzzleItem[]>([]);
  const [mistakesLoading, setMistakesLoading] = useState(false);
  const [mistakesLoaded, setMistakesLoaded] = useState(false);
  const [mistakeIdx, setMistakeIdx] = useState(0);
  const timersRef = useRef<number[]>([]);
  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);
  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((x) => x !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  // Daily puzzle cache
  const [dailyLoading, setDailyLoading] = useState(false);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Load starter local puzzle DB automatically on mount
  useEffect(() => {
    ensureStarterPuzzlesLoaded()
      .then(({ tuples: t, info }) => {
        setTuples(t);
        setPackInfo(info);
      })
      .catch((e) => setPackMsg(e instanceof Error ? e.message : 'Could not load puzzle database.'));
  }, []);

  // Load My Mistakes from saved Game Reviews in IndexedDB
  const loadMyMistakes = useCallback(async () => {
    setMistakesLoading(true);
    try {
      const summaries = await listAllLocalReviews();
      const collected: PuzzleItem[] = [];
      for (const s of summaries.slice(0, 20)) {
        const rev = await getLocalReview(s.id);
        if (!rev) continue;
        for (const m of rev.moves) {
          if (
            ['blunder', 'miss', 'mistake'].includes(m.classification) &&
            !m.is_garbage_time &&
            m.best_move_uci &&
            m.best_move_uci !== m.uci &&
            m.ep_loss >= 0.08
          ) {
            const reply = m.top_pvs?.[0]?.pv_uci?.slice(0, 3) || [m.best_move_uci];
            collected.push({
              id: `rev-${rev.id}-${m.ply}`,
              fen: m.fen_before,
              moves: ['__none__', ...reply], // direct player turn!
              rating: Math.max(500, Math.min(2600, (m.color === 'white' ? rev.white_summary.rating : rev.black_summary.rating) || 1200)),
              themes: [m.blunder_type || m.classification, m.phase],
              source: 'review',
              note: `${rev.meta.white} vs ${rev.meta.black} · ${m.move_number}${m.color === 'white' ? '.' : '...'} ${m.san} (${m.classification}) — Find the best move!`,
            });
          }
        }
      }
      setMistakePool(collected);
      setMistakeIdx(0);
    } finally {
      setMistakesLoading(false);
      setMistakesLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'mistakes') loadMyMistakes();
  }, [subTab, loadMyMistakes]);

  // Rush countdown timer
  useEffect(() => {
    if (!rushActive || rushDone) return;
    const t = window.setInterval(() => {
      setRushTimeLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(t);
          setRushActive(false);
          setRushDone(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [rushActive, rushDone]);

  // Persist Rush / Streak high scores when run ends
  useEffect(() => {
    if (rushDone && rushScore > profile.rushBest) {
      const next = { ...profile, rushBest: rushScore };
      setProfile(next);
      savePuzzleProfile(next);
    }
  }, [rushDone, rushScore, profile]);

  useEffect(() => {
    if (streakDone && streakScore > profile.streakModeBest) {
      const next = { ...profile, streakModeBest: streakScore };
      setProfile(next);
      savePuzzleProfile(next);
    }
  }, [streakDone, streakScore, profile]);

  const mountPuzzle = useCallback(
    (p: PuzzleItem) => {
      clearTimers();
      setPuzzle(p);
      setPStatus('playing');
      setMadeMistake(false);
      setHintStep(0);
      setLastDelta(null);
      setWrongMsg('');
      setPostPvs(null);
      setPendingPromo(null);

      const hasTrigger = p.moves[0] && p.moves[0] !== '__none__';
      premoveRef.current = null;
      const ch = new Chess(p.fen);
      if (hasTrigger) {
        const oppTurnWhite = ch.turn() === 'w';
        setOrient(oppTurnWhite ? 'black' : 'white');
        setFen(p.fen);
        setLastMove(null);
        setMoveIdx(1);
        setOppAnimating(true);
        // Animate opponent's triggering blunder move after a short beat (just like Lichess/Chess.com!)
        scheduleTimer(() => {
          try {
            const mv = ch.move({
              from: p.moves[0].slice(0, 2),
              to: p.moves[0].slice(2, 4),
              promotion: p.moves[0][4] || undefined,
            });
            if (mv) {
              const afterTrigFen = ch.fen();
              setFen(afterTrigFen);
              setLastMove([mv.from, mv.to]);
              playMoveSound({ isCapture: mv.san.includes('x'), isCheck: mv.san.includes('+'), isOpponent: true }, prefs.muted);
              setOppAnimating(false);
              const pm = premoveRef.current;
              if (pm) {
                premoveRef.current = null;
                setClearPremoveKey((k) => k + 1);
                scheduleTimer(() => {
                  try {
                    const test = new Chess(afterTrigFen);
                    const ok = test.move({ from: pm.orig, to: pm.dest, promotion: 'q' });
                    if (ok) handlePlayerMoveRef.current(pm.orig, pm.dest, ok.promotion ? 'q' : undefined, afterTrigFen, 1);
                  } catch {
                    // illegal premove discarded
                  }
                }, 30);
              }
            } else {
              setOppAnimating(false);
            }
          } catch {
            setOppAnimating(false);
          }
        }, 280);
      } else {
        setOppAnimating(false);
        setOrient(ch.turn() === 'b' ? 'black' : 'white');
        setFen(p.fen);
        setLastMove(null);
        setMoveIdx(1);
      }
    },
    [prefs.muted, clearTimers, scheduleTimer]
  );

  const loadRatedOrTacticPuzzle = useCallback(
    (themeOverride?: string | null) => {
      if (tuples.length === 0) return;
      const th = themeOverride !== undefined ? themeOverride : subTab === 'tactics' ? selectedMotif : null;
      const { target, band } = targetRatingForDiff(subTab === 'tactics' ? diffFilter : 'auto', profile.rating);
      const exclude = new Set(profile.recentIds);
      const next = pickNextPuzzle(tuples, target, { theme: th, excludeIds: exclude, band });
      if (next) mountPuzzle(next);
    },
    [tuples, subTab, selectedMotif, diffFilter, profile.rating, profile.recentIds, mountPuzzle]
  );

  const loadDaily = useCallback(async () => {
    setDailyLoading(true);
    try {
      const dp = await fetchDailyPuzzle();
      setPuzzleOwnerTab('daily');
      mountPuzzle(dp);
    } finally {
      setDailyLoading(false);
    }
  }, [mountPuzzle]);

  const startRushRun = useCallback(() => {
    rushUsedRef.current = new Set();
    setRushScore(0);
    setRushStrikes(0);
    setRushTimeLeft(180);
    setRushLog([]);
    setRushDone(false);
    setRushActive(true);
    setPuzzleOwnerTab('rush');
    const p = pickNextPuzzle(tuples, 600, { band: 150, excludeIds: rushUsedRef.current });
    if (p) {
      rushUsedRef.current.add(p.id);
      mountPuzzle(p);
    }
  }, [tuples, mountPuzzle]);

  const startStreakRun = useCallback(() => {
    rushUsedRef.current = new Set();
    setStreakScore(0);
    setStreakDone(false);
    setStreakActive(true);
    setPuzzleOwnerTab('streak');
    const p = pickNextPuzzle(tuples, 650, { band: 140, excludeIds: rushUsedRef.current });
    if (p) {
      rushUsedRef.current.add(p.id);
      mountPuzzle(p);
    }
  }, [tuples, mountPuzzle]);

  // Escape closes Local Account modal cleanly
  useEffect(() => {
    if (!accountOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accountOpen]);

  // Auto-load initial puzzle when switching into Puzzles tab (never inherit a low-rated Rush/Streak puzzle!)
  useEffect(() => {
    if (tuples.length === 0) return;
    if (subTab === 'puzzles' && (!puzzle || (puzzleOwnerTab !== 'puzzles' && puzzleOwnerTab !== 'daily'))) {
      setPuzzleOwnerTab('puzzles');
      loadRatedOrTacticPuzzle(null);
    }
    if (subTab === 'mistakes' && mistakePool.length > 0 && puzzleOwnerTab !== 'mistakes') {
      setPuzzleOwnerTab('mistakes');
      mountPuzzle(mistakePool[mistakeIdx] || mistakePool[0]);
    }
  }, [subTab, tuples.length, mistakePool.length, puzzleOwnerTab]);

  const handlePlayerMove = (
    from: string,
    to: string,
    promo?: 'q' | 'r' | 'b' | 'n',
    fenOverride?: string,
    moveIdxOverride?: number
  ) => {
    if (!puzzle || pStatus === 'solved' || pStatus === 'failed') return;
    if (subTab === 'rush' && (!rushActive || rushDone)) return;
    if (subTab === 'streak' && (!streakActive || streakDone)) return;
    setPendingPromo(null);

    const curIdx = moveIdxOverride !== undefined ? moveIdxOverride : moveIdx;
    const curFen = fenOverride || fen;
    const expectedUci = puzzle.moves[curIdx];
    const playedUci = `${from}${to}${promo || ''}`;
    const ch = new Chess(curFen);
    let mv = null;
    try {
      mv = ch.move({ from, to, promotion: promo || undefined });
    } catch {
      return;
    }
    if (!mv) return;

    // Accept exact solution OR any immediate checkmate in 1!
    const isCorrect = playedUci === expectedUci || ch.isCheckmate();

    if (isCorrect) {
      setFen(ch.fen());
      setLastMove([from, to]);
      setWrongMsg('');
      playMoveSound(
        { isCapture: mv.san.includes('x'), isCheck: mv.san.includes('+') || mv.san.includes('#'), isCastle: mv.san.startsWith('O-O'), cls: 'great' },
        prefs.muted
      );

      const nextIdx = curIdx + 1;
      const isLast = ch.isCheckmate() || nextIdx >= puzzle.moves.length;

      if (isLast) {
        setPStatus('solved');
        if (subTab === 'rush') {
          const ns = rushScore + 1;
          setRushScore(ns);
          setRushLog((l) => [...l, { id: puzzle.id, rating: puzzle.rating, ok: true }]);
          scheduleTimer(() => {
            const nxtTarget = Math.min(2550, 600 + ns * 85);
            const p = pickNextPuzzle(tuples, nxtTarget, { band: 120, excludeIds: rushUsedRef.current });
            if (p) {
              rushUsedRef.current.add(p.id);
              mountPuzzle(p);
            }
          }, 340);
          return;
        }
        if (subTab === 'streak') {
          const ns = streakScore + 1;
          setStreakScore(ns);
          scheduleTimer(() => {
            const nxtTarget = Math.min(2650, 650 + ns * 95);
            const p = pickNextPuzzle(tuples, nxtTarget, { band: 120, excludeIds: rushUsedRef.current });
            if (p) {
              rushUsedRef.current.add(p.id);
              mountPuzzle(p);
            }
          }, 380);
          return;
        }
        if (puzzle.source === 'lichess' || puzzle.source === 'daily') {
          if (!madeMistake) {
            const { next, delta } = applyPuzzleResult(profile, puzzle.id, puzzle.rating, puzzle.themes, true);
            setProfile(next);
            setLastDelta(delta);
            onToast(`Solved! Chess Ultra Elo ${delta >= 0 ? '+' : ''}${delta}`);
          } else {
            onToast('Solved! (Rating already updated on first miss)');
          }
        } else {
          onToast('Nailed your game mistake!');
        }
      } else {
        // Play opponent's automatic reply after a short pause!
        setMoveIdx(nextIdx + 1);
        setPStatus('playing');
        setOppAnimating(true);
        const oppUci = puzzle.moves[nextIdx];
        scheduleTimer(() => {
          const ch2 = new Chess(ch.fen());
          try {
            const oppMv = ch2.move({
              from: oppUci.slice(0, 2),
              to: oppUci.slice(2, 4),
              promotion: oppUci[4] || undefined,
            });
            if (oppMv) {
              const afterOppFen = ch2.fen();
              setFen(afterOppFen);
              setLastMove([oppMv.from, oppMv.to]);
              playMoveSound({ isCapture: oppMv.san.includes('x'), isCheck: oppMv.san.includes('+'), isOpponent: true }, prefs.muted);
              setOppAnimating(false);
              const pm = premoveRef.current;
              if (pm) {
                premoveRef.current = null;
                setClearPremoveKey((k) => k + 1);
                scheduleTimer(() => {
                  try {
                    const test = new Chess(afterOppFen);
                    const ok = test.move({ from: pm.orig, to: pm.dest, promotion: 'q' });
                    if (ok) handlePlayerMoveRef.current(pm.orig, pm.dest, ok.promotion ? 'q' : undefined, afterOppFen, nextIdx + 1);
                  } catch {
                    // illegal premove discarded
                  }
                }, 30);
              }
            } else {
              setOppAnimating(false);
            }
          } catch {
            setOppAnimating(false);
          }
        }, 320);
      }
    } else {
      playMoveSound({ cls: 'blunder' }, prefs.muted);
      if (subTab === 'rush') {
        const ns = rushStrikes + 1;
        setRushStrikes(ns);
        setRushLog((l) => [...l, { id: puzzle.id, rating: puzzle.rating, ok: false }]);
        if (ns >= 3) {
          setRushActive(false);
          setRushDone(true);
          onToast(`Rush over! Score: ${rushScore}`);
        } else {
          const nxtTarget = Math.min(2550, 600 + rushScore * 85);
          const p = pickNextPuzzle(tuples, nxtTarget, { band: 120, excludeIds: rushUsedRef.current });
          if (p) {
            rushUsedRef.current.add(p.id);
            mountPuzzle(p);
          }
        }
        return;
      }
      if (subTab === 'streak') {
        setStreakActive(false);
        setStreakDone(true);
        setPStatus('failed');
        onToast(`Streak ended at ${streakScore}!`);
        return;
      }
      setPStatus('wrong');
      setHintStep(2); // Automatically show green arrow pointing to correct move!
      let expectedSan = expectedUci || '';
      if (expectedUci) {
        try {
          const checkCh = new Chess(fen);
          const em = checkCh.move({
            from: expectedUci.slice(0, 2),
            to: expectedUci.slice(2, 4),
            promotion: expectedUci[4] || undefined,
          });
          if (em) expectedSan = em.san;
        } catch {
          // keep uci
        }
      }
      setWrongMsg(`Wrong (${mv.san}) — snapping back! Best move is ${expectedSan}.`);
      scheduleTimer(() => setSnapKey((k) => k + 1), 260);
      if (!madeMistake && (puzzle.source === 'lichess' || puzzle.source === 'daily')) {
        setMadeMistake(true);
        const { next, delta } = applyPuzzleResult(profile, puzzle.id, puzzle.rating, puzzle.themes, false);
        setProfile(next);
        setLastDelta(delta);
        onToast(`Wrong (${mv.san})! Ultra Elo ${delta}`);
      } else {
        onToast(`Wrong (${mv.san}) — snapping back!`);
      }
    }
  };
  handlePlayerMoveRef.current = handlePlayerMove;

  const handleLinkAccount = async () => {
    setLinkErr('');
    setLinkBusy(true);
    try {
      const acct = await fetchLinkedAccount(linkPlatform, linkUsername);
      const baseline = acct.puzzleRating ?? acct.rapidRating ?? acct.blitzRating ?? 1200;
      const next: PuzzleProfile = {
        ...profile,
        account: acct,
        baselineRating: baseline,
        rating: baseline,
        rd: acct.puzzleRd || 130,
        peakRating: Math.max(profile.peakRating, baseline),
        history: [...profile.history.slice(-49), { t: Date.now(), r: baseline, d: 0, ok: true, pid: `sync-${acct.platform}` }],
      };
      setProfile(next);
      savePuzzleProfile(next);
      setAccountOpen(false);
      onToast(`Linked ${acct.username}! Baseline Chess Ultra Puzzle Elo: ${baseline}`);
      if (subTab === 'puzzles' && tuples.length > 0) {
        const p = pickNextPuzzle(tuples, baseline, { band: 130 });
        if (p) mountPuzzle(p);
      }
    } catch (e) {
      setLinkErr(e instanceof Error ? e.message : 'Failed to fetch account.');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleDownloadExtendedPack = async () => {
    setPackBusy(true);
    try {
      const info = await downloadExtendedPuzzlePack(setPackMsg);
      const reloaded = await ensureStarterPuzzlesLoaded();
      setTuples(reloaded.tuples);
      setPackInfo(info);
      setPackMsg('');
      onToast(`Saved ${info.count.toLocaleString()} Lichess rated puzzles locally!`);
    } catch (e) {
      setPackMsg(e instanceof Error ? e.message : 'Download failed.');
    } finally {
      setPackBusy(false);
    }
  };

  const handleCustomCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPackBusy(true);
    setPackMsg(`Importing ${file.name}…`);
    try {
      const info = await importLichessPuzzleCsv(file);
      const reloaded = await ensureStarterPuzzlesLoaded();
      setTuples(reloaded.tuples);
      setPackInfo(info);
      setPackMsg('');
      onToast(`Imported ${info.count.toLocaleString()} puzzles into local DB!`);
    } catch (err) {
      setPackMsg(err instanceof Error ? err.message : 'Invalid puzzle file.');
    } finally {
      setPackBusy(false);
      e.target.value = '';
    }
  };

  const handlePostAnalysis = async () => {
    setPostBusy(true);
    try {
      const lines = await analyzePositionBrowser([], 3, 280_000, 16, { fen });
      setPostPvs(lines);
    } finally {
      setPostBusy(false);
    }
  };

  const toggleBookmark = (id: string) => {
    const exists = profile.bookmarks.includes(id);
    const next = {
      ...profile,
      bookmarks: exists ? profile.bookmarks.filter((x) => x !== id) : [id, ...profile.bookmarks],
    };
    setProfile(next);
    savePuzzleProfile(next);
    onToast(exists ? 'Bookmark removed' : 'Puzzle bookmarked!');
  };

  const themeCounts = useMemo(() => countByTheme(tuples), [tuples]);

  const hintArrow: [string, string] | null = useMemo(() => {
    if (!puzzle || pStatus === 'solved') return null;
    const expected = puzzle.moves[moveIdx];
    if (!expected) return null;
    if (hintStep === 2 || pStatus === 'failed') return [expected.slice(0, 2), expected.slice(2, 4)];
    if (hintStep === 1) return [expected.slice(0, 2), expected.slice(0, 2)];
    return null;
  }, [puzzle, moveIdx, hintStep, pStatus]);

  // Mini SVG sparkline for Chess Ultra Puzzle Elo history
  const sparkPoints = useMemo(() => {
    const pts = profile.history.slice(-30);
    if (pts.length < 2) return '';
    const minR = Math.min(...pts.map((x) => x.r)) - 20;
    const maxR = Math.max(...pts.map((x) => x.r)) + 20;
    const span = Math.max(40, maxR - minR);
    return pts
      .map((pt, i) => {
        const x = (i / (pts.length - 1)) * 240;
        const y = 38 - ((pt.r - minR) / span) * 34;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [profile.history]);

  const formatTimer = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  return (
    <div className="train-shell">
      {/* Persistent Train Header: Sub-Tabs + Local Account Badge + Local DB Vault */}
      <div className="train-subnav">
        <div className="train-tabs">
          {([
            ['repertoires', 'Repertoires', BookOpen],
            ['practice', 'Practice', Sparkles],
            ['puzzles', 'Puzzles', Puzzle],
            ['tactics', 'Tactics', Target],
            ['coords', 'Coordinates', Compass],
            ['rush', 'Rush', Zap],
            ['streak', 'Streak', Flame],
            ['endgames', 'Endgames', Shield],
            ['mistakes', 'My Mistakes', RefreshCw],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              className={`train-tab-btn ${subTab === key ? 'active' : ''}`}
              onClick={() => {
                setSubTab(key);
                if (key === 'puzzles' && tuples.length > 0 && puzzleOwnerTab !== 'puzzles' && puzzleOwnerTab !== 'daily') {
                  setPuzzleOwnerTab('puzzles');
                  loadRatedOrTacticPuzzle(null);
                }
                if (key === 'rush') {
                  setRushActive(false);
                  setRushDone(false);
                }
                if (key === 'streak') {
                  setStreakActive(false);
                  setStreakDone(false);
                }
              }}
            >
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>

        <div className="train-account-strip">
          <button
            className="elo-badge-btn"
            onClick={() => setAccountOpen(true)}
            title="Link Chess.com or Lichess username to calibrate your Chess Ultra Puzzle Elo"
          >
            <Trophy size={13} style={{ color: '#f7c548' }} />
            <strong>{profile.rating}</strong>
            <span className="muted-tiny">Ultra Elo</span>
            {profile.account && (
              <span className="linked-tag">
                <UserCheck size={11} /> {profile.account.username}
              </span>
            )}
            {!profile.account && (
              <span className="linked-tag dim">
                <Link2 size={11} /> Link Account
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Sub-tab bodies */}
      {subTab === 'repertoires' && <RepertoiresView prefs={prefs} onToast={onToast} />}

      {subTab === 'practice' && <PracticeLessonsPanel prefs={prefs} onToast={onToast} />}

      {subTab === 'coords' && <CoordinatesPanel prefs={prefs} onToast={onToast} />}

      {subTab === 'endgames' && <EndgamesPanel prefs={prefs} onToast={onToast} />}

      {/* Tactics Theme Picker (when no motif is actively being drilled) */}
      {subTab === 'tactics' && !selectedMotif && (
        <div className="train-section">
          <div className="rep-header-bar">
            <div>
              <h2>
                <Target size={20} className="brand-icon" /> Tactics Training by Motif
              </h2>
              <p className="muted-sub">
                Drill real Lichess CC0 puzzles sorted by tactical theme and difficulty — updates your Chess Ultra Puzzle Elo!
              </p>
            </div>
            <select
              className="compact-select"
              value={diffFilter}
              onChange={(e) => setDiffFilter(e.target.value as DiffFilter)}
            >
              <option value="auto">My Rating ({profile.rating})</option>
              <option value="all">All Ratings</option>
              <option value="easy">Easy (&lt;1150)</option>
              <option value="med">Medium (1150–1650)</option>
              <option value="hard">Hard (1650–2150)</option>
              <option value="master">Master (2150+)</option>
            </select>
          </div>

          <div className="motif-grid">
            {TACTIC_MOTIFS.map((m) => {
              const cnt = themeCounts[m] || 0;
              const st = profile.themeStats[m];
              const acc = st && st.attempts > 0 ? Math.round((st.solved / st.attempts) * 100) : null;
              return (
                <button
                  key={m}
                  className="motif-card"
                  disabled={cnt === 0}
                  onClick={() => {
                    setSelectedMotif(m);
                    setPuzzleOwnerTab('tactics');
                    loadRatedOrTacticPuzzle(m);
                  }}
                >
                  <div className="motif-card-top">
                    <strong>{PUZZLE_THEME_LABELS[m] || m}</strong>
                    <span className="eco-pill">{cnt}</span>
                  </div>
                  <div className="motif-stats-row">
                    <span>{st ? `${st.solved}/${st.attempts} solved` : 'Not practiced'}</span>
                    {acc !== null && <span className="due-done">{acc}%</span>}
                  </div>
                  <div className="mastery-bar">
                    <div className="mastery-fill" style={{ width: `${acc ?? 0}%` }} />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Rush / Streak Start or Summary Screen */}
      {subTab === 'rush' && !rushActive && (
        <div className="train-section center-card-wrap">
          <div className="mode-hero-card">
            <Zap size={34} style={{ color: '#f7c548' }} />
            <h2>{rushDone ? `Rush Complete: ${rushScore}` : 'Puzzle Rush (3 Minutes)'}</h2>
            <p className="muted-sub">
              Solve as many rated Lichess puzzles as possible in <strong>3:00</strong> with <strong>3 strikes</strong>.
              Difficulty escalates from 600 to 2500+.
            </p>
            <div className="hero-mini-stats">
              <div>
                <strong>{profile.rushBest}</strong>
                <span>Ultra Best</span>
              </div>
              {profile.account?.rushBest != null && (
                <div>
                  <strong>{profile.account.rushBest}</strong>
                  <span>{profile.account.platform === 'chesscom' ? 'Chess.com Best' : 'Lichess Storm'}</span>
                </div>
              )}
              <div>
                <strong>{tuples.length.toLocaleString()}</strong>
                <span>Local DB</span>
              </div>
            </div>
            {rushDone && rushLog.length > 0 && (
              <div className="rush-recap">
                {rushLog.map((x, i) => (
                  <a
                    key={`${x.id}-${i}`}
                    href={`https://lichess.org/training/${x.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className={`rush-dot ${x.ok ? 'ok' : 'bad'}`}
                    title={`#${i + 1} (${x.rating})`}
                  >
                    {x.rating}
                  </a>
                ))}
              </div>
            )}
            <button className="primary-btn lg" onClick={startRushRun} disabled={tuples.length === 0}>
              <Zap size={16} /> {rushDone ? 'Play Again' : 'Start 3-Minute Rush'}
            </button>
          </div>
        </div>
      )}

      {subTab === 'streak' && !streakActive && (
        <div className="train-section center-card-wrap">
          <div className="mode-hero-card">
            <Flame size={34} style={{ color: '#ff7b47' }} />
            <h2>{streakDone ? `Streak Ended: ${streakScore}` : 'Puzzle Streak'}</h2>
            <p className="muted-sub">
              One mistake ends the run. Puzzles climb steadily from <strong>650</strong> into grandmaster territory.
            </p>
            <div className="hero-mini-stats">
              <div>
                <strong>{profile.streakModeBest}</strong>
                <span>Best Streak</span>
              </div>
              <div>
                <strong>{tuples.length.toLocaleString()}</strong>
                <span>Local DB</span>
              </div>
            </div>
            <button className="primary-btn lg" onClick={startStreakRun} disabled={tuples.length === 0}>
              <Flame size={16} /> {streakDone ? 'Try Again' : 'Start Streak'}
            </button>
          </div>
        </div>
      )}

      {/* Active Puzzle Player Board (Puzzles | Tactics | Rush | Streak | Mistakes) */}
      {((subTab === 'puzzles') ||
        (subTab === 'tactics' && selectedMotif) ||
        (subTab === 'rush' && rushActive) ||
        (subTab === 'streak' && streakActive) ||
        (subTab === 'mistakes')) && (
        <div className="train-workspace">
          <section className="board-column">
            <div className="train-top-strip">
              {subTab === 'tactics' && selectedMotif && (
                <button className="ghost-btn sm" onClick={() => setSelectedMotif(null)}>
                  ← All Motifs
                </button>
              )}
              {subTab === 'rush' && (
                <>
                  <span className="rush-timer">
                    <Timer size={13} /> {formatTimer(rushTimeLeft)}
                  </span>
                  <span className="rush-score-pill">Score: {rushScore}</span>
                  <span className="rush-strikes">
                    {[0, 1, 2].map((i) => (
                      <span key={i} className={`strike-x ${i < rushStrikes ? 'hit' : ''}`}>✕</span>
                    ))}
                  </span>
                </>
              )}
              {subTab === 'streak' && (
                <span className="rush-score-pill">
                  <Flame size={13} /> Streak: {streakScore} (Best {profile.streakModeBest})
                </span>
              )}
              {(subTab === 'puzzles' || subTab === 'tactics') && (
                <>
                  <strong>
                    {subTab === 'tactics' && selectedMotif
                      ? PUZZLE_THEME_LABELS[selectedMotif] || selectedMotif
                      : puzzle?.source === 'daily'
                      ? 'Lichess Daily Puzzle'
                      : 'Rated Puzzle'}
                  </strong>
                  {puzzle && <span className="eco-pill">Rating {puzzle.rating}</span>}
                </>
              )}
              {subTab === 'mistakes' && (
                <strong>My Review Mistakes ({mistakePool.length})</strong>
              )}
            </div>

            {subTab === 'mistakes' && mistakePool.length === 0 ? (
              <div className="empty-state big-empty">
                {mistakesLoading || !mistakesLoaded
                  ? 'Scanning saved Game Reviews…'
                  : 'No saved review mistakes yet! Run a Game Review first and every blunder/miss automatically becomes a drill here.'}
              </div>
            ) : (
              <>
                <div className="board-and-eval" style={{ position: 'relative' }}>
                  <ChessBoardView
                    fen={fen}
                    orientation={orient}
                    theme={prefs.theme}
                    lastMove={lastMove}
                    bestArrow={hintArrow}
                    threatArrow={null}
                    badge={null}
                    showArrows={true}
                    showCoords={prefs.showCoords}
                    showDests={prefs.showDests}
                    animDurationMs={prefs.fastAnim ? 105 : 175}
                    snapKey={snapKey}
                    clearShapesKey={clearPremoveKey}
                    interactive={!oppAnimating && (pStatus === 'playing' || pStatus === 'wrong')}
                    playerColor={orient}
                    allowPremove={pStatus === 'playing' || pStatus === 'wrong'}
                    onPremoveSet={(orig, dest) => { premoveRef.current = { orig, dest }; }}
                    onPremoveUnset={() => { premoveRef.current = null; }}
                    onUserMove={(from, to, isPromo) => {
                      if (isPromo && !prefs.autoQueen) {
                        setPendingPromo({ from, to });
                        return;
                      }
                      handlePlayerMove(from, to, isPromo ? 'q' : undefined);
                    }}
                  />
                  {pendingPromo && (
                    <PromotionModal
                      color={fen.split(' ')[1] === 'b' ? 'black' : 'white'}
                      onPick={(p) => {
                        const { from, to } = pendingPromo;
                        setPendingPromo(null);
                        handlePlayerMove(from, to, p);
                      }}
                      onCancel={() => {
                        setPendingPromo(null);
                        setSnapKey((k) => k + 1);
                      }}
                    />
                  )}
                </div>

                <div className="controls-bar">
                  <button
                    className="ctrl-btn"
                    onClick={() => setOrient((o) => (o === 'white' ? 'black' : 'white'))}
                    title="Flip board"
                  >
                    ↻
                  </button>
                  <span className="ctrl-info">
                    {orient === 'white' ? 'White to move' : 'Black to move'}
                    {puzzle?.sourceUrl ? ` · ${puzzle.id}` : ''}
                  </span>
                  {puzzle && (
                    <button
                      className={`ghost-btn sm ${profile.bookmarks.includes(puzzle.id) ? 'active-chip' : ''}`}
                      onClick={() => toggleBookmark(puzzle.id)}
                    >
                      <Bookmark size={12} /> {profile.bookmarks.includes(puzzle.id) ? 'Saved' : 'Save'}
                    </button>
                  )}
                </div>
              </>
            )}
          </section>

          <aside className="sidebar train-side">
            <div className="train-panel-body">
              {/* Rating & Sparkline Card */}
              <div className="elo-card">
                <div className="elo-card-top">
                  <div>
                    <div className="muted-tiny">CHESS ULTRA PUZZLE ELO</div>
                    <div className="elo-big-row">
                      <strong>{profile.rating}</strong>
                      {lastDelta !== null && (
                        <span className={`delta-chip ${lastDelta >= 0 ? 'pos' : 'neg'}`}>
                          {lastDelta >= 0 ? '+' : ''}
                          {lastDelta}
                        </span>
                      )}
                    </div>
                    <div className="muted-tiny">
                      Peak {profile.peakRating} · Streak {profile.streak} (Best {profile.bestStreak}) ·{' '}
                      {profile.attempted > 0 ? `${Math.round((profile.solved / profile.attempted) * 100)}%` : '—'} acc
                    </div>
                  </div>
                  <button className="ghost-btn sm" onClick={() => setAccountOpen(true)}>
                    <Link2 size={12} /> {profile.account ? profile.account.username : 'Link'}
                  </button>
                </div>
                {sparkPoints && (
                  <svg className="elo-spark" viewBox="0 0 240 42" preserveAspectRatio="none">
                    <polyline fill="none" stroke="#81b64c" strokeWidth="2" points={sparkPoints} />
                  </svg>
                )}
              </div>

              {/* Active Puzzle Controls */}
              {puzzle && (
                <div className={`drill-card status-${pStatus}`}>
                  <div className="drill-card-head">
                    <span className="eco-pill">{puzzle.source === 'daily' ? 'Daily' : puzzle.source === 'review' ? 'My Game' : `★ ${puzzle.rating}`}</span>
                    <div className="theme-chip-wrap">
                      {puzzle.themes.slice(0, 3).map((th) => (
                        <span key={th} className="tiny-tag">
                          {PUZZLE_THEME_LABELS[th] || th.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
                        </span>
                      ))}
                    </div>
                  </div>

                  {pStatus === 'wrong' && wrongMsg ? (
                    <div className="wrong-flash-banner">{wrongMsg}</div>
                  ) : (
                    <p className="coach-text">
                      {pStatus === 'solved' && 'Solved! Excellent tactical vision!'}
                      {pStatus === 'failed' && 'Solution revealed — study the motif and try the next one!'}
                      {pStatus === 'playing' && (puzzle.note || `Find the best move for ${orient === 'white' ? 'White' : 'Black'}!`)}
                    </p>
                  )}

                  <div className="row-btns wrap">
                    {pStatus === 'wrong' && puzzle.moves[moveIdx] && subTab !== 'rush' && subTab !== 'streak' && (
                      <button
                        className="primary-btn sm"
                        onClick={() => {
                          const u = puzzle.moves[moveIdx];
                          handlePlayerMove(u.slice(0, 2), u.slice(2, 4), (u[4] as 'q' | 'r' | 'b' | 'n') || undefined);
                        }}
                      >
                        Play Correct Move →
                      </button>
                    )}
                    {pStatus !== 'solved' && subTab !== 'rush' && subTab !== 'streak' && (
                      <>
                        <button
                          className="ghost-btn sm"
                          onClick={() => setHintStep((h) => (h === 0 ? 1 : 2))}
                        >
                          <Lightbulb size={13} /> {hintStep === 0 ? 'Hint' : hintStep === 1 ? 'Show Arrow' : 'Arrow Shown'}
                        </button>
                        <button
                          className="ghost-btn sm"
                          onClick={() => {
                            setPStatus('failed');
                            setHintStep(2);
                            if (!madeMistake && (puzzle.source === 'lichess' || puzzle.source === 'daily')) {
                              setMadeMistake(true);
                              const { next, delta } = applyPuzzleResult(profile, puzzle.id, puzzle.rating, puzzle.themes, false);
                              setProfile(next);
                              setLastDelta(delta);
                            }
                          }}
                        >
                          Solution
                        </button>
                      </>
                    )}

                    {subTab !== 'rush' && subTab !== 'streak' && (
                      <button
                        className="primary-btn sm"
                        onClick={() => {
                          if (subTab === 'mistakes') {
                            const nextI = (mistakeIdx + 1) % Math.max(1, mistakePool.length);
                            setMistakeIdx(nextI);
                            if (mistakePool[nextI]) mountPuzzle(mistakePool[nextI]);
                          } else {
                            loadRatedOrTacticPuzzle();
                          }
                        }}
                      >
                        Next Puzzle →
                      </button>
                    )}

                    {subTab === 'puzzles' && (
                      <button className="ghost-btn sm" disabled={dailyLoading} onClick={loadDaily}>
                        <Calendar size={12} /> {dailyLoading ? 'Loading…' : 'Daily'}
                      </button>
                    )}

                    {(pStatus === 'solved' || pStatus === 'failed') && (
                      <button className="ghost-btn sm" disabled={postBusy} onClick={handlePostAnalysis}>
                        <Sparkles size={12} /> {postBusy ? 'Analyzing…' : 'SF19 Lines'}
                      </button>
                    )}

                    {puzzle.sourceUrl && (
                      <a className="ghost-btn sm" href={puzzle.sourceUrl} target="_blank" rel="noreferrer">
                        Lichess <ExternalLink size={11} />
                      </a>
                    )}
                  </div>

                  {postPvs && postPvs.length > 0 && (
                    <div className="post-pv-box">
                      {postPvs.map((pv) => (
                        <div key={pv.rank} className="pv-row compact">
                          <span className="pv-eval">{formatEvalText(pv)}</span>
                          <span className="pv-line">{pv.pv_san.slice(0, 7).join(' ')}</span>
                          <span className="pv-depth">d{pv.depth}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Local Puzzle DB Download Card */}
              <div className="vault-card">
                <div className="vault-head">
                  <Database size={14} className="brand-icon" />
                  <strong>Local Puzzle Database</strong>
                  <span className="eco-pill">{packInfo ? `${packInfo.count.toLocaleString()} saved` : 'Loading…'}</span>
                </div>
                <div className="muted-tiny">{packInfo?.sourceLabel || 'IndexedDB local vault'}</div>
                {packMsg && <div className="muted-tiny accent-txt">{packMsg}</div>}
                <div className="row-btns wrap" style={{ marginTop: 6 }}>
                  {!packInfo?.isFullPack && (
                    <button className="primary-btn sm" disabled={packBusy} onClick={handleDownloadExtendedPack}>
                      <Download size={12} /> {packBusy ? 'Saving…' : 'Download 20,000 Pack (2.6 MB)'}
                    </button>
                  )}
                  <button className="ghost-btn sm" disabled={packBusy} onClick={() => fileInputRef.current?.click()}>
                    <Upload size={12} /> Import CSV/JSON
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.json"
                    style={{ display: 'none' }}
                    onChange={handleCustomCsvFile}
                  />
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Local Account Linking Modal (Chess.com / Lichess Username Baseline) */}
      {accountOpen && (
        <div className="modal-backdrop" onClick={() => setAccountOpen(false)}>
          <div className="modal-card rep-import-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <TrendingUp size={17} className="brand-icon" /> Local Account &amp; Puzzle Rating Baseline
              </h3>
              <button className="ghost-btn sm" onClick={() => setAccountOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <p className="muted-sub" style={{ marginTop: 0 }}>
              No password needed — stored 100% locally in your browser. Link your Chess.com or Lichess username to fetch your real
              puzzle rating as your baseline, then grow your <strong>Chess Ultra Puzzle Elo</strong>!
            </p>
            <div className="tab-strip">
              <button className={linkPlatform === 'chesscom' ? 'active' : ''} onClick={() => setLinkPlatform('chesscom')}>
                Chess.com
              </button>
              <button className={linkPlatform === 'lichess' ? 'active' : ''} onClick={() => setLinkPlatform('lichess')}>
                Lichess
              </button>
            </div>
            <div className="import-body">
              <label className="field-label">{linkPlatform === 'chesscom' ? 'Chess.com Username' : 'Lichess Username'}</label>
              <input
                className="text-input"
                placeholder={linkPlatform === 'chesscom' ? 'e.g. IshanBlunders or Hikaru' : 'e.g. thibault'}
                value={linkUsername}
                onChange={(e) => setLinkUsername(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleLinkAccount()}
              />
              {linkErr && <div className="error-banner">{linkErr}</div>}
              <div className="row-btns">
                <button className="primary-btn" disabled={linkBusy} onClick={handleLinkAccount}>
                  <Link2 size={14} /> {linkBusy ? 'Fetching Rating…' : 'Fetch Rating & Link'}
                </button>
                {profile.account && (
                  <button
                    className="ghost-btn"
                    onClick={() => {
                      const next = { ...profile, account: null };
                      setProfile(next);
                      savePuzzleProfile(next);
                      onToast('Account unlinked (local Elo kept)');
                    }}
                  >
                    Unlink
                  </button>
                )}
              </div>
              {profile.account && (
                <div className="linked-summary">
                  <strong>
                    {profile.account.username} ({profile.account.platform === 'chesscom' ? 'Chess.com' : 'Lichess'})
                  </strong>
                  <div className="muted-tiny">
                    Fetched puzzle rating: <strong>{profile.account.puzzleRating ?? '—'}</strong> · Rapid:{' '}
                    {profile.account.rapidRating ?? '—'} · Blitz: {profile.account.blitzRating ?? '—'} · Rush/Storm:{' '}
                    {profile.account.rushBest ?? '—'}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
