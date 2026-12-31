import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Color, type Move, type PieceSymbol } from 'chess.js';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FlipVertical2,
  Lightbulb,
  MoreHorizontal,
  Play,
  RotateCcw,
  Search,
  Share2,
  Undo2,
} from 'lucide-react';
import { getBotWorker, pickBotMove } from '../bots/botEngine';
import type { BotProfile } from '../bots/botsData';
import {
  DEEP_THINK_LINES,
  IDLE_NUDGE_LINES,
  buildCoachCommentary,
  buildProgressiveHint,
  classifyCoachMove,
  type CoachChatEntry,
  type CoachMood,
} from '../coach/coachBrain';
import { CoachMascot } from '../coach/CoachMascot';
import { cpOrMateToEpWhite, sanitizeCpForMath } from '../engine/evalMath';
import { playGameEventSound, playMoveSound } from '../sound';
import { CLASS_META, PIECE_GLYPHS, type EvalSnapshot, type MoveClass, type PVLine } from '../types';
import { ChessBoardView } from './ChessBoardView';
import { EvalBar } from './EvalBar';
import { PromotionModal } from './PromotionModal';
import { ShareCardModal } from './ShareCardModal';
import type { ShareCardInput } from '../engine/shareCard';
import type { UserPrefs } from './SettingsModal';

interface Props {
  prefs: UserPrefs;
  onOpenReview: (pgn: string) => void;
  onToast: (msg: string) => void;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const COACH_PRESETS: Array<{ id: string; label: string; fen: string }> = [
  { id: 'std', label: 'Standard Start', fen: START_FEN },
  {
    id: 'endgame_q',
    label: 'Tactical Endgame Practice',
    fen: '4r1k1/5ppp/q2p4/8/8/2P3P1/PP2rP1P/R4RK1 w - - 0 24',
  },
  { id: 'caro', label: 'Caro-Kann Defense', fen: 'rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3' },
  { id: 'sicilian', label: 'Sicilian Defense', fen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2' },
  { id: 'italian', label: 'Italian Game', fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3' },
];

const STRENGTH_OPTIONS = [
  { elo: 800, label: 'Friendly (800)', skill: 2, depth: 6, blunderRate: 0.25 },
  { elo: 1200, label: 'Club (1200)', skill: 6, depth: 8, blunderRate: 0.1 },
  { elo: 1600, label: 'Strong (1600)', skill: 11, depth: 10, blunderRate: 0.03 },
  { elo: 2000, label: 'Master (2000)', skill: 16, depth: 12, blunderRate: 0 },
];

function makeCoachBot(elo: number): BotProfile {
  const opt = STRENGTH_OPTIONS.find((s) => s.elo === elo) ?? STRENGTH_OPTIONS[1];
  return {
    id: `coach-${opt.elo}`,
    name: 'Coach',
    title: 'COACH',
    rating: opt.elo,
    tier: 'Club',
    tagline: 'Interactive move-by-move coaching',
    style: 'Balanced',
    avatar: { kind: 'professor', bg1: '#262422', bg2: '#1e1c1a', accent: '#dcb360', skin: '#e8e6ee', hair: '#1c1917', outfit: '#363430' },
    strength: { skill: opt.skill, depth: opt.depth, multipv: 2, blunderRate: opt.blunderRate, temp: 0.25, thinkMs: [180, 420], engineMode: 'sf-skill' },
    lines: {} as BotProfile['lines'],
  };
}

interface MoveRecord {
  ply: number;
  san: string;
  uci: string;
  from: string;
  to: string;
  piece: PieceSymbol;
  color: Color;
  fenBefore: string;
  fenAfter: string;
  epWhiteAfter: number;
  cpWhiteAfter: number | null;
  mateWhiteAfter: number | null;
  cls: MoveClass;
  epLoss: number;
  reason: string;
}

export const CoachPlayView: React.FC<Props> = ({ prefs, onOpenReview, onToast }) => {
  const [startFen, setStartFen] = useState(START_FEN);
  const [playerColor, setPlayerColor] = useState<'white' | 'black'>('white');
  const [flipped, setFlipped] = useState(false);
  const [strengthElo, setStrengthElo] = useState(1200);
  const [records, setRecords] = useState<MoveRecord[]>([]);
  const [viewPly, setViewPly] = useState(0);
  const [chat, setChat] = useState<CoachChatEntry[]>([
    {
      id: 'welcome-0',
      kind: 'coach',
      ply: 0,
      text: "Ready whenever you are. Play a move and I'll break down the tactics, indirect defenses, and threats as we go.",
    },
  ]);
  const [mood, setMood] = useState<CoachMood>('idle');
  const [thinking, setThinking] = useState(false);
  const [hintStage, setHintStage] = useState<0 | 1 | 2>(0);
  const [hintArrow, setHintArrow] = useState<[string, string] | null>(null);
  const [hintBusy, setHintBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expandedPillId, setExpandedPillId] = useState<string | null>(null);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const [snapKey, setSnapKey] = useState(0);
  const [shareCard, setShareCard] = useState<Omit<ShareCardInput, 'theme'> | null>(null);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const idleTimer1Ref = useRef<number | null>(null);
  const idleTimer2Ref = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recordsRef = useRef<MoveRecord[]>(records);
  const lastMoveAtRef = useRef<number>(Date.now());
  const idSeqRef = useRef(1);
  recordsRef.current = records;

  const nextId = (prefix: string) => `${prefix}-${idSeqRef.current++}`;

  const currentGame = useMemo(() => {
    const ch = new Chess(startFen);
    for (let i = 0; i < Math.min(viewPly, records.length); i++) {
      try {
        ch.move({
          from: records[i].from,
          to: records[i].to,
          promotion: records[i].uci[4] || undefined,
        });
      } catch {
        break;
      }
    }
    return ch;
  }, [startFen, records, viewPly]);

  const liveGame = useMemo(() => {
    const ch = new Chess(startFen);
    for (const r of records) {
      try {
        ch.move({ from: r.from, to: r.to, promotion: r.uci[4] || undefined });
      } catch {
        break;
      }
    }
    return ch;
  }, [startFen, records]);

  const isAtLatest = viewPly === records.length;
  const userTurnChar: Color = playerColor === 'white' ? 'w' : 'b';
  const isUserTurn = isAtLatest && !thinking && !liveGame.isGameOver() && liveGame.turn() === userTurnChar;

  const activeRecord = viewPly > 0 ? records[viewPly - 1] : null;
  const evalSnap: EvalSnapshot = useMemo(() => {
    const rec = activeRecord;
    return {
      cp: rec?.cpWhiteAfter ?? 0,
      mate: rec?.mateWhiteAfter ?? null,
      ep_white: rec?.epWhiteAfter ?? 0.5,
      wdl_w: null,
      wdl_d: null,
      wdl_l: null,
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      source: 'stockfish',
    };
  }, [activeRecord]);

  const boardBadge = useMemo<{ square: string; cls: MoveClass } | null>(() => {
    if (!activeRecord) return null;
    return { square: activeRecord.to, cls: activeRecord.cls };
  }, [activeRecord]);

  const boardLastMove: [string, string] | null = activeRecord ? [activeRecord.from, activeRecord.to] : null;

  const pushChat = useCallback((entry: CoachChatEntry) => {
    setChat((prev) => [...prev, entry]);
  }, []);

  // Auto-scroll chat feed cleanly to the latest message
  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [chat.length]);

  const clearIdleTimers = useCallback(() => {
    if (idleTimer1Ref.current !== null) {
      window.clearTimeout(idleTimer1Ref.current);
      idleTimer1Ref.current = null;
    }
    if (idleTimer2Ref.current !== null) {
      window.clearTimeout(idleTimer2Ref.current);
      idleTimer2Ref.current = null;
    }
  }, []);

  // Gentle time-based coach nudges when it's the player's turn
  useEffect(() => {
    clearIdleTimers();
    if (!isUserTurn || records.length === 0) return;

    idleTimer1Ref.current = window.setTimeout(() => {
      const line = IDLE_NUDGE_LINES[Math.floor(Math.random() * IDLE_NUDGE_LINES.length)];
      pushChat({
        id: nextId('nudge'),
        kind: 'coach',
        ply: recordsRef.current.length,
        text: line,
      });
      setMood('hint');
    }, 15000);

    idleTimer2Ref.current = window.setTimeout(() => {
      const line = DEEP_THINK_LINES[Math.floor(Math.random() * DEEP_THINK_LINES.length)];
      setChat((prev) => [
        ...prev.map((c) => (c.focused ? { ...c, focused: false } : c)),
        {
          id: nextId('tank'),
          kind: 'coach',
          ply: recordsRef.current.length,
          text: line,
          focused: true,
        },
      ]);
      setMood('deepThink');
    }, 32000);

    return clearIdleTimers;
  }, [isUserTurn, records.length, clearIdleTimers, pushChat]);

  useEffect(() => {
    return () => {
      clearIdleTimers();
      abortRef.current?.abort();
    };
  }, [clearIdleTimers]);

  const triggerCoachReply = useCallback(
    async (baseRecords: MoveRecord[], prevEpLoss: number) => {
      const ctrl = new AbortController();
      abortRef.current?.abort();
      abortRef.current = ctrl;
      setThinking(true);
      setMood('thinking');

      try {
        const ch = new Chess(startFen);
        const ucis: string[] = [];
        for (const r of baseRecords) {
          ch.move({ from: r.from, to: r.to, promotion: r.uci[4] || undefined });
          ucis.push(r.uci);
        }
        if (ch.isGameOver()) {
          setThinking(false);
          return;
        }
        const bot = makeCoachBot(strengthElo);
        const choice = await pickBotMove(bot, ucis, ctrl.signal, startFen);
        if (ctrl.signal.aborted) return;

        // Slight natural cadence so the coach feels thoughtful rather than jarring
        await new Promise((r) => window.setTimeout(r, 260));
        if (ctrl.signal.aborted) return;

        const fenBefore = ch.fen();
        const mv: Move | null = ch.move({
          from: choice.uci.slice(0, 2),
          to: choice.uci.slice(2, 4),
          promotion: choice.uci[4] || undefined,
        });
        if (!mv) return;

        const fenAfter = ch.fen();
        const ply = baseRecords.length + 1;
        const prevRec = baseRecords[baseRecords.length - 1];
        const cpWhite = sanitizeCpForMath(choice.evalCpWhite);
        const epWhite = choice.epWhite ?? cpOrMateToEpWhite(cpWhite, choice.mateWhite, null, null, null, 'chesscom', strengthElo);

        const rec: MoveRecord = {
          ply,
          san: mv.san,
          uci: choice.uci,
          from: mv.from,
          to: mv.to,
          piece: mv.piece,
          color: mv.color,
          fenBefore,
          fenAfter,
          epWhiteAfter: epWhite,
          cpWhiteAfter: cpWhite,
          mateWhiteAfter: choice.mateWhite,
          cls: 'best',
          epLoss: 0,
          reason: "Coach's reply.",
        };

        playMoveSound(
          {
            isCapture: Boolean(mv.captured),
            isCheck: ch.isCheck(),
            isCastle: mv.flags.includes('k') || mv.flags.includes('q'),
            isPromo: Boolean(mv.promotion),
            isOpponent: true,
          },
          prefs.muted,
        );
        if (ch.isCheckmate()) playGameEventSound('loss', prefs.muted);
        else if (ch.isDraw()) playGameEventSound('draw', prefs.muted);

        const comment = buildCoachCommentary({
          fenBefore,
          fenAfter,
          mv,
          isUserMove: false,
          cls: 'best',
          bestSan: null,
          ply,
        });

        setRecords((prev) => {
          const next = [...prev, rec];
          setViewPly(next.length);
          return next;
        });
        setMood(comment.mood);
        setChat((prev) => [
          ...prev.map((c) => (c.focused ? { ...c, focused: false } : c)),
          {
            id: nextId('coach'),
            kind: 'coach',
            ply,
            text: comment.text,
            san: mv.san,
            piece: mv.piece,
            color: mv.color,
            uci: choice.uci,
          },
        ]);
        lastMoveAtRef.current = Date.now();
        void prevRec;
        void prevEpLoss;
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          onToast('Coach engine paused — try playing again or resetting.');
          setMood('idle');
        }
      } finally {
        if (!ctrl.signal.aborted) setThinking(false);
      }
    },
    [startFen, strengthElo, prefs.muted, onToast],
  );

  const commitUserMove = useCallback(
    async (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n') => {
      if (!isUserTurn) {
        setSnapKey((k) => k + 1);
        return;
      }
      clearIdleTimers();
      setHintStage(0);
      setHintArrow(null);

      const chBefore = new Chess(liveGame.fen());
      const fenBefore = chBefore.fen();
      const baseRecords = recordsRef.current;
      const ucisBefore = baseRecords.map((r) => r.uci);

      let mv: Move | null = null;
      try {
        mv = chBefore.move({ from, to, promotion: promo });
      } catch {
        mv = null;
      }
      if (!mv) {
        setSnapKey((k) => k + 1);
        return;
      }

      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      const fenAfter = chBefore.fen();
      const ply = baseRecords.length + 1;

      playMoveSound(
        {
          isCapture: Boolean(mv.captured),
          isCheck: chBefore.isCheck(),
          isCastle: mv.flags.includes('k') || mv.flags.includes('q'),
          isPromo: Boolean(mv.promotion),
        },
        prefs.muted,
      );
      if (chBefore.isCheckmate()) playGameEventSound('win', prefs.muted);
      else if (chBefore.isDraw()) playGameEventSound('draw', prefs.muted);

      const tempRec: MoveRecord = {
        ply,
        san: mv.san,
        uci,
        from: mv.from,
        to: mv.to,
        piece: mv.piece,
        color: mv.color,
        fenBefore,
        fenAfter,
        epWhiteAfter: baseRecords[baseRecords.length - 1]?.epWhiteAfter ?? 0.5,
        cpWhiteAfter: baseRecords[baseRecords.length - 1]?.cpWhiteAfter ?? 0,
        mateWhiteAfter: baseRecords[baseRecords.length - 1]?.mateWhiteAfter ?? null,
        cls: 'good',
        epLoss: 0,
        reason: 'Evaluating…',
      };

      const nextRecords = [...baseRecords, tempRec];
      setRecords(nextRecords);
      setViewPly(nextRecords.length);

      const pillId = nextId('user');
      setChat((prev) => [
        ...prev.map((c) => (c.focused ? { ...c, focused: false } : c)),
        {
          id: pillId,
          kind: 'user',
          ply,
          text: mv!.san,
          san: mv!.san,
          piece: mv!.piece,
          color: mv!.color,
          uci,
          from: mv!.from,
          to: mv!.to,
          cls: 'good',
        },
      ]);

      // Score position with Stockfish 19 WASM to classify (including Genius !!!) and write grounded commentary
      let classified: { cls: MoveClass; epLoss: number; epWhiteAfter: number; reason: string } = {
        cls: 'good',
        epLoss: 0,
        epWhiteAfter: tempRec.epWhiteAfter,
        reason: 'Played.',
      };
      let cpAfter: number | null = tempRec.cpWhiteAfter;
      let mateAfter: number | null = tempRec.mateWhiteAfter;
      let bestSan: string | null = null;

      try {
        const sideIsWhite = fenBefore.split(' ')[1] === 'w';
        const beforeLines = await getBotWorker().analyse(ucisBefore, sideIsWhite, {
          fen: startFen,
          depth: 9,
          multipv: 2,
        });
        const bestPvs: PVLine[] = beforeLines.map((l, idx) => {
          const bestU = l.pv_uci[0] ?? '';
          let sanStr = bestU;
          try {
            const p = new Chess(fenBefore);
            const pm = p.move({ from: bestU.slice(0, 2), to: bestU.slice(2, 4), promotion: bestU[4] || undefined });
            if (pm) sanStr = pm.san;
          } catch {
            // keep uci
          }
          const epW = cpOrMateToEpWhite(l.cp, l.mate, l.wdl_w, l.wdl_d, l.wdl_l, 'chesscom', strengthElo);
          return {
            rank: idx + 1,
            uci: bestU,
            san: sanStr,
            cp: l.cp,
            mate: l.mate,
            wdl_w: l.wdl_w,
            wdl_d: l.wdl_d,
            wdl_l: l.wdl_l,
            ep_mover: sideIsWhite ? epW : 1 - epW,
            pv_uci: l.pv_uci,
            pv_san: l.pv_uci,
            depth: l.depth,
            nodes: l.nodes,
          };
        });
        bestSan = bestPvs[0]?.san ?? null;

        let afterCp: number | null = null;
        let afterMate: number | null = null;
        const matched = bestPvs.find((p) => p.uci === uci);
        if (matched) {
          afterCp = matched.cp;
          afterMate = matched.mate;
        } else if (!chBefore.isGameOver()) {
          const afterLines = await getBotWorker().analyse([...ucisBefore, uci], !sideIsWhite, {
            fen: startFen,
            depth: 8,
            multipv: 1,
          });
          afterCp = afterLines[0]?.cp ?? null;
          afterMate = afterLines[0]?.mate ?? null;
        } else if (chBefore.isCheckmate()) {
          afterMate = sideIsWhite ? 0 : 0;
          afterCp = sideIsWhite ? 10000 : -10000;
        }

        cpAfter = sanitizeCpForMath(afterCp);
        mateAfter = afterMate;
        const prevRec = baseRecords[baseRecords.length - 1];
        classified = classifyCoachMove({
          fenBefore,
          playedUci: uci,
          prevUci: prevRec?.uci ?? null,
          prevEpLoss: prevRec?.epLoss ?? 0,
          bestLines: bestPvs,
          playedCpWhite: cpAfter,
          playedMateWhite: mateAfter,
          ply,
          moverRating: strengthElo,
          firstDepthBest: beforeLines[0]?.first_depth_of_best?.[uci] ?? null,
        });
      } catch {
        // Fallback to pure chess.js commentary if engine is busy
      }

      const finalRec: MoveRecord = {
        ...tempRec,
        cls: classified.cls,
        epLoss: classified.epLoss,
        epWhiteAfter: classified.epWhiteAfter,
        cpWhiteAfter: cpAfter,
        mateWhiteAfter: mateAfter,
        reason: classified.reason,
      };
      setRecords((prev) => prev.map((r) => (r.ply === ply ? finalRec : r)));

      const comment = buildCoachCommentary({
        fenBefore,
        fenAfter,
        mv,
        isUserMove: true,
        cls: classified.cls,
        epLoss: classified.epLoss,
        bestSan,
        ply,
      });

      setMood(comment.mood);
      setChat((prev) => [
        ...prev.map((c) =>
          c.id === pillId ? { ...c, cls: classified.cls, detail: `${CLASS_META[classified.cls].label} — ${classified.reason}` } : c,
        ),
        {
          id: nextId('coach'),
          kind: 'coach',
          ply,
          text: comment.text,
        },
      ]);

      if (!chBefore.isGameOver()) {
        await triggerCoachReply(
          nextRecords.map((r) => (r.ply === ply ? finalRec : r)),
          classified.epLoss,
        );
      }
    },
    [isUserTurn, liveGame, startFen, strengthElo, prefs.muted, clearIdleTimers, triggerCoachReply],
  );

  const handleUserMove = useCallback(
    (from: string, to: string, isPromo?: boolean) => {
      if (!isUserTurn) {
        setSnapKey((k) => k + 1);
        return;
      }
      if (isPromo) {
        setPendingPromo({ from, to });
        return;
      }
      void commitUserMove(from, to);
    },
    [isUserTurn, commitUserMove],
  );

  const handleUndo = useCallback(() => {
    abortRef.current?.abort();
    setThinking(false);
    clearIdleTimers();
    setHintStage(0);
    setHintArrow(null);

    const recs = recordsRef.current;
    if (recs.length === 0) return;

    // Pop back to before the user's most recent move
    let popCount = 1;
    if (recs[recs.length - 1].color !== userTurnChar && recs.length >= 2) {
      popCount = 2;
    }
    const targetLen = Math.max(0, recs.length - popCount);
    const undonePlies = new Set(recs.slice(targetLen).map((r) => r.ply));
    const userUndone = [...recs.slice(targetLen)].reverse().find((r) => r.color === userTurnChar);

    setRecords(recs.slice(0, targetLen));
    setViewPly(targetLen);
    setChat((prev) =>
      prev.map((c) => (c.kind === 'user' && undonePlies.has(c.ply) ? { ...c, undone: true } : c)),
    );
    if (userUndone) {
      pushChat({
        id: nextId('undo'),
        kind: 'coach',
        ply: targetLen,
        text: `Took back ${userUndone.san}. What else looks good here?`,
      });
    }
    setMood('hint');
  }, [userTurnChar, clearIdleTimers, pushChat]);

  const handleHint = useCallback(async () => {
    if (!isUserTurn || hintBusy) return;
    const nextStage: 1 | 2 = hintStage === 0 ? 1 : 2;
    setHintBusy(true);
    setMood('hint');
    try {
      const ucis = recordsRef.current.map((r) => r.uci);
      const sideIsWhite = liveGame.turn() === 'w';
      const lines = await getBotWorker().analyse(ucis, sideIsWhite, {
        fen: startFen,
        depth: 10,
        multipv: 1,
      });
      const bestUci = lines[0]?.pv_uci[0];
      if (!bestUci) return;
      const hint = buildProgressiveHint(liveGame.fen(), bestUci, nextStage);
      if (!hint) return;
      setHintStage(nextStage);
      setHintArrow(hint.arrow);
      pushChat({
        id: nextId('hint'),
        kind: 'coach',
        ply: recordsRef.current.length,
        text: hint.text,
        chip: hint.chip,
        focused: true,
      });
    } catch {
      onToast('Could not calculate a hint right now.');
    } finally {
      setHintBusy(false);
    }
  }, [isUserTurn, hintBusy, hintStage, liveGame, startFen, pushChat, onToast]);

  const startNewGame = useCallback(
    (opts?: { fen?: string; color?: 'white' | 'black'; elo?: number }) => {
      abortRef.current?.abort();
      clearIdleTimers();
      const nextFen = opts?.fen ?? startFen;
      const nextColor = opts?.color ?? playerColor;
      const nextElo = opts?.elo ?? strengthElo;
      setStartFen(nextFen);
      setPlayerColor(nextColor);
      setFlipped(nextColor === 'black');
      setStrengthElo(nextElo);
      setRecords([]);
      setViewPly(0);
      setThinking(false);
      setHintStage(0);
      setHintArrow(null);
      setExpandedPillId(null);
      setMenuOpen(false);
      setMood('idle');
      setChat([
        {
          id: nextId('welcome'),
          kind: 'coach',
          ply: 0,
          text:
            nextColor === 'white'
              ? `Fresh game (Coach ${nextElo}). Play your opening move — I'll coach you on every key turn.`
              : `Fresh game (Coach ${nextElo}). You've got Black — let me open.`,
        },
      ]);
      const ch = new Chess(nextFen);
      const userCh: Color = nextColor === 'white' ? 'w' : 'b';
      if (ch.turn() !== userCh && !ch.isGameOver()) {
        window.setTimeout(() => {
          void triggerCoachReply([], 0);
        }, 120);
      }
    },
    [startFen, playerColor, strengthElo, clearIdleTimers, triggerCoachReply],
  );

  // If user selects a preset where it's the coach's turn on load, respond automatically
  const buildPgn = () => {
    const ch = new Chess(startFen);
    ch.header(
      'Event',
      'Chess Ultra Coach Game',
      'White',
      playerColor === 'white' ? 'You' : `Coach (${strengthElo})`,
      'Black',
      playerColor === 'black' ? 'You' : `Coach (${strengthElo})`,
    );
    for (const r of records) {
      try {
        ch.move({ from: r.from, to: r.to, promotion: r.uci[4] || undefined });
      } catch {
        break;
      }
    }
    return ch.pgn();
  };

  // Keyboard arrow stepping
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setViewPly((p) => Math.max(0, p - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setViewPly((p) => Math.min(records.length, p + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [records.length]);

  const userInitial = (localStorage.getItem('crl_user') || 'Y').charAt(0).toUpperCase();
  const userName = localStorage.getItem('crl_user') || 'You';
  const moodLabel: Record<CoachMood, string> = {
    idle: 'Watching',
    thinking: 'Thinking…',
    happy: 'Sharp play',
    genius: 'Genius!',
    alert: 'Check carefully',
    hint: 'Ready to nudge',
    deepThink: 'Deep think',
  };

  return (
    <main className="coach-studio">
      <section className="coach-board-col">
        <div className="coach-player-bar top">
          <div className="coach-player-id">
            <span className="coach-avatar-dot coach-side">C</span>
            <span className="coach-player-name">Coach</span>
            <span className="coach-player-elo">{strengthElo}</span>
          </div>
          <span className={`coach-mood-pill mood-${mood}`}>{moodLabel[mood]}</span>
        </div>

        <div className="board-and-eval coach-board-wrap">
          <div className="coach-eval-holder">
            <EvalBar evalSnap={evalSnap} flipped={flipped} />
          </div>
          <ChessBoardView
            fen={currentGame.fen()}
            orientation={flipped ? 'black' : 'white'}
            theme={prefs.theme}
            lastMove={boardLastMove}
            bestArrow={hintArrow}
            badge={boardBadge}
            showArrows={Boolean(hintArrow)}
            showThreat={false}
            interactive={isUserTurn}
            playerColor={playerColor}
            onUserMove={handleUserMove}
            showCoords={prefs.showCoords}
            showDests={prefs.showDests}
            animDurationMs={prefs.fastAnim ? 105 : 170}
            snapKey={snapKey}
          />
          {pendingPromo && (
            <PromotionModal
              color={playerColor}
              onPick={(p) => {
                const move = pendingPromo;
                setPendingPromo(null);
                void commitUserMove(move.from, move.to, p);
              }}
              onCancel={() => {
                setPendingPromo(null);
                setSnapKey((k) => k + 1);
              }}
            />
          )}
        </div>

        <div className="coach-player-bar bottom">
          <div className="coach-player-id">
            <span className="coach-avatar-dot user-side">{userInitial}</span>
            <span className="coach-player-name">{userName}</span>
          </div>
          {activeRecord && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="coach-active-badge" style={{ color: CLASS_META[activeRecord.cls].color }}>
                {activeRecord.san} · {CLASS_META[activeRecord.cls].label}
              </span>
              {(activeRecord.cls === 'genius' || activeRecord.cls === 'brilliant') && (
                <button
                  type="button"
                  className={`share-move-btn ${activeRecord.cls}`}
                  onClick={() =>
                    setShareCard({
                      fenAfter: activeRecord.fenAfter,
                      moveNumber: Math.ceil(activeRecord.ply / 2),
                      color: activeRecord.color === 'w' ? 'white' : 'black',
                      san: activeRecord.san,
                      fromSq: activeRecord.from,
                      toSq: activeRecord.to,
                      cls: activeRecord.cls as 'genius' | 'brilliant',
                      orientation: flipped ? 'black' : 'white',
                      evalLabel:
                        activeRecord.mateWhiteAfter != null
                          ? `M${Math.abs(activeRecord.mateWhiteAfter)}`
                          : activeRecord.cpWhiteAfter != null
                          ? `${activeRecord.cpWhiteAfter >= 0 ? '+' : ''}${(activeRecord.cpWhiteAfter / 100).toFixed(2)}`
                          : 'Winning',
                      rarityTitle: 'EVAL LOSS',
                      rarityLabel: `${(activeRecord.epLoss * 100).toFixed(1)} EP`,
                      modeLabel: `Coach · ${strengthElo}`,
                      playersLine: `${userName} vs Coach (${strengthElo})`,
                      subtitle: activeRecord.reason,
                    })
                  }
                >
                  <Share2 size={11} /> Share
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <aside className="coach-chat-col" aria-label="Live Coach conversation">
        <div className="coach-chat-scroll" ref={chatScrollRef}>
          {chat.map((entry) => {
            if (entry.kind === 'user') {
              const glyph = entry.piece ? PIECE_GLYPHS[(entry.color === 'b' ? entry.piece : entry.piece.toUpperCase())] || '' : '';
              const expanded = expandedPillId === entry.id;
              return (
                <div key={entry.id} className="coach-msg-row user">
                  <button
                    type="button"
                    className={`coach-move-pill${entry.undone ? ' undone' : ''}${viewPly === entry.ply && !entry.undone ? ' active' : ''}`}
                    onClick={() => {
                      if (!entry.undone && entry.ply <= records.length) setViewPly(entry.ply);
                      setExpandedPillId((prev) => (prev === entry.id ? null : entry.id));
                    }}
                    title={entry.undone ? 'Taken back move' : 'Jump to this move'}
                  >
                    {glyph && <span className="coach-pill-glyph" aria-hidden="true">{glyph}</span>}
                    <span className="coach-pill-san">{entry.san}</span>
                    <ChevronDown size={13} className={`coach-pill-chev${expanded ? ' open' : ''}`} />
                  </button>
                  {expanded && entry.detail && <div className="coach-pill-detail">{entry.detail}</div>}
                </div>
              );
            }

            return (
              <div key={entry.id} className="coach-msg-row coach">
                <div className={`coach-bubble${entry.focused ? ' focused' : ''}`}>
                  <p>{entry.text}</p>
                  {entry.chip && (
                    <span className="coach-inline-chip">
                      <span aria-hidden="true">
                        {PIECE_GLYPHS[entry.chip.color === 'b' ? entry.chip.piece : entry.chip.piece.toUpperCase()] || ''}
                      </span>
                      {entry.chip.san}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {thinking && (
            <div className="coach-msg-row coach">
              <div className="coach-bubble coach-typing" aria-label="Coach is thinking">
                <span />
                <span />
                <span />
              </div>
            </div>
          )}
        </div>

        <div className="coach-mascot-stage">
          <CoachMascot mood={mood} onClick={() => void handleHint()} title="Tap mascot for a hint" />
        </div>

        <div className="coach-dock">
          <div className="coach-menu-wrap">
            <button
              type="button"
              className="coach-dock-btn"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label="Coach options"
              title="Game & coach options"
            >
              <MoreHorizontal size={18} />
            </button>
            {menuOpen && (
              <div className="coach-popover" role="menu">
                <div className="coach-pop-group">
                  <span className="coach-pop-label">Play as</span>
                  <div className="coach-pop-seg">
                    <button
                      type="button"
                      className={playerColor === 'white' ? 'active' : ''}
                      onClick={() => startNewGame({ color: 'white' })}
                    >
                      White
                    </button>
                    <button
                      type="button"
                      className={playerColor === 'black' ? 'active' : ''}
                      onClick={() => startNewGame({ color: 'black' })}
                    >
                      Black
                    </button>
                  </div>
                </div>
                <div className="coach-pop-group">
                  <span className="coach-pop-label">Coach strength</span>
                  <select
                    className="coach-pop-select"
                    value={strengthElo}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setStrengthElo(next);
                      setMenuOpen(false);
                      onToast(`Coach strength set to ${next}`);
                    }}
                  >
                    {STRENGTH_OPTIONS.map((o) => (
                      <option key={o.elo} value={o.elo}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="coach-pop-group">
                  <span className="coach-pop-label">Starting position</span>
                  <select
                    className="coach-pop-select"
                    value={startFen}
                    onChange={(e) => startNewGame({ fen: e.target.value })}
                  >
                    {COACH_PRESETS.map((p) => (
                      <option key={p.id} value={p.fen}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="coach-pop-actions">
                  <button
                    type="button"
                    onClick={() => {
                      setFlipped((f) => !f);
                      setMenuOpen(false);
                    }}
                  >
                    <FlipVertical2 size={14} /> Flip board
                  </button>
                  <button type="button" onClick={() => startNewGame()}>
                    <Play size={14} /> New game
                  </button>
                  <button
                    type="button"
                    disabled={records.length === 0}
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenReview(buildPgn());
                    }}
                  >
                    <Search size={14} /> Full Review
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="coach-dock-right">
            <button
              type="button"
              className="coach-dock-btn"
              onClick={handleUndo}
              disabled={records.length === 0}
              aria-label="Undo last move"
              title="Take back move"
            >
              {records.length === 0 ? <RotateCcw size={16} /> : <Undo2 size={16} />}
            </button>
            <button
              type="button"
              className={`coach-dock-btn${hintStage > 0 ? ' lit' : ''}`}
              onClick={() => void handleHint()}
              disabled={!isUserTurn || hintBusy}
              aria-label="Get hint"
              title={hintStage === 0 ? 'Nudge (Hint 1/2)' : 'Show best move (Hint 2/2)'}
            >
              <Lightbulb size={16} />
            </button>
            <button
              type="button"
              className="coach-dock-btn"
              onClick={() => setViewPly((p) => Math.max(0, p - 1))}
              disabled={viewPly <= 0}
              aria-label="Previous move"
              title="Previous move (Left Arrow)"
            >
              <ChevronLeft size={17} />
            </button>
            <button
              type="button"
              className="coach-dock-btn"
              onClick={() => setViewPly((p) => Math.min(records.length, p + 1))}
              disabled={viewPly >= records.length}
              aria-label="Next move"
              title="Next move (Right Arrow)"
            >
              <ChevronRight size={17} />
            </button>
          </div>
        </div>
      </aside>
      <ShareCardModal
        open={Boolean(shareCard)}
        card={shareCard}
        onClose={() => setShareCard(null)}
        onToast={onToast}
      />
    </main>
  );
};
