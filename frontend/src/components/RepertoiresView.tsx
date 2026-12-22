import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Compass,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  GitBranch,
  Lightbulb,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Target,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ChessBoardView } from './ChessBoardView';
import { PromotionModal } from './PromotionModal';
import { analyzePositionBrowser } from '../engine/browserReview';
import { loadEcoLines, loadOpeningsBook } from '../engine/openings';
import { playMoveSound } from '../sound';
import {
  boxLabel,
  cardKey,
  collectChapterLines,
  computeFsrsForecast,
  getLineLeechCount,
  getLineSrsStatus,
  getRepStats,
  hasSiblingMoveInChapter,
  loadCustomRepertoires,
  loadCustomRepertoiresAsync,
  loadSrsStore,
  previewFsrsIntervals,
  recordSrsAttempt,
  saveCustomRepertoires,
  updateSrsPrefs,
  type RepLine,
} from '../training/srs';
import {
  fetchLichessExplorer,
  scanGamesForRepertoireGaps,
  type ExplorerResponse,
  type GapScanReport,
  type RepertoireGap,
} from '../training/explorerAndGaps';
import {
  countTreeMoves,
  exportChapterToPgn,
  extractLichessStudyId,
  parsePgnToRepertoire,
  parseSingleChapterTree,
} from '../training/pgnTree';
import { formatEvalText, type PVLine } from '../types';
import type { FsrsRating, RepNode, Repertoire, RepertoireChapter, SrsStore } from '../training/types';
import type { UserPrefs } from './SettingsModal';

interface Props {
  prefs: UserPrefs;
  onToast: (msg: string) => void;
}

type RepMode = 'browse' | 'learn' | 'review' | 'drill' | 'explore' | 'gaps';
type RepFilter = 'all' | 'white' | 'black' | 'due' | 'custom' | 'eco';
type BlindfoldMode = 'normal' | 'fade' | 'blind';
type DrillFocus = 'all' | 'due' | 'new' | 'leeches';

let cachedRepertoiresPromise: Promise<Repertoire[]> | null = null;
function fetchBuiltinRepertoiresOnce(): Promise<Repertoire[]> {
  if (!cachedRepertoiresPromise) {
    cachedRepertoiresPromise = fetch('/repertoires.json?v=3')
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Repertoire[]) => (Array.isArray(data) ? data : []))
      .catch(() => {
        cachedRepertoiresPromise = null;
        return [];
      });
  }
  return cachedRepertoiresPromise;
}

function dedupeReps(reps: Repertoire[]): Repertoire[] {
  const seen = new Set<string>();
  const out: Repertoire[] = [];
  for (const r of reps) {
    if (!r?.id || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

function buildEcoTree(
  ecoCode: string,
  ecoName: string,
  ecoEpd: string | null,
  ecoLines: Record<string, [string, string, string]>
): { root: RepNode; linesAdded: number } {
  const startFen = new Chess().fen();
  const root: RepNode = { san: '', uci: '', fen: startFen, comment: `${ecoCode} — ${ecoName}`, children: [] };
  const entries = Object.values(ecoLines);
  const baseEntry = ecoEpd ? ecoLines[ecoEpd] : entries.find(([e, n]) => e === ecoCode && n.toLowerCase() === ecoName.toLowerCase());
  const basePgn = baseEntry?.[2]?.trim() || '';
  const familyPrefix = ecoName.split(':')[0].trim().toLowerCase();

  let matched: Array<[string, string, string]> = [];
  if (basePgn) {
    matched = entries.filter(([, , pgn]) => pgn === basePgn || pgn.startsWith(`${basePgn} `));
  }
  if (matched.length === 0) {
    matched = entries.filter(([e, n]) => e === ecoCode || n.toLowerCase().startsWith(familyPrefix));
  }
  // Shortest/canonical lines first so main line sits at children[0]; cap at 36 distinct branches
  matched.sort((a, b) => a[2].length - b[2].length);
  const picked = matched.slice(0, 36);

  let linesAdded = 0;
  for (const [leco, lname, pgn] of picked) {
    const ch = new Chess();
    let cur = root;
    const tokens = pgn.split(/\s+/).filter((t) => t && !/^\d+\.+$/.test(t) && t !== '*');
    let movedAny = false;
    for (const tok of tokens) {
      try {
        const mv = ch.move(tok);
        if (!mv) break;
        movedAny = true;
        const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
        let next = cur.children.find((c) => c.uci === uci);
        if (!next) {
          next = { san: mv.san, uci, fen: ch.fen(), comment: '', children: [] };
          cur.children.push(next);
        }
        cur = next;
      } catch {
        break;
      }
    }
    if (movedAny) {
      if (!cur.comment) cur.comment = `${leco}: ${lname}`;
      linesAdded++;
    }
  }
  return { root, linesAdded };
}

export const RepertoiresView: React.FC<Props> = ({ prefs, onToast }) => {
  const [builtinReps, setBuiltinReps] = useState<Repertoire[]>([]);
  const [customReps, setCustomReps] = useState<Repertoire[]>(() => dedupeReps(loadCustomRepertoires()));
  const [srs, setSrs] = useState<SrsStore>(() => loadSrsStore());
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RepFilter>('all');
  const [ecoEntries, setEcoEntries] = useState<Array<{ epd: string; eco: string; name: string }>>([]);
  const [ecoLines, setEcoLines] = useState<Record<string, [string, string, string]>>({});

  const [selectedRep, setSelectedRep] = useState<Repertoire | null>(null);
  const [selectedChId, setSelectedChId] = useState<string>('');
  const [mode, setMode] = useState<RepMode>('browse');

  // Full-line & all-sidelines sequential drill state
  const [linesQueue, setLinesQueue] = useState<RepLine[]>([]);
  const [lineIdx, setLineIdx] = useState(0);
  const [plyIdx, setPlyIdx] = useState(0);
  const [attemptsOnMove, setAttemptsOnMove] = useState(0);
  const [wrongSanMsg, setWrongSanMsg] = useState('');
  const [cardStatus, setCardStatus] = useState<'prompt' | 'wrong' | 'line-done' | 'done'>('prompt');
  const [showHint, setShowHint] = useState(false);
  const [autoNextLine, setAutoNextLine] = useState(true);
  const [sessionStats, setSessionStats] = useState({ right: 0, wrong: 0, linesDone: 0 });
  const [boardFen, setBoardFen] = useState(new Chess().fen());
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [snapKey, setSnapKey] = useState(0);
  const [clearPremoveKey, setClearPremoveKey] = useState(0);
  const premoveRef = useRef<{ orig: string; dest: string } | null>(null);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const [flipped, setFlipped] = useState(false);
  const timerRef = useRef<number | null>(null);
  const clearTimers = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => () => clearTimers(), [clearTimers]);

  // Explore / Edit tree state — store ONLY UCI path strings so nodes are NEVER stale!
  const [treeUciPath, setTreeUciPath] = useState<string[]>([]);
  const [commentDraft, setCommentDraft] = useState('');
  const [addingChapter, setAddingChapter] = useState(false);
  const [newChName, setNewChName] = useState('');
  const [mergePgnOpen, setMergePgnOpen] = useState(false);
  const [mergePgnText, setMergePgnText] = useState('');

  // Better-than-Listudy features: FSRS confidence, Blindfold, Focus filter, Max Depth, Explorer, SF19, Gap Finder
  const [blindfold, setBlindfold] = useState<BlindfoldMode>('normal');
  const [drillFocus, setDrillFocus] = useState<DrillFocus>('all');
  const [maxDepthPlies, setMaxDepthPlies] = useState<number>(0); // 0 = full line
  const [lastSolvedCard, setLastSolvedCard] = useState<{ repId: string; posFen: string; uci: string } | null>(null);
  const [fsrsOpen, setFsrsOpen] = useState(false);

  // Live Lichess Explorer + SF19 in Tree mode
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [explorerSrc, setExplorerSrc] = useState<'lichess' | 'masters'>('masters');
  const [explorerData, setExplorerData] = useState<ExplorerResponse | null>(null);
  const [explorerLoading, setExplorerLoading] = useState(false);
  const [explorerErr, setExplorerErr] = useState('');
  const [treeSfOpen, setTreeSfOpen] = useState(false);
  const [treeSfLines, setTreeSfLines] = useState<PVLine[]>([]);
  const [treeSfBusy, setTreeSfBusy] = useState(false);

  // My Games vs Repertoire Gap Finder
  const [gapPlatform, setGapPlatform] = useState<'chesscom' | 'lichess'>('chesscom');
  const [gapUser, setGapUser] = useState(() => localStorage.getItem('crl_user') || '');
  const [gapBusy, setGapBusy] = useState(false);
  const [gapErr, setGapErr] = useState('');
  const [gapReport, setGapReport] = useState<GapScanReport | null>(null);

  // Import / Create modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<'lichess' | 'pgn' | 'blank'>('lichess');
  const [studyUrlInput, setStudyUrlInput] = useState('');
  const [pgnInput, setPgnInput] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newOrient, setNewOrient] = useState<'white' | 'black'>('white');
  const [importBusy, setImportBusy] = useState(false);
  const [importErr, setImportErr] = useState('');

  useEffect(() => {
    let active = true;
    fetchBuiltinRepertoiresOnce()
      .then((data) => {
        if (active) setBuiltinReps(data);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    loadCustomRepertoiresAsync().then((loaded) => {
      if (active && loaded.length > 0) {
        setCustomReps((prev) => dedupeReps([...prev, ...loaded]));
      }
    });

    loadOpeningsBook().then((map) => {
      if (!active) return;
      const seen = new Set<string>();
      const list: Array<{ epd: string; eco: string; name: string }> = [];
      for (const [epd, [eco, name]] of Object.entries(map)) {
        const key = `${eco}|${name.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ epd, eco, name });
      }
      setEcoEntries(list);
    });

    loadEcoLines().then((lines) => {
      if (active) setEcoLines(lines);
    });
  }, []);

  useEffect(() => {
    if (!importOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setImportOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importOpen]);

  const allReps = useMemo(() => {
    const customIds = new Set(customReps.map((r) => r.id));
    return [...customReps, ...builtinReps.filter((r) => !customIds.has(r.id))];
  }, [customReps, builtinReps]);

  const totalDueAcrossAll = useMemo(
    () => allReps.reduce((acc, r) => acc + getRepStats(r, srs).due, 0),
    [allReps, srs]
  );

  const filteredReps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allReps.filter((r) => {
      if (filter === 'white' && r.orientation !== 'white') return false;
      if (filter === 'black' && r.orientation !== 'black') return false;
      if (filter === 'custom' && !customReps.some((c) => c.id === r.id)) return false;
      if (filter === 'due' && getRepStats(r, srs).due === 0) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.eco.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.tags.some((t) => t.toLowerCase().includes(q)) ||
        r.chapters.some((c) => c.title.toLowerCase().includes(q))
      );
    });
  }, [allReps, customReps, query, filter, srs]);

  const filteredEco = useMemo(() => {
    if (filter !== 'eco' && query.trim().length < 2) return [];
    const q = query.trim().toLowerCase();
    const list = q
      ? ecoEntries.filter((e) => e.name.toLowerCase().includes(q) || e.eco.toLowerCase().includes(q))
      : ecoEntries;
    return list.slice(0, filter === 'eco' ? 60 : 12);
  }, [ecoEntries, query, filter]);

  const activeChapter: RepertoireChapter | null = useMemo(() => {
    if (!selectedRep) return null;
    return selectedRep.chapters.find((c) => c.id === selectedChId) || selectedRep.chapters[0] || null;
  }, [selectedRep, selectedChId]);

  const activeLine = linesQueue[lineIdx] || null;
  const currentPosFen = useMemo(() => {
    if (!activeLine) return boardFen;
    return plyIdx === 0 ? activeLine.startFen : activeLine.moves[plyIdx - 1]?.fen || activeLine.startFen;
  }, [activeLine, plyIdx, boardFen]);
  const expectedMove = activeLine && plyIdx < activeLine.moves.length ? activeLine.moves[plyIdx] : null;
  const isUserTurnOnLine = useMemo(() => {
    if (!activeLine || !expectedMove) return false;
    const turn = currentPosFen.split(' ')[1] === 'b' ? 'black' : 'white';
    return turn === activeLine.orientation;
  }, [activeLine, expectedMove, currentPosFen]);

  // All lines inside currently selected chapter (for the coverage list!)
  const chapterAllLines = useMemo(() => {
    if (!selectedRep || !activeChapter) return [];
    return collectChapterLines(selectedRep, activeChapter.id, 180);
  }, [selectedRep, activeChapter]);

  // Auto-play opponent's moves sequentially along the active line!
  const stepToLine = useCallback(
    (lines: RepLine[], idx: number) => {
      clearTimers();
      const ln = lines[idx];
      if (!ln) {
        setCardStatus('done');
        return;
      }
      setLineIdx(idx);
      setSelectedChId(ln.chapterId);
      setPlyIdx(0);
      setBoardFen(ln.startFen);
      setFlipped(ln.orientation === 'black');
      setLastMove(null);
      setAttemptsOnMove(0);
      setWrongSanMsg('');
      setCardStatus('prompt');
      setShowHint(false);
    },
    [clearTimers]
  );

  // Whenever it is the OPPONENT's turn inside a line, automatically animate their move!
  useEffect(() => {
    if (mode === 'browse' || mode === 'explore' || mode === 'gaps' || !activeLine || cardStatus === 'done' || cardStatus === 'line-done') return;
    if (plyIdx >= activeLine.moves.length) {
      setCardStatus('line-done');
      setSessionStats((s) => ({ ...s, linesDone: s.linesDone + 1 }));
      playMoveSound({ cls: 'brilliant' }, prefs.muted);
      if (autoNextLine && lineIdx + 1 < linesQueue.length) {
        clearTimers();
        timerRef.current = window.setTimeout(() => stepToLine(linesQueue, lineIdx + 1), 950);
      }
      return;
    }
    const prevFen = plyIdx === 0 ? activeLine.startFen : activeLine.moves[plyIdx - 1].fen;
    const turn = prevFen.split(' ')[1] === 'b' ? 'black' : 'white';
    if (turn !== activeLine.orientation) {
      const oppMv = activeLine.moves[plyIdx];
      clearTimers();
      timerRef.current = window.setTimeout(() => {
        setBoardFen(oppMv.fen);
        setLastMove([oppMv.uci.slice(0, 2), oppMv.uci.slice(2, 4)]);
        playMoveSound(
          { isCapture: oppMv.san.includes('x'), isCheck: oppMv.san.includes('+'), isCastle: oppMv.san.startsWith('O-O'), isOpponent: true },
          prefs.muted
        );
        setPlyIdx((p) => p + 1);
        setAttemptsOnMove(0);
        setWrongSanMsg('');
        setShowHint(false);
        const pm = premoveRef.current;
        if (pm) {
          premoveRef.current = null;
          setClearPremoveKey((k) => k + 1);
          window.setTimeout(() => {
            try {
              const test = new Chess(oppMv.fen);
              const ok = test.move({ from: pm.orig, to: pm.dest, promotion: 'q' });
              if (ok) handleDrillMoveRef.current(pm.orig, pm.dest, ok.promotion ? 'q' : undefined, oppMv.fen, plyIdx + 1);
            } catch {
              // illegal premove discarded cleanly
            }
          }, 30);
        }
      }, plyIdx === 0 ? 280 : 340);
    }
  }, [mode, activeLine, plyIdx, cardStatus, autoNextLine, lineIdx, linesQueue, stepToLine, clearTimers, prefs.muted]);

  const startTrainingMode = (rep: Repertoire, nextMode: 'learn' | 'review' | 'drill' | 'explore' | 'gaps', chapterId?: string, focusOverride?: DrillFocus) => {
    clearTimers();
    const chId = chapterId || rep.chapters[0]?.id || '';
    const ch = rep.chapters.find((c) => c.id === chId) || rep.chapters[0];
    setSelectedRep(rep);
    setSelectedChId(ch?.id || '');
    setMode(nextMode);
    setLastSolvedCard(null);
    setFlipped((ch?.orientation || rep.orientation) === 'black');

    if (nextMode === 'gaps') {
      setGapErr('');
      return;
    }

    if (nextMode === 'explore') {
      if (ch) {
        setTreeUciPath([]);
        setBoardFen(ch.root.fen);
        setLastMove(null);
        setCommentDraft(ch.root.comment || '');
        setAddingChapter(false);
        setMergePgnOpen(false);
      }
      return;
    }

    // Collect main lines & sidelines across all chapters round-robin (no dropping Ch 6..35!)
    let allLines = collectChapterLines(rep, chapterId, 600);
    if (maxDepthPlies > 0) {
      allLines = allLines.map((ln) => (ln.moves.length > maxDepthPlies ? { ...ln, moves: ln.moves.slice(0, maxDepthPlies) } : ln));
    }
    const focus = focusOverride ?? drillFocus;
    let nextQueue: RepLine[] = [];
    if (nextMode === 'review') {
      const dueLines = allLines.filter((ln) => getLineSrsStatus(ln, rep.id, srs).due > 0);
      const cap = srs.dailyCap && srs.dailyCap > 0 ? srs.dailyCap : 0;
      if (dueLines.length === 0) {
        onToast('All lines caught up! Drilling every line in order.');
        nextQueue = allLines;
      } else {
        nextQueue = cap > 0 ? dueLines.slice(0, cap) : dueLines;
      }
    } else if (nextMode === 'learn') {
      const unseenLines = allLines.filter((ln) => getLineSrsStatus(ln, rep.id, srs).unseen > 0);
      nextQueue = unseenLines.length > 0 ? unseenLines : allLines;
    } else {
      if (focus === 'due') nextQueue = allLines.filter((ln) => getLineSrsStatus(ln, rep.id, srs).due > 0);
      else if (focus === 'new') nextQueue = allLines.filter((ln) => getLineSrsStatus(ln, rep.id, srs).unseen > 0);
      else if (focus === 'leeches') nextQueue = allLines.filter((ln) => getLineLeechCount(ln, rep.id, srs) > 0);
      else nextQueue = allLines;
      if (nextQueue.length === 0) nextQueue = allLines;
    }

    setLinesQueue(nextQueue);
    setSessionStats({ right: 0, wrong: 0, linesDone: 0 });
    stepToLine(nextQueue, 0);
  };

  const advanceLine = useCallback(() => {
    clearTimers();
    if (lineIdx + 1 >= linesQueue.length) {
      setCardStatus('done');
      onToast(`All ${linesQueue.length} lines completed!`);
      return;
    }
    stepToLine(linesQueue, lineIdx + 1);
  }, [clearTimers, lineIdx, linesQueue, stepToLine, onToast]);

  const playCorrectMoveAutomatically = useCallback(() => {
    if (!selectedRep || !activeLine || !expectedMove || !isUserTurnOnLine) return;
    clearTimers();
    setBoardFen(expectedMove.fen);
    setLastMove([expectedMove.uci.slice(0, 2), expectedMove.uci.slice(2, 4)]);
    setWrongSanMsg('');
    setCardStatus('prompt');
    setShowHint(false);
    playMoveSound({ isCapture: expectedMove.san.includes('x'), isCheck: expectedMove.san.includes('+'), cls: 'great' }, prefs.muted);
    setSrs((prev) => recordSrsAttempt(prev, selectedRep.id, currentPosFen, expectedMove.uci, false));
    setSessionStats((s) => ({ ...s, wrong: s.wrong + 1 }));
    setPlyIdx((p) => p + 1);
  }, [selectedRep, activeLine, expectedMove, isUserTurnOnLine, clearTimers, prefs.muted, currentPosFen]);

  const handleDrillMoveRef = useRef<
    (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n', fenOverride?: string, plyOverride?: number) => void
  >(() => {});

  const handleDrillMove = (
    from: string,
    to: string,
    promo?: 'q' | 'r' | 'b' | 'n',
    fenOverride?: string,
    plyOverride?: number
  ) => {
    const activePly = plyOverride !== undefined ? plyOverride : plyIdx;
    const expMove = activeLine && activePly < activeLine.moves.length ? activeLine.moves[activePly] : null;
    const posFen = fenOverride || currentPosFen;
    const userTurnNow = Boolean(activeLine && expMove && (posFen.split(' ')[1] === 'b' ? 'black' : 'white') === activeLine.orientation);
    if (!selectedRep || !activeLine || !expMove || !userTurnNow || cardStatus === 'done' || cardStatus === 'line-done') return;
    setPendingPromo(null);
    const uci = `${from}${to}${promo || ''}`;
    const ch = new Chess(posFen);
    let moved = null;
    try {
      moved = ch.move({ from, to, promotion: promo || undefined });
    } catch {
      return;
    }
    if (!moved) return;

    if (uci === expMove.uci) {
      clearTimers();
      playMoveSound(
        { isCapture: moved.san.includes('x'), isCheck: moved.san.includes('+'), isCastle: moved.san.startsWith('O-O'), cls: 'great' },
        prefs.muted
      );
      const clean = attemptsOnMove === 0 && !showHint;
      setSrs((prev) => recordSrsAttempt(prev, selectedRep.id, posFen, expMove.uci, clean));
      setLastSolvedCard({ repId: selectedRep.id, posFen, uci: expMove.uci });
      setSessionStats((s) => ({ ...s, right: s.right + (clean ? 1 : 0), wrong: s.wrong + (clean ? 0 : 1) }));
      setBoardFen(expMove.fen);
      setLastMove([from, to]);
      setWrongSanMsg('');
      setCardStatus('prompt');
      setShowHint(false);
      setAttemptsOnMove(0);
      setPlyIdx(activePly + 1);
      onToast(clean ? `✓ ${moved.san}` : `Got it: ${moved.san}`);
    } else {
      // Wrong move! Check if it's actually another valid sibling/transposition across the ENTIRE repertoire first.
      const altCheck = hasSiblingMoveInChapter(selectedRep, activeLine.chapterId, posFen, uci);
      const isAltSideline = altCheck.matched;
      playMoveSound({ cls: isAltSideline ? 'inaccuracy' : 'blunder' }, prefs.muted);
      setAttemptsOnMove((n) => n + 1);
      setCardStatus('wrong');
      setWrongSanMsg(
        isAltSideline
          ? altCheck.crossChapterTitle
            ? `${moved.san} transposes to "${altCheck.crossChapterTitle}" in your study! This line drills ${expMove.san}.`
            : `${moved.san} is also in your study, but this line drills ${expMove.san}. Snapping back!`
          : `Wrong (${moved.san}) — snapping back! Correct move is ${expMove.san}.`
      );
      setShowHint(true);
      if (attemptsOnMove === 0 && !isAltSideline) {
        setSrs((prev) => recordSrsAttempt(prev, selectedRep.id, posFen, expMove.uci, false));
      }
      clearTimers();
      timerRef.current = window.setTimeout(() => {
        setBoardFen(posFen);
        setSnapKey((k) => k + 1);
      }, 280);
    }
  };
  handleDrillMoveRef.current = handleDrillMove;

  // Always derive LIVE treePath & currentExploreNode directly from activeChapter.root (zero stale refs!)
  const treePath = useMemo<RepNode[]>(() => {
    if (!activeChapter) return [];
    const out: RepNode[] = [];
    let cur: RepNode = activeChapter.root;
    for (const uci of treeUciPath) {
      const next = cur.children.find((c) => c.uci === uci);
      if (!next) break;
      out.push(next);
      cur = next;
    }
    return out;
  }, [activeChapter, treeUciPath]);

  const currentExploreNode = useMemo<RepNode | null>(() => {
    if (!activeChapter) return null;
    return treePath.length > 0 ? treePath[treePath.length - 1] : activeChapter.root;
  }, [activeChapter, treePath]);

  // Live Lichess Opening Explorer in Tree mode
  useEffect(() => {
    if (mode !== 'explore' || !explorerOpen || !currentExploreNode) return;
    let alive = true;
    setExplorerLoading(true);
    setExplorerErr('');
    const t = window.setTimeout(() => {
      fetchLichessExplorer(currentExploreNode.fen, explorerSrc)
        .then((res) => { if (alive) setExplorerData(res); })
        .catch((e) => { if (alive) setExplorerErr(e instanceof Error ? e.message : 'Explorer unavailable'); })
        .finally(() => { if (alive) setExplorerLoading(false); });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [mode, explorerOpen, explorerSrc, currentExploreNode?.fen]);

  // Optional live SF19 WASM check in Tree mode
  useEffect(() => {
    if (mode !== 'explore' || !treeSfOpen || !currentExploreNode) {
      setTreeSfLines([]);
      return;
    }
    const ctrl = new AbortController();
    setTreeSfBusy(true);
    const t = window.setTimeout(() => {
      analyzePositionBrowser([], 3, 240_000, 14, { fen: currentExploreNode.fen, signal: ctrl.signal })
        .then((lines) => { if (!ctrl.signal.aborted) setTreeSfLines(lines); })
        .catch(() => null)
        .finally(() => { if (!ctrl.signal.aborted) setTreeSfBusy(false); });
    }, 220);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [mode, treeSfOpen, currentExploreNode?.fen]);

  const handleScanGaps = async () => {
    if (!selectedRep) return;
    setGapBusy(true);
    setGapErr('');
    try {
      const report = await scanGamesForRepertoireGaps(selectedRep, gapPlatform, gapUser, 25);
      setGapReport(report);
      try { localStorage.setItem('crl_user', gapUser.trim()); } catch { /* ignore */ }
      onToast(`Scanned ${report.gamesScanned} games — found ${report.deviationCount} deviation(s)!`);
    } catch (e) {
      setGapErr(e instanceof Error ? e.message : 'Gap scan failed.');
    } finally {
      setGapBusy(false);
    }
  };

  const handleRateFsrs = (rating: FsrsRating) => {
    if (!lastSolvedCard) return;
    setSrs((prev) => recordSrsAttempt(prev, lastSolvedCard.repId, lastSolvedCard.posFen, lastSolvedCard.uci, rating >= 2, rating));
    setLastSolvedCard(null);
    const labels: Record<FsrsRating, string> = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' };
    onToast(`FSRS rated: ${labels[rating]}`);
  };

  // Arrow keys step cleanly through Tree mode!
  useEffect(() => {
    if (mode !== 'explore' || !activeChapter || !currentExploreNode) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (treePath.length === 0) return;
        const nextUcis = treeUciPath.slice(0, -1);
        const parentNode = treePath.length > 1 ? treePath[treePath.length - 2] : activeChapter.root;
        setTreeUciPath(nextUcis);
        setBoardFen(parentNode.fen);
        setLastMove(parentNode.uci ? [parentNode.uci.slice(0, 2), parentNode.uci.slice(2, 4)] : null);
        setCommentDraft(parentNode.comment || '');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = currentExploreNode.children[0];
        if (!next) return;
        setTreeUciPath((p) => [...p, next.uci]);
        setBoardFen(next.fen);
        setLastMove([next.uci.slice(0, 2), next.uci.slice(2, 4)]);
        setCommentDraft(next.comment || '');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, activeChapter, currentExploreNode, treePath, treeUciPath]);

  const mutateCurrentRep = (updater: (r: Repertoire) => Repertoire) => {
    if (!selectedRep) return;
    const updated = updater(selectedRep);
    setSelectedRep(updated);
    const exists = customReps.some((x) => x.id === updated.id);
    const next: Repertoire[] = dedupeReps(
      exists ? customReps.map((x) => (x.id === updated.id ? updated : x)) : [updated, ...customReps]
    );
    setCustomReps(next);
    const okLocal = saveCustomRepertoires(next);
    if (!okLocal) {
      console.info('Saved repertoire to IndexedDB (localStorage quota full).');
    }
  };

  const handleExploreMove = (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n') => {
    if (!currentExploreNode || !activeChapter || !selectedRep) return;
    setPendingPromo(null);
    const ch = new Chess(currentExploreNode.fen);
    let mv = null;
    try {
      mv = ch.move({ from, to, promotion: promo || undefined });
    } catch {
      return;
    }
    if (!mv) return;
    const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
    playMoveSound({ isCapture: mv.san.includes('x'), isCheck: mv.san.includes('+'), isCastle: mv.san.startsWith('O-O') }, prefs.muted);

    const existing = currentExploreNode.children.find((c) => c.uci === uci);
    if (existing) {
      setTreeUciPath((p) => [...p, existing.uci]);
      setBoardFen(existing.fen);
      setLastMove([mv.from, mv.to]);
      setCommentDraft(existing.comment || '');
      return;
    }

    const newNode: RepNode = { san: mv.san, uci, fen: ch.fen(), comment: '', children: [] };
    const uciChain = treePath.map((n) => n.uci);
    const attach = (node: RepNode, depth: number): RepNode => {
      if (depth === uciChain.length) {
        return { ...node, children: [...node.children, newNode] };
      }
      return {
        ...node,
        children: node.children.map((c) => (c.uci === uciChain[depth] ? attach(c, depth + 1) : c)),
      };
    };
    mutateCurrentRep((rep) => ({
      ...rep,
      chapters: rep.chapters.map((c) => (c.id === activeChapter.id ? { ...c, root: attach(c.root, 0) } : c)),
    }));
    setTreeUciPath([...uciChain, uci]);
    setBoardFen(newNode.fen);
    setLastMove([mv.from, mv.to]);
    setCommentDraft('');
    onToast(`Added ${mv.san} to ${activeChapter.title}`);
  };

  const handleDeleteChildMove = (childUci: string) => {
    if (!activeChapter || !selectedRep) return;
    const uciChain = treePath.map((n) => n.uci);
    const prune = (node: RepNode, depth: number): RepNode => {
      if (depth === uciChain.length) {
        return { ...node, children: node.children.filter((c) => c.uci !== childUci) };
      }
      return {
        ...node,
        children: node.children.map((c) => (c.uci === uciChain[depth] ? prune(c, depth + 1) : c)),
      };
    };
    mutateCurrentRep((rep) => ({
      ...rep,
      chapters: rep.chapters.map((c) => (c.id === activeChapter.id ? { ...c, root: prune(c.root, 0) } : c)),
    }));
    onToast('Removed branch');
  };

  const handlePromoteChildMove = (childUci: string) => {
    if (!activeChapter || !selectedRep) return;
    const uciChain = treePath.map((n) => n.uci);
    const promote = (node: RepNode, depth: number): RepNode => {
      if (depth === uciChain.length) {
        const picked = node.children.find((c) => c.uci === childUci);
        if (!picked) return node;
        return { ...node, children: [picked, ...node.children.filter((c) => c.uci !== childUci)] };
      }
      return {
        ...node,
        children: node.children.map((c) => (c.uci === uciChain[depth] ? promote(c, depth + 1) : c)),
      };
    };
    mutateCurrentRep((rep) => ({
      ...rep,
      chapters: rep.chapters.map((c) => (c.id === activeChapter.id ? { ...c, root: promote(c.root, 0) } : c)),
    }));
    onToast('Promoted to main line!');
  };

  const handleAddChapter = () => {
    if (!selectedRep) return;
    const title = newChName.trim() || `Chapter ${selectedRep.chapters.length + 1}`;
    const newCh: RepertoireChapter = {
      id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      title,
      orientation: selectedRep.orientation,
      root: { san: '', uci: '', fen: new Chess().fen(), comment: '', children: [] },
    };
    mutateCurrentRep((rep) => ({ ...rep, chapters: [...rep.chapters, newCh] }));
    setSelectedChId(newCh.id);
    setTreeUciPath([]);
    setBoardFen(newCh.root.fen);
    setLastMove(null);
    setCommentDraft('');
    setNewChName('');
    setAddingChapter(false);
    onToast(`Added chapter "${title}"`);
  };

  const handleDeleteChapter = (chId: string) => {
    if (!selectedRep || selectedRep.chapters.length <= 1) return;
    const remaining = selectedRep.chapters.filter((c) => c.id !== chId);
    mutateCurrentRep((rep) => ({ ...rep, chapters: remaining }));
    const nextCh = remaining[0];
    setSelectedChId(nextCh.id);
    setTreeUciPath([]);
    setBoardFen(nextCh.root.fen);
    setLastMove(null);
    setCommentDraft(nextCh.root.comment || '');
    onToast('Chapter deleted');
  };

  const handleToggleOrientation = () => {
    if (!selectedRep || !activeChapter) return;
    const cur = activeChapter.orientation || selectedRep.orientation;
    const nextOrient: 'white' | 'black' = cur === 'white' ? 'black' : 'white';
    mutateCurrentRep((rep) => ({
      ...rep,
      orientation: rep.chapters.length === 1 ? nextOrient : rep.orientation,
      chapters: rep.chapters.map((c) => (c.id === activeChapter.id ? { ...c, orientation: nextOrient } : c)),
    }));
    setFlipped(nextOrient === 'black');
    onToast(`Now training this chapter as ${nextOrient === 'white' ? 'White' : 'Black'}`);
  };

  const handleMergePgnIntoChapter = () => {
    if (!activeChapter || !selectedRep || !mergePgnText.trim()) return;
    try {
      const parsed = parseSingleChapterTree(mergePgnText, activeChapter.root.fen);
      if (parsed.children.length === 0) {
        onToast('No valid moves found in pasted PGN.');
        return;
      }
      const mergeNodes = (a: RepNode, b: RepNode): RepNode => {
        const mergedKids = [...a.children];
        for (const bk of b.children) {
          const idx = mergedKids.findIndex((ak) => ak.uci === bk.uci);
          if (idx >= 0) mergedKids[idx] = mergeNodes(mergedKids[idx], bk);
          else mergedKids.push(bk);
        }
        return { ...a, comment: a.comment || b.comment, children: mergedKids };
      };
      mutateCurrentRep((rep) => ({
        ...rep,
        chapters: rep.chapters.map((c) => (c.id === activeChapter.id ? { ...c, root: mergeNodes(c.root, parsed) } : c)),
      }));
      setMergePgnText('');
      setMergePgnOpen(false);
      onToast(`Merged moves into "${activeChapter.title}"!`);
    } catch {
      onToast('Could not parse those moves — check SAN notation.');
    }
  };

  const handleSaveComment = () => {
    if (!currentExploreNode || !activeChapter || !selectedRep) return;
    const uciChain = treePath.map((n) => n.uci);
    const patch = (node: RepNode, depth: number): RepNode => {
      if (depth === uciChain.length) return { ...node, comment: commentDraft.trim() };
      return {
        ...node,
        children: node.children.map((c) => (c.uci === uciChain[depth] ? patch(c, depth + 1) : c)),
      };
    };
    mutateCurrentRep((rep) => ({
      ...rep,
      chapters: rep.chapters.map((c) => (c.id === activeChapter.id ? { ...c, root: patch(c.root, 0) } : c)),
    }));
    onToast('Note saved!');
  };

  const handleCreateFromEco = async (ecoItem: { epd: string; eco: string; name: string }) => {
    const linesMap = Object.keys(ecoLines).length > 0 ? ecoLines : await loadEcoLines();
    if (Object.keys(ecoLines).length === 0 && Object.keys(linesMap).length > 0) {
      setEcoLines(linesMap);
    }
    const isBlackOpening = /(sicilian|caro-kann|french|pirc|modern|scandinavian|petrov|philidor|king's indian|nimzo|gr[uü]nfeld|slav|dutch|benoni|benko|alekhine|owen|nimzowitsch defense)/i.test(
      ecoItem.name
    );
    const orient: 'white' | 'black' = isBlackOpening ? 'black' : 'white';
    const { root, linesAdded } = buildEcoTree(ecoItem.eco, ecoItem.name, ecoItem.epd, linesMap);
    const newRep: Repertoire = {
      id: `eco-${Date.now()}`,
      title: `${ecoItem.eco}: ${ecoItem.name}`,
      eco: ecoItem.eco,
      orientation: orient,
      tags: ['eco', 'custom', orient, ecoItem.eco.toLowerCase()],
      description:
        linesAdded > 0
          ? `Built from Lichess CC0 ECO openings (${linesAdded} real line${linesAdded === 1 ? '' : 's'}). Drill or edit in Tree mode!`
          : `Created from Lichess ECO opening database (${ecoItem.eco}). Play moves in Tree mode to build your lines!`,
      source: 'custom',
      chapters: [
        {
          id: `ch-${Date.now()}`,
          title: ecoItem.name,
          orientation: orient,
          root,
        },
      ],
      createdAt: Date.now(),
    };
    const next = dedupeReps([newRep, ...customReps]);
    setCustomReps(next);
    saveCustomRepertoires(next);
    startTrainingMode(newRep, linesAdded > 0 ? 'learn' : 'explore');
    onToast(
      linesAdded > 0
        ? `Built ${orient} repertoire "${ecoItem.name}" (${linesAdded} Lichess ECO lines)!`
        : `Created ${orient} repertoire for ${ecoItem.name}`
    );
  };

  const handleAutoFillEcoRep = async (rep: Repertoire) => {
    const linesMap = Object.keys(ecoLines).length > 0 ? ecoLines : await loadEcoLines();
    if (Object.keys(ecoLines).length === 0 && Object.keys(linesMap).length > 0) {
      setEcoLines(linesMap);
    }
    const cleanName = rep.title.replace(/^[A-E]\d{2}:\s*/i, '').trim();
    const { root, linesAdded } = buildEcoTree(rep.eco, cleanName, null, linesMap);
    if (linesAdded === 0) {
      onToast('No matching Lichess ECO lines found — add moves manually in Tree mode.');
      return;
    }
    const updated: Repertoire = {
      ...rep,
      description: `Auto-filled with ${linesAdded} real Lichess CC0 ECO line${linesAdded === 1 ? '' : 's'}. Drill or extend in Tree mode!`,
      chapters: rep.chapters.map((c, idx) => (idx === 0 ? { ...c, root } : c)),
    };
    const next = dedupeReps(customReps.map((x) => (x.id === updated.id ? updated : x)));
    setCustomReps(next);
    saveCustomRepertoires(next);
    setSelectedRep(updated);
    startTrainingMode(updated, 'learn', updated.chapters[0]?.id);
    onToast(`Filled "${updated.title}" with ${linesAdded} real ECO lines!`);
  };

  const handleImportSubmit = async () => {
    setImportErr('');
    setImportBusy(true);
    try {
      if (importTab === 'lichess') {
        const id = extractLichessStudyId(studyUrlInput);
        if (!id) throw new Error('Enter a valid public Lichess Study URL or 8-character ID.');
        let pgn = '';
        try {
          const direct = await fetch(`https://lichess.org/api/study/${id}.pgn?comments=true&variations=true&clocks=false`);
          if (direct.ok) pgn = await direct.text();
        } catch {
          // fallback to Vercel proxy
        }
        if (!pgn) {
          const r = await fetch(`/api/lichess-study?id=${encodeURIComponent(id)}`);
          if (!r.ok) {
            const j = await r.json().catch(() => ({}));
            throw new Error(j.error || `Could not fetch Lichess study (HTTP ${r.status}).`);
          }
          pgn = await r.text();
        }
        const rep = parsePgnToRepertoire(pgn, {
          title: newTitle || undefined,
          orientation: undefined,
          source: 'lichess',
          sourceUrl: `https://lichess.org/study/${id}`,
        });
        setCustomReps((prev) => {
          const next = [rep, ...prev];
          saveCustomRepertoires(next);
          return next;
        });
        setImportOpen(false);
        setStudyUrlInput('');
        setNewTitle('');
        startTrainingMode(rep, 'learn');
        onToast(`Imported "${rep.title}" (${rep.chapters.length} chapters)`);
      } else if (importTab === 'pgn') {
        const rep = parsePgnToRepertoire(pgnInput, {
          title: newTitle || undefined,
          orientation: newOrient,
          source: 'custom',
        });
        setCustomReps((prev) => {
          const next = [rep, ...prev];
          saveCustomRepertoires(next);
          return next;
        });
        setImportOpen(false);
        setPgnInput('');
        setNewTitle('');
        startTrainingMode(rep, 'learn');
        onToast(`Imported "${rep.title}"`);
      } else {
        const title = newTitle.trim() || 'My Opening Repertoire';
        const rep: Repertoire = {
          id: `custom-${Date.now()}`,
          title,
          eco: 'Custom',
          orientation: newOrient,
          tags: ['custom', newOrient],
          description: 'Custom repertoire created in Chess Ultra. Play moves in Tree mode to grow your lines!',
          source: 'custom',
          chapters: [
            {
              id: `ch-${Date.now()}`,
              title: 'Main Line',
              orientation: newOrient,
              root: { san: '', uci: '', fen: new Chess().fen(), comment: '', children: [] },
            },
          ],
          createdAt: Date.now(),
        };
        setCustomReps((prev) => {
          const next = [rep, ...prev];
          saveCustomRepertoires(next);
          return next;
        });
        setImportOpen(false);
        setNewTitle('');
        startTrainingMode(rep, 'explore');
        onToast(`Created "${title}"`);
      }
    } catch (e) {
      setImportErr(e instanceof Error ? e.message : 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const handleDeleteCustom = (id: string) => {
    const next = customReps.filter((r) => r.id !== id);
    setCustomReps(next);
    saveCustomRepertoires(next);
    if (selectedRep?.id === id) {
      setSelectedRep(null);
      setMode('browse');
    }
    onToast('Repertoire deleted');
  };

  const bestArrow: [string, string] | null = useMemo(() => {
    if (mode === 'explore' && currentExploreNode?.children[0]) {
      const u = currentExploreNode.children[0].uci;
      return [u.slice(0, 2), u.slice(2, 4)];
    }
    if ((mode === 'learn' || mode === 'review' || mode === 'drill') && expectedMove && isUserTurnOnLine) {
      const k = selectedRep ? cardKey(selectedRep.id, currentPosFen, expectedMove.uci) : '';
      const unseen = k ? !srs.cards[k] : false;
      if (showHint || cardStatus === 'wrong' || (mode === 'learn' && unseen)) {
        return [expectedMove.uci.slice(0, 2), expectedMove.uci.slice(2, 4)];
      }
    }
    return null;
  }, [mode, currentExploreNode, expectedMove, isUserTurnOnLine, selectedRep, currentPosFen, srs, showHint, cardStatus]);

  const cardState = selectedRep && expectedMove && isUserTurnOnLine ? srs.cards[cardKey(selectedRep.id, currentPosFen, expectedMove.uci)] : null;

  const globalForecast = useMemo(() => computeFsrsForecast(srs), [srs]);

  // Browse Catalog View
  if (mode === 'browse' || !selectedRep) {
    return (
      <div className="train-section">
        <div className="rep-header-bar">
          <div>
            <h2>
              <BookOpen size={20} className="brand-icon" /> Opening Repertoires
            </h2>
            <p className="muted-sub">
              FSRS Spaced Repetition ({totalDueAcrossAll} due · {globalForecast.avgRetention}% avg retention · {srs.dailyStreak}d streak · {srs.todayReviews} today{globalForecast.leeches > 0 ? ` · ${globalForecast.leeches} leeches` : ''})
            </p>
          </div>
          <div className="rep-header-actions">
            <button className="ghost-btn sm" onClick={() => setFsrsOpen((v) => !v)}>
              <Target size={13} /> FSRS Settings
            </button>
            <button className="primary-btn sm" onClick={() => setImportOpen(true)}>
              <Plus size={14} /> Import Study / Create
            </button>
          </div>
        </div>

        {fsrsOpen && (
          <div className="fsrs-dashboard-card">
            <div className="fsrs-controls">
              <label className="fsrs-field">
                <span>Desired Retention: <strong>{Math.round((srs.desiredRetention ?? 0.9) * 100)}%</strong></span>
                <input
                  type="range"
                  min={75}
                  max={97}
                  value={Math.round((srs.desiredRetention ?? 0.9) * 100)}
                  onChange={(e) => setSrs((prev) => updateSrsPrefs(prev, { desiredRetention: Number(e.target.value) / 100 }))}
                />
              </label>
              <label className="fsrs-field">
                <span>Daily Review Cap</span>
                <select
                  className="compact-select"
                  value={srs.dailyCap ?? 0}
                  onChange={(e) => setSrs((prev) => updateSrsPrefs(prev, { dailyCap: Number(e.target.value) }))}
                >
                  <option value={0}>Unlimited</option>
                  <option value={10}>10 lines/day</option>
                  <option value={25}>25 lines/day</option>
                  <option value={50}>50 lines/day</option>
                  <option value={100}>100 lines/day</option>
                </select>
              </label>
            </div>
            <div className="fsrs-forecast">
              <div className="muted-tiny">7-DAY REVIEW FORECAST</div>
              <div className="forecast-bars">
                {(() => {
                  const maxC = Math.max(1, ...globalForecast.days.map((d) => d.count));
                  return globalForecast.days.map((d) => (
                    <div key={d.label} className="forecast-col" title={`${d.label}: ${d.count} due`}>
                      <span className="forecast-num">{d.count}</span>
                      <div className="forecast-track">
                        <div className="forecast-fill" style={{ height: `${Math.max(4, Math.round((d.count / maxC) * 100))}%` }} />
                      </div>
                      <span className="forecast-lbl">{d.label}</span>
                    </div>
                  ));
                })()}
              </div>
            </div>
          </div>
        )}

        <div className="rep-search-bar">
          <div className="search-input-wrap">
            <Search size={15} />
            <input
              placeholder="Search repertoires, chapters, ECO codes (e.g. Sicilian, B10, Caro-Kann, Italian)..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="icon-clear" onClick={() => setQuery('')}>
                <X size={13} />
              </button>
            )}
          </div>
          <div className="filter-pills">
            {([
              ['all', 'All'],
              ['due', `Due (${allReps.filter((r) => getRepStats(r, srs).due > 0).length})`],
              ['white', 'White'],
              ['black', 'Black'],
              ['custom', `My Studies (${allReps.filter((r) => customReps.some((c) => c.id === r.id)).length})`],
              ['eco', `ECO Book (${ecoEntries.length})`],
            ] as Array<[RepFilter, string]>).map(([k, lbl]) => (
              <button key={k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {loading && <div className="empty-state">Loading Lichess &amp; Listudy opening studies…</div>}

        {filter !== 'eco' && (
          <div className="rep-grid">
            {filteredReps.map((rep) => {
              const st = getRepStats(rep, srs);
              const pct = st.total > 0 ? Math.round((st.mastered / st.total) * 100) : 0;
              const isCustom = customReps.some((c) => c.id === rep.id);
              return (
                <div key={rep.id} className="rep-card">
                  <div className="rep-card-top">
                    <div className="rep-badges">
                      <span className={`color-pill ${rep.orientation}`}>{rep.orientation === 'white' ? 'White' : 'Black'}</span>
                      <span className="eco-pill">{rep.eco}</span>
                      <span className="src-pill">{rep.source}</span>
                    </div>
                    {isCustom && (
                      <button className="micro-btn danger" onClick={() => handleDeleteCustom(rep.id)} title="Delete">
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                  <h3>{rep.title}</h3>
                  <p className="rep-desc">{rep.description}</p>
                  <div className="rep-meta-row">
                    <span>{rep.chapters.length} ch · {st.total} moves</span>
                    <span className={st.due > 0 ? 'due-hot' : 'due-done'}>
                      {st.due > 0 ? `${st.due} due` : 'All caught up'}
                    </span>
                  </div>
                  <div className="mastery-bar">
                    <div className="mastery-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="rep-card-actions">
                    {st.total === 0 && isCustom && /^[A-E]\d{2}$/i.test(rep.eco) ? (
                      <button className="primary-btn sm" onClick={() => handleAutoFillEcoRep(rep)}>
                        <Sparkles size={13} /> Fill ECO Lines
                      </button>
                    ) : (
                      <button className="primary-btn sm" onClick={() => startTrainingMode(rep, 'review')}>
                        <Flame size={13} /> {st.due > 0 ? `Review (${st.due})` : 'Review'}
                      </button>
                    )}
                    <button className="ghost-btn sm" onClick={() => startTrainingMode(rep, 'learn')}>
                      Learn
                    </button>
                    <button className="ghost-btn sm" onClick={() => startTrainingMode(rep, 'explore')}>
                      <Compass size={13} /> Tree
                    </button>
                    {rep.sourceUrl && (
                      <a className="icon-link-btn" href={rep.sourceUrl} target="_blank" rel="noreferrer" title="View source study">
                        <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
            {!loading && filteredReps.length === 0 && (
              <div className="empty-state">No repertoires match &ldquo;{query}&rdquo;. Try importing a Lichess study or browse ECO below!</div>
            )}
          </div>
        )}

        {filteredEco.length > 0 && (
          <div className="eco-search-results">
            <div className="section-title">
              <Sparkles size={12} /> Lichess ECO Opening Database ({filteredEco.length} matches)
            </div>
            <div className="eco-list">
              {filteredEco.map((e) => (
                <div key={`${e.eco}-${e.epd}`} className="eco-row">
                  <span className="eco-pill">{e.eco}</span>
                  <span className="eco-name">{e.name}</span>
                  <button className="ghost-btn sm" onClick={() => handleCreateFromEco(e)}>
                    <Plus size={12} /> Build Repertoire
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {importOpen && (
          <div className="modal-backdrop" onClick={() => setImportOpen(false)}>
            <div className="modal-card rep-import-modal" onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h3>Import or Create Opening Repertoire</h3>
                <button className="ghost-btn sm" onClick={() => setImportOpen(false)}>
                  <X size={16} />
                </button>
              </div>
              <div className="tab-strip">
                <button className={importTab === 'lichess' ? 'active' : ''} onClick={() => setImportTab('lichess')}>
                  Lichess Study URL
                </button>
                <button className={importTab === 'pgn' ? 'active' : ''} onClick={() => setImportTab('pgn')}>
                  Paste Multi-Chapter PGN
                </button>
                <button className={importTab === 'blank' ? 'active' : ''} onClick={() => setImportTab('blank')}>
                  Blank Repertoire
                </button>
              </div>
              <div className="import-body">
                {importTab === 'lichess' && (
                  <>
                    <label className="field-label">Public Lichess Study URL or 8-char ID</label>
                    <input
                      className="text-input"
                      placeholder="https://lichess.org/study/ZkCxh0nB"
                      value={studyUrlInput}
                      onChange={(e) => setStudyUrlInput(e.target.value)}
                    />
                    <label className="field-label">Optional custom title</label>
                    <input className="text-input" placeholder="Leave blank to use study title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                  </>
                )}
                {importTab === 'pgn' && (
                  <>
                    <div className="row-2">
                      <div>
                        <label className="field-label">Title</label>
                        <input className="text-input" placeholder="My Sicilian Najdorf" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                      </div>
                      <div>
                        <label className="field-label">Train as</label>
                        <select className="compact-select full" value={newOrient} onChange={(e) => setNewOrient(e.target.value as 'white' | 'black')}>
                          <option value="white">White</option>
                          <option value="black">Black</option>
                        </select>
                      </div>
                    </div>
                    <label className="field-label">PGN (supports multiple chapters, variations &amp; {'{comments}'})</label>
                    <textarea
                      className="pgn-textarea"
                      rows={6}
                      placeholder={'[Event "Italian Main Line"]\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. Ng5) *'}
                      value={pgnInput}
                      onChange={(e) => setPgnInput(e.target.value)}
                    />
                  </>
                )}
                {importTab === 'blank' && (
                  <div className="row-2">
                    <div>
                      <label className="field-label">Repertoire Title</label>
                      <input className="text-input" placeholder="My 1.e4 Weapon" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                    </div>
                    <div>
                      <label className="field-label">Train as</label>
                      <select className="compact-select full" value={newOrient} onChange={(e) => setNewOrient(e.target.value as 'white' | 'black')}>
                        <option value="white">White</option>
                        <option value="black">Black</option>
                      </select>
                    </div>
                  </div>
                )}
                {importErr && <div className="error-banner">{importErr}</div>}
                <button className="primary-btn" disabled={importBusy} onClick={handleImportSubmit}>
                  <Upload size={14} /> {importBusy ? 'Importing…' : importTab === 'blank' ? 'Create Repertoire' : 'Import Repertoire'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Active Training / Exploring Workspace
  const repStats = getRepStats(selectedRep, srs, activeChapter?.id);

  return (
    <div className="train-workspace">
      <section className="board-column">
        <div className="train-top-strip">
          <button className="ghost-btn sm" onClick={() => setMode('browse')}>
            <ArrowLeft size={14} /> All Repertoires
          </button>
          <strong>{selectedRep.title}</strong>
          <span className="eco-pill">{selectedRep.eco}</span>
          {selectedRep.sourceUrl && (
            <a className="icon-link-btn" href={selectedRep.sourceUrl} target="_blank" rel="noreferrer" title="Open source on Lichess / Listudy">
              <ExternalLink size={12} />
            </a>
          )}
        </div>
        <div className={`board-and-eval blindfold-${mode === 'explore' || mode === 'gaps' ? 'normal' : blindfold}`} style={{ position: 'relative' }}>
          <ChessBoardView
            fen={boardFen}
            orientation={flipped ? 'black' : 'white'}
            theme={prefs.theme}
            lastMove={lastMove}
            bestArrow={bestArrow}
            threatArrow={null}
            badge={null}
            showArrows={prefs.showArrowsDefault}
            showCoords={prefs.showCoords}
            showDests={prefs.showDests}
            animDurationMs={prefs.fastAnim ? 105 : 175}
            snapKey={snapKey}
            clearShapesKey={clearPremoveKey}
            interactive={mode === 'explore' || isUserTurnOnLine}
            playerColor={mode === 'explore' ? undefined : activeLine?.orientation}
            allowPremove={mode !== 'explore' && Boolean(activeLine && cardStatus !== 'done' && cardStatus !== 'line-done')}
            onPremoveSet={(orig, dest) => { premoveRef.current = { orig, dest }; }}
            onPremoveUnset={() => { premoveRef.current = null; }}
            onUserMove={(from, to, isPromo) => {
              if (isPromo && !prefs.autoQueen) {
                setPendingPromo({ from, to });
                return;
              }
              if (mode === 'explore') handleExploreMove(from, to, isPromo ? 'q' : undefined);
              else handleDrillMove(from, to, isPromo ? 'q' : undefined);
            }}
          />
          {pendingPromo && (
            <PromotionModal
              color={boardFen.split(' ')[1] === 'b' ? 'black' : 'white'}
              onPick={(p) => {
                const { from, to } = pendingPromo;
                setPendingPromo(null);
                if (mode === 'explore') handleExploreMove(from, to, p);
                else handleDrillMove(from, to, p);
              }}
              onCancel={() => {
                setPendingPromo(null);
                setSnapKey((k) => k + 1);
              }}
            />
          )}
        </div>
        <div className="controls-bar">
          <button className="ctrl-btn" onClick={() => setFlipped((v) => !v)} title="Flip board">
            <RotateCcw size={15} />
          </button>
          {mode !== 'explore' && mode !== 'gaps' && (
            <button
              className={`ghost-btn sm ${blindfold !== 'normal' ? 'active-chip' : ''}`}
              onClick={() => setBlindfold((b) => (b === 'normal' ? 'fade' : b === 'fade' ? 'blind' : 'normal'))}
              title="Cycle piece visibility: Normal → Fade → Blindfold"
            >
              {blindfold === 'normal' ? <Eye size={12} /> : <EyeOff size={12} />} {blindfold === 'normal' ? 'Normal' : blindfold === 'fade' ? 'Fade' : 'Blind'}
            </button>
          )}
          <span className="ctrl-info">
            {mode === 'explore'
              ? `Explore & Edit · ${activeChapter ? countTreeMoves(activeChapter.root) : 0} moves in chapter`
              : mode === 'gaps'
              ? 'Compare real games vs study'
              : `${mode.toUpperCase()} · Line ${Math.min(lineIdx + 1, Math.max(1, linesQueue.length))} / ${Math.max(1, linesQueue.length)} · Move ${Math.min(plyIdx + 1, Math.max(1, activeLine?.moves.length || 1))}/${activeLine?.moves.length || 0}`}
          </span>
          {activeChapter && (
            <button
              className="ghost-btn sm"
              onClick={() => {
                const pgn = exportChapterToPgn(selectedRep, activeChapter);
                navigator.clipboard?.writeText(pgn).then(() => onToast('Chapter PGN copied!'));
              }}
            >
              <Download size={12} /> Copy PGN
            </button>
          )}
        </div>
      </section>

      <aside className="sidebar train-side">
        <div className="tab-strip">
          <button className={mode === 'review' ? 'active' : ''} onClick={() => startTrainingMode(selectedRep, 'review', activeChapter?.id)}>
            Review ({repStats.due})
          </button>
          <button className={mode === 'learn' ? 'active' : ''} onClick={() => startTrainingMode(selectedRep, 'learn', activeChapter?.id)}>
            Learn
          </button>
          <button className={mode === 'drill' ? 'active' : ''} onClick={() => startTrainingMode(selectedRep, 'drill', activeChapter?.id)}>
            Drill All
          </button>
          <button className={mode === 'explore' ? 'active' : ''} onClick={() => startTrainingMode(selectedRep, 'explore', activeChapter?.id)}>
            Tree
          </button>
          <button className={mode === 'gaps' ? 'active' : ''} onClick={() => startTrainingMode(selectedRep, 'gaps', activeChapter?.id)}>
            Gaps
          </button>
        </div>

        {/* Chapters Sidebar */}
        <div className="chapter-strip">
          {selectedRep.chapters.map((ch) => {
            const cst = getRepStats(selectedRep, srs, ch.id);
            return (
              <button
                key={ch.id}
                className={`ch-pill ${activeChapter?.id === ch.id ? 'active' : ''}`}
                onClick={() => startTrainingMode(selectedRep, mode, ch.id)}
              >
                <span>{ch.title}</span>
                <small>{cst.due > 0 ? `${cst.due} due` : '✓'}</small>
              </button>
            );
          })}
        </div>

        <div className="train-panel-body">
          {mode === 'gaps' ? (
            <div className="gap-finder-panel">
              <div className="section-title">
                <Search size={12} /> Compare My Games vs Repertoire
              </div>
              <p className="muted-sub" style={{ marginTop: 2 }}>
                Scan your real Chess.com or Lichess games to pinpoint exact deviations and opponent surprises.
              </p>
              <div className="row-2" style={{ marginBottom: 8 }}>
                <select className="compact-select full" value={gapPlatform} onChange={(e) => setGapPlatform(e.target.value as 'chesscom' | 'lichess')}>
                  <option value="chesscom">Chess.com</option>
                  <option value="lichess">Lichess</option>
                </select>
                <input
                  className="text-input"
                  placeholder="Username"
                  value={gapUser}
                  onChange={(e) => setGapUser(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleScanGaps()}
                />
              </div>
              <button className="primary-btn sm full-w" disabled={gapBusy} onClick={handleScanGaps}>
                <Search size={13} /> {gapBusy ? 'Scanning games…' : `Scan Last 25 ${selectedRep.orientation} Games`}
              </button>
              {gapErr && <div className="error-banner" style={{ marginTop: 8 }}>{gapErr}</div>}
              {gapReport && (
                <div className="gap-results">
                  <div className="gap-stats-row">
                    <span><strong>{gapReport.gamesMatchedRep}</strong>/{gapReport.gamesScanned} matched</span>
                    <span className="due-hot"><strong>{gapReport.deviationCount}</strong> deviations</span>
                    <span><strong>{gapReport.surpriseCount}</strong> surprises</span>
                  </div>
                  {gapReport.gaps.length === 0 ? (
                    <div className="empty-state">No prep gaps found in your recent {selectedRep.orientation} games!</div>
                  ) : (
                    <div className="gap-list">
                      {gapReport.gaps.map((g: RepertoireGap) => (
                        <div key={g.id} className={`gap-item kind-${g.kind}`}>
                          <div className="gap-item-top">
                            <span className={`tiny-tag ${g.kind === 'deviation' ? 'bad' : 'warn'}`}>
                              {g.kind === 'deviation' ? 'You deviated' : 'Opp surprise'}
                            </span>
                            <strong>{g.moveNum}{g.color === 'white' ? '.' : '...'} {g.playedSan}</strong>
                            <span className="muted-tiny">vs {g.opponent} ({g.result})</span>
                          </div>
                          <div className="muted-tiny">
                            {g.chapterTitle}{g.expectedSan ? ` · Expected ${g.expectedSan}` : ''}
                          </div>
                          <div className="row-btns">
                            <button
                              className="ghost-btn sm"
                              onClick={() => {
                                setBoardFen(g.fenBefore);
                                setFlipped(g.color === 'black');
                                onToast(`Loaded move ${g.moveNum}: expected ${g.expectedSan || 'study move'}`);
                              }}
                            >
                              Show Pos
                            </button>
                            <button
                              className="primary-btn sm"
                              onClick={() => startTrainingMode(selectedRep, 'drill', g.chapterId)}
                            >
                              Drill Ch
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : mode !== 'explore' ? (
            linesQueue.length === 0 ? (
              <div className="session-done-card">
                <BookOpen size={32} style={{ color: '#81b64c' }} />
                <h3>No Moves in This Study Yet</h3>
                <p>Add moves in <strong>Tree</strong> mode (or auto-fill real Lichess ECO lines if this is an ECO opening) to start drilling.</p>
                <div className="row-btns wrap">
                  {/^[A-E]\d{2}$/i.test(selectedRep.eco) && (
                    <button className="primary-btn sm" onClick={() => handleAutoFillEcoRep(selectedRep)}>
                      <Sparkles size={13} /> Auto-Fill Lichess ECO Lines
                    </button>
                  )}
                  <button className="ghost-btn sm" onClick={() => startTrainingMode(selectedRep, 'explore', activeChapter?.id)}>
                    Build Lines in Tree →
                  </button>
                </div>
              </div>
            ) : cardStatus === 'done' || !activeLine ? (
              <div className="session-done-card">
                <CheckCircle2 size={32} style={{ color: '#81b64c' }} />
                <h3>All Lines Complete!</h3>
                <p>
                  Lines covered: <strong>{sessionStats.linesDone}</strong> · Clean moves: <strong>{sessionStats.right}</strong> · Needs review:{' '}
                  <strong>{sessionStats.wrong}</strong>
                </p>
                <div className="row-btns">
                  <button className="primary-btn sm" onClick={() => startTrainingMode(selectedRep, 'drill', activeChapter?.id)}>
                    Drill All Lines Again
                  </button>
                  <button className="ghost-btn sm" onClick={() => startTrainingMode(selectedRep, 'explore', activeChapter?.id)}>
                    Explore Tree
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className={`drill-card ${cardStatus === 'wrong' ? 'status-wrong' : cardStatus === 'line-done' ? 'status-solved' : ''}`}>
                  <div className="drill-card-head">
                    <span className="srs-box-pill">
                      {cardStatus === 'line-done' ? 'Line Complete ✓' : `SRS Box ${cardState?.box ?? 0}/5 · ${boxLabel(cardState?.box ?? 0)}`}
                    </span>
                    <span className="muted-sub">{activeLine.label}</span>
                  </div>
                  {cardStatus === 'wrong' && wrongSanMsg ? (
                    <div className="wrong-flash-banner">{wrongSanMsg}</div>
                  ) : cardStatus === 'line-done' ? (
                    <p className="coach-text">
                      Finished <strong>{activeLine.label}</strong>! {lineIdx + 1 < linesQueue.length ? 'Loading next sideline…' : 'Every line in this set is done!'}
                    </p>
                  ) : (
                    <p className="coach-text">
                      {!isUserTurnOnLine
                        ? 'Opponent playing…'
                        : mode === 'learn' && !cardState && expectedMove
                        ? `Play the highlighted move (${expectedMove.san}) to learn this line.`
                        : `Play your ${activeLine.orientation} move for ${activeLine.chapterTitle}!`}
                    </p>
                  )}
                  {(showHint || mode === 'learn' || cardStatus === 'wrong') && expectedMove?.comment && (
                    <div className="comment-box">{expectedMove.comment}</div>
                  )}
                  <div className="move-path-line">
                    {activeLine.moves.slice(0, plyIdx).map((m, i) => (
                      <span key={i} className="path-tok">{m.san}</span>
                    ))}
                  </div>
                  <div className="row-btns wrap">
                    {lastSolvedCard && cardStatus !== 'wrong' && cardStatus !== 'line-done' && (() => {
                      const prevC = srs.cards[cardKey(lastSolvedCard.repId, lastSolvedCard.posFen, lastSolvedCard.uci)];
                      const iv = previewFsrsIntervals(prevC, srs.desiredRetention ?? 0.9);
                      return (
                        <div className="fsrs-grade-row">
                          <span className="muted-tiny">FSRS:</span>
                          {([[1, 'Again'], [2, 'Hard'], [3, 'Good'], [4, 'Easy']] as Array<[FsrsRating, string]>).map(([r, lbl]) => (
                            <button key={r} className={`fsrs-btn r-${r}`} onClick={() => handleRateFsrs(r)}>
                              {lbl} <small>{iv[r]}</small>
                            </button>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                  <div className="row-btns wrap">
                    {cardStatus !== 'line-done' && expectedMove && isUserTurnOnLine && (
                      <>
                        <button className="ghost-btn sm" onClick={() => setShowHint(true)}>
                          <Lightbulb size={13} /> {showHint ? `Correct: ${expectedMove.san}` : 'Hint'}
                        </button>
                        {cardStatus === 'wrong' && (
                          <button className="primary-btn sm" onClick={playCorrectMoveAutomatically}>
                            Play {expectedMove.san} →
                          </button>
                        )}
                      </>
                    )}
                    <button className="ghost-btn sm" onClick={() => stepToLine(linesQueue, lineIdx)}>
                      <RotateCcw size={12} /> Restart Line
                    </button>
                    <button className="primary-btn sm" onClick={advanceLine}>
                      {lineIdx + 1 < linesQueue.length ? 'Next Line →' : 'Finish'}
                    </button>
                    <label className="auto-next-chk">
                      <input type="checkbox" checked={autoNextLine} onChange={(e) => setAutoNextLine(e.target.checked)} /> Auto-next
                    </label>
                  </div>
                </div>

                {/* Drill Focus & Depth Controls */}
                <div className="drill-focus-row">
                  <select
                    className="compact-select"
                    value={drillFocus}
                    onChange={(e) => {
                      const nextF = e.target.value as DrillFocus;
                      setDrillFocus(nextF);
                      startTrainingMode(selectedRep, 'drill', activeChapter?.id, nextF);
                    }}
                    title="Filter lines to drill"
                  >
                    <option value="all">All Lines</option>
                    <option value="due">Due Only</option>
                    <option value="new">New Only</option>
                    <option value="leeches">Leeches (2+ misses)</option>
                  </select>
                  <select
                    className="compact-select"
                    value={maxDepthPlies}
                    onChange={(e) => {
                      setMaxDepthPlies(Number(e.target.value));
                    }}
                    title="Limit maximum plies per line"
                  >
                    <option value={0}>Full depth</option>
                    <option value={8}>Max 4 moves</option>
                    <option value={12}>Max 6 moves</option>
                    <option value={16}>Max 8 moves</option>
                    <option value={20}>Max 10 moves</option>
                  </select>
                </div>

                {/* All lines & sidelines coverage selector */}
                <div className="lines-list-wrap">
                  <div className="section-title" style={{ marginBottom: 4 }}>
                    All Lines &amp; Sidelines ({chapterAllLines.length})
                  </div>
                  <div className="lines-list-scroll">
                    {chapterAllLines.map((ln) => {
                      const lst = getLineSrsStatus(ln, selectedRep.id, srs);
                      const isCur = activeLine.chapterId === ln.chapterId && activeLine.moves.map((m) => m.uci).join(' ') === ln.moves.map((m) => m.uci).join(' ');
                      return (
                        <button
                          key={ln.id}
                          className={`line-item-row ${isCur ? 'active' : ''}`}
                          onClick={() => {
                            const idxInQ = linesQueue.findIndex(
                              (q) => q.chapterId === ln.chapterId && q.moves.map((m) => m.uci).join(' ') === ln.moves.map((m) => m.uci).join(' ')
                            );
                            if (idxInQ >= 0) stepToLine(linesQueue, idxInQ);
                            else {
                              setLinesQueue(chapterAllLines);
                              const ci = chapterAllLines.indexOf(ln);
                              stepToLine(chapterAllLines, Math.max(0, ci));
                            }
                          }}
                        >
                          <span className="line-lbl">{ln.label}</span>
                          <span className={lst.due === 0 ? 'due-done' : 'due-hot'}>
                            {lst.due === 0 ? '✓' : `${lst.due} due`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )
          ) : (
            <div className="explore-tree-panel">
              <div className="builder-toolbar">
                <div className="section-title" style={{ margin: 0 }}>
                  <GitBranch size={12} /> Builder ({activeChapter ? countTreeMoves(activeChapter.root) : 0} moves)
                </div>
                <div className="row-btns">
                  <button className="micro-btn" onClick={handleToggleOrientation} title="Toggle White / Black training side">
                    Side: <strong>{(activeChapter?.orientation || selectedRep.orientation) === 'white' ? 'White' : 'Black'}</strong>
                  </button>
                  <button className="micro-btn" onClick={() => setAddingChapter((v) => !v)} title="Add a new chapter">
                    + Ch
                  </button>
                  {selectedRep.chapters.length > 1 && activeChapter && (
                    <button className="micro-btn danger" onClick={() => handleDeleteChapter(activeChapter.id)} title="Delete current chapter">
                      <Trash2 size={11} />
                    </button>
                  )}
                  <button className="micro-btn" onClick={() => setMergePgnOpen((v) => !v)} title="Paste PGN lines into this chapter">
                    + PGN
                  </button>
                </div>
              </div>

              {addingChapter && (
                <div className="inline-add-bar">
                  <input
                    className="text-input"
                    placeholder="New chapter name (e.g. vs Sicilian)"
                    value={newChName}
                    onChange={(e) => setNewChName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAddChapter()}
                  />
                  <button className="primary-btn sm" onClick={handleAddChapter}>Add</button>
                </div>
              )}

              {mergePgnOpen && (
                <div className="inline-merge-box">
                  <textarea
                    className="pgn-textarea"
                    rows={3}
                    placeholder="Paste PGN moves (e.g. 1. e4 e5 2. Nf3 Nc6 (2... Nf6 3. Nxe5))"
                    value={mergePgnText}
                    onChange={(e) => setMergePgnText(e.target.value)}
                  />
                  <div className="row-btns">
                    <button className="primary-btn sm" onClick={handleMergePgnIntoChapter}>Merge Moves</button>
                    <button className="ghost-btn sm" onClick={() => setMergePgnOpen(false)}>Cancel</button>
                  </div>
                </div>
              )}

              <div className="var-breadcrumb">
                <button
                  className={`var-tok ${treePath.length === 0 ? 'active' : ''}`}
                  onClick={() => {
                    if (!activeChapter) return;
                    setTreeUciPath([]);
                    setBoardFen(activeChapter.root.fen);
                    setLastMove(null);
                    setCommentDraft(activeChapter.root.comment || '');
                  }}
                >
                  Start
                </button>
                {treePath.map((n, i) => (
                  <button
                    key={`${n.uci}-${i}`}
                    className={`var-tok ${i === treePath.length - 1 ? 'active' : ''}`}
                    onClick={() => {
                      const slice = treePath.slice(0, i + 1);
                      setTreeUciPath(slice.map((x) => x.uci));
                      setBoardFen(n.fen);
                      setLastMove([n.uci.slice(0, 2), n.uci.slice(2, 4)]);
                      setCommentDraft(n.comment || '');
                    }}
                  >
                    {n.san}
                  </button>
                ))}
                {treePath.length > 0 && (
                  <button
                    className="var-tok"
                    title="Step back (←)"
                    onClick={() => {
                      if (!activeChapter) return;
                      const nextUcis = treeUciPath.slice(0, -1);
                      const parentNode = treePath.length > 1 ? treePath[treePath.length - 2] : activeChapter.root;
                      setTreeUciPath(nextUcis);
                      setBoardFen(parentNode.fen);
                      setLastMove(parentNode.uci ? [parentNode.uci.slice(0, 2), parentNode.uci.slice(2, 4)] : null);
                      setCommentDraft(parentNode.comment || '');
                    }}
                  >
                    ← Back
                  </button>
                )}
              </div>

              <div className="next-branches">
                <div className="muted-sub">Branches from here (play on board to add more!):</div>
                <div className="branch-edit-list">
                  {(currentExploreNode?.children || []).map((c, ci) => (
                    <div key={c.uci} className="branch-edit-chip">
                      <button
                        className="branch-go-btn"
                        onClick={() => {
                          setTreeUciPath((p) => [...p, c.uci]);
                          setBoardFen(c.fen);
                          setLastMove([c.uci.slice(0, 2), c.uci.slice(2, 4)]);
                          setCommentDraft(c.comment || '');
                        }}
                      >
                        {ci === 0 ? '★ ' : ''}{c.san}
                      </button>
                      {ci > 0 && (
                        <button className="branch-mini-act" onClick={() => handlePromoteChildMove(c.uci)} title="Make main line">
                          ★
                        </button>
                      )}
                      <button className="branch-mini-act del" onClick={() => handleDeleteChildMove(c.uci)} title={`Delete ${c.san} branch`}>
                        ×
                      </button>
                    </div>
                  ))}
                  {(currentExploreNode?.children || []).length === 0 && (
                    <span className="muted-sub">Leaf position — drag a piece on the board to extend!</span>
                  )}
                </div>
              </div>

              <label className="field-label">Move Note / Comment</label>
              <textarea
                className="pgn-textarea"
                rows={2}
                value={commentDraft}
                placeholder="Write a tactical plan or reminder for this move…"
                onChange={(e) => setCommentDraft(e.target.value)}
              />
              <div className="row-btns">
                <button className="primary-btn sm" onClick={handleSaveComment}>
                  Save Note
                </button>
                <button
                  className="ghost-btn sm"
                  onClick={() => startTrainingMode(selectedRep, 'drill', activeChapter?.id)}
                  disabled={chapterAllLines.length === 0}
                >
                  Practice ({chapterAllLines.length} lines) →
                </button>
              </div>

              {/* Live Lichess Opening Explorer & SF19 Eval directly inside Builder! */}
              <div className="tree-tools-box">
                <div className="builder-toolbar">
                  <div className="row-btns">
                    <button
                      className={`micro-btn ${explorerOpen ? 'active-chip' : ''}`}
                      onClick={() => setExplorerOpen((v) => !v)}
                    >
                      <Database size={11} /> Explorer
                    </button>
                    {explorerOpen && (
                      <select
                        className="compact-select"
                        style={{ padding: '2px 6px', fontSize: 10.5 }}
                        value={explorerSrc}
                        onChange={(e) => setExplorerSrc(e.target.value as 'lichess' | 'masters')}
                      >
                        <option value="lichess">Lichess DB</option>
                        <option value="masters">Masters DB</option>
                      </select>
                    )}
                  </div>
                  <button
                    className={`micro-btn ${treeSfOpen ? 'active-chip' : ''}`}
                    onClick={() => setTreeSfOpen((v) => !v)}
                  >
                    <Cpu size={11} /> {treeSfOpen ? 'SF19 ON' : 'Check SF19'}
                  </button>
                </div>

                {treeSfOpen && (
                  <div className="tree-sf-box">
                    {treeSfBusy && treeSfLines.length === 0 && <div className="muted-tiny">Analyzing with Stockfish 19 WASM…</div>}
                    {treeSfLines.slice(0, 3).map((pv) => (
                      <div key={pv.rank} className="explorer-row">
                        <span className="pv-eval">{formatEvalText(pv)}</span>
                        <span className="explorer-san">{pv.pv_san.slice(0, 4).join(' ')}</span>
                        <button
                          className="micro-btn"
                          onClick={() => handleExploreMove(pv.uci.slice(0, 2), pv.uci.slice(2, 4), (pv.uci[4] as 'q' | 'r' | 'b' | 'n') || undefined)}
                        >
                          + Add
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {explorerOpen && (
                  <div className="explorer-list">
                    {explorerData?.openingName && (
                      <div className="muted-tiny" style={{ marginBottom: 4 }}>
                        {explorerData.openingEco} · <strong>{explorerData.openingName}</strong> ({explorerData.total.toLocaleString()} games)
                      </div>
                    )}
                    {explorerLoading && <div className="muted-tiny">Loading Lichess {explorerSrc} stats…</div>}
                    {explorerErr && <div className="muted-tiny">{explorerErr}</div>}
                    {!explorerLoading && explorerData && explorerData.moves.slice(0, 7).map((m) => {
                      const tot = Math.max(1, m.games);
                      const wp = Math.round((m.white / tot) * 100);
                      const dp = Math.round((m.draws / tot) * 100);
                      const bp = Math.max(0, 100 - wp - dp);
                      return (
                        <div key={m.uci} className="explorer-row">
                          <strong className="explorer-san">{m.san}</strong>
                          <span className="explorer-cnt">{m.games >= 1000 ? `${(m.games / 1000).toFixed(m.games >= 10000 ? 0 : 1)}k` : m.games}</span>
                          <div className="wdl-bar" title={`W ${wp}% · D ${dp}% · B ${bp}%`}>
                            <span className="wdl-w" style={{ width: `${wp}%` }} />
                            <span className="wdl-d" style={{ width: `${dp}%` }} />
                            <span className="wdl-b" style={{ width: `${bp}%` }} />
                          </div>
                          <button
                            className="micro-btn"
                            onClick={() => handleExploreMove(m.uci.slice(0, 2), m.uci.slice(2, 4), (m.uci[4] as 'q' | 'r' | 'b' | 'n') || undefined)}
                          >
                            + Add
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
