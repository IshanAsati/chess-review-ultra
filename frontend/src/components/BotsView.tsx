import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowLeft,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Edit3,
  Flag,
  FlipVertical2,
  Lightbulb,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Swords,
  Trash2,
  Trophy,
  Undo2,
} from 'lucide-react';
import { BotAvatar } from '../bots/BotAvatar';
import {
  buildGamePgn,
  classifyMoveDialogue,
  loadBotRecords,
  pickBotMove,
  quickEvalPosition,
  saveBotResult,
  type BotRecord,
} from '../bots/botEngine';
import {
  BOTS,
  TIER_ORDER,
  loadCustomBots,
  pickBotLine,
  saveCustomBots,
  type BotEngineMode,
  type BotExpression,
  type BotProfile,
  type BotTier,
} from '../bots/botsData';
import { loadOpeningsBook } from '../engine/openings';
import { playGameEventSound, playMoveSound } from '../sound';
import { PIECE_GLYPHS, formatClock, type EvalSnapshot } from '../types';
import { ChessBoardView } from './ChessBoardView';
import { CustomBotModal } from './CustomBotModal';
import { EvalBar } from './EvalBar';
import { PromotionModal } from './PromotionModal';
import type { UserPrefs } from './SettingsModal';

const TIERS: Array<'All' | BotTier> = ['All', ...TIER_ORDER];
const TIER_META: Record<BotTier, { label: string; desc: string }> = {
  Beginner: { label: 'Beginner', desc: '150–780 · Friendly warmups & blundering charm' },
  Club: { label: 'Club', desc: '850–1680 · Gambits, traps & everyday tactics' },
  Master: { label: 'Master', desc: '1750–2500 · Sharp theory & principled play' },
  Chaos: { label: 'Chaos', desc: '2350–2950 · Unhinged personalities & Hikaru' },
  Boss: { label: 'Boss', desc: '2650–3400 · Peak engines & endgame monsters' },
};
const TIME_CONTROLS = [
  { label: 'Unlimited', base: 0, inc: 0, tag: '' },
  { label: '1+0 Bullet', base: 60, inc: 0, tag: '60' },
  { label: '2+1 Bullet', base: 120, inc: 1, tag: '120+1' },
  { label: '3+0 Blitz', base: 180, inc: 0, tag: '180' },
  { label: '3+2 Blitz', base: 180, inc: 2, tag: '180+2' },
  { label: '5+0 Blitz', base: 300, inc: 0, tag: '300' },
  { label: '10+0 Rapid', base: 600, inc: 0, tag: '600' },
  { label: '15+10 Rapid', base: 900, inc: 10, tag: '900+10' },
  { label: '30+0 Classical', base: 1800, inc: 0, tag: '1800' },
];

const START_PRESETS: Array<{ id: string; label: string; fen: string }> = [
  { id: 'std', label: 'Standard Start', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
  { id: 'caro', label: 'Opening: Caro-Kann', fen: 'rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3' },
  { id: 'sicilian', label: 'Opening: Sicilian Defense', fen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2' },
  { id: 'french', label: 'Opening: French Defense', fen: 'rnbqkbnr/ppp2ppp/4p3/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3' },
  { id: 'london', label: 'Opening: London System', fen: 'rnbqkb1r/ppp1pppp/5n2/3p4/3P1B2/5N2/PPP1PPPP/RN1QKB1R b KQkq - 2 3' },
  { id: 'odds_q', label: 'Odds: Bot drops Queen (Q)', fen: 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
  { id: 'odds_r', label: 'Odds: Bot drops Rook (a8)', fen: '1nbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w Kkq - 0 1' },
  { id: 'odds_n', label: 'Odds: Bot drops Knight (b8)', fen: 'r1bqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
  { id: 'odds_b', label: 'Odds: Bot drops Bishop (c8)', fen: 'rn1qkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
  { id: 'odds_2p', label: 'Odds: Bot drops 2 Pawns (f7/g7)', fen: 'rnbqkbnr/ppppp2p/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
];

type LobbyTab = 'characters' | 'custom' | 'engine';

const PIECE_VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const START_COUNTS: Record<'q' | 'r' | 'b' | 'n' | 'p', number> = { q: 1, r: 2, b: 2, n: 2, p: 8 };

function computeCaptures(fen: string) {
  const ch = new Chess(fen);
  const w: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  const b: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  let wm = 0;
  let bm = 0;
  for (const row of ch.board()) {
    for (const p of row) {
      if (!p || p.type === 'k') continue;
      if (p.color === 'w') {
        w[p.type]++;
        wm += PIECE_VAL[p.type];
      } else {
        b[p.type]++;
        bm += PIECE_VAL[p.type];
      }
    }
  }
  const capW: string[] = [];
  const capB: string[] = [];
  (['q', 'r', 'b', 'n', 'p'] as const).forEach((t) => {
    for (let i = 0; i < Math.max(0, START_COUNTS[t] - b[t]); i++) capW.push(t);
    for (let i = 0; i < Math.max(0, START_COUNTS[t] - w[t]); i++) capB.push(t);
  });
  return { capW, capB, diff: wm - bm };
}

function replayToPly(ucis: string[], ply: number, startFen?: string): { fen: string; lastMove: [string, string] | null } {
  const ch = startFen ? new Chess(startFen) : new Chess();
  let last: [string, string] | null = null;
  const limit = Math.max(0, Math.min(ucis.length, ply));
  for (let i = 0; i < limit; i++) {
    const u = ucis[i];
    const mv = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
    if (mv) last = [mv.from, mv.to];
  }
  return { fen: ch.fen(), lastMove: last };
}

interface Props {
  initialBotId?: string | null;
  prefs: UserPrefs;
  onReviewGame: (pgn: string) => void;
  onToast: (msg: string) => void;
}

export const BotsView: React.FC<Props> = ({ initialBotId, prefs, onReviewGame, onToast }) => {
  const [lobbyTab, setLobbyTab] = useState<LobbyTab>('characters');
  const [customBots, setCustomBots] = useState<BotProfile[]>(() => loadCustomBots());
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [editingBot, setEditingBot] = useState<BotProfile | null>(null);

  const [tier, setTier] = useState<'All' | BotTier>('All');
  const [sortMode, setSortMode] = useState<'tier' | 'rating'>('tier');
  const [query, setQuery] = useState('');
  const [selectedBot, setSelectedBot] = useState<BotProfile>(
    () => BOTS.find((b) => b.id === initialBotId) || BOTS.find((b) => b.id === 'hikaru') || BOTS[0]
  );
  const [sideChoice, setSideChoice] = useState<'white' | 'black' | 'random'>('white');
  const [tcIdx, setTcIdx] = useState(0);
  const [showEval, setShowEval] = useState(true);
  const [showEngineStats, setShowEngineStats] = useState(true);
  const [records, setRecords] = useState<Record<string, BotRecord>>(() => loadBotRecords());
  const [bookMap, setBookMap] = useState<Record<string, [string, string]>>({});

  // Direct Engine Arena settings
  const [engCore, setEngCore] = useState<BotEngineMode>('sf-elo');
  const [engUciElo, setEngUciElo] = useState(1600);
  const [engSkill, setEngSkill] = useState(10);
  const [engDepth, setEngDepth] = useState(10);
  const [engNodes, setEngNodes] = useState(150000);
  const [engMovetime, setEngMovetime] = useState(0);
  const [engBlunder, setEngBlunder] = useState(0);
  const [engTemp, setEngTemp] = useState(0);
  const [engLc0Temp, setEngLc0Temp] = useState(0.25);
  const [startPresetId, setStartPresetId] = useState('std');
  const [customFenInput, setCustomFenInput] = useState('');
  const [activeStartFen, setActiveStartFen] = useState<string | undefined>(undefined);
  const [lastEngineMeta, setLastEngineMeta] = useState<{ depth?: number; nodes?: number; nps?: number; source?: string } | null>(null);

  // Match state
  const [playing, setPlaying] = useState(false);
  const [playerColor, setPlayerColor] = useState<'white' | 'black'>('white');
  const [flipped, setFlipped] = useState(false);
  const [movesUci, setMovesUci] = useState<string[]>([]);
  const [sanMoves, setSanMoves] = useState<string[]>([]);
  const [viewPly, setViewPly] = useState(0);
  const [hintArrow, setHintArrow] = useState<[string, string] | null>(null);
  const [botThinking, setBotThinking] = useState(false);
  const [evalSnap, setEvalSnap] = useState<EvalSnapshot>({
    cp: 20, mate: null, wdl_w: null, wdl_d: null, wdl_l: null, ep_white: 0.52, depth: 0, seldepth: 0, nodes: 0, nps: 0, source: 'stockfish',
  });
  const [dialogue, setDialogue] = useState('');
  const [expression, setExpression] = useState<BotExpression>('neutral');
  const [msgKey, setMsgKey] = useState(0);
  const [gameOver, setGameOver] = useState<{ title: string; subtitle: string; result: string; outcome: 'w' | 'l' | 'd' } | null>(null);
  const [wTime, setWTime] = useState(0);
  const [bTime, setBTime] = useState(0);
  const [confirmResign, setConfirmResign] = useState(false);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const [snapKey, setSnapKey] = useState(0);
  const [clearShapesKey, setClearShapesKey] = useState(0);
  const [liveOpening, setLiveOpening] = useState<string | null>(null);

  const usedLinesRef = useRef<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const lastEpRef = useRef<number | null>(0.5);
  const premoveRef = useRef<{ orig: string; dest: string } | null>(null);
  const movesEndRef = useRef<HTMLDivElement | null>(null);
  const activeMoveRef = useRef<HTMLButtonElement | null>(null);
  const lowTimeWarnedRef = useRef(false);
  const executePlayerMoveRef = useRef<
    (
      from: string,
      to: string,
      promo?: 'q' | 'r' | 'b' | 'n',
      opts?: { force?: boolean; fenOverride?: string; ucisOverride?: string[]; sansOverride?: string[] }
    ) => void
  >(() => {});

  useEffect(() => {
    loadOpeningsBook().then(setBookMap).catch(() => null);
  }, []);

  useEffect(() => {
    if (initialBotId) {
      const b = BOTS.find((x) => x.id === initialBotId);
      if (b) setSelectedBot(b);
    }
  }, [initialBotId]);

  // Keep active move visible in move list
  useEffect(() => {
    activeMoveRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [viewPly, sanMoves.length]);

  const { fen: viewFen, lastMove: viewLastMove } = useMemo(
    () => replayToPly(movesUci, viewPly, activeStartFen),
    [movesUci, viewPly, activeStartFen]
  );
  const isAtLive = viewPly === movesUci.length;

  // Update live opening name from bundled ECO book
  useEffect(() => {
    if (!playing || movesUci.length === 0) {
      setLiveOpening(null);
      return;
    }
    const ch = new Chess();
    let best: string | null = null;
    for (const u of movesUci) {
      try {
        ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      } catch {
        break;
      }
      const key = ch.fen().split(' ').slice(0, 4).join(' ');
      if (bookMap[key]) best = `${bookMap[key][0]} · ${bookMap[key][1]}`;
    }
    setLiveOpening(best);
  }, [playing, movesUci, bookMap]);

  const speak = useCallback((bot: BotProfile, event: Parameters<typeof pickBotLine>[1], expr: BotExpression) => {
    setDialogue(pickBotLine(bot, event, usedLinesRef.current));
    setExpression(expr);
    setMsgKey((k) => k + 1);
  }, []);

  const finishGame = useCallback(
    (bot: BotProfile, result: string, outcome: 'w' | 'l' | 'd', title: string, subtitle: string) => {
      abortRef.current?.abort();
      premoveRef.current = null;
      setBotThinking(false);
      setConfirmResign(false);
      setGameOver({ title, subtitle, result, outcome });
      setRecords(saveBotResult(bot.id, outcome));
      playGameEventSound(outcome === 'w' ? 'win' : outcome === 'l' ? 'loss' : 'draw', prefs.muted);
      if (outcome === 'w') speak(bot, 'playerWin', 'shocked');
      else if (outcome === 'l') speak(bot, 'botWin', 'smug');
      else speak(bot, 'draw', 'neutral');
    },
    [speak, prefs.muted]
  );

  const triggerBotTurn = useCallback(
    async (bot: BotProfile, currentUcis: string[], currentSans: string[], pColor: 'white' | 'black', tcInc: number, startFen?: string) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setBotThinking(true);
      setHintArrow(null);

      try {
        const t0 = performance.now();
        const choice = await pickBotMove(bot, currentUcis, ctrl.signal, startFen);
        setLastEngineMeta({ depth: choice.depth, nodes: choice.nodes, nps: choice.nps, source: choice.source });
        const [minMs, maxMs] = bot.strength.thinkMs;
        const waitTarget = minMs + Math.random() * (maxMs - minMs);
        const remain = waitTarget - (performance.now() - t0);
        if (remain > 0) await new Promise((r) => setTimeout(r, remain));
        if (ctrl.signal.aborted) return;

        const ch = startFen ? new Chess(startFen) : new Chess();
        for (const u of currentUcis) ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
        const mv = ch.move({ from: choice.uci.slice(0, 2), to: choice.uci.slice(2, 4), promotion: choice.uci[4] || undefined });
        if (!mv) return;

        const nextUcis = [...currentUcis, choice.uci];
        const nextSans = [...currentSans, mv.san];
        const nextFen = ch.fen();

        setMovesUci(nextUcis);
        setSanMoves(nextSans);
        setViewPly((vp) => (vp === currentUcis.length ? nextUcis.length : vp));
        playMoveSound(
          {
            isCapture: Boolean(mv.captured),
            isCheck: mv.san.includes('+') || mv.san.includes('#'),
            isCastle: mv.flags.includes('k') || mv.flags.includes('q'),
            isPromo: Boolean(mv.promotion),
            isOpponent: true,
          },
          prefs.muted
        );

        if (tcInc > 0) {
          if (pColor === 'white') setBTime((t) => t + tcInc);
          else setWTime((t) => t + tcInc);
        }

        const prevEp = lastEpRef.current;
        const botIsWhite = pColor === 'black';
        const epLossBot =
          prevEp === null
            ? 0
            : botIsWhite
            ? Math.max(0, prevEp - choice.epWhite)
            : Math.max(0, choice.epWhite - prevEp);
        lastEpRef.current = choice.epWhite;
        setEvalSnap((prev) => ({ ...prev, cp: choice.evalCpWhite, mate: choice.mateWhite, ep_white: choice.epWhite }));

        const isMate = ch.isCheckmate();
        const isDraw = ch.isDraw() || ch.isStalemate() || ch.isThreefoldRepetition() || ch.isInsufficientMaterial();
        const ev = classifyMoveDialogue({
          mv,
          fenAfter: nextFen,
          moverIsPlayer: false,
          ply: nextUcis.length,
          epLossMover: epLossBot,
          isCheckmate: isMate,
          isDraw,
        });

        if (isMate) {
          finishGame(bot, botIsWhite ? '1-0' : '0-1', 'l', `${bot.name} wins!`, 'Checkmate');
          return;
        }
        if (isDraw) {
          finishGame(bot, '1/2-1/2', 'd', 'Draw!', ch.isStalemate() ? 'Stalemate' : 'Game drawn');
          return;
        }
        if (ev.event !== 'quiet' || Math.random() < 0.55) {
          speak(bot, ev.event, ev.expression);
        }

        // Execute queued Chess.com-style premove automatically if still legal!
        const pm = premoveRef.current;
        if (pm) {
          premoveRef.current = null;
          setClearShapesKey((k) => k + 1);
          try {
            const test = new Chess(nextFen);
            const ok = test.move({ from: pm.orig, to: pm.dest, promotion: 'q' });
            if (ok) {
              setBotThinking(false);
              window.setTimeout(
                () =>
                  executePlayerMoveRef.current(pm.orig, pm.dest, ok.promotion ? 'q' : undefined, {
                    force: true,
                    fenOverride: nextFen,
                    ucisOverride: nextUcis,
                    sansOverride: nextSans,
                  }),
                40
              );
              return;
            }
          } catch {
            // premove illegal now — quietly discard
          }
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          console.error('Bot move error:', err);
        }
      } finally {
        setBotThinking(false);
      }
    },
    [prefs.muted, speak, finishGame]
  );

  const startMatch = useCallback(
    (botOverride?: BotProfile, startFenOverride?: string) => {
      const bot = botOverride || selectedBot;
      let resolvedFen = startFenOverride;
      if (!resolvedFen && customFenInput.trim()) {
        try {
          new Chess(customFenInput.trim());
          resolvedFen = customFenInput.trim();
        } catch {
          onToast('Invalid custom FEN — using standard start.');
          resolvedFen = undefined;
        }
      } else if (!resolvedFen && startPresetId !== 'std') {
        const preset = START_PRESETS.find((p) => p.id === startPresetId);
        if (preset) resolvedFen = preset.fen;
      }

      setSelectedBot(bot);
      setActiveStartFen(resolvedFen);
      setLastEngineMeta(null);
      abortRef.current?.abort();
      premoveRef.current = null;
      usedLinesRef.current = new Set();
      lowTimeWarnedRef.current = false;

      const pColor: 'white' | 'black' =
        sideChoice === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : sideChoice;
      const tc = TIME_CONTROLS[tcIdx];

      setPlayerColor(pColor);
      setFlipped(pColor === 'black');
      setMovesUci([]);
      setSanMoves([]);
      setViewPly(0);
      setHintArrow(null);
      setGameOver(null);
      setConfirmResign(false);
      setPendingPromo(null);
      setWTime(tc.base);
      setBTime(tc.base);
      lastEpRef.current = resolvedFen ? null : 0.52;
      setEvalSnap({ cp: 20, mate: null, wdl_w: null, wdl_d: null, wdl_l: null, ep_white: 0.52, depth: 0, seldepth: 0, nodes: 0, nps: 0, source: 'stockfish' });
      setPlaying(true);
      playGameEventSound('start', prefs.muted);
      speak(bot, 'gameStart', 'neutral');

      const startTurnIsWhite = resolvedFen ? resolvedFen.split(' ')[1] !== 'b' : true;
      const botGoesFirst = (pColor === 'black' && startTurnIsWhite) || (pColor === 'white' && !startTurnIsWhite);
      if (botGoesFirst) {
        window.setTimeout(() => triggerBotTurn(bot, [], [], pColor, tc.inc, resolvedFen), 320);
      }
    },
    [selectedBot, sideChoice, tcIdx, customFenInput, startPresetId, prefs.muted, speak, triggerBotTurn, onToast]
  );

  const launchDirectEngineMatch = () => {
    const label =
      engCore === 'sf-elo'
        ? `Stockfish 19 (${engUciElo} Elo)`
        : engCore === 'sf-skill'
        ? `Stockfish 19 (Skill ${engSkill})`
        : engCore === 'lc0'
        ? `Lc0 791556 (T=${engLc0Temp.toFixed(2)})`
        : engCore === 'hybrid'
        ? `Hybrid SF19 + Lc0`
        : `Stockfish 19 (Custom)`;
    const displayElo =
      engCore === 'sf-elo'
        ? engUciElo
        : engCore === 'lc0'
        ? Math.max(1500, Math.round(3100 - engLc0Temp * 1100))
        : engCore === 'hybrid'
        ? 3200
        : Math.max(400, Math.min(3500, 600 + engSkill * 140));
    const arenaBot: BotProfile = {
      id: `engine-arena-${engCore}`,
      name: label,
      title: engCore === 'lc0' ? 'NN' : engCore === 'hybrid' ? 'HYB' : 'SF19',
      rating: displayElo,
      tier: 'Boss',
      style: engMovetime > 0 ? `${engMovetime}ms / move` : `Depth ${engDepth}`,
      tagline: 'Direct engine match with your custom strength parameters.',
      strength: {
        engineMode: engCore,
        skill: engSkill,
        uciElo: engCore === 'sf-elo' ? engUciElo : undefined,
        depth: engDepth,
        nodes: engCore === 'sf-custom' ? engNodes : undefined,
        movetime: engCore === 'sf-custom' && engMovetime > 0 ? engMovetime : undefined,
        lc0Temp: engCore === 'lc0' ? engLc0Temp : undefined,
        multipv: engCore === 'sf-elo' ? 1 : 3,
        blunderRate: engCore === 'sf-elo' ? 0 : engBlunder,
        temp: engCore === 'sf-elo' ? 0 : engTemp,
        thinkMs: [120, 260],
      },
      avatar: {
        kind: engCore === 'lc0' ? 'cyborg' : engCore === 'hybrid' ? 'hydra' : 'omega',
        bg1: engCore === 'lc0' ? '#7209b7' : '#0f2027',
        bg2: '#05080a',
        accent: engCore === 'lc0' ? '#4cc9f0' : engCore === 'hybrid' ? '#26f0df' : '#ff3864',
        skin: '#141418',
        hair: '#4cc9f0',
        outfit: '#0b0c10',
      },
      lines: {
        gameStart: [`Direct engine ready: ${label}. Good luck!`],
        botCheck: ['Check.'],
        botWin: ['Game over — review the game to see the turning points!'],
        playerWin: ['Impressive! You defeated this custom engine configuration!'],
      },
    };
    startMatch(arenaBot);
  };

  const handleSaveCustomBot = (bot: BotProfile) => {
    const exists = customBots.some((x) => x.id === bot.id);
    const next = exists ? customBots.map((x) => (x.id === bot.id ? bot : x)) : [bot, ...customBots];
    setCustomBots(next);
    saveCustomBots(next);
    setSelectedBot(bot);
    setLobbyTab('custom');
    onToast(exists ? `Saved changes to "${bot.name}"` : `Created custom bot "${bot.name}"!`);
  };

  const handleDeleteCustomBot = (id: string) => {
    const next = customBots.filter((x) => x.id !== id);
    setCustomBots(next);
    saveCustomBots(next);
    if (selectedBot.id === id) setSelectedBot(BOTS[0]);
    onToast('Custom bot deleted');
  };

  const tc = TIME_CONTROLS[tcIdx];
  const liveFen = useMemo(() => replayToPly(movesUci, movesUci.length, activeStartFen).fen, [movesUci, activeStartFen]);

  // Live countdown clock with low-time wooden tick warning at 10s
  useEffect(() => {
    if (!playing || gameOver || tc.base === 0) return;
    const ch = new Chess(liveFen);
    const turnColor = ch.turn() === 'w' ? 'white' : 'black';
    const timer = window.setInterval(() => {
      if (turnColor === 'white') {
        setWTime((t) => {
          if (playerColor === 'white' && t === 11 && !lowTimeWarnedRef.current) {
            lowTimeWarnedRef.current = true;
            playGameEventSound('lowTime', prefs.muted);
          }
          if (t <= 1) {
            const pWon = playerColor === 'black';
            finishGame(selectedBot, '0-1', pWon ? 'w' : 'l', pWon ? 'You win on time!' : `${selectedBot.name} wins on time!`, 'Timeout');
            return 0;
          }
          return t - 1;
        });
      } else {
        setBTime((t) => {
          if (playerColor === 'black' && t === 11 && !lowTimeWarnedRef.current) {
            lowTimeWarnedRef.current = true;
            playGameEventSound('lowTime', prefs.muted);
          }
          if (t <= 1) {
            const pWon = playerColor === 'white';
            finishGame(selectedBot, '1-0', pWon ? 'w' : 'l', pWon ? 'You win on time!' : `${selectedBot.name} wins on time!`, 'Timeout');
            return 0;
          }
          return t - 1;
        });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [playing, gameOver, liveFen, tc.base, playerColor, selectedBot, prefs.muted, finishGame]);

  const executePlayerMove = useCallback(
    async (
      from: string,
      to: string,
      promo?: 'q' | 'r' | 'b' | 'n',
      opts?: { force?: boolean; fenOverride?: string; ucisOverride?: string[]; sansOverride?: string[] }
    ) => {
      if (!playing || gameOver || (!opts?.force && botThinking)) return;
      const baseFen = opts?.fenOverride || liveFen;
      const baseUcis = opts?.ucisOverride || movesUci;
      const baseSans = opts?.sansOverride || sanMoves;
      const ch = new Chess(baseFen);
      const turnColor = ch.turn() === 'w' ? 'white' : 'black';
      if (turnColor !== playerColor) return;

      let mv;
      try {
        mv = ch.move({ from, to, promotion: promo });
      } catch {
        playGameEventSound('illegal', prefs.muted);
        return;
      }
      if (!mv) return;

      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      const nextUcis = [...baseUcis, uci];
      const nextSans = [...baseSans, mv.san];
      const nextFen = ch.fen();

      setMovesUci(nextUcis);
      setSanMoves(nextSans);
      setViewPly(nextUcis.length);
      setHintArrow(null);
      setPendingPromo(null);
      setConfirmResign(false);
      playMoveSound(
        {
          isCapture: Boolean(mv.captured),
          isCheck: mv.san.includes('+') || mv.san.includes('#'),
          isCastle: mv.flags.includes('k') || mv.flags.includes('q'),
          isPromo: Boolean(mv.promotion),
          isOpponent: false,
        },
        prefs.muted
      );

      if (tc.inc > 0) {
        if (playerColor === 'white') setWTime((t) => t + tc.inc);
        else setBTime((t) => t + tc.inc);
      }

      const isMate = ch.isCheckmate();
      const isDraw = ch.isDraw() || ch.isStalemate() || ch.isThreefoldRepetition() || ch.isInsufficientMaterial();

      if (isMate) {
        finishGame(selectedBot, playerColor === 'white' ? '1-0' : '0-1', 'w', 'You Win!', 'Checkmate!');
        return;
      }
      if (isDraw) {
        finishGame(selectedBot, '1/2-1/2', 'd', 'Draw!', ch.isStalemate() ? 'Stalemate' : 'Game drawn');
        return;
      }

      const prevEp = lastEpRef.current;
      const quick = await quickEvalPosition(nextUcis, activeStartFen);
      const epLossPlayer =
        prevEp === null
          ? 0
          : playerColor === 'white'
          ? Math.max(0, prevEp - quick.epWhite)
          : Math.max(0, quick.epWhite - prevEp);
      lastEpRef.current = quick.epWhite;
      setEvalSnap((prev) => ({ ...prev, cp: quick.cpWhite, mate: quick.mateWhite, ep_white: quick.epWhite }));

      const reaction = classifyMoveDialogue({
        mv,
        fenAfter: nextFen,
        moverIsPlayer: true,
        ply: nextUcis.length,
        epLossMover: epLossPlayer,
        isCheckmate: false,
        isDraw: false,
      });
      if (['playerQueenBlunder', 'playerMajorBlunder', 'playerBlunder', 'playerCheck', 'playerCapture', 'playerBrilliant', 'castle'].includes(reaction.event)) {
        speak(selectedBot, reaction.event, reaction.expression);
      }

      triggerBotTurn(selectedBot, nextUcis, nextSans, playerColor, tc.inc, activeStartFen);
    },
    [playing, gameOver, botThinking, liveFen, playerColor, movesUci, sanMoves, activeStartFen, tc.inc, prefs.muted, selectedBot, finishGame, speak, triggerBotTurn]
  );

  executePlayerMoveRef.current = executePlayerMove;

  const handleBoardMove = (from: string, to: string, isPromo?: boolean) => {
    if (!isAtLive) {
      setViewPly(movesUci.length);
      return;
    }
    if (isPromo && !prefs.autoQueen) {
      setPendingPromo({ from, to });
      return;
    }
    executePlayerMove(from, to, isPromo ? 'q' : undefined);
  };

  const handleHint = useCallback(async () => {
    if (!playing || gameOver || botThinking || !isAtLive) return;
    const q = await quickEvalPosition(movesUci, activeStartFen);
    if (q.bestUci) {
      setHintArrow([q.bestUci.slice(0, 2), q.bestUci.slice(2, 4)]);
      onToast('Hint arrow shown');
    }
  }, [playing, gameOver, botThinking, isAtLive, movesUci, activeStartFen, onToast]);

  const handleTakeback = useCallback(() => {
    if (!playing || gameOver || movesUci.length === 0) return;
    abortRef.current?.abort();
    premoveRef.current = null;
    setBotThinking(false);
    const liveCh = new Chess(liveFen);
    const popCount = movesUci.length >= 2 && liveCh.turn() === (playerColor === 'white' ? 'w' : 'b') ? 2 : 1;
    const nextUcis = movesUci.slice(0, Math.max(0, movesUci.length - popCount));
    setMovesUci(nextUcis);
    setSanMoves(sanMoves.slice(0, nextUcis.length));
    setViewPly(nextUcis.length);
    setHintArrow(null);
    onToast('Took back last turn');
  }, [playing, gameOver, movesUci, sanMoves, liveFen, playerColor, onToast]);

  const handleResignClick = () => {
    if (!playing || gameOver) return;
    if (!confirmResign) {
      setConfirmResign(true);
      window.setTimeout(() => setConfirmResign(false), 3500);
      return;
    }
    finishGame(selectedBot, playerColor === 'white' ? '0-1' : '1-0', 'l', `${selectedBot.name} wins`, 'You resigned');
    speak(selectedBot, 'resign', 'smug');
  };

  const currentPgn = useMemo(
    () =>
      buildGamePgn({
        whiteName: playerColor === 'white' ? 'You' : selectedBot.name,
        whiteElo: playerColor === 'white' ? 1200 : selectedBot.rating,
        blackName: playerColor === 'black' ? 'You' : selectedBot.name,
        blackElo: playerColor === 'black' ? 1200 : selectedBot.rating,
        result: gameOver?.result || '*',
        timeControl: tc.tag,
        sanMoves,
        startFen: activeStartFen,
      }),
    [playerColor, selectedBot, gameOver, tc.tag, sanMoves, activeStartFen]
  );

  const stepPly = useCallback(
    (target: number) => {
      const clamped = Math.max(0, Math.min(movesUci.length, target));
      setViewPly((prev) => {
        if (clamped !== prev && clamped > 0) {
          const san = sanMoves[clamped - 1] || '';
          playMoveSound(
            {
              isCapture: san.includes('x'),
              isCheck: san.includes('+') || san.includes('#'),
              isCastle: san.startsWith('O-O'),
              isPromo: san.includes('='),
              isOpponent: (clamped - 1) % 2 === (playerColor === 'white' ? 1 : 0),
            },
            prefs.muted
          );
        }
        return clamped;
      });
    },
    [movesUci.length, sanMoves, playerColor, prefs.muted]
  );

  // Full Chess.com keyboard shortcuts during live bot matches & post-game replay!
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepPly(viewPly - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepPly(viewPly + 1); }
      else if (e.key === 'Home' || e.key === 'ArrowUp') { e.preventDefault(); stepPly(0); }
      else if (e.key === 'End' || e.key === 'ArrowDown') { e.preventDefault(); stepPly(movesUci.length); }
      else if (e.key.toLowerCase() === 'f') setFlipped((v) => !v);
      else if (e.key.toLowerCase() === 'h') handleHint();
      else if (e.key.toLowerCase() === 'e') setShowEval((v) => !v);
      else if (e.key.toLowerCase() === 'z' || e.key === 'Backspace') { e.preventDefault(); handleTakeback(); }
      else if (e.key === 'Escape') {
        setPendingPromo(null);
        premoveRef.current = null;
        setClearShapesKey((k) => k + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing, viewPly, movesUci.length, stepPly, handleHint, handleTakeback]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const copyText = async (txt: string, label: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      onToast(`${label} copied!`);
    } catch {
      onToast(`Could not copy ${label}`);
    }
  };

  const tierCounts = useMemo(() => {
    const counts: Record<string, number> = { All: BOTS.length };
    for (const b of BOTS) counts[b.tier] = (counts[b.tier] || 0) + 1;
    return counts;
  }, []);

  const filteredBots = useMemo(() => {
    const q = query.trim().toLowerCase();
    return BOTS.filter((b) => {
      if (tier !== 'All' && b.tier !== tier) return false;
      if (!q) return true;
      return b.name.toLowerCase().includes(q) || b.style.toLowerCase().includes(q) || b.tagline.toLowerCase().includes(q);
    }).sort((a, b) => a.rating - b.rating || a.name.localeCompare(b.name));
  }, [tier, query]);

  const groupedBots = useMemo(
    () =>
      TIER_ORDER.map((t) => ({
        tier: t,
        bots: filteredBots.filter((b) => b.tier === t),
      })).filter((g) => g.bots.length > 0),
    [filteredBots]
  );

  const caps = useMemo(() => computeCaptures(viewFen), [viewFen]);
  const moveRows = useMemo(() => {
    const rows: Array<{ num: number; w?: { san: string; ply: number }; b?: { san: string; ply: number } }> = [];
    for (let i = 0; i < sanMoves.length; i += 2) {
      rows.push({
        num: i / 2 + 1,
        w: { san: sanMoves[i], ply: i + 1 },
        b: sanMoves[i + 1] ? { san: sanMoves[i + 1], ply: i + 2 } : undefined,
      });
    }
    return rows;
  }, [sanMoves]);

  if (!playing) {
    const displayedBots = lobbyTab === 'custom'
      ? [...customBots].sort((a, b) => a.rating - b.rating || a.name.localeCompare(b.name))
      : filteredBots;

    const renderBotCard = (bot: BotProfile) => {
      const rec = records[bot.id];
      const isSelected = selectedBot.id === bot.id;
      return (
        <button
          key={bot.id}
          className={`bot-card ${isSelected ? 'selected' : ''} ${bot.id === 'hikaru' ? 'hikaru-glow' : ''}`}
          onClick={() => setSelectedBot(bot)}
          onDoubleClick={() => startMatch(bot)}
        >
          <div className="bot-card-top">
            <BotAvatar bot={bot} size={52} expression={bot.id === 'hikaru' ? 'smug' : 'neutral'} />
            <div className="bot-card-meta">
              <div className="bot-name-row">
                {bot.title && <span className="bot-title-badge">{bot.title}</span>}
                <strong>{bot.name}</strong>
              </div>
              <div className="bot-rating-row">
                <span className="rating-pill">{bot.rating}</span>
                <span className={`tier-dot tier-${bot.tier.toLowerCase()}`}>{bot.tier}</span>
              </div>
            </div>
          </div>
          <div className="bot-card-style">{bot.style}</div>
          {rec && (
            <div className="bot-card-record">
              <Trophy size={11} /> {rec.w}W · {rec.d}D · {rec.l}L
            </div>
          )}
        </button>
      );
    };

    return (
      <div className="bots-lobby">
        <div className="lobby-header">
          <div>
            <h1>Play {BOTS.length} Bots, Custom Bots &amp; Direct Engines</h1>
            <p className="muted-md">
              Challenge <strong>{BOTS.length}</strong> SVG characters (<strong>150–3400</strong>), design your own custom bots, or play directly against <strong>Stockfish 19 (UCI Elo / Depth / Nodes)</strong> &amp; <strong>Lc0 791556</strong>.
            </p>
          </div>
          <div className="lobby-filters">
            <div className="tab-strip">
              <button className={lobbyTab === 'characters' ? 'active' : ''} onClick={() => setLobbyTab('characters')}>
                Characters ({BOTS.length})
              </button>
              <button className={lobbyTab === 'custom' ? 'active' : ''} onClick={() => setLobbyTab('custom')}>
                My Bots ({customBots.length})
              </button>
              <button className={lobbyTab === 'engine' ? 'active' : ''} onClick={() => setLobbyTab('engine')}>
                <Cpu size={12} /> Engine Arena
              </button>
            </div>
            <button className="primary-btn sm" onClick={() => { setEditingBot(null); setCreatorOpen(true); }}>
              <Plus size={14} /> Custom Bot
            </button>
          </div>
        </div>

        {lobbyTab === 'engine' ? (
          <div className="engine-arena-grid">
            <div className="engine-arena-card">
              <h2><Cpu size={18} className="brand-icon" /> Direct Engine Strength Arena</h2>
              <p className="muted-sub">Play straight against Stockfish 19 WASM (native <code>UCI_LimitStrength</code> / <code>UCI_Elo</code>, custom depth/nodes/movetime) or real in-browser Lc0 791556 neural intuition.</p>

              <div className="arena-core-strip">
                {([
                  ['sf-elo', 'SF19 UCI Elo'],
                  ['sf-skill', 'SF19 Skill 0–20'],
                  ['sf-custom', 'SF19 Custom Limits'],
                  ['lc0', 'Lc0 791556 Neural'],
                  ['hybrid', 'Hybrid SF19 + Lc0'],
                ] as Array<[BotEngineMode, string]>).map(([m, lbl]) => (
                  <button key={m} className={engCore === m ? 'active' : ''} onClick={() => setEngCore(m)}>
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="arena-sliders">
                {engCore === 'sf-elo' && (
                  <>
                    <label className="fsrs-field">
                      <span>Native Stockfish <code>UCI_Elo</code>: <strong>{engUciElo}</strong></span>
                      <input type="range" min={1320} max={3190} step={20} value={engUciElo} onChange={(e) => setEngUciElo(Number(e.target.value))} />
                    </label>
                    <label className="fsrs-field">
                      <span>Depth Ceiling: <strong>{engDepth}</strong></span>
                      <input type="range" min={4} max={18} value={engDepth} onChange={(e) => setEngDepth(Number(e.target.value))} />
                    </label>
                  </>
                )}
                {engCore === 'sf-skill' && (
                  <>
                    <label className="fsrs-field">
                      <span>Skill Level: <strong>{engSkill}/20</strong></span>
                      <input type="range" min={0} max={20} value={engSkill} onChange={(e) => setEngSkill(Number(e.target.value))} />
                    </label>
                    <label className="fsrs-field">
                      <span>Search Depth: <strong>{engDepth}</strong></span>
                      <input type="range" min={1} max={18} value={engDepth} onChange={(e) => setEngDepth(Number(e.target.value))} />
                    </label>
                    <label className="fsrs-field">
                      <span>Blunder Rate: <strong>{Math.round(engBlunder * 100)}%</strong></span>
                      <input type="range" min={0} max={0.6} step={0.02} value={engBlunder} onChange={(e) => setEngBlunder(Number(e.target.value))} />
                    </label>
                  </>
                )}
                {engCore === 'sf-custom' && (
                  <>
                    <label className="fsrs-field">
                      <span>Depth: <strong>{engDepth}</strong></span>
                      <input type="range" min={1} max={20} value={engDepth} onChange={(e) => setEngDepth(Number(e.target.value))} />
                    </label>
                    <label className="fsrs-field">
                      <span>Node Cap: <strong>{engNodes >= 1000 ? `${Math.round(engNodes / 1000)}k` : engNodes}</strong></span>
                      <input type="range" min={1000} max={1000000} step={5000} value={engNodes} onChange={(e) => setEngNodes(Number(e.target.value))} />
                    </label>
                    <label className="fsrs-field">
                      <span>Move Time (0 = off): <strong>{engMovetime > 0 ? `${engMovetime}ms` : 'Off'}</strong></span>
                      <input type="range" min={0} max={4000} step={100} value={engMovetime} onChange={(e) => setEngMovetime(Number(e.target.value))} />
                    </label>
                    <label className="fsrs-field">
                      <span>Randomness Temp: <strong>{engTemp} cp</strong></span>
                      <input type="range" min={0} max={400} step={10} value={engTemp} onChange={(e) => setEngTemp(Number(e.target.value))} />
                    </label>
                  </>
                )}
                {engCore === 'lc0' && (
                  <label className="fsrs-field">
                    <span>Lc0 Policy Temperature: <strong>{engLc0Temp.toFixed(2)}</strong> (0.05 = razor sharp · 1.2 = creative human)</span>
                    <input type="range" min={0.05} max={1.3} step={0.05} value={engLc0Temp} onChange={(e) => setEngLc0Temp(Number(e.target.value))} />
                  </label>
                )}
                {engCore === 'hybrid' && (
                  <label className="fsrs-field">
                    <span>SF19 Verification Depth: <strong>{engDepth}</strong> (Lc0 proposes top-4, SF19 verifies!)</span>
                    <input type="range" min={6} max={14} value={engDepth} onChange={(e) => setEngDepth(Number(e.target.value))} />
                  </label>
                )}
              </div>

              <div className="row-2" style={{ marginTop: 12 }}>
                <div>
                  <label className="field-label">Starting Position / Handicap Odds</label>
                  <select className="compact-select full" value={startPresetId} onChange={(e) => { setStartPresetId(e.target.value); setCustomFenInput(''); }}>
                    {START_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="field-label">Or Custom FEN</label>
                  <input className="text-input" placeholder="Paste any FEN…" value={customFenInput} onChange={(e) => setCustomFenInput(e.target.value)} />
                </div>
              </div>

              <div className="row-2" style={{ marginTop: 10 }}>
                <div className="setup-field">
                  <span>Play as</span>
                  <div className="seg-group">
                    {(['white', 'random', 'black'] as const).map((s) => (
                      <button key={s} className={sideChoice === s ? 'active' : ''} onClick={() => setSideChoice(s)}>
                        {s === 'white' ? 'White' : s === 'black' ? 'Black' : 'Random'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="setup-field">
                  <span><Clock size={12} /> Time Control</span>
                  <select value={tcIdx} onChange={(e) => setTcIdx(Number(e.target.value))}>
                    {TIME_CONTROLS.map((t, i) => <option key={t.label} value={i}>{t.label}</option>)}
                  </select>
                </div>
              </div>

              <div className="row-btns wrap" style={{ marginTop: 10 }}>
                <label className="checkbox-opt inline-chk">
                  <input type="checkbox" checked={showEval} onChange={(e) => setShowEval(e.target.checked)} />
                  <span>Show live evaluation bar</span>
                </label>
                <label className="checkbox-opt inline-chk">
                  <input type="checkbox" checked={showEngineStats} onChange={(e) => setShowEngineStats(e.target.checked)} />
                  <span>Show depth / nodes / nps</span>
                </label>
              </div>

              <button className="primary-btn lg full-w" style={{ marginTop: 14 }} onClick={launchDirectEngineMatch}>
                <Swords size={18} /> Start Engine Match
              </button>
            </div>
          </div>
        ) : (
        <>
        {lobbyTab === 'characters' && (
          <div className="lobby-filters" style={{ marginBottom: 10, justifyContent: 'space-between', width: '100%' }}>
            <div className="lobby-filters">
              <div className="search-box">
                <Search size={14} />
                <input placeholder="Search bot or style..." value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
              <div className="tier-pills">
                {TIERS.map((t) => (
                  <button key={t} className={tier === t ? 'active' : ''} onClick={() => setTier(t)}>
                    {t} <span className="tier-count">{tierCounts[t] || 0}</span>
                  </button>
                ))}
              </div>
            </div>
            {tier === 'All' && (
              <div className="bot-sort-toggle">
                <button className={sortMode === 'tier' ? 'active' : ''} onClick={() => setSortMode('tier')}>
                  By Tier
                </button>
                <button className={sortMode === 'rating' ? 'active' : ''} onClick={() => setSortMode('rating')}>
                  150 → 3400
                </button>
              </div>
            )}
          </div>
        )}

        <div className="lobby-layout">
          {lobbyTab === 'characters' && tier === 'All' && sortMode === 'tier' && !query.trim() ? (
            <div className="bots-tier-stack">
              {groupedBots.map((group) => (
                <section key={group.tier} className="bot-tier-section">
                  <div className="bot-tier-head">
                    <span className={`tier-dot tier-${group.tier.toLowerCase()}`}>{TIER_META[group.tier].label}</span>
                    <span className="bot-tier-desc">{TIER_META[group.tier].desc}</span>
                    <span className="bot-tier-count">{group.bots.length} bots</span>
                  </div>
                  <div className="bots-grid">{group.bots.map(renderBotCard)}</div>
                </section>
              ))}
            </div>
          ) : (
            <div className="bots-grid">
              {displayedBots.map(renderBotCard)}
              {lobbyTab === 'custom' && customBots.length === 0 && (
                <div className="empty-state">No custom bots yet — click <strong>+ Custom Bot</strong> to build your own avatar, personality, opening line, and engine strength!</div>
              )}
              {lobbyTab === 'characters' && displayedBots.length === 0 && (
                <div className="empty-state">No bots match &ldquo;{query}&rdquo;.</div>
              )}
            </div>
          )}

          <aside className="bot-setup-card">
            <div className="setup-hero">
              <BotAvatar bot={selectedBot} size={96} expression={selectedBot.id === 'hikaru' ? 'smug' : 'happy'} />
              <div className="setup-name">
                {selectedBot.title && <span className="bot-title-badge lg">{selectedBot.title}</span>}
                <h2>{selectedBot.name}</h2>
              </div>
              <div className="setup-rating-row">
                <span className="rating-pill lg">{selectedBot.rating}</span>
                <span className="tag subtle">{selectedBot.tier}</span>
                <span className="tag">{selectedBot.style}</span>
              </div>
              <p className="setup-quote">&ldquo;{selectedBot.tagline}&rdquo;</p>
              {selectedBot.isCustom && (
                <div className="row-btns" style={{ marginTop: 4 }}>
                  <button className="ghost-btn sm" onClick={() => { setEditingBot(selectedBot); setCreatorOpen(true); }}>
                    <Edit3 size={12} /> Edit
                  </button>
                  <button className="ghost-btn sm danger-outline" onClick={() => handleDeleteCustomBot(selectedBot.id)}>
                    <Trash2 size={12} /> Delete
                  </button>
                </div>
              )}
            </div>

            <div className="setup-controls">
              <div className="setup-field">
                <span>Play as</span>
                <div className="seg-group">
                  {(['white', 'random', 'black'] as const).map((s) => (
                    <button key={s} className={sideChoice === s ? 'active' : ''} onClick={() => setSideChoice(s)}>
                      {s === 'white' ? 'White' : s === 'black' ? 'Black' : 'Random'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setup-field">
                <span><Clock size={12} /> Time Control</span>
                <select value={tcIdx} onChange={(e) => setTcIdx(Number(e.target.value))}>
                  {TIME_CONTROLS.map((t, i) => (
                    <option key={t.label} value={i}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div className="setup-field">
                <span>Starting Position / Odds</span>
                <select value={startPresetId} onChange={(e) => setStartPresetId(e.target.value)}>
                  {START_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </div>
              <label className="checkbox-opt inline-chk">
                <input type="checkbox" checked={showEval} onChange={(e) => setShowEval(e.target.checked)} />
                <span>Show live evaluation bar</span>
              </label>
            </div>

            <button className="primary-btn lg full-w" onClick={() => startMatch(selectedBot)}>
              <Swords size={18} /> Challenge {selectedBot.name}
            </button>
          </aside>
        </div>
        </>
        )}

        <CustomBotModal
          open={creatorOpen}
          editing={editingBot}
          onClose={() => setCreatorOpen(false)}
          onSave={handleSaveCustomBot}
        />
      </div>
    );
  }

  const botInfo = {
    name: selectedBot.name,
    rating: selectedBot.rating,
    clk: tc.base > 0 ? (playerColor === 'white' ? bTime : wTime) : null,
    caps: playerColor === 'white' ? caps.capB : caps.capW,
    adv: playerColor === 'white' ? (caps.diff < 0 ? -caps.diff : 0) : (caps.diff > 0 ? caps.diff : 0),
    side: (playerColor === 'white' ? 'black' : 'white') as 'white' | 'black',
  };
  const youInfo = {
    name: 'You',
    clk: tc.base > 0 ? (playerColor === 'white' ? wTime : bTime) : null,
    caps: playerColor === 'white' ? caps.capW : caps.capB,
    adv: playerColor === 'white' ? (caps.diff > 0 ? caps.diff : 0) : (caps.diff < 0 ? -caps.diff : 0),
    side: playerColor,
  };
  const topStrip = flipped ? youInfo : botInfo;
  const botStrip = flipped ? botInfo : youInfo;

  const renderStrip = (p: { name: string; rating?: number; clk: number | null; caps: string[]; adv: number; side: 'white' | 'black' }) => (
    <div className="player-strip">
      <div className="player-info">
        <span className={`color-dot ${p.side}`} />
        <strong>{p.name}</strong>
        {p.rating && <span className="elo-tag">({p.rating})</span>}
        {p.caps.length > 0 && (
          <span className="captured-strip">
            {p.caps.slice(0, 10).map((sym, i) => <span key={i}>{PIECE_GLYPHS[sym] || ''}</span>)}
            {p.adv > 0 && <strong>+{p.adv}</strong>}
          </span>
        )}
      </div>
      {p.clk !== null && (
        <div className={`clock-box ${p.clk <= 10 ? 'low critical-pulse' : p.clk <= 25 ? 'low' : ''}`}>
          {formatClock(p.clk)}
        </div>
      )}
    </div>
  );

  return (
    <main className="workspace">
      <section className="board-column">
        {renderStrip(topStrip)}
        <div className="board-and-eval" style={{ position: 'relative' }}>
          {showEval && <EvalBar evalSnap={evalSnap} flipped={flipped} />}
          <ChessBoardView
            fen={viewFen}
            orientation={flipped ? 'black' : 'white'}
            theme={prefs.theme}
            lastMove={viewLastMove}
            bestArrow={isAtLive ? hintArrow : null}
            showArrows={Boolean(isAtLive && hintArrow)}
            showCoords={prefs.showCoords}
            showDests={prefs.showDests}
            animDurationMs={prefs.fastAnim ? 105 : 175}
            snapKey={snapKey}
            interactive={Boolean(isAtLive && !gameOver && !botThinking)}
            playerColor={isAtLive && !gameOver ? playerColor : undefined}
            allowPremove={Boolean(isAtLive && !gameOver)}
            onPremoveSet={(orig, dest) => { premoveRef.current = { orig, dest }; }}
            onPremoveUnset={() => { premoveRef.current = null; }}
            onUserMove={handleBoardMove}
            clearShapesKey={clearShapesKey}
          />
          {pendingPromo && (
            <PromotionModal
              color={playerColor}
              onPick={(p) => {
                const { from, to } = pendingPromo;
                setPendingPromo(null);
                executePlayerMove(from, to, p);
              }}
              onCancel={() => {
                setPendingPromo(null);
                setSnapKey((k) => k + 1);
              }}
            />
          )}
        </div>
        {renderStrip(botStrip)}

        <div className="controls-bar">
          <button className="ghost-btn sm" onClick={() => { abortRef.current?.abort(); setPlaying(false); }}>
            <ArrowLeft size={14} /> Lobby
          </button>
          <button className="ctrl-btn sm-ctrl" onClick={() => stepPly(0)} disabled={viewPly === 0} title="Start (Home / ↑)">
            <ChevronFirst size={16} />
          </button>
          <button className="ctrl-btn sm-ctrl" onClick={() => stepPly(viewPly - 1)} disabled={viewPly === 0} title="Previous (←)">
            <ChevronLeft size={16} />
          </button>
          <button className="ctrl-btn sm-ctrl" onClick={() => stepPly(viewPly + 1)} disabled={viewPly >= movesUci.length} title="Next (→)">
            <ChevronRight size={16} />
          </button>
          <button className="ctrl-btn sm-ctrl" onClick={() => stepPly(movesUci.length)} disabled={isAtLive} title="Live (End / ↓)">
            <ChevronLast size={16} />
          </button>
          <div className="ctrl-spacer" />
          <button className="ghost-btn sm" onClick={handleHint} disabled={Boolean(gameOver) || botThinking || !isAtLive} title="Hint (H)">
            <Lightbulb size={13} /> Hint
          </button>
          <button className="ghost-btn sm" onClick={handleTakeback} disabled={Boolean(gameOver) || movesUci.length === 0} title="Takeback (Z)">
            <Undo2 size={13} />
          </button>
          <button className="ctrl-btn sm-ctrl" onClick={() => setFlipped((v) => !v)} title="Flip (F)">
            <FlipVertical2 size={15} />
          </button>
          {!gameOver ? (
            <button
              className={`ghost-btn sm danger-outline ${confirmResign ? 'resign-confirm' : ''}`}
              onClick={handleResignClick}
              title="Click twice to resign"
            >
              <Flag size={12} /> {confirmResign ? 'Sure?' : 'Resign'}
            </button>
          ) : (
            <button className="primary-btn sm" onClick={() => startMatch(selectedBot)}>
              <RotateCcw size={13} /> Rematch
            </button>
          )}
        </div>
      </section>

      <aside className="sidebar">
        <div className={`bot-speech-panel ${selectedBot.id === 'hikaru' ? 'hikaru-panel' : ''}`}>
          <div className="bot-speech-head">
            <BotAvatar bot={selectedBot} size={64} expression={expression} />
            <div style={{ minWidth: 0 }}>
              <div className="bot-name-row">
                {selectedBot.title && <span className="bot-title-badge">{selectedBot.title}</span>}
                <strong>{selectedBot.name}</strong>
                <span className="rating-pill">{selectedBot.rating}</span>
              </div>
              <div className="muted-sm">{selectedBot.style} · {botThinking ? 'Thinking...' : 'Ready'}</div>
              {showEngineStats && lastEngineMeta && (
                <div className="muted-tiny">
                  {lastEngineMeta.source?.toUpperCase()}
                  {lastEngineMeta.depth ? ` · d${lastEngineMeta.depth}` : ''}
                  {lastEngineMeta.nodes ? ` · ${lastEngineMeta.nodes >= 1000 ? `${Math.round(lastEngineMeta.nodes / 1000)}k` : lastEngineMeta.nodes}n` : ''}
                  {lastEngineMeta.nps ? ` · ${Math.round(lastEngineMeta.nps / 1000)}k/s` : ''}
                </div>
              )}
              {liveOpening && <div className="live-opening-pill">{liveOpening}</div>}
            </div>
          </div>
          <div key={msgKey} className="bot-bubble">
            <MessageSquare size={14} className="bubble-ico" />
            <span>{dialogue}</span>
          </div>
        </div>

        {!isAtLive && (
          <button className="replay-banner-btn" onClick={() => stepPly(movesUci.length)}>
            Viewing move {viewPly} / {movesUci.length} — <strong>Back to Live ↓</strong>
          </button>
        )}

        {gameOver && (
          <div className={`gameover-card outcome-${gameOver.outcome}`}>
            <div>
              <h3>{gameOver.title}</h3>
              <p className="muted-sm">{gameOver.subtitle} · {gameOver.result}</p>
            </div>
            <div className="gameover-actions">
              <button className="primary-btn sm" onClick={() => onReviewGame(currentPgn)}>
                <Sparkles size={13} /> Review This Game
              </button>
              <button className="ghost-btn sm" onClick={() => startMatch(selectedBot)}>
                <RotateCcw size={13} /> Rematch
              </button>
            </div>
          </div>
        )}

        <div className="sidebar-scroll">
          <div className="moves-head-row">
            <span className="section-title">Moves ({sanMoves.length})</span>
            <div className="mini-copy-row">
              <button className="micro-btn" onClick={() => copyText(viewFen, 'FEN')} title="Copy FEN">
                <Copy size={11} /> FEN
              </button>
              {sanMoves.length > 0 && (
                <button className="micro-btn" onClick={() => copyText(currentPgn, 'PGN')} title="Copy PGN">
                  <Copy size={11} /> PGN
                </button>
              )}
            </div>
          </div>
          <div className="moves-table">
            {moveRows.map((row) => (
              <div key={row.num} className="moves-row">
                <span className="mv-num">{row.num}.</span>
                {row.w ? (
                  <button
                    ref={viewPly === row.w.ply ? activeMoveRef : null}
                    className={`mv-cell ${viewPly === row.w.ply ? 'active' : ''}`}
                    onClick={() => stepPly(row.w!.ply)}
                  >
                    <span className="mv-san mono">{row.w.san}</span>
                  </button>
                ) : (
                  <div className="mv-cell empty" />
                )}
                {row.b ? (
                  <button
                    ref={viewPly === row.b.ply ? activeMoveRef : null}
                    className={`mv-cell ${viewPly === row.b.ply ? 'active' : ''}`}
                    onClick={() => stepPly(row.b!.ply)}
                  >
                    <span className="mv-san mono">{row.b.san}</span>
                  </button>
                ) : (
                  <div className="mv-cell empty" />
                )}
              </div>
            ))}
            <div ref={movesEndRef} />
            {moveRows.length === 0 && (
              <div className="empty-state">Make your opening move! Use ← / → anytime to step through moves.</div>
            )}
          </div>
        </div>

        {!gameOver && sanMoves.length >= 2 && (
          <div className="bot-footer-cta">
            <button className="ghost-btn full-w" onClick={() => onReviewGame(currentPgn)}>
              <Sparkles size={14} /> Review Game So Far
            </button>
          </div>
        )}
      </aside>
    </main>
  );
};
