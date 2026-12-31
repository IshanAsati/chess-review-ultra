import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  BarChart3,
  BookOpen,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Command,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FlipVertical2,
  FolderOpen,
  GitBranch,
  Home,
  MessageSquare,
  Palette,
  Pause,
  Play,
  Rainbow,
  RotateCcw,
  Search,
  Settings2,
  Share2,
  Swords,
  Target,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  analyzePositionBrowser,
  exportAnnotatedPgnBrowser,
  reclassifyReviewBrowser,
  runBrowserReview,
} from './engine/browserReview';
import { buildCoachShapes, type CoachArrowShape } from './engine/coach';
import {
  buildProOverlays,
  DEFAULT_PRO_OVERLAY_TOGGLES,
  type ProOverlayToggles,
} from './engine/proOverlays';
import { getLocalReview, saveLocalReview } from './engine/storage';
import { buildRepertoireTranspositionMap, epdFromFen, loadCustomRepertoires } from './training/srs';
import type { Repertoire, TrainSubTab } from './training/types';
import {
  BLUNDER_TYPE_META,
  BOARD_THEMES,
  CLASS_META,
  formatClock,
  formatEvalText,
  PIECE_GLYPHS,
  type BiasMode,
  type BoardTheme,
  type EngineType,
  type FullReview,
  type HealthInfo,
  type KeyMoment,
  type MoveReview,
  type PresetKey,
  type PVLine,
  type Strictness,
} from './types';
import { playMoveSound } from './sound';
import { BoardOverlaySVG } from './components/BoardOverlaySVG';
import { ChessBoardView } from './components/ChessBoardView';
import { ClassIcon } from './components/ClassIcon';
import { EngineLinesDrawer } from './components/EngineLinesDrawer';
import { EvalBar } from './components/EvalBar';
import { EvalGraph } from './components/EvalGraph';
import { HomeView } from './components/HomeView';
import { OpeningExplorerCard } from './components/OpeningExplorerCard';
import { PromotionModal } from './components/PromotionModal';
import { ReviewSummaryPanel } from './components/ReviewSummaryPanel';
import { SettingsModal, type UserPrefs } from './components/SettingsModal';
import type { ShareCardInput } from './engine/shareCard';

const ShareCardModal = lazy(() =>
  import('./components/ShareCardModal').then((m) => ({ default: m.ShareCardModal })),
);

// Lazy-loaded heavy routes & modals so the initial Home bundle stays small and fast.
const BotsView = lazy(() => import('./components/BotsView').then((m) => ({ default: m.BotsView })));
const CoachPlayView = lazy(() => import('./components/CoachPlayView').then((m) => ({ default: m.CoachPlayView })));
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const HumanReviewView = lazy(() =>
  import('./components/HumanReviewView').then((m) => ({ default: m.HumanReviewView })),
);
const ImportModal = lazy(() =>
  import('./components/ImportModal').then((m) => ({ default: m.ImportModal })),
);
const TrainView = lazy(() =>
  import('./components/TrainView').then((m) => ({ default: m.TrainView })),
);
const TrendsModal = lazy(() =>
  import('./components/TrendsModal').then((m) => ({ default: m.TrendsModal })),
);

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const THEME_ORDER: BoardTheme[] = ['green', 'wood', 'blue', 'slate'];
const PREFS_KEY = 'crl_prefs_v1';
const OVERLAY_LAYERS_KEY = 'crl_overlay_layers_v1';

function loadOverlayLayers(): ProOverlayToggles {
  try {
    const raw = JSON.parse(localStorage.getItem(OVERLAY_LAYERS_KEY) || '{}');
    return {
      cage: typeof raw.cage === 'boolean' ? raw.cage : DEFAULT_PRO_OVERLAY_TOGGLES.cage,
      boxes: typeof raw.boxes === 'boolean' ? raw.boxes : DEFAULT_PRO_OVERLAY_TOGGLES.boxes,
      lines: typeof raw.lines === 'boolean' ? raw.lines : DEFAULT_PRO_OVERLAY_TOGGLES.lines,
      best: typeof raw.best === 'boolean' ? raw.best : DEFAULT_PRO_OVERLAY_TOGGLES.best,
    };
  } catch {
    return { ...DEFAULT_PRO_OVERLAY_TOGGLES };
  }
}
const REVIEW_SETTINGS_KEY = 'crl_review_settings_v1';
const VALID_ENGINES: EngineType[] = ['hybrid', 'lc0', 'stockfish', 'wasm', 'hybrid-wasm'];
const VALID_PRESETS: PresetKey[] = ['fast', 'balanced', 'deep', 'ultra'];
const VALID_BIASES: BiasMode[] = ['chesscom', 'engine', 'lichess'];
const VALID_STRICTNESS: Strictness[] = ['chesscom', 'strict', 'generous'];

interface SavedReviewSettings {
  engineType: EngineType | null;
  preset: PresetKey;
  biasMode: BiasMode;
  strictness: Strictness;
  onlineTb7: boolean;
}

function loadReviewSettings(): SavedReviewSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(REVIEW_SETTINGS_KEY) || '{}');
    const engineType = VALID_ENGINES.includes(raw.engineType) ? (raw.engineType as EngineType) : null;
    const preset = VALID_PRESETS.includes(raw.preset) ? (raw.preset as PresetKey) : 'balanced';
    const biasMode = VALID_BIASES.includes(raw.biasMode) ? (raw.biasMode as BiasMode) : 'chesscom';
    const strictness = VALID_STRICTNESS.includes(raw.strictness) ? (raw.strictness as Strictness) : 'chesscom';
    const onlineTb7 = typeof raw.onlineTb7 === 'boolean' ? raw.onlineTb7 : true;
    return { engineType, preset, biasMode, strictness, onlineTb7 };
  } catch {
    return { engineType: null, preset: 'balanced', biasMode: 'chesscom', strictness: 'chesscom', onlineTb7: true };
  }
}

function persistReviewSettings(settings: Omit<SavedReviewSettings, 'engineType'> & { engineType: EngineType }): void {
  try {
    localStorage.setItem(REVIEW_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

interface VariationMove {
  uci: string;
  san: string;
  fen: string;
  from: string;
  to: string;
}
interface VariationBranch {
  id: string;
  basePly: number; // Main-line ply right BEFORE the first move of this branch
  moves: VariationMove[];
}

function formatVarMoveToken(basePly: number, idx: number, san: string): string {
  const absPly = basePly + idx; // 0-based ply count before this move
  const mvNum = Math.floor(absPly / 2) + 1;
  const isWhite = absPly % 2 === 0;
  if (isWhite) return `${mvNum}. ${san}`;
  if (idx === 0) return `${mvNum}... ${san}`;
  return san;
}

function loadPrefs(): UserPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      theme: saved.theme || (localStorage.getItem('crl_theme') as BoardTheme) || 'green',
      muted: saved.muted ?? localStorage.getItem('crl_muted') === '1',
      autoQueen: saved.autoQueen ?? false,
      showCoords: saved.showCoords ?? true,
      showDests: saved.showDests ?? true,
      fastAnim: saved.fastAnim ?? true,
      showArrowsDefault: saved.showArrowsDefault ?? true,
      arrowMode: saved.arrowMode ?? 'both',
      showTimeSpent: saved.showTimeSpent ?? true,
      rainbowMode: saved.rainbowMode ?? false,
    };
  } catch {
    return {
      theme: 'green',
      muted: false,
      autoQueen: false,
      showCoords: true,
      showDests: true,
      fastAnim: true,
      showArrowsDefault: true,
      arrowMode: 'both',
      showTimeSpent: true,
      rainbowMode: false,
    };
  }
}

export function App() {
  const [activePage, setActivePage] = useState<'home' | 'coach' | 'bots' | 'review' | 'train'>('home');
  const [reviewMode, setReviewMode] = useState<'pro' | 'coach'>('pro');
  const [humanReviewMounted, setHumanReviewMounted] = useState(false);
  const [lastReviewedPgn, setLastReviewedPgn] = useState<string | null>(null);
  const [trainSubTab, setTrainSubTab] = useState<TrainSubTab>('repertoires');
  const [preselectBotId, setPreselectBotId] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [backendOnline, setBackendOnline] = useState(false);
  const [review, setReview] = useState<FullReview | null>(null);
  const [currentPly, setCurrentPly] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [showArrows, setShowArrows] = useState(true);
  const [coachHighlight, setCoachHighlight] = useState<'green' | 'red' | 'yellow' | 'blue' | null>(null);
  const [repDeviation, setRepDeviation] = useState<{
    repTitle: string;
    ply: number;
    moveNumber: number;
    color: 'white' | 'black';
    playedSan: string;
    expectedSan: string;
  } | null>(null);
  const [rightTab, setRightTab] = useState<'review' | 'moves' | 'analysis'>('review');
  const [moveFilter, setMoveFilter] = useState<'all' | 'errors' | 'highlights' | 'clock' | 'custom'>('all');
  const [customFilter, setCustomFilter] = useState<{ label: string; fn: (m: MoveReview) => boolean } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [trendsOpen, setTrendsOpen] = useState(false);
  const [shareCard, setShareCard] = useState<Omit<ShareCardInput, 'theme'> | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [autoPlaying, setAutoPlaying] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const [clearShapesKey, setClearShapesKey] = useState(0);
  const toastTimerRef = useRef<number | null>(null);
  const activeReviewMoveRef = useRef<HTMLButtonElement | null>(null);

  const [prefs, setPrefs] = useState<UserPrefs>(() => loadPrefs());
  const theme = prefs.theme;
  const muted = prefs.muted;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2000);
  }, []);

  const updatePrefs = useCallback((patch: Partial<UserPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const initialReviewSettingsRef = useRef<SavedReviewSettings | null>(null);
  if (initialReviewSettingsRef.current === null) {
    initialReviewSettingsRef.current = loadReviewSettings();
  }
  const hasSavedEngineRef = useRef<boolean>(initialReviewSettingsRef.current.engineType !== null);
  const [engineType, setEngineTypeState] = useState<EngineType>(initialReviewSettingsRef.current.engineType ?? 'hybrid-wasm');
  const [preset, setPresetState] = useState<PresetKey>(initialReviewSettingsRef.current.preset);
  const [biasMode, setBiasModeState] = useState<BiasMode>(initialReviewSettingsRef.current.biasMode);
  const [strictness, setStrictnessState] = useState<Strictness>(initialReviewSettingsRef.current.strictness);
  const [savedBiasMode, setSavedBiasMode] = useState<BiasMode>(initialReviewSettingsRef.current.biasMode);
  const [savedStrictness, setSavedStrictness] = useState<Strictness>(initialReviewSettingsRef.current.strictness);
  const [onlineTb7, setOnlineTb7State] = useState<boolean>(initialReviewSettingsRef.current.onlineTb7);

  const reviewPrefsRef = useRef({
    engineType: initialReviewSettingsRef.current.engineType ?? 'hybrid-wasm',
    preset: initialReviewSettingsRef.current.preset,
    biasMode: initialReviewSettingsRef.current.biasMode,
    strictness: initialReviewSettingsRef.current.strictness,
    onlineTb7: initialReviewSettingsRef.current.onlineTb7,
  });

  const setEngineType = useCallback((next: EngineType) => {
    hasSavedEngineRef.current = true;
    setEngineTypeState(next);
    reviewPrefsRef.current = { ...reviewPrefsRef.current, engineType: next };
    persistReviewSettings(reviewPrefsRef.current);
  }, []);

  const setPreset = useCallback((next: PresetKey) => {
    setPresetState(next);
    reviewPrefsRef.current = { ...reviewPrefsRef.current, preset: next };
    persistReviewSettings(reviewPrefsRef.current);
  }, []);

  const setBiasMode = useCallback((next: BiasMode) => {
    setSavedBiasMode(next);
    setBiasModeState(next);
    reviewPrefsRef.current = { ...reviewPrefsRef.current, biasMode: next };
    persistReviewSettings(reviewPrefsRef.current);
  }, []);

  const setStrictness = useCallback((next: Strictness) => {
    setSavedStrictness(next);
    setStrictnessState(next);
    reviewPrefsRef.current = { ...reviewPrefsRef.current, strictness: next };
    persistReviewSettings(reviewPrefsRef.current);
  }, []);

  const setOnlineTb7 = useCallback((next: boolean) => {
    setOnlineTb7State(next);
    reviewPrefsRef.current = { ...reviewPrefsRef.current, onlineTb7: next };
    persistReviewSettings(reviewPrefsRef.current);
  }, []);

  const effectiveEngineType: EngineType = useMemo(() => {
    if (backendOnline) return engineType;
    if (engineType === 'wasm' || engineType === 'stockfish') return 'wasm';
    return 'hybrid-wasm';
  }, [backendOnline, engineType]);

  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressMsg, setProgressMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const [variations, setVariations] = useState<VariationBranch[]>([]);
  const [activeVarId, setActiveVarId] = useState<string | null>(null);
  const [activeVarIdx, setActiveVarIdx] = useState<number>(-1);
  const [engineOn, setEngineOn] = useState(false);
  const [engineExpanded, setEngineExpanded] = useState(false);
  const [engineMultiPv, setEngineMultiPv] = useState(3);
  const [livePvs, setLivePvs] = useState<PVLine[] | null>(null);
  const [liveMeta, setLiveMeta] = useState<{ depth: number; nodes: number; nps: number }>({ depth: 0, nodes: 0, nps: 0 });
  const [liveLoading, setLiveLoading] = useState(false);
  const [hoverPvLine, setHoverPvLine] = useState<PVLine | null>(null);
  const hoverPvUci = hoverPvLine?.uci ?? null;
  const [overlayLayers, setOverlayLayers] = useState<ProOverlayToggles>(loadOverlayLayers);
  const [focusedOverlayId, setFocusedOverlayId] = useState<string | null>(null);
  const liveAbortRef = useRef<AbortController | null>(null);

  const toggleOverlayLayer = useCallback((key: keyof ProOverlayToggles) => {
    setOverlayLayers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(OVERLAY_LAYERS_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const [puzzleMove, setPuzzleMove] = useState<MoveReview | null>(null);
  const [puzzleStatus, setPuzzleStatus] = useState<'idle' | 'solved' | 'wrong' | 'failed'>('idle');
  const [puzzleHint, setPuzzleHint] = useState(false);
  const [puzzleHintStep, setPuzzleHintStep] = useState<0 | 1 | 2>(0);
  const [puzzleTries, setPuzzleTries] = useState(0);
  const [puzzleWrongMsg, setPuzzleWrongMsg] = useState('');
  const [retrySnapKey, setRetrySnapKey] = useState(0);

  const retryKeyRef = useRef<{
    puzzleMove: MoveReview | null;
    retryQueue: MoveReview[];
    stepRetryQueue: (delta: 1 | -1) => void;
    openRetryMove: (mv: MoveReview) => void;
  }>({
    puzzleMove: null,
    retryQueue: [],
    stepRetryQueue: () => {},
    openRetryMove: () => {},
  });

  // Auto-detect local Python backend (RTX 4050 Lc0 + SF19); never overwrite saved user engine/preset choices!
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 1400);
    fetch('/api/health', { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HealthInfo | null) => {
        if (data && data.status === 'ok') {
          setHealth(data);
          setBackendOnline(true);
          if (!hasSavedEngineRef.current) {
            const defEng = (data.default_engine as EngineType) || 'hybrid';
            setEngineTypeState(defEng);
            reviewPrefsRef.current = { ...reviewPrefsRef.current, engineType: defEng };
          }
        } else {
          setBackendOnline(false);
        }
      })
      .catch(() => {
        setBackendOnline(false);
      })
      .finally(() => window.clearTimeout(timer));
  }, []);

  const updateTheme = (t: BoardTheme) => {
    updatePrefs({ theme: t });
    showToast(`Theme: ${BOARD_THEMES[t].label}`);
  };

  const toggleMuted = useCallback(() => {
    updatePrefs({ muted: !prefs.muted });
    showToast(!prefs.muted ? 'Sounds muted' : 'Wooden sounds on');
  }, [prefs.muted, updatePrefs, showToast]);

  const toggleRainbow = useCallback(() => {
    const next = !prefs.rainbowMode;
    updatePrefs({ rainbowMode: next });
    showToast(next ? 'Rainbow mode on' : 'Rainbow mode off');
  }, [prefs.rainbowMode, updatePrefs, showToast]);

  useEffect(() => {
    document.documentElement.dataset.rainbow = prefs.rainbowMode ? '1' : '0';
  }, [prefs.rainbowMode]);

  const activeBranch = useMemo(
    () => (activeVarId ? variations.find((v) => v.id === activeVarId) || null : null),
    [activeVarId, variations]
  );
  const activeVarMove = activeBranch && activeVarIdx >= 0 ? activeBranch.moves[activeVarIdx] || null : null;

  const goToPly = useCallback(
    (ply: number, flipTo?: 'white' | 'black', silent = false) => {
      setActiveVarId(null);
      setActiveVarIdx(-1);
      setPuzzleMove(null);
      setPuzzleStatus('idle');
      setPuzzleHint(false);
      setPuzzleHintStep(0);
      setPuzzleTries(0);
      setPuzzleWrongMsg('');
      setHoverPvLine(null);
      if (flipTo) setFlipped(flipTo === 'black');
      setCurrentPly((prev) => {
        if (!review) return 0;
        const clamped = Math.max(0, Math.min(review.moves.length, ply));
        if (!silent && clamped > 0 && clamped !== prev) {
          const mv = review.moves[clamped - 1];
          playMoveSound(
            {
              isCapture: mv.san.includes('x'),
              isCheck: mv.san.includes('+') || mv.san.includes('#'),
              isCastle: mv.san.startsWith('O-O'),
              isPromo: mv.san.includes('='),
              isOpponent: mv.color === 'black',
              cls: mv.classification,
            },
            muted
          );
        }
        return clamped;
      });
    },
    [review, muted]
  );

  const handleFilterAndJump = useCallback(
    (label: string, matcher: (m: MoveReview) => boolean, flipTo?: 'white' | 'black') => {
      setCustomFilter({ label, fn: matcher });
      setMoveFilter('custom');
      if (flipTo) setFlipped(flipTo === 'black');
    },
    []
  );

  const jumpNextKeyMoment = useCallback(() => {
    if (!review || review.key_moments.length === 0) return;
    const next = review.key_moments.find((km) => km.ply > currentPly) || review.key_moments[0];
    goToPly(next.ply);
  }, [review, currentPly, goToPly]);

  const jumpPrevKeyMoment = useCallback(() => {
    if (!review || review.key_moments.length === 0) return;
    const rev = review.key_moments.slice().reverse();
    const prev = rev.find((km) => km.ply < currentPly) || review.key_moments[review.key_moments.length - 1];
    goToPly(prev.ply);
  }, [review, currentPly, goToPly]);

  // Auto-scroll active move into view when navigating with arrow keys in Review!
  useEffect(() => {
    activeReviewMoveRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [currentPly, rightTab]);

  // Global keyboard shortcuts (arrows, Space, N/Shift+N, F, A, M, R, 1/2/3, Ctrl+K, ?)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === '?' && !importOpen && !paletteOpen && !trendsOpen) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        setSettingsOpen(false);
        setPendingPromo(null);
        setRetrySnapKey((k) => k + 1);
        setClearShapesKey((k) => k + 1);
        return;
      }
      if (importOpen || paletteOpen || trendsOpen || settingsOpen) return;
      if (e.key.toLowerCase() === 'm') {
        toggleMuted();
        return;
      }
      // On Review page (Pro Engine), handle full Chess.com navigation even if a select/button just had focus
      if (activePage !== 'review' || reviewMode !== 'pro' || !review) return;
      if (tag === 'SELECT') (e.target as HTMLElement).blur();

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (retryKeyRef.current.puzzleMove && retryKeyRef.current.retryQueue.length > 0) {
          retryKeyRef.current.stepRetryQueue(1);
          return;
        }
        if (activeBranch) {
          if (activeVarIdx + 1 < activeBranch.moves.length) {
            const nextIdx = activeVarIdx + 1;
            const vm = activeBranch.moves[nextIdx];
            setActiveVarIdx(nextIdx);
            playMoveSound({ isCapture: vm.san.includes('x'), isCheck: vm.san.includes('+'), isCastle: vm.san.startsWith('O-O') }, muted);
          }
        } else {
          goToPly(currentPly + 1);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (retryKeyRef.current.puzzleMove && retryKeyRef.current.retryQueue.length > 0) {
          retryKeyRef.current.stepRetryQueue(-1);
          return;
        }
        if (activeBranch) {
          if (activeVarIdx > 0) {
            const prevIdx = activeVarIdx - 1;
            const vm = activeBranch.moves[prevIdx];
            setActiveVarIdx(prevIdx);
            playMoveSound({ isCapture: vm.san.includes('x'), isCheck: vm.san.includes('+') }, muted);
          } else {
            goToPly(activeBranch.basePly);
          }
        } else {
          goToPly(currentPly - 1);
        }
      } else if (e.key === 'Home' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (activeBranch) goToPly(activeBranch.basePly);
        else goToPly(0);
      } else if (e.key === 'End' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (activeBranch) setActiveVarIdx(activeBranch.moves.length - 1);
        else goToPly(review.moves.length);
      } else if (e.key === ' ') {
        e.preventDefault();
        setAutoPlaying((v) => !v);
      } else if (e.key.toLowerCase() === 'f') {
        setFlipped((v) => !v);
      } else if (e.key.toLowerCase() === 'a') {
        setShowArrows((v) => !v);
      } else if (e.key.toLowerCase() === 'n') {
        if (e.shiftKey) jumpPrevKeyMoment();
        else jumpNextKeyMoment();
      } else if (e.key === '1') {
        setRightTab('review');
      } else if (e.key === '2') {
        setRightTab('moves');
      } else if (e.key === '3') {
        setRightTab('analysis');
      } else if (e.key.toLowerCase() === 'r') {
        const mv = currentPly > 0 ? review.moves[currentPly - 1] : null;
        if (mv?.best_move_uci && mv.best_move_uci !== mv.uci) {
          retryKeyRef.current.openRetryMove(mv);
        } else if (retryKeyRef.current.retryQueue.length > 0) {
          retryKeyRef.current.openRetryMove(retryKeyRef.current.retryQueue[0]);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activePage, reviewMode, review, currentPly, activeBranch, activeVarIdx, muted, goToPly, jumpNextKeyMoment, jumpPrevKeyMoment, toggleMuted, importOpen, paletteOpen, trendsOpen, settingsOpen]);

  useEffect(() => {
    if (!autoPlaying || !review) return;
    if (currentPly >= review.moves.length) {
      setAutoPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => goToPly(currentPly + 1), 900);
    return () => window.clearTimeout(timer);
  }, [autoPlaying, currentPly, review, goToPly]);

  const startReview = async (pgn: string) => {
    setReviewMode('pro');
    setLastReviewedPgn(pgn);
    setActivePage('review');
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setAnalyzing(true);
    setErrorMsg('');
    setProgress(0.02);
    setAutoPlaying(false);
    setVariations([]);
    setActiveVarId(null);
    setActiveVarIdx(-1);
    setLivePvs(null);
    setLiveMeta({ depth: 0, nodes: 0, nps: 0 });
    setPuzzleMove(null);
    setCustomFilter(null);
    setMoveFilter('all');

    const useBrowser = effectiveEngineType === 'wasm' || effectiveEngineType === 'hybrid-wasm' || !backendOnline;
    const browserEngType: EngineType = effectiveEngineType === 'wasm' ? 'wasm' : 'hybrid-wasm';

    try {
      if (useBrowser) {
        setProgressMsg(
          browserEngType === 'hybrid-wasm'
            ? 'Starting Hybrid Browser Engine (SF19 WASM + Lc0 791556 ONNX)...'
            : 'Starting Stockfish 19 WASM inside your browser...'
        );
        const result = await runBrowserReview(
          pgn,
          {
            engine_type: browserEngType,
            preset,
            bias_mode: savedBiasMode,
            strictness: savedStrictness,
            white_rating_override: null,
            black_rating_override: null,
            threads: null,
            hash_mb: null,
            online_tb7: onlineTb7,
            use_cache: true,
          },
          (p, msg) => {
            setProgress(p);
            setProgressMsg(msg);
          },
          ctrl.signal
        );
        await saveLocalReview(result);
        setReview(result);
        setCurrentPly(0);
        setRightTab('review');
        setProgress(1);
        return;
      }

      setProgressMsg(
        `Parsing PGN & initializing ${
          effectiveEngineType === 'hybrid'
            ? 'SF19 + Lc0 (Local GPU)'
            : effectiveEngineType === 'lc0'
            ? 'Lc0 CUDA12 GPU'
            : 'Stockfish 19'
        }...`
      );
      const res = await fetch('/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pgn,
          settings: { engine_type: effectiveEngineType, preset, bias_mode: savedBiasMode, strictness: savedStrictness, online_tb7: onlineTb7, use_cache: true },
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) throw new Error((await res.text()) || `HTTP ${res.status}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const chunk of parts) {
          const line = chunk.trim();
          if (!line.startsWith('data:')) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim());
            if (ev.type === 'status') {
              setProgress(ev.progress ?? 0);
              setProgressMsg(ev.message ?? '');
            } else if (ev.type === 'error') setErrorMsg(ev.message || 'Analysis failed.');
            else if (ev.type === 'result' && ev.review) {
              const rev = ev.review as FullReview;
              await saveLocalReview(rev);
              setReview(rev);
              setCurrentPly(0);
              setRightTab('review');
              setProgress(1);
            }
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setErrorMsg(err instanceof Error ? err.message : 'Review failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const loadHistoryItem = async (id: string) => {
    setErrorMsg('');
    let data: FullReview | null = null;
    if (backendOnline) {
      try {
        const res = await fetch(`/api/history/${id}`);
        if (res.ok) data = (await res.json()) as FullReview;
      } catch {
        // fallback below
      }
    }
    if (!data) data = await getLocalReview(id);
    if (data) {
      setReview(data);
      // Display the loaded review's active classification mode without clobbering saved New Review preferences
      setBiasModeState(data.settings.bias_mode);
      setStrictnessState(data.settings.strictness);
      setCurrentPly(0);
      setVariations([]);
      setActiveVarId(null);
      setActiveVarIdx(-1);
      setLivePvs(null);
      setCustomFilter(null);
      setMoveFilter('all');
      setRightTab('review');
      setActivePage('review');
    }
  };

  const handleReclassify = async (nextBias: BiasMode, nextStrict: Strictness) => {
    setBiasMode(nextBias);
    setStrictness(nextStrict);
    if (!review) return;
    if (backendOnline && review.settings.engine_type !== 'wasm' && review.settings.engine_type !== 'hybrid-wasm') {
      try {
        const res = await fetch('/api/reclassify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            review,
            bias_mode: nextBias,
            strictness: nextStrict,
            white_rating_override: review.settings.white_rating_override,
            black_rating_override: review.settings.black_rating_override,
          }),
        });
        if (res.ok) {
          const updated = (await res.json()) as FullReview;
          await saveLocalReview(updated);
          setReview(updated);
          return;
        }
      } catch {
        // fall through to instant browser reclassify
      }
    }
    const updated = reclassifyReviewBrowser(review, nextBias, nextStrict);
    await saveLocalReview(updated);
    setReview(updated);
  };

  const handleExportPgn = async () => {
    if (!review) return;
    const pgnText = exportAnnotatedPgnBrowser(review);
    const blob = new Blob([pgnText], { type: 'application/x-chess-pgn' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${review.meta.white}_vs_${review.meta.black}_review.pgn`.replace(/\s+/g, '_');
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentMove: MoveReview | null = review && currentPly > 0 ? review.moves[currentPly - 1] : null;
  const activeFen = activeVarMove
    ? activeVarMove.fen
    : puzzleMove
    ? puzzleMove.fen_before
    : currentMove
    ? currentMove.fen_after
    : START_FEN;

  const activeMovesUci = useMemo(() => {
    if (!review) return [];
    if (activeBranch && activeVarIdx >= 0) {
      return [
        ...review.moves.slice(0, activeBranch.basePly).map((m) => m.uci),
        ...activeBranch.moves.slice(0, activeVarIdx + 1).map((m) => m.uci),
      ];
    }
    if (puzzleMove) return review.moves.slice(0, puzzleMove.ply - 1).map((m) => m.uci);
    return review.moves.slice(0, currentPly).map((m) => m.uci);
  }, [review, activeBranch, activeVarIdx, puzzleMove, currentPly]);

  const activeMovesKey = activeMovesUci.join(' ');
  const activeTurnMeta = useMemo(() => {
    const parts = activeFen.split(' ');
    let isGameOver = false;
    let terminalLabel = '#';
    try {
      const ch = new Chess(activeFen);
      if (ch.isGameOver()) {
        isGameOver = true;
        if (ch.isCheckmate()) {
          terminalLabel = ch.turn() === 'w' ? '0-1' : '1-0';
        } else {
          terminalLabel = '½-½';
        }
      }
    } catch {
      // ignore invalid fen
    }
    return {
      turnColor: (parts[1] === 'b' ? 'black' : 'white') as 'white' | 'black',
      moveNum: parseInt(parts[5] || '1', 10) || 1,
      isGameOver,
      terminalLabel,
    };
  }, [activeFen]);

  const activeEval = useMemo(() => {
    if (!review) {
      return { cp: 20, mate: null, wdl_w: 180, wdl_d: 760, wdl_l: 60, ep_white: 0.52, depth: 0, seldepth: 0, nodes: 0, nps: 0, source: 'stockfish' as const };
    }
    if (engineOn && livePvs && livePvs[0]) {
      const top = livePvs[0];
      const epW =
        top.mate !== null
          ? top.mate > 0 ? 0.995 : 0.005
          : 1 / (1 + Math.exp(-0.0046 * Math.max(-1500, Math.min(1500, top.cp ?? 0))));
      return {
        cp: top.cp,
        mate: top.mate,
        wdl_w: top.wdl_w,
        wdl_d: top.wdl_d,
        wdl_l: top.wdl_l,
        ep_white: epW,
        depth: top.depth,
        seldepth: top.depth,
        nodes: top.nodes,
        nps: liveMeta.nps,
        source: 'stockfish' as const,
      };
    }
    if (puzzleMove) return puzzleMove.eval_before;
    if (currentMove) return currentMove.eval_after;
    return review.initial_eval;
  }, [review, engineOn, livePvs, liveMeta.nps, puzzleMove, currentMove]);

  // Cached MultiPV lines matching the current board position when live engine is OFF
  const cachedLinesForPos = useMemo<PVLine[]>(() => {
    if (!review || activeVarMove) return [];
    const nextMv = review.moves[puzzleMove ? puzzleMove.ply - 1 : currentPly];
    return nextMv?.top_pvs || [];
  }, [review, activeVarMove, puzzleMove, currentPly]);

  // Live streaming MultiPV Engine runner — triggers automatically whenever engineOn is ON (paused during Retry & active Review!)
  useEffect(() => {
    const retryMasked = Boolean(puzzleMove && puzzleStatus !== 'solved' && puzzleStatus !== 'failed');
    if (activePage !== 'review' || !review || !engineOn || analyzing || retryMasked) {
      liveAbortRef.current?.abort();
      setLiveLoading(false);
      return;
    }
    const ch = new Chess(activeFen);
    if (ch.isGameOver()) {
      setLivePvs([]);
      setLiveMeta({ depth: 0, nodes: 0, nps: 0 });
      setLiveLoading(false);
      return;
    }

    liveAbortRef.current?.abort();
    const ctrl = new AbortController();
    liveAbortRef.current = ctrl;
    setLiveLoading(true);
    setLivePvs(null);
    setHoverPvLine(null);
    setLiveMeta({ depth: 0, nodes: 0, nps: 0 });

    const run = async () => {
      try {
        if (effectiveEngineType === 'wasm' || effectiveEngineType === 'hybrid-wasm' || !backendOnline) {
          const finalLines = await analyzePositionBrowser(activeMovesUci, engineMultiPv, 600000, 20, {
            signal: ctrl.signal,
            onUpdate: (pvs, meta) => {
              if (!ctrl.signal.aborted) {
                setLivePvs(pvs);
                setLiveMeta(meta);
              }
            },
          });
          if (!ctrl.signal.aborted) setLivePvs(finalLines);
          return;
        }
        const res = await fetch('/api/analyze-position', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            moves_uci: activeMovesUci,
            engine_type: effectiveEngineType,
            multipv: engineMultiPv,
            nodes: effectiveEngineType === 'lc0' ? 4_000 : 2_000_000,
            depth: 22,
          }),
          signal: ctrl.signal,
        });
        if (res.ok && !ctrl.signal.aborted) {
          const data = await res.json();
          const pvs = (data.pvs || []) as PVLine[];
          setLivePvs(pvs);
          setLiveMeta({ depth: pvs[0]?.depth || 0, nodes: pvs[0]?.nodes || 0, nps: 0 });
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          console.error('Live analysis error:', err);
        }
      } finally {
        if (!ctrl.signal.aborted) setLiveLoading(false);
      }
    };
    const t = window.setTimeout(run, 120);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [activePage, review, engineOn, analyzing, activeMovesKey, activeFen, engineMultiPv, effectiveEngineType, backendOnline, puzzleMove, puzzleStatus]);

  // Add or fork a move sequence into the nested variation tree!
  const applyMovesToVariation = useCallback(
    (baseFen: string, anchorPly: number, uciSeq: string[], existingBranch?: VariationBranch | null, atIdx = -1) => {
      const ch = new Chess(baseFen);
      const added: VariationMove[] = [];
      for (const u of uciSeq) {
        try {
          const mv = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
          if (!mv) break;
          added.push({ uci: `${mv.from}${mv.to}${mv.promotion || ''}`, san: mv.san, fen: ch.fen(), from: mv.from, to: mv.to });
        } catch {
          break;
        }
      }
      if (added.length === 0) return;
      const last = added[added.length - 1];
      playMoveSound(
        { isCapture: last.san.includes('x'), isCheck: last.san.includes('+'), isCastle: last.san.startsWith('O-O'), isPromo: last.san.includes('=') },
        muted
      );

      // If appending at tip of active branch, extend in place
      if (existingBranch && atIdx === existingBranch.moves.length - 1) {
        const nextMoves = [...existingBranch.moves, ...added];
        setVariations((prev) => prev.map((b) => (b.id === existingBranch.id ? { ...b, moves: nextMoves } : b)));
        setActiveVarId(existingBranch.id);
        setActiveVarIdx(nextMoves.length - 1);
      } else {
        // Fork a clean new variation branch (inheriting prefix if forked mid-branch)
        const prefix = existingBranch && atIdx >= 0 ? existingBranch.moves.slice(0, atIdx + 1) : [];
        const branchBasePly = existingBranch ? existingBranch.basePly : anchorPly;
        const fullMoves = [...prefix, ...added];
        // Reuse identical existing branch if user re-clicked the same line
        const sig = fullMoves.map((m) => m.uci).join(' ');
        const dupe = variations.find((v) => v.basePly === branchBasePly && v.moves.map((m) => m.uci).join(' ') === sig);
        if (dupe) {
          setActiveVarId(dupe.id);
          setActiveVarIdx(fullMoves.length - 1);
        } else {
          const newId = `v-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          setVariations((prev) => [...prev, { id: newId, basePly: branchBasePly, moves: fullMoves }]);
          setActiveVarId(newId);
          setActiveVarIdx(fullMoves.length - 1);
        }
      }
    },
    [muted, variations]
  );

  const retryQueue = useMemo<MoveReview[]>(() => {
    if (!review) return [];
    return review.moves.filter(
      (m) =>
        ['blunder', 'miss', 'mistake', 'inaccuracy'].includes(m.classification) &&
        !m.is_garbage_time &&
        m.best_move_uci &&
        m.best_move_uci !== m.uci &&
        m.ep_loss >= 0.08
    );
  }, [review]);

  const openRetryMove = useCallback((mv: MoveReview) => {
    setCurrentPly(mv.ply);
    setActiveVarId(null);
    setActiveVarIdx(-1);
    setCoachHighlight(null);
    setPuzzleMove(mv);
    setPuzzleStatus('idle');
    setPuzzleHint(false);
    setPuzzleHintStep(0);
    setPuzzleTries(0);
    setPuzzleWrongMsg('');
    setHoverPvLine(null);
    setFlipped(mv.color === 'black');
  }, []);

  const stepRetryQueue = useCallback(
    (delta: 1 | -1) => {
      if (retryQueue.length === 0) return;
      const curIdx = puzzleMove ? retryQueue.findIndex((m) => m.ply === puzzleMove.ply) : -1;
      const nextIdx =
        curIdx === -1
          ? 0
          : (curIdx + delta + retryQueue.length) % retryQueue.length;
      openRetryMove(retryQueue[nextIdx]);
    },
    [retryQueue, puzzleMove, openRetryMove]
  );

  retryKeyRef.current = { puzzleMove, retryQueue, stepRetryQueue, openRetryMove };

  const executeExploreOrPuzzleMove = (from: string, to: string, promotion?: 'q' | 'r' | 'b' | 'n') => {
    if (!review) return;
    setPendingPromo(null);
    const uci = `${from}${to}${promotion || ''}`;
    if (puzzleMove) {
      if (puzzleStatus === 'solved' || puzzleStatus === 'failed') {
        applyMovesToVariation(puzzleMove.fen_before, puzzleMove.ply - 1, [uci], null, -1);
        setPuzzleMove(null);
        return;
      }
      const ch = new Chess(puzzleMove.fen_before);
      let isMate = false;
      let playedSan = uci;
      try {
        const mv = ch.move({ from, to, promotion: promotion || undefined });
        if (mv) {
          isMate = ch.isCheckmate();
          playedSan = mv.san;
        }
      } catch {
        return;
      }
      if (uci === puzzleMove.best_move_uci || isMate) {
        setPuzzleStatus('solved');
        setPuzzleWrongMsg('');
        setPuzzleHint(true);
        setPuzzleHintStep(2);
        playMoveSound({ cls: 'great' }, muted);
        showToast(`Correct — ${puzzleMove.best_move_san || uci} is best.`);
      } else {
        const nextTries = puzzleTries + 1;
        setPuzzleTries(nextTries);
        setPuzzleStatus('wrong');
        setPuzzleHint(true);
        setPuzzleHintStep(2); // Auto-show green arrow pointing straight to best move!
        setPuzzleWrongMsg(`Wrong (${playedSan}, try #${nextTries}) — snapping back! Best move is ${puzzleMove.best_move_san || 'highlighted'}.`);
        window.setTimeout(() => setRetrySnapKey((k) => k + 1), 260);
        playMoveSound({ cls: 'blunder' }, muted);
        showToast(`Wrong (${playedSan}) — snapping back!`);
      }
      return;
    }
    applyMovesToVariation(activeFen, currentPly, [uci], activeBranch, activeVarIdx);
  };

  const handleUserMove = (from: string, to: string, isPromo?: boolean) => {
    if (!review) return;
    if (isPromo && !prefs.autoQueen) {
      setPendingPromo({ from, to });
      return;
    }
    executeExploreOrPuzzleMove(from, to, isPromo ? 'q' : undefined);
  };

  // Click any move token inside the top Engine Lines dropdown!
  const handlePlayPvMoves = (pv: PVLine, upToIndex: number) => {
    if (!review) return;
    const seq = pv.pv_uci.slice(0, upToIndex + 1);
    if (seq.length === 0) return;
    if (puzzleMove) {
      setPuzzleMove(null);
      applyMovesToVariation(puzzleMove.fen_before, puzzleMove.ply - 1, seq, null, -1);
      return;
    }
    applyMovesToVariation(activeFen, currentPly, seq, activeBranch, activeVarIdx);
  };

  const previewBestLine = (pv: PVLine) => {
    if (!review || !currentMove || !pv.pv_uci[0]) return;
    applyMovesToVariation(currentMove.fen_before, currentPly - 1, [pv.pv_uci[0]], null, -1);
  };

  const startRetryPuzzle = (km: KeyMoment) => {
    if (!review) return;
    const mv = review.moves[km.ply - 1];
    if (!mv) return;
    openRetryMove(mv);
  };

  const startRetryAll = () => {
    if (retryQueue.length === 0) {
      showToast('No retryable mistakes in this game!');
      return;
    }
    openRetryMove(retryQueue[0]);
  };

  const deleteVariation = (id: string) => {
    const target = variations.find((v) => v.id === id);
    setVariations((prev) => prev.filter((v) => v.id !== id));
    if (activeVarId === id) {
      setActiveVarId(null);
      setActiveVarIdx(-1);
      if (target) setCurrentPly(target.basePly);
    }
  };

  const lastMove: [string, string] | null = activeVarMove
    ? [activeVarMove.from, activeVarMove.to]
    : !puzzleMove && currentMove
    ? [currentMove.from_sq, currentMove.to_sq]
    : null;
  const bestArrow: [string, string] | null = useMemo(() => {
    if (hoverPvUci && hoverPvUci.length >= 4 && !(puzzleMove && puzzleStatus !== 'solved' && puzzleStatus !== 'failed')) {
      return [hoverPvUci.slice(0, 2), hoverPvUci.slice(2, 4)];
    }
    if (puzzleMove) {
      if (!puzzleMove.best_move_uci) return null;
      if (puzzleHintStep === 2 || puzzleStatus === 'solved' || puzzleStatus === 'failed' || puzzleHint) {
        return [puzzleMove.best_move_uci.slice(0, 2), puzzleMove.best_move_uci.slice(2, 4)];
      }
      if (puzzleHintStep === 1) {
        const sq = puzzleMove.best_move_uci.slice(0, 2);
        return [sq, sq];
      }
      return null;
    }
    if ((engineOn || activeVarMove) && livePvs?.[0]?.uci) return [livePvs[0].uci.slice(0, 2), livePvs[0].uci.slice(2, 4)];
    if (
      !activeVarMove &&
      currentMove?.best_move_uci &&
      currentMove.best_move_uci !== currentMove.uci &&
      ['inaccuracy', 'mistake', 'miss', 'blunder', 'good', 'tricky'].includes(currentMove.classification)
    ) {
      return [currentMove.best_move_uci.slice(0, 2), currentMove.best_move_uci.slice(2, 4)];
    }
    return null;
  }, [hoverPvUci, puzzleMove, puzzleHint, puzzleHintStep, puzzleStatus, engineOn, activeVarMove, livePvs, currentMove]);

  const threatArrow: [string, string] | null = useMemo(() => {
    if (activeVarMove || puzzleMove || !currentMove?.threat_uci) return null;
    if (!['inaccuracy', 'mistake', 'miss', 'blunder', 'tricky'].includes(currentMove.classification)) return null;
    return [currentMove.threat_uci.slice(0, 2), currentMove.threat_uci.slice(2, 4)];
  }, [activeVarMove, puzzleMove, currentMove]);

  const effectiveArrowMode = !showArrows ? 'off' : (prefs.arrowMode ?? 'both');
  const allCoachShapes = useMemo<CoachArrowShape[]>(() => {
    if (activeVarMove || puzzleMove || !currentMove) return [];
    return buildCoachShapes(currentMove);
  }, [activeVarMove, puzzleMove, currentMove]);

  const extraCoachShapes = useMemo<CoachArrowShape[] | undefined>(() => {
    if (activeVarMove || puzzleMove || !currentMove) return undefined;
    if (coachHighlight) return allCoachShapes.filter((s) => s.brush === coachHighlight);
    if (effectiveArrowMode === 'coach' || effectiveArrowMode === 'both') return allCoachShapes;
    return undefined;
  }, [activeVarMove, puzzleMove, currentMove, coachHighlight, effectiveArrowMode, allCoachShapes]);

  const isPuzzleUnsolved = Boolean(puzzleMove && puzzleStatus !== 'solved' && puzzleStatus !== 'failed');
  const proOverlays = useMemo(
    () =>
      buildProOverlays({
        move: currentMove,
        fen: activeFen,
        showAll: showArrows && effectiveArrowMode !== 'off',
        toggles: {
          cage: overlayLayers.cage,
          boxes: overlayLayers.boxes && effectiveArrowMode !== 'best',
          lines: overlayLayers.lines && effectiveArrowMode !== 'best',
          best: overlayLayers.best && effectiveArrowMode !== 'coach',
        },
        hoverPvLine: isPuzzleUnsolved ? null : hoverPvLine,
        isPuzzleUnsolved,
        isExploringVariation: Boolean(activeVarMove),
        coachHighlight,
      }),
    [currentMove, activeFen, showArrows, effectiveArrowMode, overlayLayers, hoverPvLine, isPuzzleUnsolved, activeVarMove, coachHighlight],
  );
  const useProOverlay = Boolean(review) && !puzzleMove && (!activeVarMove || Boolean(hoverPvLine && !isPuzzleUnsolved));

  // Reset per-move visual explanation focus whenever the player navigates
  useEffect(() => {
    setCoachHighlight(null);
    setFocusedOverlayId(null);
  }, [currentPly, review?.id]);

  // Game Review Course / Repertoire Deviation Check (matches Chess.com Course Check!)
  useEffect(() => {
    if (!review) {
      setRepDeviation(null);
      return;
    }
    let alive = true;
    const run = async () => {
      try {
        const custom = loadCustomRepertoires();
        const res = await fetch('/repertoires.json?v=3');
        const builtins: Repertoire[] = res.ok ? await res.json() : [];
        const allReps = [...custom, ...(Array.isArray(builtins) ? builtins : [])];
        let bestDev: {
          repTitle: string;
          ply: number;
          moveNumber: number;
          color: 'white' | 'black';
          playedSan: string;
          expectedSan: string;
        } | null = null;
        for (const rep of allReps) {
          const trans = buildRepertoireTranspositionMap(rep);
          if (trans.size === 0) continue;
          let matched = 0;
          for (const m of review.moves.slice(0, 28)) {
            if (m.color !== rep.orientation) continue;
            const entry = trans.get(epdFromFen(m.fen_before));
            if (!entry) continue;
            if (entry.expectedUcis.includes(m.uci)) {
              matched++;
            } else if (matched >= 1 && entry.expectedUcis[0]) {
              let expSan = entry.expectedUcis[0];
              try {
                const probe = new Chess(m.fen_before);
                const pm = probe.move({
                  from: expSan.slice(0, 2),
                  to: expSan.slice(2, 4),
                  promotion: expSan[4] || undefined,
                });
                if (pm) expSan = pm.san;
              } catch {
                // keep UCI
              }
              if (!bestDev || m.ply > bestDev.ply) {
                bestDev = {
                  repTitle: rep.title,
                  ply: m.ply,
                  moveNumber: m.move_number,
                  color: m.color,
                  playedSan: m.san,
                  expectedSan: expSan,
                };
              }
              break;
            }
          }
        }
        if (alive) setRepDeviation(bestDev);
      } catch {
        if (alive) setRepDeviation(null);
      }
    };
    run();
    return () => {
      alive = false;
    };
  }, [review?.id]);

  const boardBadge = !activeVarMove && !puzzleMove && currentMove ? { square: currentMove.to_sq, cls: currentMove.classification } : null;

  // Move filtering
  const filteredMoves = useMemo(() => {
    if (!review) return [];
    if (moveFilter === 'custom' && customFilter) return review.moves.filter(customFilter.fn);
    if (moveFilter === 'errors') {
      return review.moves.filter((m) => ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(m.classification));
    }
    if (moveFilter === 'highlights') {
      return review.moves.filter((m) => ['genius', 'brilliant', 'great', 'tricky'].includes(m.classification));
    }
    if (moveFilter === 'clock') {
      return review.moves.filter(
        (m) => (m.clock_seconds !== null && m.clock_seconds <= 30) || (m.time_spent_seconds !== null && m.time_spent_seconds <= 2)
      );
    }
    return review.moves;
  }, [review, moveFilter, customFilter]);

  const moveRows = useMemo(() => {
    const rows: { num: number; white?: MoveReview; black?: MoveReview }[] = [];
    for (const m of filteredMoves) {
      if (m.color === 'white') rows.push({ num: m.move_number, white: m });
      else if (rows.length === 0 || rows[rows.length - 1].num !== m.move_number) rows.push({ num: m.move_number, black: m });
      else rows[rows.length - 1].black = m;
    }
    return rows;
  }, [filteredMoves]);

  const latestClock = useMemo(() => {
    let w: number | null = null;
    let b: number | null = null;
    if (!review) return { w, b };
    for (let i = 0; i < currentPly; i++) {
      const m = review.moves[i];
      if (m.color === 'white' && m.clock_seconds !== null) w = m.clock_seconds;
      if (m.color === 'black' && m.clock_seconds !== null) b = m.clock_seconds;
    }
    return { w, b };
  }, [review, currentPly]);

  const matDiffW = currentMove?.material_diff_white ?? 0;
  const capByW = currentMove?.captured_by_white ?? [];
  const capByB = currentMove?.captured_by_black ?? [];

  const wPlayer = {
    name: review?.meta.white || 'White',
    rating: review?.white_summary.rating,
    acc: review?.white_summary.caps_accuracy,
    clk: latestClock.w,
    caps: capByW,
    adv: matDiffW > 0 ? matDiffW : 0,
    side: 'white' as const,
  };
  const bPlayer = {
    name: review?.meta.black || 'Black',
    rating: review?.black_summary.rating,
    acc: review?.black_summary.caps_accuracy,
    clk: latestClock.b,
    caps: capByB,
    adv: matDiffW < 0 ? -matDiffW : 0,
    side: 'black' as const,
  };
  const topPlayer = flipped ? wPlayer : bPlayer;
  const botPlayer = flipped ? bPlayer : wPlayer;

  const renderPlayerStrip = (p: {
    name: string;
    rating?: number | null;
    acc?: number;
    clk: number | null;
    caps: string[];
    adv: number;
    side: 'white' | 'black';
  }) => {
    const lowClk = p.clk !== null && p.clk <= 30;
    return (
      <div className="player-strip">
        <div className="player-info">
          <span className={`color-dot ${p.side}`} />
          <strong>{p.name}</strong>
          {p.rating && <span className="elo-tag">({p.rating})</span>}
          {review && p.acc !== undefined && (
            <button
              className="mini-acc clickable-pill"
              onClick={() => {
                const worst = review.moves
                  .filter((m) => m.color === p.side && !m.is_book && !m.is_forced)
                  .sort((a, b) => b.ep_loss - a.ep_loss)[0];
                if (worst) goToPly(worst.ply, p.side);
              }}
              title={`Jump to ${p.name}'s biggest turning point`}
            >
              {p.acc.toFixed(1)}%
            </button>
          )}
          {p.caps.length > 0 && (
            <span className="captured-strip">
              {p.caps.slice(0, 10).map((sym, i) => (
                <span key={i}>{PIECE_GLYPHS[sym] || ''}</span>
              ))}
              {p.adv > 0 && <strong>+{p.adv}</strong>}
            </span>
          )}
        </div>
        {formatClock(p.clk) && <div className={`clock-box ${lowClk ? 'low' : ''}`}>{formatClock(p.clk)}</div>}
      </div>
    );
  };

  const engineBadgeText = useMemo(() => {
    if (review) {
      const n = review.engine_name.toLowerCase();
      if (n.includes('hybrid browser')) return 'SF19 + Lc0';
      if (n.includes('wasm')) return 'SF19 WASM';
      if (n.includes('hybrid')) return 'SF19 + Lc0';
      if (n.includes('lc0')) return 'Lc0 CUDA';
      if (n.includes('stockfish')) return 'SF19 NNUE';
      return review.engine_name;
    }
    if (!backendOnline) return effectiveEngineType === 'wasm' ? 'SF19 WASM' : 'SF19 + Lc0';
    if (effectiveEngineType === 'hybrid-wasm') return 'SF19 + Lc0';
    if (effectiveEngineType === 'wasm') return 'SF19 WASM';
    if (health?.engine_name?.toLowerCase().includes('hybrid')) return 'SF19 + Lc0';
    return health?.engine_name || 'SF19 + Lc0';
  }, [review, backendOnline, effectiveEngineType, health]);

  const avatarCode = useMemo(() => {
    const raw = (review?.engine_name || '').toLowerCase();
    if (raw.includes('hybrid')) return 'HYB';
    if (raw.includes('lc0')) return 'LC0';
    return 'SF';
  }, [review]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-and-nav">
          <button className="brand brand-btn" onClick={() => setActivePage('home')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className="brand-icon" aria-hidden="true">
              <path d="M5 17h14v2H5v-2zm0-2l-1.5-8L8 10.5 12 5l4 5.5L20.5 7 19 15H5z" />
            </svg>
            <span>Chess Ultra</span>
          </button>
          <nav className="site-nav">
            <button className={activePage === 'home' ? 'active' : ''} onClick={() => setActivePage('home')}>
              <Home size={13} /> Home
            </button>
            <button className={activePage === 'coach' ? 'active' : ''} onClick={() => setActivePage('coach')}>
              <MessageSquare size={13} /> Coach
            </button>
            <button className={activePage === 'bots' ? 'active' : ''} onClick={() => setActivePage('bots')}>
              <Swords size={13} /> Bots
            </button>
            <button className={activePage === 'review' ? 'active' : ''} onClick={() => setActivePage('review')}>
              <Search size={13} /> Review
            </button>
            <button className={activePage === 'train' ? 'active' : ''} onClick={() => setActivePage('train')}>
              <BookOpen size={13} /> Train
            </button>
          </nav>
          <button
            className="engine-pill clickable-pill"
            onClick={() => setImportOpen(true)}
            title="Switch engine or start a new review"
          >
            <Cpu size={12} /> {engineBadgeText}
            {backendOnline && health && health.syzygy_files > 0 ? ` · TB ${health.syzygy_files}` : ' · Browser'}
          </button>
        </div>
        <div className="topbar-controls">
          {activePage === 'review' && reviewMode === 'pro' && review && (
            <>
              <select
                className="compact-select"
                value={biasMode}
                onChange={(e) => handleReclassify(e.target.value as BiasMode, strictness)}
              >
                <option value="chesscom">Chess.com V2</option>
                <option value="engine">Engine WDL</option>
                <option value="lichess">Lichess</option>
              </select>
              <select
                className="compact-select"
                value={strictness}
                onChange={(e) => handleReclassify(biasMode, e.target.value as Strictness)}
              >
                <option value="chesscom">Chess.com Bar</option>
                <option value="strict">Strict</option>
                <option value="generous">Generous</option>
              </select>
            </>
          )}
          <button
            className={`icon-pill-btn rainbow-toggle-btn ${prefs.rainbowMode ? 'active' : ''}`}
            onClick={toggleRainbow}
            aria-pressed={Boolean(prefs.rainbowMode)}
            title={prefs.rainbowMode ? 'Turn off Rainbow Mode' : 'Turn on Rainbow Mode'}
          >
            <Rainbow size={14} />
          </button>
          <button
            className="icon-pill-btn"
            onClick={() => updateTheme(THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length])}
            title={`Board theme: ${BOARD_THEMES[theme].label}`}
          >
            <Palette size={14} />
          </button>
          <button className="icon-pill-btn" onClick={toggleMuted} title={muted ? 'Unmute sounds (M)' : 'Mute sounds (M)'}>
            {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <button className="icon-pill-btn" onClick={() => setTrendsOpen(true)} title="Multi-game Trends">
            <BarChart3 size={14} />
          </button>
          <button className="icon-pill-btn" onClick={() => setPaletteOpen(true)} title="Command Palette (Ctrl+K)">
            <Command size={14} />
          </button>
          <button className="icon-pill-btn" onClick={() => setSettingsOpen(true)} title="Settings & Keyboard Shortcuts (?)">
            <Settings2 size={14} />
          </button>
          {activePage === 'review' && reviewMode === 'pro' && review && (
            <button className="icon-pill-btn" onClick={handleExportPgn} title="Export annotated PGN">
              <Download size={14} />
            </button>
          )}
          <button className="primary-btn" onClick={() => setImportOpen(true)}>
            <FolderOpen size={14} /> New Review
          </button>
        </div>
      </header>

      {analyzing && (
        <div className="progress-bar-wrap">
          <div className="progress-bar-track">
            <div className="progress-bar-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <div className="progress-meta">
            <span>{progressMsg}</span>
            <button className="ghost-btn sm" onClick={() => abortRef.current?.abort()}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {errorMsg && <div className="error-banner global">{errorMsg}</div>}

      {activePage === 'home' && (
        <HomeView
          backendOnline={backendOnline}
          theme={prefs.theme}
          showCoords={prefs.showCoords}
          onPlayBots={(botId) => {
            setPreselectBotId(botId || null);
            setActivePage('bots');
          }}
          onOpenReview={() => {
            setReviewMode('pro');
            setActivePage('review');
          }}
          onImportGame={() => {
            setReviewMode('pro');
            setImportOpen(true);
          }}
          onReviewSample={(pgn) => void startReview(pgn)}
          onLoadHistory={(id) => void loadHistoryItem(id)}
          onOpenTrain={(tab) => {
            if (tab) setTrainSubTab(tab);
            setActivePage('train');
          }}
          onOpenTrends={() => setTrendsOpen(true)}
        />
      )}

      {activePage === 'coach' && (
        <Suspense fallback={<div className="route-fallback">Loading coach…</div>}>
          <CoachPlayView
            prefs={prefs}
            onOpenReview={(pgn) => void startReview(pgn)}
            onToast={showToast}
          />
        </Suspense>
      )}

      {activePage === 'train' && (
        <Suspense fallback={<div className="route-fallback">Loading trainer…</div>}>
          <TrainView prefs={prefs} initialSubTab={trainSubTab} onToast={showToast} />
        </Suspense>
      )}

      {activePage === 'bots' && (
        <Suspense fallback={<div className="route-fallback">Loading bots…</div>}>
          <BotsView
            initialBotId={preselectBotId}
            prefs={prefs}
            onReviewGame={(pgn) => startReview(pgn)}
            onToast={showToast}
          />
        </Suspense>
      )}

      {humanReviewMounted && (
        <div
          className="hr-page-host"
          style={{ display: activePage === 'review' && reviewMode === 'coach' ? 'flex' : 'none' }}
        >
          <Suspense fallback={<div className="route-fallback">Loading Coach Mode…</div>}>
            <HumanReviewView
            prefs={prefs}
            backendOnline={backendOnline}
            initialPgn={lastReviewedPgn}
            onOpenProReview={(pgn) => {
              setReviewMode('pro');
              void startReview(pgn);
            }}
            modeSwitch={
              <div className="review-mode-seg" role="tablist" aria-label="Review mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={false}
                  onClick={() => setReviewMode('pro')}
                >
                  Pro Engine
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={true}
                  className="active"
                >
                  Coach Mode
                </button>
              </div>
            }
            onToast={showToast}
            active={activePage === 'review' && reviewMode === 'coach'}
          />
          </Suspense>
        </div>
      )}

      {activePage === 'review' && reviewMode === 'pro' && (
      <main className="workspace">
        <section className="board-column">
          {renderPlayerStrip(topPlayer)}
          <div className="board-and-eval" style={{ position: 'relative' }}>
            <EvalBar evalSnap={activeEval} flipped={flipped} />
            <ChessBoardView
              fen={activeFen}
              orientation={flipped ? 'black' : 'white'}
              theme={theme}
              lastMove={lastMove}
              bestArrow={
                useProOverlay
                  ? null
                  : puzzleMove
                  ? bestArrow
                  : coachHighlight
                  ? null
                  : effectiveArrowMode === 'coach'
                  ? null
                  : bestArrow
              }
              threatArrow={
                useProOverlay || puzzleMove || coachHighlight || effectiveArrowMode === 'best' ? null : threatArrow
              }
              extraShapes={useProOverlay ? undefined : extraCoachShapes}
              badge={boardBadge}
              showArrows={useProOverlay ? false : Boolean(puzzleMove) || effectiveArrowMode !== 'off' || Boolean(coachHighlight)}
              showCoords={prefs.showCoords}
              showDests={prefs.showDests}
              animDurationMs={prefs.fastAnim ? 105 : 175}
              clearShapesKey={clearShapesKey}
              snapKey={retrySnapKey}
              interactive={Boolean(review)}
              onUserMove={handleUserMove}
              overlay={
                useProOverlay ? (
                  <BoardOverlaySVG
                    model={proOverlays.model}
                    orientation={flipped ? 'black' : 'white'}
                    boxes={proOverlays.boxes}
                    escapeTicks={proOverlays.escapeTicks}
                    sequence={proOverlays.sequence}
                    focusedId={focusedOverlayId}
                  />
                ) : null
              }
            />
            {pendingPromo && (
              <PromotionModal
                color={activeFen.split(' ')[1] === 'b' ? 'black' : 'white'}
                onPick={(p) => {
                  const { from, to } = pendingPromo;
                  setPendingPromo(null);
                  executeExploreOrPuzzleMove(from, to, p);
                }}
                onCancel={() => {
                  setPendingPromo(null);
                  setRetrySnapKey((k) => k + 1);
                }}
              />
            )}
          </div>
          {renderPlayerStrip(botPlayer)}

          <div className="controls-bar">
            <button
              className="ctrl-btn"
              onClick={() => (activeBranch ? goToPly(activeBranch.basePly) : goToPly(0))}
              disabled={!review || (!activeBranch && currentPly === 0)}
              aria-label="First move"
              title={activeBranch ? 'Back to main line (Home key)' : 'First move (Home key)'}
            >
              <ChevronFirst size={18} />
            </button>
            <button
              className="ctrl-btn"
              onClick={() => {
                if (activeBranch) {
                  if (activeVarIdx > 0) {
                    const prevIdx = activeVarIdx - 1;
                    const vm = activeBranch.moves[prevIdx];
                    setActiveVarIdx(prevIdx);
                    playMoveSound({ isCapture: vm.san.includes('x'), isCheck: vm.san.includes('+') }, muted);
                  } else {
                    goToPly(activeBranch.basePly);
                  }
                } else {
                  goToPly(currentPly - 1);
                }
              }}
              disabled={!review || (!activeBranch && currentPly === 0)}
              title="Previous (←)"
            >
              <ChevronLeft size={18} />
            </button>
            <button className="ctrl-btn play" onClick={() => setAutoPlaying((v) => !v)} disabled={!review} title="Auto-play">
              {autoPlaying ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <button
              className="ctrl-btn"
              onClick={() => {
                if (activeBranch) {
                  if (activeVarIdx + 1 < activeBranch.moves.length) {
                    const nextIdx = activeVarIdx + 1;
                    const vm = activeBranch.moves[nextIdx];
                    setActiveVarIdx(nextIdx);
                    playMoveSound({ isCapture: vm.san.includes('x'), isCheck: vm.san.includes('+'), isCastle: vm.san.startsWith('O-O') }, muted);
                  }
                } else {
                  goToPly(currentPly + 1);
                }
              }}
              disabled={!review || (activeBranch ? activeVarIdx >= activeBranch.moves.length - 1 : currentPly >= review.moves.length)}
              title="Next (→)"
            >
              <ChevronRight size={18} />
            </button>
            <button
              className="ctrl-btn"
              onClick={() => {
                if (activeBranch) setActiveVarIdx(activeBranch.moves.length - 1);
                else if (review) goToPly(review.moves.length);
              }}
              disabled={!review || (activeBranch ? activeVarIdx >= activeBranch.moves.length - 1 : currentPly >= review.moves.length)}
              title={activeBranch ? 'End of variation (End)' : 'End (End)'}
            >
              <ChevronLast size={18} />
            </button>
            <div className="ctrl-spacer" />
            <button className="ctrl-btn" onClick={() => setShowArrows((v) => !v)} title="Toggle arrows">
              {showArrows ? <Eye size={16} /> : <EyeOff size={16} />}
            </button>
            <button className="ctrl-btn" onClick={() => setFlipped((v) => !v)} title="Flip board (F)">
              <FlipVertical2 size={16} />
            </button>
          </div>
          {review && !puzzleMove && (
            <div className="pro-overlay-strip">
              <div className="hr-layer-chips" role="group" aria-label="Board overlay layers">
                {(
                  [
                    { key: 'cage', label: 'Cage', dot: '#dc4446' },
                    { key: 'boxes', label: 'Boxes', dot: '#dcb360' },
                    { key: 'lines', label: 'Lines', dot: '#4ea8de' },
                    { key: 'best', label: 'Best', dot: '#2fb350' },
                  ] as const
                ).map((layer) => (
                  <button
                    key={layer.key}
                    type="button"
                    className={`hr-layer-chip ${overlayLayers[layer.key] && showArrows ? 'active' : ''}`}
                    aria-pressed={overlayLayers[layer.key] && showArrows}
                    onClick={() => {
                      if (!showArrows) setShowArrows(true);
                      toggleOverlayLayer(layer.key);
                    }}
                  >
                    <span className="hr-layer-dot" style={{ background: layer.dot }} />
                    {layer.label}
                  </button>
                ))}
              </div>
              {proOverlays.legend.length > 0 && (
                <div className="pro-overlay-legend" onMouseLeave={() => setFocusedOverlayId(null)}>
                  {proOverlays.legend.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`pro-legend-pill ${focusedOverlayId === item.id ? 'active' : ''}`}
                      onMouseEnter={() => setFocusedOverlayId(item.id)}
                      onFocus={() => setFocusedOverlayId(item.id)}
                      onBlur={() => setFocusedOverlayId(null)}
                      onClick={() => setFocusedOverlayId((prev) => (prev === item.id ? null : item.id))}
                      title="Hover or click to spotlight on the board"
                    >
                      <span className="hr-layer-dot" style={{ background: item.color }} />
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <aside className="sidebar">
          <div className="review-mode-bar">
            <div className="review-mode-seg" role="tablist" aria-label="Review mode">
              <button
                type="button"
                role="tab"
                aria-selected={true}
                className="active"
              >
                Pro Engine
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={false}
                onClick={() => {
                  if (review && !lastReviewedPgn) {
                    setLastReviewedPgn(exportAnnotatedPgnBrowser(review));
                  }
                  setHumanReviewMounted(true);
                  setReviewMode('coach');
                }}
              >
                Coach Mode
              </button>
            </div>
          </div>
          {!review ? (
            <div className="welcome-card">
              <div className="welcome-badge-row">
                {(['genius', 'brilliant', 'great', 'best', 'blunder'] as const).map((c) => (
                  <ClassIcon key={c} cls={c} size="lg" />
                ))}
              </div>
              <h1>Game Review</h1>
              <p>
                {backendOnline
                  ? 'Import a Chess.com game or PGN to review with local Stockfish 19 and Lc0.'
                  : 'Import a Chess.com game or PGN to review in the browser with Stockfish 19 and Lc0.'}
              </p>
              <button className="primary-btn lg" onClick={() => setImportOpen(true)}>
                <FolderOpen size={17} /> Import game
              </button>
            </div>
          ) : (
            <>
              {/* Top Collapsible Lichess / Chess.com Engine Lines Toggle + Dropdown */}
              <EngineLinesDrawer
                enabled={engineOn}
                expanded={engineExpanded}
                searching={liveLoading}
                engineLabel={engineBadgeText}
                multipv={engineMultiPv}
                depth={liveMeta.depth}
                nodes={liveMeta.nodes}
                nps={liveMeta.nps}
                turnColor={activeTurnMeta.turnColor}
                startMoveNumber={activeTurnMeta.moveNum}
                lines={engineOn ? (livePvs || []) : cachedLinesForPos}
                isFallbackCached={!engineOn && cachedLinesForPos.length > 0}
                masked={Boolean(puzzleMove && puzzleStatus !== 'solved' && puzzleStatus !== 'failed')}
                isGameOver={activeTurnMeta.isGameOver}
                terminalLabel={activeTurnMeta.terminalLabel}
                isPausedReview={analyzing}
                onToggleEnabled={() => {
                  const next = !engineOn;
                  setEngineOn(next);
                  if (next) setEngineExpanded(true);
                }}
                onToggleExpanded={() => setEngineExpanded((v) => !v)}
                onChangeMultiPv={(n) => {
                  setEngineMultiPv(n);
                  if (!engineOn) setEngineOn(true);
                  setEngineExpanded(true);
                }}
                onPlayPvMoves={handlePlayPvMoves}
                onHoverPvLine={setHoverPvLine}
              />

              {/* Coach Speech Bubble Card / Variation Breadcrumb */}
              <div className="coach-card">
                {puzzleMove ? (
                  <div className={`puzzle-box status-${puzzleStatus}`}>
                    <div className="puzzle-head">
                      <Target size={16} />
                      <strong>
                        Retry {puzzleMove.move_number}
                        {puzzleMove.color === 'white' ? '.' : '...'} ({puzzleMove.color === 'white' ? 'White' : 'Black'})
                      </strong>
                      {retryQueue.length > 1 && (
                        <span className="eco-pill" style={{ marginLeft: 'auto' }}>
                          {Math.max(1, retryQueue.findIndex((m) => m.ply === puzzleMove.ply) + 1)} / {retryQueue.length}
                        </span>
                      )}
                    </div>
                    {puzzleStatus === 'wrong' && puzzleWrongMsg ? (
                      <div className="wrong-flash-banner">{puzzleWrongMsg}</div>
                    ) : (
                      <p className="coach-text">
                        {puzzleStatus === 'idle' &&
                          `Instead of ${puzzleMove.san} (${CLASS_META[puzzleMove.classification].label}), find the strongest move on the board!`}
                        {puzzleStatus === 'solved' &&
                          `Correct — ${puzzleMove.best_move_san} is the top move.`}
                        {puzzleStatus === 'failed' &&
                          `Solution: ${puzzleMove.best_move_san} (${puzzleMove.coach_comment})`}
                      </p>
                    )}
                    <div className="puzzle-actions">
                      {puzzleStatus === 'wrong' && puzzleMove.best_move_uci && (
                        <button
                          className="primary-btn sm"
                          onClick={() => {
                            const u = puzzleMove.best_move_uci!;
                            executeExploreOrPuzzleMove(u.slice(0, 2), u.slice(2, 4), (u[4] as 'q' | 'r' | 'b' | 'n') || undefined);
                          }}
                        >
                          Play {puzzleMove.best_move_san || 'Best'} →
                        </button>
                      )}
                      {puzzleStatus !== 'solved' && puzzleStatus !== 'failed' && (
                        <>
                          <button
                            className="ghost-btn sm"
                            onClick={() => {
                              setPuzzleHintStep((s) => (s === 0 ? 1 : 2));
                              if (puzzleHintStep >= 1) setPuzzleHint(true);
                            }}
                          >
                            {puzzleHintStep === 0 ? 'Hint (Piece)' : puzzleHintStep === 1 ? 'Hint (Arrow)' : 'Arrow Shown'}
                          </button>
                          <button
                            className="ghost-btn sm"
                            onClick={() => {
                              setPuzzleStatus('failed');
                              setPuzzleHint(true);
                              setPuzzleHintStep(2);
                            }}
                          >
                            Show Best
                          </button>
                        </>
                      )}
                      {puzzleStatus === 'solved' && puzzleMove.top_pvs?.[0] && (
                        <button
                          className="ghost-btn sm"
                          onClick={() => {
                            const seq = puzzleMove.top_pvs[0].pv_uci.slice(0, 3);
                            const baseF = puzzleMove.fen_before;
                            const anchor = puzzleMove.ply - 1;
                            setPuzzleMove(null);
                            applyMovesToVariation(baseF, anchor, seq, null, -1);
                          }}
                        >
                          Explore Line
                        </button>
                      )}
                      {retryQueue.length > 1 && (
                        <button className="primary-btn sm" onClick={() => stepRetryQueue(1)}>
                          Next Retry →
                        </button>
                      )}
                      <button
                        className="ghost-btn sm"
                        onClick={() => {
                          setPuzzleMove(null);
                          setPuzzleStatus('idle');
                          setPuzzleHint(false);
                          setPuzzleHintStep(0);
                        }}
                      >
                        Exit Retry
                      </button>
                    </div>
                  </div>
                ) : activeBranch && activeVarMove ? (
                  <div className="variation-coach-card">
                    <div className="var-head-row">
                      <span className="var-badge">
                        <GitBranch size={12} /> Variation · Move {Math.floor(activeBranch.basePly / 2) + 1}
                      </span>
                      <div className="var-head-actions">
                        <button
                          className="micro-btn"
                          onClick={() => {
                            const lineTxt = activeBranch.moves.map((m, idx) => formatVarMoveToken(activeBranch.basePly, idx, m.san)).join(' ');
                            navigator.clipboard?.writeText(lineTxt).then(() => showToast('Variation copied!'));
                          }}
                          title="Copy variation line"
                        >
                          <Copy size={11} />
                        </button>
                        <button
                          className="micro-btn danger"
                          onClick={() => deleteVariation(activeBranch.id)}
                          title="Delete this variation"
                        >
                          <Trash2 size={11} />
                        </button>
                        <button className="ghost-btn sm" onClick={() => goToPly(activeBranch.basePly)}>
                          <RotateCcw size={12} /> Main Line
                        </button>
                      </div>
                    </div>
                    <div className="var-breadcrumb">
                      {activeBranch.moves.map((vm, idx) => (
                        <button
                          key={`${activeBranch.id}-${idx}`}
                          className={`var-tok ${idx === activeVarIdx ? 'active' : ''}`}
                          onClick={() => {
                            setActiveVarIdx(idx);
                            playMoveSound({ isCapture: vm.san.includes('x'), isCheck: vm.san.includes('+') }, muted);
                          }}
                        >
                          {formatVarMoveToken(activeBranch.basePly, idx, vm.san)}
                        </button>
                      ))}
                    </div>
                    <div className="var-nav-hint">
                      Use ← / → to step through variation · Make another move or click Engine Lines above to go deeper
                    </div>
                  </div>
                ) : currentMove ? (
                  <div className="coach-bubble-wrap">
                    <div className={`coach-avatar ${avatarCode === 'HYB' ? 'hybrid' : ''}`} title={review.engine_name}>
                      {avatarCode}
                    </div>
                    <div className="coach-bubble-body">
                      <div className="coach-title-row">
                        <ClassIcon cls={currentMove.classification} size="md" />
                        <div className="coach-move-heading">
                          {currentMove.move_number}
                          {currentMove.color === 'white' ? '.' : '...'} {currentMove.san}{' '}
                          <span style={{ color: CLASS_META[currentMove.classification].color }}>
                            {CLASS_META[currentMove.classification].label}
                          </span>
                        </div>
                        {prefs.showTimeSpent !== false && currentMove.time_spent_seconds !== null && (
                          <span className={`time-chip ${currentMove.time_tag || ''}`}>
                            {currentMove.time_spent_seconds.toFixed(1)}s
                          </span>
                        )}
                        {(currentMove.classification === 'genius' || currentMove.classification === 'brilliant') && (
                          <button
                            type="button"
                            className={`share-move-btn ${currentMove.classification}`}
                            onClick={() =>
                              setShareCard({
                                fenAfter: currentMove.fen_after,
                                moveNumber: currentMove.move_number,
                                color: currentMove.color,
                                san: currentMove.san,
                                fromSq: currentMove.from_sq,
                                toSq: currentMove.to_sq,
                                cls: currentMove.classification as 'genius' | 'brilliant',
                                orientation: flipped ? 'black' : 'white',
                                evalLabel: formatEvalText(currentMove.eval_after),
                                rarityTitle:
                                  currentMove.policy_prior != null
                                    ? 'INTUITION'
                                    : currentMove.first_depth_best != null && currentMove.first_depth_best >= 6
                                    ? 'FOUND AT'
                                    : 'SHARPNESS',
                                rarityLabel:
                                  currentMove.policy_prior != null
                                    ? `${(currentMove.policy_prior * 100).toFixed(1)}% prior`
                                    : currentMove.first_depth_best != null && currentMove.first_depth_best >= 6
                                    ? `Depth ${currentMove.first_depth_best}`
                                    : `${Math.round(currentMove.played_ep_mover * 100)}% win prob`,
                                modeLabel: review?.engine_name ? review.engine_name.replace(/_/g, ' ').slice(0, 18) : 'Pro Engine',
                                playersLine: review ? `${review.meta.white} vs ${review.meta.black}` : null,
                                subtitle: currentMove.sacrifice?.reason ?? currentMove.coach_comment,
                              })
                            }
                            title="Create shareable PNG card"
                          >
                            <Share2 size={12} /> Share
                          </button>
                        )}
                      </div>
                      <div className="coach-meta-sub">
                        {formatEvalText(currentMove.eval_before)} → {formatEvalText(currentMove.eval_after)} · d
                        {currentMove.eval_after.depth} · Pass {currentMove.verified_pass}
                        {currentMove.is_garbage_time ? ' · decided' : ''}
                      </div>
                      <p className="coach-text">{currentMove.coach_comment}</p>
                      {(currentMove.policy_prior != null ||
                        currentMove.sharpness != null ||
                        currentMove.blunder_type ||
                        currentMove.is_fortress_suspect) && (
                        <div className="neural-chips-row">
                          {currentMove.policy_prior != null && (
                            <button
                              className={`neural-chip clickable-chip ${
                                currentMove.secondary_flags?.includes('surprise_find')
                                  ? 'surprise'
                                  : currentMove.blunder_type === 'instinctive_trap'
                                  ? 'trap'
                                  : ''
                              }`}
                              onClick={() => setRightTab('analysis')}
                              title="Open Analysis diagnostics for SF19 vs Lc0 breakdown"
                            >
                              P {(currentMove.policy_prior * 100).toFixed(0)}%
                            </button>
                          )}
                          {currentMove.sharpness != null && (
                            <button
                              className="neural-chip clickable-chip"
                              onClick={() => setRightTab('analysis')}
                              title="Position sharpness (4·W·L)"
                            >
                              Sharp {currentMove.sharpness.toFixed(0)}
                            </button>
                          )}
                          {currentMove.policy_entropy != null && (
                            <button
                              className="neural-chip clickable-chip"
                              onClick={() => setRightTab('analysis')}
                              title="Decision complexity (policy entropy)"
                            >
                              Cmplx {currentMove.policy_entropy.toFixed(0)}
                            </button>
                          )}
                          {currentMove.blunder_type && (
                            <button
                              className="neural-chip clickable-chip btype"
                              onClick={() => {
                                const matches = review.moves.filter((m) => m.blunder_type === currentMove.blunder_type);
                                const next = matches.find((m) => m.ply > currentPly) || matches[0];
                                if (next) goToPly(next.ply);
                              }}
                              style={{
                                borderColor: BLUNDER_TYPE_META[currentMove.blunder_type]?.color || '#ca3431',
                                color: BLUNDER_TYPE_META[currentMove.blunder_type]?.color || '#ff9c99',
                              }}
                              title="Click to jump to the next error of this type"
                            >
                              {BLUNDER_TYPE_META[currentMove.blunder_type]?.label || currentMove.blunder_type}
                            </button>
                          )}
                          {currentMove.is_fortress_suspect && (
                            <button
                              className="neural-chip clickable-chip fortress"
                              onClick={() => setRightTab('analysis')}
                              title="Stockfish vs Lc0 disagree on draw likelihood"
                            >
                              Fortress?
                            </button>
                          )}
                        </div>
                      )}
                      <div className="coach-actions">
                        {review.key_moments.length > 0 && (
                          <button className="primary-btn sm" onClick={jumpNextKeyMoment} title="Shortcut: N">
                            {review.key_moments.some((km) => km.ply > currentPly) ? 'Next Key →' : 'First Key ↺'}
                          </button>
                        )}
                        {currentMove.best_move_san && currentMove.best_move_uci !== currentMove.uci && (
                          <button
                            className="ghost-btn sm"
                            onClick={() => currentMove.top_pvs[0] && previewBestLine(currentMove.top_pvs[0])}
                          >
                            Best ({currentMove.best_move_san})
                          </button>
                        )}
                        {currentMove.best_move_uci && currentMove.best_move_uci !== currentMove.uci && (
                          <button
                            className="retry-pill"
                            onClick={() => openRetryMove(currentMove)}
                          >
                            <Target size={12} /> Retry
                          </button>
                        )}
                        {allCoachShapes.some((s) => s.brush === 'red') && (
                          <button
                            className={`ghost-btn sm ${coachHighlight === 'red' ? 'active-chip' : ''}`}
                            style={{ borderColor: '#ca3431' }}
                            onClick={() => setCoachHighlight((v) => (v === 'red' ? null : 'red'))}
                            title="Highlight opponent threat arrow in red"
                          >
                            Show Threat
                          </button>
                        )}
                        {allCoachShapes.some((s) => s.brush === 'yellow') && (
                          <button
                            className={`ghost-btn sm ${coachHighlight === 'yellow' ? 'active-chip' : ''}`}
                            style={{ borderColor: '#e0aa22' }}
                            onClick={() => setCoachHighlight((v) => (v === 'yellow' ? null : 'yellow'))}
                            title="Highlight tactical motif / sacrificed square"
                          >
                            Show Idea
                          </button>
                        )}
                        {allCoachShapes.some((s) => s.brush === 'blue') && (
                          <button
                            className={`ghost-btn sm ${coachHighlight === 'blue' ? 'active-chip' : ''}`}
                            style={{ borderColor: '#4e84b0' }}
                            onClick={() => setCoachHighlight((v) => (v === 'blue' ? null : 'blue'))}
                            title="Highlight opponent follow-up plan in blue"
                          >
                            Show Plan
                          </button>
                        )}
                      </div>
                      {repDeviation && repDeviation.ply === currentMove.ply && (
                        <div className="muted-tiny" style={{ marginTop: 6, color: '#f7c548' }}>
                          Repertoire deviation ({repDeviation.repTitle}): played <strong>{repDeviation.playedSan}</strong> instead of{' '}
                          <strong>{repDeviation.expectedSan}</strong>.{' '}
                          <button
                            className="link-btn-inline"
                            style={{ color: '#26c6be', background: 'none', border: 'none', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                            onClick={() => {
                              setTrainSubTab('repertoires');
                              setActivePage('train');
                            }}
                          >
                            Study Line →
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="coach-bubble-wrap">
                    <div className={`coach-avatar ${avatarCode === 'HYB' ? 'hybrid' : ''}`}>{avatarCode}</div>
                    <div className="coach-bubble-body">
                      <button
                        className="coach-heading-btn"
                        onClick={() => {
                          const lastBook = review.moves.reduce((acc, m) => (m.is_book ? m.ply : acc), 0);
                          goToPly(lastBook || 1);
                        }}
                        title="Jump to end of opening theory"
                      >
                        {review.opening_name
                          ? `${review.opening_eco || ''} ${review.opening_name}`
                          : `${review.meta.white} vs ${review.meta.black}`}
                      </button>
                      <p className="coach-text">
                        {review.key_moments.length > 0
                          ? `${review.key_moments.length} key turning points found. Step through moves with ← / → or inspect the summary below.`
                          : 'Step through moves with ← / → or inspect the full summary below.'}
                      </p>
                      {review.key_moments.length > 0 && (
                        <div className="coach-actions">
                          <button className="primary-btn sm" onClick={jumpNextKeyMoment}>
                            Start Key Moments ({review.key_moments.length}) →
                          </button>
                        </div>
                      )}
                      {repDeviation && (
                        <div className="muted-tiny" style={{ marginTop: 8, color: '#f7c548' }}>
                          Left <strong>{repDeviation.repTitle}</strong> on {repDeviation.moveNumber}
                          {repDeviation.color === 'white' ? '.' : '...'} {repDeviation.playedSan} (repertoire:{' '}
                          <strong>{repDeviation.expectedSan}</strong>).{' '}
                          <button
                            style={{ color: '#26c6be', background: 'none', border: 'none', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                            onClick={() => goToPly(repDeviation.ply)}
                          >
                            Jump
                          </button>{' '}
                          ·{' '}
                          <button
                            style={{ color: '#26c6be', background: 'none', border: 'none', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                            onClick={() => {
                              setTrainSubTab('repertoires');
                              setActivePage('train');
                            }}
                          >
                            Train
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <EvalGraph
                initialEval={review.initial_eval}
                moves={review.moves}
                currentPly={currentPly}
                phaseTransitions={review.phase_transitions}
                onSelectPly={(p) => goToPly(p)}
              />

              <div className="sidebar-tabs">
                <button className={rightTab === 'review' ? 'active' : ''} onClick={() => setRightTab('review')}>
                  Review
                </button>
                <button className={rightTab === 'moves' ? 'active' : ''} onClick={() => setRightTab('moves')}>
                  Moves
                </button>
                <button className={rightTab === 'analysis' ? 'active' : ''} onClick={() => setRightTab('analysis')}>
                  Analysis
                </button>
              </div>

              <div className="sidebar-scroll">
                {rightTab === 'review' && (
                  <ReviewSummaryPanel
                    review={review}
                    currentPly={currentPly}
                    onJumpToPly={(p, flipTo) => goToPly(p, flipTo)}
                    onFilterAndJump={handleFilterAndJump}
                    onRetryMoment={startRetryPuzzle}
                    onStartRetryAll={startRetryAll}
                  />
                )}

                {rightTab === 'moves' && (
                  <>
                    <div className="filter-chips">
                      {(['all', 'errors', 'highlights', 'clock'] as const).map((f) => (
                        <button
                          key={f}
                          className={moveFilter === f ? 'active' : ''}
                          onClick={() => {
                            setMoveFilter(f);
                            if (f !== 'all') setCustomFilter(null);
                          }}
                        >
                          {f === 'all' ? 'All' : f === 'errors' ? 'Errors' : f === 'highlights' ? '!!! / !! / !' : '≤30s'}
                        </button>
                      ))}
                      {customFilter && moveFilter === 'custom' && (
                        <button
                          className="active custom-chip"
                          onClick={() => {
                            setCustomFilter(null);
                            setMoveFilter('all');
                          }}
                        >
                          {customFilter.label} <X size={11} />
                        </button>
                      )}
                    </div>
                    <div className="moves-table">
                      <div className="moves-head-row" style={{ marginBottom: 6 }}>
                        <span className="section-title">Moves ({review.moves.length})</span>
                        <div className="mini-copy-row">
                          <button
                            className="micro-btn"
                            onClick={() => {
                              navigator.clipboard?.writeText(activeFen).then(() => showToast('FEN copied!'));
                            }}
                          >
                            <Copy size={11} /> FEN
                          </button>
                          <button
                            className="micro-btn"
                            onClick={() => {
                              navigator.clipboard?.writeText(exportAnnotatedPgnBrowser(review)).then(() => showToast('Annotated PGN copied!'));
                            }}
                          >
                            <Copy size={11} /> PGN
                          </button>
                        </div>
                      </div>
                      {moveRows.map((row) => {
                        const rowVars = variations.filter(
                          (v) =>
                            (row.white && v.basePly === row.white.ply) ||
                            (row.black && v.basePly === row.black.ply) ||
                            (row.num === 1 && v.basePly === 0)
                        );
                        return (
                          <React.Fragment key={row.num}>
                            <div className="moves-row">
                              <span className="mv-num">{row.num}.</span>
                              {row.white ? (
                                <button
                                  ref={!activeVarMove && currentPly === row.white.ply ? activeReviewMoveRef : null}
                                  className={`mv-cell ${!activeVarMove && currentPly === row.white.ply ? 'active' : ''}`}
                                  onClick={() => goToPly(row.white!.ply)}
                                >
                                  <ClassIcon cls={row.white.classification} size="xs" />
                                  <span className="mv-san">{row.white.san}</span>
                                  {row.white.time_spent_seconds !== null && (
                                    <span className="mv-time">{row.white.time_spent_seconds.toFixed(0)}s</span>
                                  )}
                                </button>
                              ) : (
                                <div className="mv-cell empty" />
                              )}
                              {row.black ? (
                                <button
                                  ref={!activeVarMove && currentPly === row.black.ply ? activeReviewMoveRef : null}
                                  className={`mv-cell ${!activeVarMove && currentPly === row.black.ply ? 'active' : ''}`}
                                  onClick={() => goToPly(row.black!.ply)}
                                >
                                  <ClassIcon cls={row.black.classification} size="xs" />
                                  <span className="mv-san">{row.black.san}</span>
                                  {row.black.time_spent_seconds !== null && (
                                    <span className="mv-time">{row.black.time_spent_seconds.toFixed(0)}s</span>
                                  )}
                                </button>
                              ) : (
                                <div className="mv-cell empty" />
                              )}
                            </div>
                            {moveFilter === 'all' &&
                              rowVars.map((v) => (
                                <div key={v.id} className="inline-var-row">
                                  <span className="inline-var-branch">└</span>
                                  <div className="inline-var-tokens">
                                    {v.moves.map((vm, idx) => (
                                      <button
                                        key={`${v.id}-${idx}`}
                                        className={`var-tok sm ${activeVarId === v.id && activeVarIdx === idx ? 'active' : ''}`}
                                        onClick={() => {
                                          setActiveVarId(v.id);
                                          setActiveVarIdx(idx);
                                          playMoveSound({ isCapture: vm.san.includes('x'), isCheck: vm.san.includes('+') }, muted);
                                        }}
                                      >
                                        {formatVarMoveToken(v.basePly, idx, vm.san)}
                                      </button>
                                    ))}
                                  </div>
                                  <button
                                    className="inline-var-del"
                                    onClick={() => deleteVariation(v.id)}
                                    title="Remove variation"
                                  >
                                    <X size={11} />
                                  </button>
                                </div>
                              ))}
                          </React.Fragment>
                        );
                      })}
                      {moveRows.length === 0 && <div className="empty-state">No moves match this filter.</div>}
                    </div>
                  </>
                )}

                {rightTab === 'analysis' && (
                  <div className="analysis-panel">
                    {activeVarMove ? (
                      <>
                        <div className="section-title">
                          Variation Position · Live {engineBadgeText} {liveLoading ? '(searching...)' : ''}
                        </div>
                        {(livePvs || []).map((pv) => (
                          <div key={pv.rank} className="pv-row">
                            <span className="pv-eval">{formatEvalText(pv)}</span>
                            <div className="eng-pv-tokens">
                              {pv.pv_san.slice(0, 8).map((san, idx) => (
                                <button
                                  key={`${pv.rank}-${idx}`}
                                  className="eng-tok"
                                  onClick={() => handlePlayPvMoves(pv, idx)}
                                >
                                  {san}
                                </button>
                              ))}
                            </div>
                            <span className="pv-depth">d{pv.depth}</span>
                          </div>
                        ))}
                      </>
                    ) : currentMove ? (
                      <>
                        <div className="section-title">Engine Lines Before {currentMove.san}</div>
                        {currentMove.top_pvs.map((pv) => (
                          <button
                            key={pv.rank}
                            className="pv-row clickable"
                            onClick={() => previewBestLine(pv)}
                            onMouseEnter={() => setHoverPvLine(pv)}
                            onMouseLeave={() => setHoverPvLine(null)}
                          >
                            <span className="pv-eval">{formatEvalText(pv)}</span>
                            <span className="pv-line">{pv.pv_san.join(' ')}</span>
                            <span className="pv-depth">d{pv.depth}</span>
                          </button>
                        ))}
                        <div className="diag-card">
                          <div className="section-title">Classification details</div>
                          <div className="diag-line">
                            <span>Reason:</span>
                            <strong>{currentMove.classification_reason}</strong>
                          </div>
                          <div className="diag-line">
                            <span>Expected Pts:</span>
                            <strong>
                              {(currentMove.best_ep_mover * 100).toFixed(1)}% → {(currentMove.played_ep_mover * 100).toFixed(1)}% (Δ{' '}
                              {(currentMove.ep_loss * 100).toFixed(2)})
                            </strong>
                          </div>
                          {currentMove.threat_san && (
                            <div className="diag-line">
                              <span>Opponent Threat / Best Reply:</span>
                              <strong>
                                {currentMove.threat_san}
                                {currentMove.opp_gap_after
                                  ? ` (2nd-best reply drops ${(currentMove.opp_gap_after * 100).toFixed(0)} EP)`
                                  : ''}
                              </strong>
                            </div>
                          )}
                          <div className="diag-line">
                            <span>CP Loss / Phase:</span>
                            <strong>
                              {currentMove.cp_loss} cp · {currentMove.phase}
                              {currentMove.is_garbage_time ? ' (decided)' : ''}
                            </strong>
                          </div>
                          <div className="diag-line">
                            <span>Move Accuracy:</span>
                            <strong>
                              CAPS2 {currentMove.caps_move_accuracy ?? '—'}% · Lichess {currentMove.lichess_move_accuracy ?? '—'}%
                            </strong>
                          </div>
                          {currentMove.blunder_type && (
                            <div className="diag-line">
                              <span>Blunder Category:</span>
                              <strong style={{ color: BLUNDER_TYPE_META[currentMove.blunder_type]?.color }}>
                                {BLUNDER_TYPE_META[currentMove.blunder_type]?.label || currentMove.blunder_type}
                              </strong>
                            </div>
                          )}
                          {currentMove.eval_after.wdl_w !== null && (
                            <div className="diag-line">
                              <span>{currentMove.eval_after.source === 'lc0' ? 'Lc0' : 'SF19'} Eval / WDL:</span>
                              <strong>
                                EP {(currentMove.eval_after.ep_white * 100).toFixed(1)}% · WDL {currentMove.eval_after.wdl_w} /{' '}
                                {currentMove.eval_after.wdl_d} / {currentMove.eval_after.wdl_l}
                              </strong>
                            </div>
                          )}
                          {currentMove.lc0_wdl_w != null && (
                            <div className="diag-line">
                              <span>Lc0 Neural Oracle WDL:</span>
                              <strong>
                                EP {((currentMove.lc0_ep_white ?? 0.5) * 100).toFixed(1)}% · WDL {currentMove.lc0_wdl_w} /{' '}
                                {currentMove.lc0_wdl_d} / {currentMove.lc0_wdl_l}
                                {currentMove.engine_disagreement != null
                                  ? ` · Δ${(currentMove.engine_disagreement * 100).toFixed(0)}pt`
                                  : ''}
                                {currentMove.is_fortress_suspect ? ' (Fortress Suspect)' : ''}
                              </strong>
                            </div>
                          )}
                          {currentMove.policy_prior != null && (
                            <div className="diag-line">
                              <span>Neural Policy (Intuition):</span>
                              <strong>
                                Played {(currentMove.policy_prior * 100).toFixed(1)}%
                                {currentMove.best_policy_prior != null
                                  ? ` · Best ${(currentMove.best_policy_prior * 100).toFixed(1)}%`
                                  : ''}
                                {currentMove.opp_best_policy != null
                                  ? ` · Opp reply ${(currentMove.opp_best_policy * 100).toFixed(1)}%`
                                  : ''}
                              </strong>
                            </div>
                          )}
                          {currentMove.policy_entropy != null && (
                            <div className="diag-line">
                              <span>Complexity / Sharpness:</span>
                              <strong>
                                Entropy {currentMove.policy_entropy.toFixed(1)} / 100 · Sharpness{' '}
                                {(currentMove.sharpness ?? 0).toFixed(1)} / 100
                              </strong>
                            </div>
                          )}
                          {currentMove.sacrifice && (
                            <div className="diag-line">
                              <span>Sacrifice Proof:</span>
                              <strong>
                                {currentMove.sacrifice.reason}
                                {currentMove.sacrifice.accept_ep_mover !== null
                                  ? ` (if ${currentMove.sacrifice.opponent_capture_san}: ${(
                                      currentMove.sacrifice.accept_ep_mover * 100
                                    ).toFixed(1)}% EP at d${currentMove.sacrifice.accept_depth})`
                                  : ''}
                              </strong>
                            </div>
                          )}
                          {currentMove.motifs.length > 0 && (
                            <div className="diag-line">
                              <span>Motifs:</span>
                              <strong>{currentMove.motifs.join(', ')}</strong>
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="empty-state">Step to any move or drag pieces on the board to analyze live.</div>
                    )}
                    <OpeningExplorerCard
                      fen={activeFen}
                      ply={activeBranch ? activeBranch.basePly + activeVarIdx + 1 : currentPly}
                      disabled={isPuzzleUnsolved}
                      onSelectMove={(uci) => {
                        if (uci.length >= 4) {
                          const p = uci[4];
                          const promo = p === 'q' || p === 'r' || p === 'b' || p === 'n' ? p : undefined;
                          executeExploreOrPuzzleMove(uci.slice(0, 2), uci.slice(2, 4), promo);
                        }
                      }}
                      onHoverMove={(uci) => {
                        if (!uci || uci.length < 4) {
                          setHoverPvLine(null);
                          return;
                        }
                        setHoverPvLine({
                          rank: 0,
                          uci,
                          san: uci,
                          cp: null,
                          mate: null,
                          wdl_w: null,
                          wdl_d: null,
                          wdl_l: null,
                          ep_mover: 0.5,
                          pv_uci: [uci],
                          pv_san: [],
                          depth: 0,
                          nodes: 0,
                        });
                      }}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </aside>
      </main>
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <ImportModal
            open={importOpen}
            onClose={() => setImportOpen(false)}
            onStartReview={startReview}
            onLoadHistory={loadHistoryItem}
            backendOnline={backendOnline}
            engineType={effectiveEngineType}
            setEngineType={setEngineType}
            preset={preset}
            setPreset={setPreset}
            biasMode={savedBiasMode}
            setBiasMode={setBiasMode}
            strictness={savedStrictness}
            setStrictness={setStrictness}
            onlineTb7={onlineTb7}
            setOnlineTb7={setOnlineTb7}
          />
        </Suspense>
      )}
      {trendsOpen && (
        <Suspense fallback={null}>
          <TrendsModal
            open={trendsOpen}
            onClose={() => setTrendsOpen(false)}
            onLoadReview={loadHistoryItem}
            backendOnline={backendOnline}
          />
        </Suspense>
      )}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        prefs={prefs}
        onUpdate={updatePrefs}
      />
      {shareCard && (
        <Suspense fallback={null}>
          <ShareCardModal
            open={Boolean(shareCard)}
            card={shareCard}
            onClose={() => setShareCard(null)}
            onToast={showToast}
          />
        </Suspense>
      )}
      {toastMsg && <div className="qol-toast">{toastMsg}</div>}
      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            review={review}
            onJumpToPly={(p) => goToPly(p)}
            onFlip={() => setFlipped((v) => !v)}
            onToggleSound={toggleMuted}
            onToggleArrows={() => setShowArrows((v) => !v)}
            onTheme={updateTheme}
            onOpenImport={() => setImportOpen(true)}
            onOpenTrends={() => setTrendsOpen(true)}
            onOpenTrain={(tab) => {
              setTrainSubTab(tab);
              setActivePage('train');
            }}
            onExportPgn={handleExportPgn}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;
