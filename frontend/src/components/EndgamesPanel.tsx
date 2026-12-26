import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Lightbulb,
  RotateCcw,
  Shield,
  Star,
  Undo2,
} from 'lucide-react';
import { ChessBoardView } from './ChessBoardView';
import { PromotionModal } from './PromotionModal';
import { playMoveSound } from '../sound';
import {
  isDrawCategory,
  isWinCategory,
  loadEndgameProgress,
  markEndgameComplete,
  queryEndgameMove,
  type TablebaseEval,
} from '../training/endgameRunner';
import type { EndgameItem, EndgameProgress } from '../training/types';
import type { UserPrefs } from './SettingsModal';

interface Props {
  prefs: UserPrefs;
  onToast: (msg: string) => void;
}

let cachedEndgamesPromise: Promise<EndgameItem[]> | null = null;
function fetchEndgamesOnce(): Promise<EndgameItem[]> {
  if (!cachedEndgamesPromise) {
    cachedEndgamesPromise = fetch('/endgames.json?v=2')
      .then((r) => (r.ok ? r.json() : []))
      .then((data: EndgameItem[]) => (Array.isArray(data) ? data : []))
      .catch(() => {
        cachedEndgamesPromise = null;
        return [];
      });
  }
  return cachedEndgamesPromise;
}

export const EndgamesPanel: React.FC<Props> = ({ prefs, onToast }) => {
  const [items, setItems] = useState<EndgameItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<string>('All');
  const [progress, setProgress] = useState<EndgameProgress>(() => loadEndgameProgress());

  const [active, setActive] = useState<EndgameItem | null>(null);
  const [history, setHistory] = useState<Array<{ fen: string; lastMove: [string, string] | null }>>([]);
  const [fen, setFen] = useState(new Chess().fen());
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [thinking, setThinking] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [tbInfo, setTbInfo] = useState<TablebaseEval | null>(null);
  const [showHint, setShowHint] = useState(false);
  const [showArrow, setShowArrow] = useState(false);
  const [undos, setUndos] = useState(0);
  const [usedHint, setUsedHint] = useState(false);
  const [wrongMsg, setWrongMsg] = useState('');
  const [snapKey, setSnapKey] = useState(0);
  const [clearPremoveKey, setClearPremoveKey] = useState(0);
  const premoveRef = useRef<{ orig: string; dest: string } | null>(null);
  const handlePlayerMoveRef = useRef<
    (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n', fenOverride?: string, tbOverride?: TablebaseEval | null) => void
  >(() => {});
  const [completedNow, setCompletedNow] = useState(false);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const timersRef = useRef<number[]>([]);
  const clearTimers = () => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  };
  const scheduleTimer = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((x) => x !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  };

  useEffect(() => {
    let activeMount = true;
    fetchEndgamesOnce()
      .then((data) => {
        if (activeMount) setItems(data);
      })
      .finally(() => {
        if (activeMount) setLoading(false);
      });
    return () => {
      activeMount = false;
      clearTimers();
    };
  }, []);

  const categories = useMemo(() => ['All', ...Array.from(new Set(items.map((i) => i.category)))], [items]);
  const visible = useMemo(
    () => (category === 'All' ? items : items.filter((i) => i.category === category)),
    [items, category]
  );

  const openEndgame = (it: EndgameItem) => {
    clearTimers();
    setActive(it);
    setFen(it.fen);
    setHistory([{ fen: it.fen, lastMove: null }]);
    setLastMove(null);
    setStatusMsg(it.goal === 'win' ? 'Win this position against tablebase / SF19 defense!' : 'Hold the draw against optimal defense!');
    setTbInfo(null);
    setShowHint(false);
    setShowArrow(false);
    setUndos(0);
    setUsedHint(false);
    setWrongMsg('');
    setPendingPromo(null);
    premoveRef.current = null;
    setCompletedNow(false);
    setSnapKey((k) => k + 1);
    setThinking(false);
    queryEndgameMove(it.fen).then(setTbInfo);
  };

  const checkOutcome = (ch: Chess, item: EndgameItem, moveCount: number): boolean => {
    if (!ch.isGameOver()) return false;
    const isWhiteOrient = item.orientation === 'white';
    let passed = false;
    if (ch.isCheckmate()) {
      const loserIsWhite = ch.turn() === 'w';
      passed = isWhiteOrient ? !loserIsWhite : loserIsWhite;
      setStatusMsg(passed ? 'Checkmate! Endgame mastered!' : 'You got checkmated — Reset to retry.');
    } else {
      passed = item.goal === 'draw';
      setStatusMsg(passed ? 'Draw held! Perfect defense!' : 'Stalemate / draw — reset to go for the win!');
    }
    if (passed) {
      const stars = undos === 0 && !usedHint ? 3 : undos <= 1 ? 2 : 1;
      setProgress(markEndgameComplete(item.id, stars, moveCount));
      setCompletedNow(true);
      playMoveSound({ cls: 'brilliant' }, prefs.muted);
      onToast(`Endgame complete! ${'★'.repeat(stars)}`);
    } else {
      playMoveSound({ cls: 'blunder' }, prefs.muted);
    }
    return true;
  };

  const handlePlayerMove = async (
    from: string,
    to: string,
    promo?: 'q' | 'r' | 'b' | 'n',
    fenOverride?: string,
    tbOverride?: TablebaseEval | null
  ) => {
    if (!active || (!fenOverride && thinking) || completedNow) return;
    setPendingPromo(null);
    const curFen = fenOverride || fen;
    const ch = new Chess(curFen);
    let mv = null;
    try {
      mv = ch.move({ from, to, promotion: promo || undefined });
    } catch {
      return;
    }
    if (!mv) return;
    playMoveSound({ isCapture: mv.san.includes('x'), isCheck: mv.san.includes('+'), isPromo: mv.san.includes('=') }, prefs.muted);

    const beforeFen = curFen;
    const beforeLastMove = lastMove;
    const prevTb = tbOverride !== undefined ? tbOverride : tbInfo;
    const afterPlayerFen = ch.fen();
    setFen(afterPlayerFen);
    setLastMove([from, to]);
    setWrongMsg('');
    setShowArrow(false);

    if (checkOutcome(ch, active, history.length)) return;

    // Query TB7 / SF19 for BOTH grading the player's move & finding the engine's best defense!
    setThinking(true);
    const oppEval = await queryEndgameMove(afterPlayerFen);

    // Only snap back when the position ACTUALLY worsened relative to the real TB7/SF19 eval before this move!
    // Never reject the tablebase's own best move (prevTb.bestMoveUci)!
    const playedUci = `${from}${to}${promo || ''}`;
    const isBestMove = Boolean(prevTb?.bestMoveUci && playedUci === prevTb.bestMoveUci);
    const wasWinning = !prevTb || prevTb.category === 'unknown' ? active.goal === 'win' : isWinCategory(prevTb.category);
    const wasDrawing = !prevTb || prevTb.category === 'unknown' ? active.goal === 'draw' : isDrawCategory(prevTb.category);
    // NOTE: oppEval.category is from the OPPONENT's perspective!
    const oppIsWinning = isWinCategory(oppEval.category);
    const oppIsDrawing = oppEval.category === 'draw';
    const slippedWin = !isBestMove && active.goal === 'win' && wasWinning && (oppIsDrawing || oppIsWinning);
    const lostDraw = !isBestMove && active.goal === 'draw' && wasDrawing && oppIsWinning;
    if (slippedWin || lostDraw) {
      playMoveSound({ cls: 'blunder' }, prefs.muted);
      const outcomeTxt = oppIsWinning ? 'a loss' : 'a draw';
      setWrongMsg(
        `Wrong (${mv.san}) — slips to ${outcomeTxt}! Snapping back${prevTb?.bestMoveSan ? ` to show ${prevTb.bestMoveSan}` : ''}.`
      );
      setStatusMsg('Try the highlighted tablebase/engine move!');
      setShowHint(true);
      setShowArrow(true);
      setUndos((u) => u + 1);
      scheduleTimer(() => {
        setFen(beforeFen);
        setLastMove(beforeLastMove);
        setTbInfo(prevTb);
        setSnapKey((k) => k + 1);
        setThinking(false);
      }, 360);
      return;
    }

    setHistory((h) => [...h, { fen: afterPlayerFen, lastMove: [from, to] }]);
    setTbInfo(oppEval);
    setStatusMsg(active.goal === 'win' ? 'Accurate move! Keep pressing the win.' : 'Solid defense — holding the draw!');

    if (oppEval.bestMoveUci) {
      await new Promise((r) => setTimeout(r, 260));
      const ch2 = new Chess(afterPlayerFen);
      try {
        const oppMv = ch2.move({
          from: oppEval.bestMoveUci.slice(0, 2),
          to: oppEval.bestMoveUci.slice(2, 4),
          promotion: oppEval.bestMoveUci[4] || undefined,
        });
        if (oppMv) {
          const nextFen = ch2.fen();
          setFen(nextFen);
          setLastMove([oppMv.from, oppMv.to]);
          setHistory((h) => [...h, { fen: nextFen, lastMove: [oppMv.from, oppMv.to] }]);
          playMoveSound({ isCapture: oppMv.san.includes('x'), isCheck: oppMv.san.includes('+'), isOpponent: true }, prefs.muted);
          const over = checkOutcome(ch2, active, history.length + 1);
          const nextTb = await queryEndgameMove(nextFen);
          setTbInfo(nextTb);
          setThinking(false);
          if (!over) {
            const pm = premoveRef.current;
            if (pm) {
              premoveRef.current = null;
              setClearPremoveKey((k) => k + 1);
              scheduleTimer(() => {
                try {
                  const test = new Chess(nextFen);
                  const ok = test.move({ from: pm.orig, to: pm.dest, promotion: 'q' });
                  if (ok) handlePlayerMoveRef.current(pm.orig, pm.dest, ok.promotion ? 'q' : undefined, nextFen, nextTb);
                } catch {
                  // illegal premove discarded
                }
              }, 30);
            }
          }
          return;
        }
      } catch {
        // ignore
      }
    }
    setThinking(false);
  };
  handlePlayerMoveRef.current = handlePlayerMove;

  const handleUndo = () => {
    if (history.length <= 1 || thinking) return;
    clearTimers();
    const drop = history.length >= 3 ? 2 : 1;
    const nextHist = history.slice(0, history.length - drop);
    const tip = nextHist[nextHist.length - 1];
    setHistory(nextHist);
    setFen(tip.fen);
    setLastMove(tip.lastMove);
    setUndos((u) => u + 1);
    setCompletedNow(false);
    setStatusMsg('Move undone — try another approach!');
    queryEndgameMove(tip.fen).then(setTbInfo);
  };

  const fallbackSolutionUci = useMemo(() => {
    if (!active?.solutionSan?.length) return null;
    try {
      const ch = new Chess(fen);
      const mv = ch.move(active.solutionSan[0]);
      return mv ? `${mv.from}${mv.to}${mv.promotion || ''}` : null;
    } catch {
      return null;
    }
  }, [active, fen]);

  const effectiveBestUci = tbInfo?.bestMoveUci || fallbackSolutionUci;
  const hintArrow: [string, string] | null =
    showArrow && effectiveBestUci
      ? [effectiveBestUci.slice(0, 2), effectiveBestUci.slice(2, 4)]
      : null;

  if (!active) {
    const completedCount = Object.keys(progress.completed).length;
    return (
      <div className="endgames-browse">
        <div className="rep-header-bar">
          <div>
            <h2>
              <Shield size={19} className="brand-icon" /> Endgame Practice (Lichess Practice + TB7)
            </h2>
            <p className="muted-sub">
              Official <code>lichess.org/practice</code> studies backed by 7-piece Syzygy Tablebase &amp; SF19 WASM ·{' '}
              <strong>{completedCount}/{items.length}</strong> mastered
            </p>
          </div>
        </div>
        <div className="filter-pills" style={{ marginBottom: 12 }}>
          {categories.map((cat) => (
            <button key={cat} className={category === cat ? 'active' : ''} onClick={() => setCategory(cat)}>
              {cat} ({cat === 'All' ? items.length : items.filter((i) => i.category === cat).length})
            </button>
          ))}
        </div>
        {loading && <div className="empty-state">Loading official Lichess Practice endgames…</div>}
        <div className="rep-grid">
          {visible.map((it) => {
            const prog = progress.completed[it.id];
            return (
              <div key={it.id} className="rep-card">
                <div className="rep-card-top">
                  <div className="rep-badges">
                    <span className={`color-pill ${it.goal === 'win' ? 'white' : 'black'}`}>
                      {it.goal === 'win' ? 'Win' : 'Hold Draw'}
                    </span>
                    <span className="eco-pill">{it.category}</span>
                  </div>
                  {prog && (
                    <span className="star-row">
                      {Array.from({ length: prog.stars }).map((_, i) => (
                        <Star key={i} size={12} fill="#f7c548" color="#f7c548" />
                      ))}
                    </span>
                  )}
                </div>
                <h3>{it.title}</h3>
                <p className="rep-desc">{it.description}</p>
                <div className="rep-card-actions">
                  <button className="primary-btn sm" onClick={() => openEndgame(it)}>
                    {prog ? 'Replay' : 'Practice'}
                  </button>
                  {it.sourceUrl && (
                    <a className="icon-link-btn" href={it.sourceUrl} target="_blank" rel="noreferrer" title="View on Lichess">
                      <ExternalLink size={12} />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const pool = visible.length > 0 ? visible : items;
  const nextItem = pool[(Math.max(0, pool.findIndex((i) => i.id === active.id)) + 1) % pool.length];

  return (
    <div className="train-workspace">
      <section className="board-column">
        <div className="train-top-strip">
          <button className="ghost-btn sm" onClick={() => setActive(null)}>
            <ArrowLeft size={14} /> All Endgames
          </button>
          <strong>{active.title}</strong>
          <span className={`color-pill ${active.goal === 'win' ? 'white' : 'black'}`}>
            {active.goal === 'win' ? 'Win' : 'Draw'}
          </span>
        </div>
        <div className="board-and-eval" style={{ position: 'relative' }}>
          <ChessBoardView
            fen={fen}
            orientation={active.orientation}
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
            interactive={!thinking && !completedNow}
            playerColor={active.orientation}
            allowPremove={!completedNow}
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
          <button className="ctrl-btn" onClick={handleUndo} disabled={history.length <= 1 || thinking} title="Undo move">
            <Undo2 size={15} />
          </button>
          <button className="ctrl-btn" onClick={() => openEndgame(active)} title="Reset position">
            <RotateCcw size={15} />
          </button>
          <span className="ctrl-info">
            {tbInfo ? `Oracle: ${tbInfo.source.toUpperCase()} (${tbInfo.category})` : 'Checking TB7…'}
          </span>
          {active.sourceUrl && (
            <a className="ghost-btn sm" href={active.sourceUrl} target="_blank" rel="noreferrer">
              Lichess <ExternalLink size={11} />
            </a>
          )}
        </div>
      </section>

      <aside className="sidebar train-side">
        <div className="train-panel-body">
          <div className="drill-card">
            <div className="drill-card-head">
              <span className="eco-pill">{active.category}</span>
              {completedNow && (
                <span className="solved-chip">
                  <CheckCircle2 size={12} /> Complete
                </span>
              )}
            </div>
            <h3>{active.title}</h3>
            {wrongMsg ? (
              <div className="wrong-flash-banner">{wrongMsg}</div>
            ) : (
              <p className="coach-text">{statusMsg}</p>
            )}
            <div className="comment-box">{active.description}</div>
            {showHint && (
              <div className="comment-box hint">
                <strong>Hint:</strong> {active.hint}
                {tbInfo?.bestMoveSan && ` (Best: ${tbInfo.bestMoveSan})`}
              </div>
            )}
            {active.solutionSan && active.solutionSan.length > 0 && showHint && (
              <div className="muted-sub">Study line: {active.solutionSan.slice(0, 10).join(' ')}</div>
            )}
            <div className="row-btns wrap">
              {wrongMsg && effectiveBestUci && (
                <button
                  className="primary-btn sm"
                  disabled={thinking}
                  onClick={() => {
                    const u = effectiveBestUci;
                    handlePlayerMove(u.slice(0, 2), u.slice(2, 4), (u[4] as 'q' | 'r' | 'b' | 'n') || undefined);
                  }}
                >
                  Play {tbInfo?.bestMoveSan || active.solutionSan?.[0] || 'Best'} →
                </button>
              )}
              <button
                className="ghost-btn sm"
                onClick={() => {
                  setUsedHint(true);
                  if (!showHint) setShowHint(true);
                  else setShowArrow(true);
                }}
              >
                <Lightbulb size={13} /> {showHint ? 'Show Best Arrow' : 'Hint'}
              </button>
              <button className="ghost-btn sm" onClick={() => openEndgame(active)}>
                <RotateCcw size={13} /> Reset
              </button>
              <button className="primary-btn sm" onClick={() => openEndgame(nextItem)}>
                Next Endgame →
              </button>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
};
