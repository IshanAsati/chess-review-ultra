import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  Activity,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Download,
  FlipVertical2,
  FolderOpen,
  Link2,
  Pause,
  Play,
  Search,
  Share2,
  Target,
  Upload,
} from 'lucide-react';
import {
  fetchChessComPgnByUrl,
  getChessComArchives,
  getChessComMonthlyGames,
} from '../engine/chesscomApi';
import { classifyGameBook, loadOpeningsBook } from '../engine/openings';
import {
  analyzeGame,
  parsePgn,
  type AnalysisProgress,
  type AnalysisResult,
} from '../humanReview/analyzer';
import { enhanceCoachText } from '../humanReview/factPacket';
import { runHealthCheck } from '../humanReview/healthCheck';
import {
  MAIA3_MODEL_ORDER,
  MAIA3_MODELS,
  type Maia3ModelId,
} from '../humanReview/maia3';
import {
  HumanPolicyClient,
  type PolicyDownloadProgress,
  type PolicyStatus,
} from '../humanReview/policyClient';
import { MOTIF_LABELS } from '../humanReview/motifExtractor';
import { applyOverlayToggles, buildOverlayModel, type OverlayToggles } from '../humanReview/visualOverlays';
import type { FactPacket, MoveClassification, PlyReport, PolicySource } from '../humanReview/types';
import { SAMPLE_GAMES, type SampleGame } from '../humanReview/sampleGames';
import type { ChessComGameItem, EvalSnapshot, MoveClass } from '../types';
import { BoardOverlaySVG } from './BoardOverlaySVG';
import { ChessBoardView } from './ChessBoardView';
import { ClassIcon } from './ClassIcon';
import { EvalBar } from './EvalBar';
import { ShareCardModal } from './ShareCardModal';
import type { ShareCardInput } from '../engine/shareCard';
import type { UserPrefs } from './SettingsModal';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const COLOR_NAMES = { w: 'White', b: 'Black' } as const;
const OPERA_GAME_PGN = `[Event "Paris Opera Game"]
[Site "Paris FRA"]
[Date "1858.11.02"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[WhiteElo "2500"]
[BlackElo "1800"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8
13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

interface HumanReviewViewProps {
  prefs: UserPrefs;
  backendOnline?: boolean;
  initialPgn?: string | null;
  modeSwitch?: React.ReactNode;
  onOpenProReview?: (pgn: string) => void;
  onToast: (msg: string) => void;
  active?: boolean;
}

interface RecallState {
  report: PlyReport;
  tpIndex: number;
  state: 'question' | 'solved' | 'revealed';
  feedback: { kind: 'solved' | 'wrong'; text: string } | null;
}

interface HealthState {
  crossOriginIsolated: boolean | null;
  stockfishUciok: boolean | null;
  policyProvider: PolicySource | null;
  checking: boolean;
}

const HR_CLASSIFICATION: Record<MoveClassification, { symbol: string; label: string; color: string }> = {
  genius: { symbol: '!!!', label: 'Genius', color: '#a864ff' },
  brilliant: { symbol: '!!', label: 'Brilliant', color: '#26c6be' },
  great: { symbol: '!', label: 'Great', color: '#70a5cf' },
  practical_best: { symbol: '★', label: 'Practical best', color: '#81b64c' },
  good: { symbol: '✓', label: 'Good', color: '#8eb15d' },
  inaccuracy: { symbol: '?!', label: 'Inaccuracy', color: '#f7c548' },
  mistake: { symbol: '?', label: 'Mistake', color: '#f09732' },
  blunder: { symbol: '??', label: 'Blunder', color: '#ca3431' },
  missed_tactic: { symbol: '!?', label: 'Missed tactic', color: '#ad7ff2' },
};

const HR_TO_MOVE_CLASS: Record<MoveClassification, MoveClass> = {
  genius: 'genius',
  brilliant: 'brilliant',
  great: 'great',
  practical_best: 'best',
  good: 'good',
  inaccuracy: 'inaccuracy',
  mistake: 'mistake',
  blunder: 'blunder',
  missed_tactic: 'miss',
};

const LAYER_CONTROLS: Array<{ key: keyof OverlayToggles; label: string; dot: string }> = [
  { key: 'cage', label: 'Cage', dot: '#ef4444' },
  { key: 'threats', label: 'Threats', dot: '#f97316' },
  { key: 'best', label: 'Best', dot: '#34c759' },
];

const DEFAULT_TOGGLES: OverlayToggles = { cage: true, threats: true, best: true };

const OVERLAY_MODE_LABEL: Record<string, string> = {
  'checkmate-cage': 'Checkmate cage',
  'punishment-trio': 'Blunder punishment',
  'tactical-geometry': 'Tactical geometry',
  none: '',
};

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function progressLabel(progress: AnalysisProgress): string {
  if (progress.stage === 'init') return 'Waking engines...';
  if (progress.stage === 'sweep') {
    return `Sweeping every move — ${progress.completed} of ${progress.total} plies`;
  }
  if (progress.stage === 'deep') {
    return progress.total > 0
      ? `Deep-checking critical moves — ${progress.completed} of ${progress.total}`
      : 'No critical moves need a deep re-check';
  }
  return 'Finishing the review...';
}

function progressPercent(progress: AnalysisProgress): number {
  if (progress.stage === 'init') return 6;
  if (progress.stage === 'done') return 100;
  if (progress.stage === 'deep' && progress.total === 0) return 100;
  if (progress.total <= 0) return 10;
  return Math.max(4, Math.min(100, Math.round((progress.completed / progress.total) * 100)));
}

function overlayInput(report: PlyReport) {
  return {
    fenAfter: report.fenAfter,
    playedUci: report.played.uci,
    classification: report.classification,
    motifHits: report.motifHits,
    refutationUci: report.refutationUci[0] ?? null,
    humanBestUci: report.humanBestMove?.uci ?? null,
    deltaEP: report.deltaEP,
  };
}

/** epBefore/epAfter are provided by the analyzer but not part of the documented UI contract,
 *  so read them defensively and fall back to a neutral 0.5 share. */
type ReportExtras = { epBefore?: unknown; epAfter?: unknown };

function reportEp(report: PlyReport, key: 'epBefore' | 'epAfter'): number {
  const raw = (report as unknown as ReportExtras)[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? clamp01(raw) : 0.5;
}

function ClassificationBadge({
  classification,
  compact = false,
}: {
  classification: MoveClassification;
  compact?: boolean;
}) {
  const meta = HR_CLASSIFICATION[classification];
  return (
    <span
      className="hr-class-badge"
      style={{
        borderColor: `${meta.color}66`,
        color: meta.color,
        backgroundColor: `${meta.color}16`,
      }}
      title={meta.label}
    >
      <span className="hr-class-symbol">{meta.symbol}</span>
      {!compact && <span>{meta.label}</span>}
    </span>
  );
}

function MetricMicro({
  label,
  value,
  color,
  hint,
}: {
  label: string;
  value: string;
  color?: string;
  hint: string;
}) {
  return (
    <div className="hr-metric" title={hint}>
      <div className="hr-metric-label">{label}</div>
      <div className="hr-metric-val" style={color ? { color } : undefined}>
        {value}
      </div>
    </div>
  );
}

function FactRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'good' | 'warn';
}) {
  return (
    <div className="hr-fact-row">
      <span className="hr-fact-label">{label}</span>
      <span className={`hr-fact-val${tone ? ` ${tone}` : ''}`}>{value}</span>
    </div>
  );
}

function FactPacketDetails({ packet }: { packet: FactPacket }) {
  return (
    <details className="hr-fact-details">
      <summary>Strict fact packet — the only source the coach may use</summary>
      <pre>{JSON.stringify(packet, null, 2)}</pre>
    </details>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="hr-legend-item">
      <span className="hr-legend-dot" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

function HrEvalGraph({
  reports,
  totalPlies,
  selectedPly,
  onSelectPly,
}: {
  reports: Array<PlyReport | undefined>;
  totalPlies: number;
  selectedPly: number;
  onSelectPly: (ply: number) => void;
}) {
  const W = 400;
  const H = 64;
  const count = Math.max(1, totalPlies);
  const points: Array<{ ply: number; x: number; y: number; cls: MoveClassification | null }> = [
    { ply: 0, x: 0, y: H / 2, cls: null },
  ];
  for (let i = 0; i < count; i++) {
    const r = reports[i];
    if (!r) continue;
    const epAfter = reportEp(r, 'epAfter');
    const epWhite = r.color === 'w' ? epAfter : 1 - epAfter;
    const x = ((i + 1) / count) * W;
    const y = H - Math.max(0.03, Math.min(0.97, epWhite)) * H;
    points.push({ ply: i + 1, x, y, cls: r.classification });
  }
  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const lastX = points[points.length - 1]?.x ?? 0;
  const areaD = `${pathD} L${lastX.toFixed(1)},${H} L0,${H} Z`;
  const cursorX = (Math.max(0, Math.min(count, selectedPly)) / count) * W;

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    onSelectPly(Math.round(frac * count));
  };

  return (
    <div className="eval-graph-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="hr-eval-graph-svg" onClick={handleClick}>
        <line x1={0} y1={H / 2} x2={W} y2={H / 2} stroke="rgba(255,255,255,0.12)" strokeDasharray="3 3" />
        {points.length > 1 && (
          <>
            <path d={areaD} fill="rgba(245,245,247,0.18)" />
            <path d={pathD} fill="none" stroke="rgba(245,245,247,0.86)" strokeWidth={1.6} />
          </>
        )}
        {points.map((p) =>
          p.cls && (p.cls === 'blunder' || p.cls === 'mistake' || p.cls === 'missed_tactic' || p.cls === 'brilliant' || p.cls === 'genius') ? (
            <circle
              key={p.ply}
              cx={p.x}
              cy={p.y}
              r={2.8}
              fill={HR_CLASSIFICATION[p.cls].color}
              stroke="#131211"
              strokeWidth={0.8}
            />
          ) : null,
        )}
        <line x1={cursorX} y1={0} x2={cursorX} y2={H} stroke="#dcb360" strokeWidth={1.8} />
      </svg>
    </div>
  );
}

function HealthPill({
  health,
  policyStatus,
  onRecheck,
}: {
  health: HealthState;
  policyStatus: PolicyStatus | null;
  onRecheck: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const sfTone: 'ok' | 'warn' | 'bad' =
    health.stockfishUciok === null ? 'warn' : health.stockfishUciok ? 'ok' : 'bad';
  const policyTone: 'ok' | 'warn' | 'bad' | 'idle' =
    health.policyProvider === null
      ? 'idle'
      : health.policyProvider === 'heuristic-fallback'
        ? 'warn'
        : 'ok';
  const overallTone: 'ok' | 'warn' | 'bad' =
    sfTone === 'bad'
      ? 'bad'
      : sfTone === 'warn' || policyTone === 'warn'
        ? 'warn'
        : 'ok';

  const providerLabel =
    health.policyProvider === null
      ? 'checking...'
      : health.policyProvider === 'webgpu'
        ? 'WebGPU'
        : health.policyProvider === 'wasm'
          ? 'WASM'
          : health.policyProvider === 'heuristic-fallback'
            ? 'Heuristic'
            : 'not requested';

  return (
    <div className="hr-health" ref={rootRef}>
      <button
        type="button"
        className="hr-health-pill"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Engine status"
      >
        <span className={`hr-dot ${overallTone}`} />
        <Activity size={11} />
        <span>Status</span>
      </button>
      {open && (
        <div className="hr-health-pop" role="dialog" aria-label="Engine status">
          <div className="hr-health-title">Engine status</div>
          <div className="hr-health-row">
            <span className="hr-health-label">Stockfish 19</span>
            <span className="hr-health-val">
              <span className={`hr-dot ${sfTone}`} />
              {health.stockfishUciok === null
                ? 'checking...'
                : health.stockfishUciok
                  ? 'Ready'
                  : 'Failed'}
            </span>
          </div>
          <div className="hr-health-row">
            <span className="hr-health-label">Human Policy</span>
            <span className="hr-health-val">
              <span className={`hr-dot ${policyTone}`} />
              {policyStatus?.provider === 'webgpu' || policyStatus?.provider === 'wasm'
                ? `${MAIA3_MODELS[policyStatus.modelId].shortLabel} · ${policyStatus.provider === 'webgpu' ? 'WebGPU' : 'WASM'}`
                : providerLabel}
            </span>
          </div>
          <div className="hr-health-row">
            <span className="hr-health-label">Runtime mode</span>
            <span className="hr-health-val">
              <span className={`hr-dot ok`} />
              {health.crossOriginIsolated ? 'Isolated' : 'Standard'}
            </span>
          </div>
          {health.policyProvider === 'heuristic-fallback' && (
            <div className="hr-health-note teal">
              {policyStatus?.cached
                ? 'Loading cached Maia-3 weights.'
                : `Download ${MAIA3_MODELS[policyStatus?.modelId ?? '79m-history'].shortLabel} in Setup for real human-move probabilities.`}
            </div>
          )}
          <div className="hr-health-note" style={{ fontSize: 10, opacity: 0.72 }}>
            Weights: Maia-3 (CSSLab, AGPL-3.0) via bqrio/maia3-onnx.
          </div>
          <button className="ghost-btn sm" onClick={onRecheck} disabled={health.checking}>
            {health.checking ? 'Checking...' : 'Re-check'}
          </button>
        </div>
      )}
    </div>
  );
}

export function HumanReviewView({
  prefs,
  backendOnline = false,
  initialPgn = null,
  modeSwitch,
  onOpenProReview,
  onToast,
  active = true,
}: HumanReviewViewProps) {
  const [pgn, setPgn] = useState(SAMPLE_GAMES[0].pgn);
  const [playerColor, setPlayerColor] = useState<'w' | 'b'>(SAMPLE_GAMES[0].defaultColor);
  const [playerElo, setPlayerElo] = useState(1200);
  const [orientation, setOrientation] = useState<'white' | 'black'>(
    SAMPLE_GAMES[0].defaultColor === 'w' ? 'white' : 'black',
  );
  const [toggles, setToggles] = useState<OverlayToggles>(DEFAULT_TOGGLES);
  const [tab, setTab] = useState<'review' | 'moves' | 'analysis'>('review');
  const [showSetup, setShowSetup] = useState(true);
  const [autoPlaying, setAutoPlaying] = useState(false);

  // Import state (mirrors ImportModal Chess.com + URL + .pgn upload mechanics)
  const [setupSource, setSetupSource] = useState<'chesscom' | 'pgn'>('pgn');
  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem('crl_user') || '';
    } catch {
      return '';
    }
  });
  const [gameUrl, setGameUrl] = useState('');
  const [archives, setArchives] = useState<{ year: string; month: string; label: string }[]>([]);
  const [selectedArchive, setSelectedArchive] = useState('');
  const [importGames, setImportGames] = useState<ChessComGameItem[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState('');

  const [reports, setReports] = useState<Array<PlyReport | undefined>>([]);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [selectedPly, setSelectedPly] = useState(0);
  const [analysisState, setAnalysisState] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recall, setRecall] = useState<RecallState | null>(null);
  const [llmTexts, setLlmTexts] = useState<Record<number, string>>({});
  const [snapKey, setSnapKey] = useState(0);
  const [shareCard, setShareCard] = useState<Omit<ShareCardInput, 'theme'> | null>(null);
  const [health, setHealth] = useState<HealthState>({
    crossOriginIsolated: null,
    stockfishUciok: null,
    policyProvider: null,
    checking: false,
  });
  const [policyStatus, setPolicyStatus] = useState<PolicyStatus | null>(null);
  const [maiaProgress, setMaiaProgress] = useState<PolicyDownloadProgress | null>(null);
  const policyClientRef = useRef<HumanPolicyClient | null>(null);

  useEffect(() => {
    const client = new HumanPolicyClient();
    policyClientRef.current = client;
    setPolicyStatus(client.getStatus());
    const unsubStatus = client.onStatus((st) => {
      if (!aliveRef.current) return;
      setPolicyStatus(st);
      setHealth((prev) => ({ ...prev, policyProvider: st.provider }));
    });
    const unsubProg = client.onProgress((prog) => {
      if (!aliveRef.current) return;
      setMaiaProgress(prog);
    });
    void client.init(6000);
    return () => {
      unsubStatus();
      unsubProg();
      client.dispose();
      policyClientRef.current = null;
    };
  }, []);

  const abortRef = useRef<AbortController | null>(null);
  const aliveRef = useRef(true);
  const selectedPlyRef = useRef(0);
  const analyzedRef = useRef<{ pgn: string; color: 'w' | 'b'; elo: number } | null>(null);
  const activeMoveRef = useRef<HTMLButtonElement | null>(null);
  const lastInitialPgnRef = useRef<string | null>(null);

  // When switching from Pro Engine -> Coach Mode inside Review, share the active game PGN automatically.
  useEffect(() => {
    if (!initialPgn || initialPgn === lastInitialPgnRef.current) return;
    lastInitialPgnRef.current = initialPgn;
    setPgn(initialPgn);
    setReports([]);
    setResult(null);
    setSelectedPly(0);
    selectedPlyRef.current = 0;
    setRecall(null);
    setLlmTexts({});
    setProgress(null);
    setError(null);
    setAutoPlaying(false);
    setAnalysisState('idle');
    setShowSetup(true);
  }, [initialPgn]);

  const parsedPreview = useMemo(() => {
    try {
      return parsePgn(pgn);
    } catch {
      return null;
    }
  }, [pgn]);

  const totalPlies = parsedPreview?.moves.length ?? result?.reports.length ?? 0;

  const lastReadyPly = useMemo(() => {
    let last = 0;
    for (let i = 0; i < reports.length; i++) {
      if (reports[i]) last = i + 1;
    }
    return Math.max(last, parsedPreview?.moves.length ?? 0);
  }, [reports, parsedPreview]);

  const selectedReport =
    selectedPly > 0 && selectedPly <= reports.length ? reports[selectedPly - 1] : undefined;

  const firstReport = reports.find((r): r is PlyReport => Boolean(r));

  const runHealth = useCallback(async () => {
    setHealth((prev) => ({ ...prev, checking: true }));
    try {
      const snapshot = await runHealthCheck();
      if (aliveRef.current) {
        setHealth({ ...snapshot, checking: false });
      }
    } catch {
      if (aliveRef.current) {
        setHealth((prev) => ({ ...prev, checking: false }));
      }
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    const timer = window.setTimeout(() => {
      void runHealth();
    }, 350);
    return () => {
      aliveRef.current = false;
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [runHealth]);

  const pushReport = useCallback((report: PlyReport) => {
    setReports((prev) => {
      const next = [...prev];
      while (next.length < report.ply) next.push(undefined);
      next[report.ply - 1] = report;
      return next;
    });
    if (selectedPlyRef.current === 0) {
      selectedPlyRef.current = 1;
      setSelectedPly(1);
      setTab('review');
    }
  }, []);

  const startAnalysis = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setAnalysisState('running');
    setShowSetup(false);
    setAutoPlaying(false);
    setTab('review');
    setError(null);
    setResult(null);
    setReports([]);
    setSelectedPly(0);
    selectedPlyRef.current = 0;
    setRecall(null);
    setLlmTexts({});
    setProgress({ stage: 'init', pass: 1, completed: 0, total: 0 });

    try {
      let bookFlags: boolean[] | undefined;
      let openings: Array<{ eco: string; name: string } | null> | undefined;
      try {
        const parsedForBook = parsePgn(pgn);
        const bookMap = await loadOpeningsBook();
        const book = classifyGameBook(
          bookMap,
          parsedForBook.moves.map((m) => m.uci),
          parsedForBook.headers.ECO || null,
          parsedForBook.headers.ECOUrl || parsedForBook.headers.Opening || null,
        );
        bookFlags = book.isBook;
        openings = book.ecoAfter;
      } catch {
        // fallback cleanly to analyzer's minimal built-in opening check
      }

      const sharedPolicy = policyClientRef.current;
      const analysis = await analyzeGame({
        pgn,
        playerColor,
        playerElo,
        bookFlags,
        openings,
        signal: controller.signal,
        policyFactory: sharedPolicy
          ? () => ({
              init: () => sharedPolicy.init(15000),
              policy: (fen, elo, legalMoves, historyFens) =>
                sharedPolicy.policy(fen, elo, legalMoves, historyFens),
              onStatus: (listener) => sharedPolicy.onStatus(listener),
              // Keep the warm Maia-3 WebGPU/WASM session alive across reviews.
              dispose: () => {},
            })
          : undefined,
        onPly: (report) => {
          pushReport(report);
        },
        onPlyUpdate: (report) => {
          pushReport(report);
        },
        onProgress: (p) => setProgress(p),
        onHealth: (h) => {
          setHealth((prev) => ({
            ...prev,
            crossOriginIsolated: h.crossOriginIsolated,
            stockfishUciok: h.stockfishUciok,
            policyProvider: h.policyProvider,
          }));
        },
      });
      if (controller.signal.aborted || !aliveRef.current) return;
      analyzedRef.current = { pgn, color: playerColor, elo: playerElo };
      setReports(analysis.reports);
      setResult(analysis);
      if (selectedPlyRef.current === 0) {
        selectedPlyRef.current = Math.min(1, analysis.reports.length);
        setSelectedPly(selectedPlyRef.current);
      }
      setAnalysisState('done');
      setProgress(null);

      for (const turningPoint of analysis.turningPoints.slice(0, 3)) {
        void enhanceCoachText(turningPoint.factPacket).then(({ text, source }) => {
          if (source === 'llm' && !controller.signal.aborted && aliveRef.current) {
            setLlmTexts((prev) => ({ ...prev, [turningPoint.ply]: text }));
          }
        });
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        setAnalysisState('idle');
        setProgress(null);
        return;
      }
      setAnalysisState('error');
      setShowSetup(true);
      setProgress(null);
      setError(err instanceof Error ? err.message : 'Analysis failed');
    }
  }, [pgn, playerColor, playerElo, pushReport]);

  const cancelAnalysis = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    onToast('Analysis cancelled');
  }, [onToast]);

  const loadImportedPgn = useCallback(
    (nextPgn: string, opts?: { color?: 'w' | 'b'; elo?: number; label?: string }) => {
      abortRef.current?.abort();
      setPgn(nextPgn);
      if (opts?.color) {
        setPlayerColor(opts.color);
        setOrientation(opts.color === 'w' ? 'white' : 'black');
      }
      if (typeof opts?.elo === 'number' && Number.isFinite(opts.elo)) {
        const snapped = Math.max(600, Math.min(2400, Math.round(opts.elo / 50) * 50));
        setPlayerElo(snapped);
      }
      setReports([]);
      setResult(null);
      setSelectedPly(0);
      selectedPlyRef.current = 0;
      setRecall(null);
      setLlmTexts({});
      setProgress(null);
      setError(null);
      setAutoPlaying(false);
      setAnalysisState('idle');
      setShowSetup(true);
      if (opts?.label) onToast(opts.label);
    },
    [onToast],
  );

  const rememberUser = (u: string) => {
    setUsername(u);
    try {
      localStorage.setItem('crl_user', u);
    } catch {
      // ignore storage errors
    }
  };

  const fetchMonthGames = async (user: string, year: string, month: string) => {
    setImportLoading(true);
    setImportError('');
    try {
      if (backendOnline) {
        const res = await fetch(`/api/chesscom/${encodeURIComponent(user)}/games/${year}/${month}?limit=40`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Could not load games.');
        setImportGames(data.games || []);
      } else {
        setImportGames(await getChessComMonthlyGames(user, year, month, 40));
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to load monthly games.');
    } finally {
      setImportLoading(false);
    }
  };

  const fetchChessComArchives = async () => {
    const user = username.trim();
    if (!user) return;
    setImportLoading(true);
    setImportError('');
    setImportGames([]);
    try {
      let list: { year: string; month: string; label: string }[] = [];
      if (backendOnline) {
        const res = await fetch(`/api/chesscom/${encodeURIComponent(user)}/archives`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Could not load archives.');
        list = data.archives || [];
      } else {
        list = await getChessComArchives(user);
      }
      setArchives(list);
      if (list.length > 0) {
        setSelectedArchive(list[0].label);
        await fetchMonthGames(user, list[0].year, list[0].month);
      } else {
        setImportError('No public games found for this user.');
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to reach Chess.com API.');
    } finally {
      setImportLoading(false);
    }
  };

  const handleFetchUrl = async () => {
    if (!gameUrl.trim()) return;
    setImportLoading(true);
    setImportError('');
    try {
      let resolvedPgn = '';
      if (backendOnline) {
        const res = await fetch('/api/chesscom/fetch-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: gameUrl.trim(), username: username.trim() || null }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Could not resolve game URL.');
        resolvedPgn = data.pgn;
      } else {
        const data = await fetchChessComPgnByUrl(gameUrl.trim(), username.trim() || null);
        resolvedPgn = data.pgn;
      }
      loadImportedPgn(resolvedPgn, { label: 'Loaded game from URL — click Analyze game' });
      setSetupSource('pgn');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to fetch game URL.');
    } finally {
      setImportLoading(false);
    }
  };

  const handlePickChessComGame = (g: ChessComGameItem) => {
    const u = username.trim().toLowerCase();
    const isBlack = u && g.black.toLowerCase() === u;
    const isWhite = u && g.white.toLowerCase() === u;
    const color: 'w' | 'b' = isBlack ? 'b' : 'w';
    const elo = isBlack ? g.black_rating ?? undefined : isWhite ? g.white_rating ?? undefined : g.white_rating ?? undefined;
    loadImportedPgn(g.pgn, {
      color,
      elo,
      label: `Loaded ${g.white} vs ${g.black}`,
    });
    setSetupSource('pgn');
  };

  const loadSample = useCallback(
    (sample: SampleGame) => {
      loadImportedPgn(sample.pgn, {
        color: sample.defaultColor,
        label: `Loaded sample: ${sample.title}`,
      });
    },
    [loadImportedPgn],
  );

  const goToPly = useCallback(
    (ply: number) => {
      const clamped = Math.max(0, Math.min(lastReadyPly, ply));
      selectedPlyRef.current = clamped;
      setRecall(null);
      setSelectedPly(clamped);
    },
    [lastReadyPly],
  );

  useEffect(() => {
    selectedPlyRef.current = selectedPly;
    activeMoveRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedPly, tab]);

  useEffect(() => {
    if (!autoPlaying || !active || recall) return;
    if (selectedPly >= lastReadyPly) {
      setAutoPlaying(false);
      return;
    }
    const id = window.setTimeout(() => {
      goToPly(selectedPly + 1);
    }, 850);
    return () => window.clearTimeout(id);
  }, [autoPlaying, active, recall, selectedPly, lastReadyPly, goToPly]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (recall) {
        if (event.key === 'Escape') setRecall(null);
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setAutoPlaying(false);
        goToPly(selectedPly - 1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setAutoPlaying(false);
        goToPly(selectedPly + 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setAutoPlaying(false);
        goToPly(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setAutoPlaying(false);
        goToPly(lastReadyPly);
      } else if (event.key === ' ') {
        event.preventDefault();
        setAutoPlaying((v) => !v);
      } else if (event.key.toLowerCase() === 'f') {
        setOrientation((o) => (o === 'white' ? 'black' : 'white'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, goToPly, recall, selectedPly, lastReadyPly]);

  const coachTextFor = useCallback(
    (report: PlyReport) => llmTexts[report.ply] ?? report.coachText,
    [llmTexts],
  );

  const selectedOverlay = useMemo(
    () => (selectedReport ? buildOverlayModel(overlayInput(selectedReport)) : null),
    [selectedReport],
  );

  const recallOverlay = useMemo(
    () => (recall ? buildOverlayModel(overlayInput(recall.report)) : null),
    [recall],
  );

  const visibleModel = useMemo(() => {
    if (recall) {
      if (recall.state === 'question') return null;
      return recallOverlay
        ? applyOverlayToggles(recallOverlay, { cage: true, threats: true, best: true })
        : null;
    }
    return selectedOverlay ? applyOverlayToggles(selectedOverlay, toggles) : null;
  }, [recall, recallOverlay, selectedOverlay, toggles]);

  const boardFen = useMemo(() => {
    if (recall) {
      return recall.state === 'question' ? recall.report.fenBefore : recall.report.fenAfter;
    }
    if (selectedReport) return selectedReport.fenAfter;
    if (parsedPreview && selectedPly > 0 && selectedPly < parsedPreview.fens.length) {
      return parsedPreview.fens[selectedPly];
    }
    if (firstReport) return firstReport.fenBefore;
    if (parsedPreview) return parsedPreview.fens[0] || START_FEN;
    return START_FEN;
  }, [recall, selectedReport, selectedPly, firstReport, parsedPreview]);

  const boardOrientation: 'white' | 'black' = recall
    ? playerColor === 'w'
      ? 'white'
      : 'black'
    : orientation;

  const boardLastMove: [string, string] | null = useMemo(() => {
    if (recall) {
      if (recall.state === 'question') return null;
      return [recall.report.played.from, recall.report.played.to];
    }
    if (selectedReport) return [selectedReport.played.from, selectedReport.played.to];
    const previewMv = selectedPly > 0 ? parsedPreview?.moves[selectedPly - 1] : undefined;
    if (previewMv) return [previewMv.from, previewMv.to];
    return null;
  }, [recall, selectedReport, selectedPly, parsedPreview]);

  const boardBadge: { square: string; cls: MoveClass } | null = useMemo(() => {
    const report = recall ? (recall.state === 'question' ? null : recall.report) : selectedReport;
    if (!report) return null;
    return { square: report.played.to, cls: HR_TO_MOVE_CLASS[report.classification] };
  }, [recall, selectedReport]);

  const epForWhite = useMemo(() => {
    const whiteEP = (report: PlyReport, sideEP: number) => (report.color === 'w' ? sideEP : 1 - sideEP);
    if (recall) {
      const r = recall.report;
      return whiteEP(r, reportEp(r, recall.state === 'question' ? 'epBefore' : 'epAfter'));
    }
    if (selectedReport) return whiteEP(selectedReport, reportEp(selectedReport, 'epAfter'));
    if (firstReport) return whiteEP(firstReport, reportEp(firstReport, 'epBefore'));
    return 0.5;
  }, [recall, selectedReport, firstReport]);

  const handleUserMove = useCallback(
    (from: string, to: string, _isPromo?: boolean) => {
      if (!recall || recall.state !== 'question') return;
      const report = recall.report;
      const chess = new Chess(report.fenBefore);
      let mv;
      try {
        mv = chess.move({ from, to, promotion: 'q' });
      } catch {
        setSnapKey((k) => k + 1);
        setRecall((prev) =>
          prev
            ? {
                ...prev,
                feedback: { kind: 'wrong', text: 'That move is not legal here. Try again.' },
              }
            : prev,
        );
        return;
      }
      const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
      const bestUci = report.humanBestMove?.uci;
      const engineUci = report.engineBestMove?.uci;
      if (uci === bestUci || uci === engineUci) {
        setRecall((prev) =>
          prev
            ? {
                ...prev,
                state: 'solved',
                feedback: {
                  kind: 'solved',
                  text: `${mv.san} keeps the position — that is the move to find.`,
                },
              }
            : prev,
        );
      } else if (uci === report.played.uci) {
        setSnapKey((k) => k + 1);
        setRecall((prev) =>
          prev
            ? {
                ...prev,
                feedback: {
                  kind: 'wrong',
                  text: `${mv.san} is the move from the game; it loses ${report.deltaEP.toFixed(2)} expected points. Try again or reveal the answer.`,
                },
              }
            : prev,
        );
      } else {
        setSnapKey((k) => k + 1);
        setRecall((prev) =>
          prev
            ? {
                ...prev,
                feedback: {
                  kind: 'wrong',
                  text: `${mv.san} is not the target move here. Try again, or reveal the answer.`,
                },
              }
            : prev,
        );
      }
    },
    [recall],
  );

  const openRecall = useCallback((report: PlyReport, tpIndex: number) => {
    setRecall({ report, tpIndex, state: 'question', feedback: null });
    selectedPlyRef.current = report.ply;
    setSelectedPly(report.ply);
    setTab('review');
  }, []);

  const revealRecall = useCallback(() => {
    setRecall((prev) => (prev ? { ...prev, state: 'revealed', feedback: null } : prev));
  }, []);

  const tryAgainRecall = useCallback(() => {
    setRecall((prev) => (prev ? { ...prev, state: 'question', feedback: null } : prev));
  }, []);

  const exitRecall = useCallback(() => {
    setRecall(null);
  }, []);

  const stale = useMemo(() => {
    const analyzed = analyzedRef.current;
    if (!result || !analyzed) return false;
    return (
      analyzed.color !== playerColor || analyzed.elo !== playerElo || analyzed.pgn !== pgn
    );
  }, [result, playerColor, playerElo, pgn]);

  const turningPoints = result?.turningPoints ?? [];
  const currentRecallNext =
    recall && recall.tpIndex + 1 < turningPoints.length ? turningPoints[recall.tpIndex + 1] : null;

  const gameHeaders = parsedPreview?.headers;
  const titleEvent = gameHeaders?.Event || 'Custom game';
  const whiteName = gameHeaders?.White || 'White';
  const blackName = gameHeaders?.Black || 'Black';
  const resultLabel = gameHeaders?.Result || '*';
  const activeSampleId = SAMPLE_GAMES.find((s) => s.pgn.trim() === pgn.trim())?.id;

  const moveRows = useMemo(() => {
    const rows: {
      num: number;
      white?: PlyReport;
      black?: PlyReport;
      whitePreview?: { ply: number; san: string };
      blackPreview?: { ply: number; san: string };
    }[] = [];
    for (let i = 0; i < Math.ceil(totalPlies / 2); i++) {
      const wIdx = i * 2;
      const bIdx = i * 2 + 1;
      const white = reports[wIdx];
      const black = reports[bIdx];
      const wMv = parsedPreview?.moves[wIdx];
      const bMv = parsedPreview?.moves[bIdx];
      rows.push({
        num: i + 1,
        white,
        black,
        whitePreview: wMv ? { ply: wIdx + 1, san: wMv.san } : undefined,
        blackPreview: bMv ? { ply: bIdx + 1, san: bMv.san } : undefined,
      });
    }
    return rows;
  }, [reports, parsedPreview, totalPlies]);

  const hrEvalSnap: EvalSnapshot = useMemo(() => {
    const ep = Math.max(0.005, Math.min(0.995, epForWhite));
    const cp = Math.round(Math.log(ep / (1 - ep)) * 220);
    return {
      cp,
      mate: null,
      wdl_w: null,
      wdl_d: null,
      wdl_l: null,
      ep_white: ep,
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      source: 'stockfish',
    };
  }, [epForWhite]);

  const anyOverlayMode = visibleModel && visibleModel.mode !== 'none' ? OVERLAY_MODE_LABEL[visibleModel.mode] : '';
  const topIsWhite = boardOrientation === 'black';
  const topPlayer = {
    name: topIsWhite ? whiteName : blackName,
    color: (topIsWhite ? 'white' : 'black') as 'white' | 'black',
    isReviewed: (topIsWhite ? 'w' : 'b') === playerColor,
  };
  const botPlayer = {
    name: topIsWhite ? blackName : whiteName,
    color: (topIsWhite ? 'black' : 'white') as 'white' | 'black',
    isReviewed: (topIsWhite ? 'b' : 'w') === playerColor,
  };

  const renderPlayerStrip = (pl: { name: string; color: 'white' | 'black'; isReviewed: boolean }) => (
    <div className="player-strip">
      <div className="player-info">
        <span className={`color-dot ${pl.color}`} />
        <strong>{pl.name}</strong>
        {pl.isReviewed && <span className="elo-tag">({playerElo})</span>}
        {result && pl.isReviewed && (
          <span className="mini-acc">{Math.round(result.accuracy.overall)}%</span>
        )}
      </div>
      <div className="player-info">
        {anyOverlayMode && pl === topPlayer && (
          <span className="hr-overlay-mode">{anyOverlayMode}</span>
        )}
      </div>
    </div>
  );

  const selectedTpIdx = selectedReport ? turningPoints.findIndex((tp) => tp.ply === selectedReport.ply) : -1;
  const showingDesk = !showSetup && (analysisState === 'running' || Boolean(result));

  return (
    <main className="workspace">
      <section className="board-column">
        {renderPlayerStrip(topPlayer)}
        <div className="board-and-eval" style={{ position: 'relative' }}>
          <EvalBar evalSnap={hrEvalSnap} flipped={boardOrientation === 'black'} />
          <ChessBoardView
            fen={boardFen}
            orientation={boardOrientation}
            theme={prefs.theme}
            lastMove={boardLastMove}
            badge={boardBadge}
            showArrows={false}
            interactive={recall?.state === 'question'}
            playerColor={playerColor === 'w' ? 'white' : 'black'}
            onUserMove={handleUserMove}
            showCoords={prefs.showCoords}
            showDests={prefs.showDests}
            animDurationMs={prefs.fastAnim ? 105 : 175}
            snapKey={snapKey}
            overlay={<BoardOverlaySVG model={visibleModel} orientation={boardOrientation} />}
          />
        </div>
        {renderPlayerStrip(botPlayer)}

        <div className="controls-bar">
          <button
            className="ctrl-btn"
            onClick={() => {
              setAutoPlaying(false);
              goToPly(0);
            }}
            disabled={Boolean(recall) || selectedPly <= 0}
            aria-label="First move"
            title="First move (Home)"
          >
            <ChevronFirst size={18} />
          </button>
          <button
            className="ctrl-btn"
            onClick={() => {
              setAutoPlaying(false);
              goToPly(selectedPly - 1);
            }}
            disabled={Boolean(recall) || selectedPly <= 0}
            aria-label="Previous move"
            title="Previous (←)"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            className="ctrl-btn play"
            onClick={() => setAutoPlaying((v) => !v)}
            disabled={Boolean(recall) || lastReadyPly === 0}
            aria-label={autoPlaying ? 'Pause' : 'Auto-play'}
            title="Auto-play (Space)"
          >
            {autoPlaying ? <Pause size={17} /> : <Play size={17} />}
          </button>
          <button
            className="ctrl-btn"
            onClick={() => {
              setAutoPlaying(false);
              goToPly(selectedPly + 1);
            }}
            disabled={Boolean(recall) || selectedPly >= lastReadyPly}
            aria-label="Next move"
            title="Next (→)"
          >
            <ChevronRight size={18} />
          </button>
          <button
            className="ctrl-btn"
            onClick={() => {
              setAutoPlaying(false);
              goToPly(lastReadyPly);
            }}
            disabled={Boolean(recall) || selectedPly >= lastReadyPly}
            aria-label="Last move"
            title="Last (End)"
          >
            <ChevronLast size={18} />
          </button>
          <div className="ctrl-spacer" />
          <div className="hr-layer-chips" role="group" aria-label="Overlay layers">
            {LAYER_CONTROLS.map((layer) => {
              const on = toggles[layer.key];
              return (
                <button
                  key={layer.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setToggles((prev) => ({ ...prev, [layer.key]: !prev[layer.key] }))}
                  className={`hr-layer-chip${on ? ' active' : ''}`}
                >
                  <span
                    className="hr-layer-dot"
                    style={{ backgroundColor: on ? layer.dot : '#5a6272' }}
                  />
                  {layer.label}
                </button>
              );
            })}
          </div>
          <button
            className="ctrl-btn"
            onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
            disabled={Boolean(recall)}
            aria-label="Flip board"
            title="Flip board (F)"
          >
            <FlipVertical2 size={16} />
          </button>
        </div>
      </section>

      <aside className="sidebar">
        {!showingDesk ? (
          <>
            {modeSwitch && <div className="review-mode-bar">{modeSwitch}</div>}
            <div className="hr-setup-card">
              <div className="hr-setup-top">
                <div className="welcome-badge-row">
                  {(['genius', 'brilliant', 'great', 'best', 'blunder'] as const).map((c) => (
                    <ClassIcon key={c} cls={c} size="md" />
                  ))}
                </div>
                <HealthPill health={health} policyStatus={policyStatus} onRecheck={() => void runHealth()} />
              </div>
              <div>
                <h1 className="hr-setup-title">Coach Mode</h1>
                <p className="hr-setup-sub">
                  Plain-English feedback, 3,865 ECO book moves, checkmate cages, and turning-point drills tuned to your rating.
                </p>
              </div>

            <div className="hr-setup">
              <div className="hr-seg2" role="tablist" aria-label="Import source">
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupSource === 'chesscom'}
                  className={setupSource === 'chesscom' ? 'active' : ''}
                  onClick={() => setSetupSource('chesscom')}
                >
                  Chess.com
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupSource === 'pgn'}
                  className={setupSource === 'pgn' ? 'active' : ''}
                  onClick={() => setSetupSource('pgn')}
                >
                  PGN / Samples
                </button>
              </div>

              {setupSource === 'chesscom' ? (
                <div className="hr-import-panel">
                  <div className="chesscom-search-row">
                    <input
                      type="text"
                      placeholder="Chess.com username..."
                      value={username}
                      onChange={(e) => rememberUser(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && void fetchChessComArchives()}
                    />
                    <button
                      className="primary-btn sm"
                      onClick={() => void fetchChessComArchives()}
                      disabled={importLoading || !username.trim()}
                    >
                      <Search size={12} /> {importLoading ? '...' : 'Browse'}
                    </button>
                  </div>
                  <div className="chesscom-search-row">
                    <input
                      type="text"
                      placeholder="Or paste game URL..."
                      value={gameUrl}
                      onChange={(e) => setGameUrl(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && void handleFetchUrl()}
                    />
                    <button
                      className="ghost-btn sm"
                      onClick={() => void handleFetchUrl()}
                      disabled={importLoading || !gameUrl.trim()}
                    >
                      <Link2 size={12} /> Fetch
                    </button>
                  </div>
                  {archives.length > 0 && (
                    <select
                      className="compact-select full"
                      value={selectedArchive}
                      onChange={(e) => {
                        const label = e.target.value;
                        setSelectedArchive(label);
                        const [yr, mo] = label.split('-');
                        void fetchMonthGames(username.trim(), yr, mo);
                      }}
                    >
                      {archives.map((a) => (
                        <option key={a.label} value={a.label}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {importError && <div className="error-banner">{importError}</div>}
                  <div className="hr-import-list">
                    {importGames.map((g, i) => (
                      <button
                        key={`${g.url}-${i}`}
                        type="button"
                        className="game-list-item hr-import-item"
                        onClick={() => handlePickChessComGame(g)}
                      >
                        <div className="game-list-players">
                          <span>
                            <span className="inline-dot white" /> <strong>{g.white}</strong> ({g.white_rating ?? '?'})
                          </span>
                          <span>
                            <span className="inline-dot black" /> <strong>{g.black}</strong> ({g.black_rating ?? '?'})
                          </span>
                        </div>
                        <div className="game-list-meta">
                          <span className="tag">{g.time_class}</span>
                        </div>
                      </button>
                    ))}
                    {!importLoading && importGames.length === 0 && !importError && (
                      <div className="muted-tiny" style={{ padding: '6px 2px' }}>
                        Enter a username to pick any recent Chess.com game — your side and rating fill in automatically.
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="hr-setup-head">
                    <span className="section-title">Game PGN</span>
                    <span className="muted-tiny">
                      {parsedPreview ? `${parsedPreview.moves.length} plies · ${resultLabel}` : 'Unreadable PGN'}
                    </span>
                  </div>
                  <textarea
                    className="pgn-textarea hr-pgn"
                    value={pgn}
                    spellCheck={false}
                    onChange={(e) => {
                      setPgn(e.target.value);
                      setAnalysisState('idle');
                      setError(null);
                    }}
                    placeholder="Paste a PGN here, upload a .pgn file, or pick a sample below."
                  />
                  <div className="row-btns wrap">
                    <label className="ghost-btn sm file-label">
                      <Upload size={12} /> Upload .pgn
                      <input
                        type="file"
                        accept=".pgn,.txt"
                        hidden
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          file.text().then((txt) => loadImportedPgn(txt, { label: `Loaded ${file.name}` }));
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="ghost-btn sm"
                      onClick={() =>
                        loadImportedPgn(OPERA_GAME_PGN, {
                          color: 'w',
                          elo: 1800,
                          label: 'Loaded sample: Opera Game (1858)',
                        })
                      }
                    >
                      Opera Game
                    </button>
                  </div>
                  <div className="hr-sample-list">
                    {SAMPLE_GAMES.map((sample) => (
                      <button
                        key={sample.id}
                        type="button"
                        className={`hr-sample-card${activeSampleId === sample.id ? ' active' : ''}`}
                        onClick={() => loadSample(sample)}
                      >
                        <span className="hr-sample-title">{sample.title}</span>
                        <span className="hr-sample-blurb">{sample.blurb}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="hr-slider-row">
                <span className="section-title">Your rating</span>
                <span className="hr-slider-val">{playerElo}</span>
              </div>
              <input
                type="range"
                className="hr-range"
                min={600}
                max={2400}
                step={50}
                value={playerElo}
                aria-label="Your rating"
                onChange={(e) => setPlayerElo(Number(e.target.value))}
              />
              <div className="hr-seg2">
                {(['w', 'b'] as const).map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-pressed={playerColor === color}
                    className={playerColor === color ? 'active' : ''}
                    onClick={() => {
                      setPlayerColor(color);
                      setOrientation(color === 'w' ? 'white' : 'black');
                    }}
                  >
                    Review {COLOR_NAMES[color]}
                  </button>
                ))}
              </div>
              <div className="maia3-card">
                <div className="maia3-head">
                  <span>Human Policy Model</span>
                  <span className="maia3-badge">
                    {policyStatus?.provider === 'webgpu'
                      ? `${MAIA3_MODELS[policyStatus.modelId].shortLabel} · WebGPU`
                      : policyStatus?.provider === 'wasm'
                        ? `${MAIA3_MODELS[policyStatus.modelId].shortLabel} · WASM`
                        : policyStatus?.loading
                          ? 'Loading…'
                          : policyStatus?.cached
                            ? 'Cached'
                            : 'Not downloaded'}
                  </span>
                </div>
                <select
                  className="maia3-select"
                  value={policyStatus?.modelId ?? '79m-history'}
                  onChange={(e) => {
                    const id = e.target.value as Maia3ModelId;
                    policyClientRef.current?.setModel(id, false);
                  }}
                  disabled={Boolean(policyStatus?.loading)}
                  aria-label="Maia-3 model size"
                >
                  {MAIA3_MODEL_ORDER.map((id) => (
                    <option key={id} value={id}>
                      {MAIA3_MODELS[id].label} ({MAIA3_MODELS[id].sizeLabel})
                    </option>
                  ))}
                </select>
                <div className="maia3-desc">
                  {MAIA3_MODELS[policyStatus?.modelId ?? '79m-history'].description}
                </div>
                {maiaProgress && (
                  <div className="maia3-prog">
                    <div className="maia3-prog-label">
                      {maiaProgress.stage === 'compiling'
                        ? 'Compiling model session…'
                        : `Downloading ${Math.min(100, Math.round((maiaProgress.loaded / Math.max(1, maiaProgress.total)) * 100))}% (${(maiaProgress.loaded / 1_048_576).toFixed(1)} / ${(maiaProgress.total / 1_048_576).toFixed(0)} MB)`}
                    </div>
                    <div className="progress-bar-track" style={{ margin: 0 }}>
                      <div
                        className="progress-bar-fill"
                        style={{
                          width: `${
                            maiaProgress.stage === 'compiling'
                              ? 100
                              : Math.min(100, Math.round((maiaProgress.loaded / Math.max(1, maiaProgress.total)) * 100))
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                )}
                {policyStatus?.error && (
                  <div className="error-banner" style={{ fontSize: 11 }}>{policyStatus.error}</div>
                )}
                {(!policyStatus || (policyStatus.provider === 'heuristic-fallback' && !policyStatus.loading)) && (
                  <button
                    type="button"
                    className="ghost-btn sm"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => policyClientRef.current?.preloadModel(policyStatus?.modelId)}
                  >
                    <Download size={12} /> Download {MAIA3_MODELS[policyStatus?.modelId ?? '79m-history'].shortLabel} ({MAIA3_MODELS[policyStatus?.modelId ?? '79m-history'].sizeLabel}, cached once)
                  </button>
                )}
              </div>
              {error && analysisState === 'error' && (
                <div className="error-banner" role="alert">
                  {error}
                </div>
              )}
              <div className="hr-analyze-row">
                <button
                  className="primary-btn lg"
                  onClick={() => void startAnalysis()}
                  disabled={analysisState === 'running' || !parsedPreview}
                >
                  <Target size={16} />
                  {result ? 'Re-analyze game' : 'Analyze game'}
                </button>
                {result && (
                  <button className="ghost-btn lg" onClick={() => setShowSetup(false)}>
                    Back
                  </button>
                )}
              </div>
              {onOpenProReview && parsedPreview && (
                <button
                  type="button"
                  className="studio-head-link"
                  style={{ alignSelf: 'flex-start', marginTop: 2 }}
                  onClick={() => onOpenProReview(pgn)}
                >
                  Run this game in Pro Engine instead
                </button>
              )}
            </div>
          </div>
          </>
        ) : (
          <>
            {modeSwitch && <div className="review-mode-bar">{modeSwitch}</div>}
            {/* Pinned Coach Bubble Card / Drill Box (mirrors Review tab) */}
            <div className="coach-card">
              {recall ? (
                <div className={`puzzle-box status-${recall.state}`}>
                  <div className="puzzle-head">
                    <Target size={15} />
                    <strong>
                      Drill {recall.tpIndex + 1} / {turningPoints.length} · Move {recall.report.moveNumber}
                    </strong>
                    <button
                      className="ghost-btn sm"
                      style={{ marginLeft: 'auto' }}
                      onClick={exitRecall}
                    >
                      Exit
                    </button>
                  </div>
                  {recall.state === 'question' ? (
                    <>
                      <p className="coach-text">
                        Find a better move for {COLOR_NAMES[playerColor]} than {recall.report.played.san}. Play it on the board.
                      </p>
                      {recall.feedback && (
                        <div className={`hr-feedback ${recall.feedback.kind}`} role="status">
                          {recall.feedback.text}
                        </div>
                      )}
                      <div className="puzzle-actions">
                        <button className="ghost-btn sm" onClick={revealRecall}>
                          Reveal answer
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      {recall.state === 'solved' && recall.feedback && (
                        <div className="hr-feedback solved" role="status">
                          Solved — {recall.feedback.text}
                        </div>
                      )}
                      <div className="hr-answer-grid" style={{ marginTop: 6 }}>
                        <div className="hr-answer-card played">
                          <span>Played</span>
                          <strong>{recall.report.played.san}</strong>
                        </div>
                        <div className="hr-answer-card found">
                          <span>Better move</span>
                          <strong>
                            {recall.report.humanBestMove?.san ?? recall.report.engineBestMove?.san ?? '—'}
                          </strong>
                        </div>
                      </div>
                      <p className="coach-text">{coachTextFor(recall.report)}</p>
                      <div className="puzzle-actions">
                        <button className="ghost-btn sm" onClick={tryAgainRecall}>
                          Try again
                        </button>
                        {currentRecallNext && (
                          <button
                            className="primary-btn sm"
                            onClick={() => openRecall(currentRecallNext, recall.tpIndex + 1)}
                          >
                            Next drill
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="coach-bubble-wrap">
                  <div className="coach-avatar hybrid">HR</div>
                  <div className="coach-bubble-body">
                    <div className="coach-title-row">
                      {selectedReport ? (
                        <>
                          <ClassIcon
                            cls={selectedReport.isBook ? 'book' : HR_TO_MOVE_CLASS[selectedReport.classification]}
                            size="sm"
                          />
                          <span className="coach-move-heading">
                            {selectedReport.moveNumber}
                            {selectedReport.color === 'w' ? '.' : '...'} {selectedReport.played.san}
                          </span>
                          <span className="coach-meta-sub" style={{ marginTop: 0 }}>
                            {selectedReport.isBook
                              ? selectedReport.openingEco || 'Book'
                              : HR_CLASSIFICATION[selectedReport.classification].label}
                          </span>
                        </>
                      ) : (
                        <span className="coach-move-heading">{titleEvent}</span>
                      )}
                      {(selectedReport?.classification === 'genius' ||
                        selectedReport?.classification === 'brilliant') && (
                        <button
                          type="button"
                          className={`share-move-btn ${selectedReport.classification}`}
                          style={{ marginLeft: 'auto' }}
                          onClick={() =>
                            setShareCard({
                              fenAfter: selectedReport.fenAfter,
                              moveNumber: selectedReport.moveNumber,
                              color: selectedReport.color === 'w' ? 'white' : 'black',
                              san: selectedReport.played.san,
                              fromSq: selectedReport.played.from,
                              toSq: selectedReport.played.to,
                              cls: selectedReport.classification as 'genius' | 'brilliant',
                              orientation: boardOrientation,
                              evalLabel: `${Math.round(epForWhite * 100)}% W`,
                              rarityTitle: 'DIFFICULTY',
                              rarityLabel: `${Math.round(selectedReport.difficulty * 100)}%`,
                              modeLabel: 'Coach Mode · Maia-3',
                              playersLine: `${whiteName} vs ${blackName}`,
                              subtitle: `Sharpness ${selectedReport.sharpness.toFixed(2)} · ΔEP ${selectedReport.deltaEP.toFixed(2)}`,
                            })
                          }
                          title="Create shareable PNG card"
                        >
                          <Share2 size={11} /> Share
                        </button>
                      )}
                      <button
                        className="ghost-btn sm"
                        style={
                          selectedReport?.classification === 'genius' ||
                          selectedReport?.classification === 'brilliant'
                            ? undefined
                            : { marginLeft: 'auto' }
                        }
                        onClick={() => setShowSetup(true)}
                        title="Change game, rating, or side"
                      >
                        <FolderOpen size={11} /> New
                      </button>
                    </div>
                    {analysisState === 'running' && progress ? (
                      <div className="hr-progress" style={{ marginTop: 8 }} aria-live="polite">
                        <div className="hr-progress-label">{progressLabel(progress)}</div>
                        <div className="progress-bar-track">
                          <div
                            className="progress-bar-fill"
                            style={{ width: `${progressPercent(progress)}%` }}
                          />
                        </div>
                        <button className="ghost-btn sm" style={{ alignSelf: 'flex-start' }} onClick={cancelAnalysis}>
                          Cancel
                        </button>
                      </div>
                    ) : selectedReport ? (
                      <>
                        <p className="coach-text">{coachTextFor(selectedReport)}</p>
                        <div className="neural-chips-row">
                          <span className="neural-chip">
                            EP {selectedReport.deltaEP >= 0.01 ? `-${selectedReport.deltaEP.toFixed(2)}` : '0.00'}
                          </span>
                          <span className="neural-chip">
                            Difficulty {Math.round(selectedReport.difficulty * 100)}%
                          </span>
                          {selectedReport.pass === 2 && (
                            <span className="neural-chip surprise">Deep-checked</span>
                          )}
                          {selectedReport.isBook && (
                            <span className="neural-chip">Opening book</span>
                          )}
                          {selectedTpIdx >= 0 && (
                            <button
                              className="retry-pill"
                              onClick={() => openRecall(selectedReport, selectedTpIdx)}
                            >
                              <Target size={11} /> Drill move
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <p className="coach-text">
                        {whiteName} vs {blackName}. Press Next or click any move in the sheet.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Clickable Eval Graph */}
            <HrEvalGraph
              reports={reports}
              totalPlies={totalPlies}
              selectedPly={selectedPly}
              onSelectPly={goToPly}
            />

            {/* 3-Tab Segmented Sidebar matching Review */}
            <div className="hr-sidebar-head">
              <div className="sidebar-tabs">
                <button className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}>
                  Review
                </button>
                <button className={tab === 'moves' ? 'active' : ''} onClick={() => setTab('moves')}>
                  Moves
                </button>
                <button className={tab === 'analysis' ? 'active' : ''} onClick={() => setTab('analysis')}>
                  Analysis
                </button>
              </div>
              <HealthPill health={health} policyStatus={policyStatus} onRecheck={() => void runHealth()} />
            </div>

            <div className="sidebar-scroll">
              {tab === 'review' && (
                <div className="summary-panel">
                  {stale && (
                    <div className="hr-stale-note">
                      Rating, side, or PGN changed — open <strong>New</strong> to refresh this review.
                    </div>
                  )}
                  {result ? (
                    <div className="hr-card">
                      <div className="acc-header-card" style={{ background: 'transparent', border: 'none', padding: 0 }}>
                        <div className="acc-col">
                          <span className="acc-player-name">{COLOR_NAMES[result.playerColor]}</span>
                          <div className={`acc-pill ${result.playerColor === 'w' ? 'white-pill' : 'black-pill'}`}>
                            {Math.round(result.accuracy.overall)}%
                          </div>
                          <span className="acc-sub">Difficulty-weighted · {result.playerElo}</span>
                        </div>
                        <div style={{ width: 1, alignSelf: 'stretch', background: 'rgba(255,255,255,0.08)' }} />
                        <div className="hr-phase-chips" style={{ gridTemplateColumns: '1fr', gap: 4 }}>
                          {(
                            [
                              ['Opening', result.accuracy.opening],
                              ['Middlegame', result.accuracy.middlegame],
                              ['Endgame', result.accuracy.endgame],
                            ] as const
                          ).map(([label, value]) => (
                            <div
                              key={label}
                              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, padding: '2px 4px' }}
                            >
                              <span style={{ color: 'var(--text-muted)' }}>{label}</span>
                              <strong className="hr-mono">{value === null ? '—' : `${Math.round(value)}%`}</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                      <p className="hr-diagnosis" style={{ borderTop: '1px solid var(--border)', paddingTop: 9 }}>
                        {result.diagnosis}
                      </p>
                    </div>
                  ) : (
                    <div className="hr-card">
                      <p className="hr-idle-note">
                        Sweeping positions — accuracy and phase breakdown appear once the pass completes.
                      </p>
                    </div>
                  )}

                  <div className="hr-card">
                    <div className="hr-card-head">
                      <span className="section-title">Turning points</span>
                      {result && <span className="muted-tiny">{turningPoints.length} drills</span>}
                    </div>
                    {analysisState === 'running' && !result ? (
                      <p className="hr-idle-note">Collecting turning points as the sweep runs.</p>
                    ) : turningPoints.length === 0 ? (
                      <p className="hr-idle-note">
                        No major blunders or missed tactics to drill in this game.
                      </p>
                    ) : (
                      <div className="hr-tp-list">
                        {turningPoints.map((tp, idx) => (
                          <button
                            key={tp.ply}
                            type="button"
                            className={`hr-tp-btn${recall?.report.ply === tp.ply ? ' active' : ''}`}
                            onClick={() => openRecall(tp, idx)}
                          >
                            <ClassIcon cls={HR_TO_MOVE_CLASS[tp.classification]} size="sm" />
                            <span className="hr-tp-main" style={{ flex: 1 }}>
                              <span className="hr-tp-title">
                                Move {tp.moveNumber}
                                {tp.color === 'w' ? '.' : '...'} {tp.played.san}
                              </span>
                              <span className="hr-tp-sub">
                                {tp.isPlayerMove
                                  ? 'Find a better move'
                                  : `Opponent ${HR_CLASSIFICATION[tp.classification].label.toLowerCase()}`}
                              </span>
                            </span>
                            <span className="muted-tiny">Drill</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'moves' && (
                <div className="moves-table">
                  <div className="moves-head-row">
                    <span className="section-title">Moves ({totalPlies})</span>
                    <span className="muted-tiny">Click any move</span>
                  </div>
                  {moveRows.length === 0 && (
                    <div className="empty-state">Load a PGN to populate the move sheet.</div>
                  )}
                  {moveRows.map((row) => (
                    <div className="moves-row" key={row.num}>
                      <span className="mv-num">{row.num}.</span>
                      {row.white ? (
                        <button
                          ref={selectedPly === row.white.ply ? activeMoveRef : null}
                          className={`mv-cell${selectedPly === row.white.ply ? ' active' : ''}`}
                          onClick={() => goToPly(row.white!.ply)}
                          title={`${row.num}. ${row.white.played.san} — ${HR_CLASSIFICATION[row.white.classification].label}`}
                        >
                          <span className="mv-san">{row.white.played.san}</span>
                          <ClassIcon
                            cls={row.white.isBook ? 'book' : HR_TO_MOVE_CLASS[row.white.classification]}
                            size="xs"
                          />
                        </button>
                      ) : row.whitePreview ? (
                        <button
                          ref={selectedPly === row.whitePreview.ply ? activeMoveRef : null}
                          className={`mv-cell${selectedPly === row.whitePreview.ply ? ' active' : ''}`}
                          onClick={() => goToPly(row.whitePreview!.ply)}
                        >
                          <span className="mv-san hr-mv-pending">{row.whitePreview.san}</span>
                        </button>
                      ) : (
                        <div className={`mv-cell${totalPlies >= row.num * 2 - 1 ? ' static' : ' empty'}`} />
                      )}
                      {row.black ? (
                        <button
                          ref={selectedPly === row.black.ply ? activeMoveRef : null}
                          className={`mv-cell${selectedPly === row.black.ply ? ' active' : ''}`}
                          onClick={() => goToPly(row.black!.ply)}
                          title={`${row.num}... ${row.black.played.san} — ${HR_CLASSIFICATION[row.black.classification].label}`}
                        >
                          <span className="mv-san">{row.black.played.san}</span>
                          <ClassIcon
                            cls={row.black.isBook ? 'book' : HR_TO_MOVE_CLASS[row.black.classification]}
                            size="xs"
                          />
                        </button>
                      ) : row.blackPreview ? (
                        <button
                          ref={selectedPly === row.blackPreview.ply ? activeMoveRef : null}
                          className={`mv-cell${selectedPly === row.blackPreview.ply ? ' active' : ''}`}
                          onClick={() => goToPly(row.blackPreview!.ply)}
                        >
                          <span className="mv-san hr-mv-pending">{row.blackPreview.san}</span>
                        </button>
                      ) : (
                        <div className={`mv-cell${totalPlies >= row.num * 2 ? ' static' : ' empty'}`} />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {tab === 'analysis' && (
                <div className="analysis-panel">
                  {selectedReport ? (
                    <>
                      <div className="hr-card">
                        <div className="hr-metric-grid">
                          <MetricMicro
                            label="EP loss"
                            value={selectedReport.deltaEP.toFixed(2)}
                            color={
                              selectedReport.deltaEP >= 0.2
                                ? '#ff9c99'
                                : selectedReport.deltaEP >= 0.08
                                  ? '#f7c548'
                                  : '#74aa86'
                            }
                            hint="Expected-point drop compared with the best move."
                          />
                          <MetricMicro
                            label="Difficulty"
                            value={`${Math.round(selectedReport.difficulty * 100)}%`}
                            hint="How unlikely the good moves are for a human at this rating."
                          />
                          <MetricMicro
                            label="Sharpness"
                            value={selectedReport.sharpness.toFixed(2)}
                            hint="Gap between the best and second-best move in expected points."
                          />
                        </div>
                        <div className="hr-fact-box">
                          <FactRow
                            label={
                              selectedReport.humanBestMove &&
                              selectedReport.engineBestMove &&
                              selectedReport.humanBestMove.uci !== selectedReport.engineBestMove.uci
                                ? 'Human-accessible best'
                                : 'Best move'
                            }
                            value={selectedReport.humanBestMove?.san ?? selectedReport.engineBestMove?.san ?? '—'}
                            tone="good"
                          />
                          {selectedReport.humanBestMove &&
                            selectedReport.engineBestMove &&
                            selectedReport.humanBestMove.uci !== selectedReport.engineBestMove.uci && (
                              <FactRow label="Engine-only best" value={selectedReport.engineBestMove.san} />
                            )}
                          <FactRow
                            label="Refutation line"
                            value={selectedReport.refutationPV.slice(0, 4).join(' ') || '—'}
                            tone="warn"
                          />
                          <FactRow
                            label="Motifs"
                            value={
                              selectedReport.motifs.length > 0
                                ? selectedReport.motifs.map((m) => MOTIF_LABELS[m]).join(', ')
                                : 'None'
                            }
                          />
                        </div>
                        <FactPacketDetails packet={selectedReport.factPacket} />
                      </div>
                    </>
                  ) : (
                    <div className="hr-card">
                      <p className="hr-idle-note">
                        Select any analyzed move to inspect its best alternative, refutation line, motifs, and fact packet.
                      </p>
                    </div>
                  )}
                  <button className="ghost-btn sm" onClick={() => setShowSetup(true)}>
                    <FolderOpen size={12} /> Change game or rating
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </aside>
      <ShareCardModal
        open={Boolean(shareCard)}
        card={shareCard}
        onClose={() => setShareCard(null)}
        onToast={onToast}
      />
    </main>
  );
}
