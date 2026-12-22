import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ArrowLeft, CheckCircle2, ExternalLink, Lightbulb, RotateCcw, Sparkles, Star } from 'lucide-react';
import { ChessBoardView } from './ChessBoardView';
import { PromotionModal } from './PromotionModal';
import { analyzePositionBrowser } from '../engine/browserReview';
import { playMoveSound } from '../sound';
import type { UserPrefs } from './SettingsModal';

interface PracticeLesson {
  id: string;
  study: string;
  category: string;
  title: string;
  fen: string;
  orientation: 'white' | 'black';
  goal: 'win' | 'draw';
  mateIn: number | null;
  description: string;
  sourceUrl: string;
  annotator: string;
}

const PROG_KEY = 'chess_ultra_practice_progress_v1';
let cachedLessonsPromise: Promise<PracticeLesson[]> | null = null;
function fetchPracticeOnce(): Promise<PracticeLesson[]> {
  if (!cachedLessonsPromise) {
    cachedLessonsPromise = fetch('/practice_lessons.json?v=1')
      .then((r) => (r.ok ? r.json() : []))
      .then((d: PracticeLesson[]) => (Array.isArray(d) ? d : []))
      .catch(() => {
        cachedLessonsPromise = null;
        return [];
      });
  }
  return cachedLessonsPromise;
}

function loadProg(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(PROG_KEY) || '{}') || {}; } catch { return {}; }
}

interface Props {
  prefs: UserPrefs;
  onToast: (msg: string) => void;
}

export const PracticeLessonsPanel: React.FC<Props> = ({ prefs, onToast }) => {
  const [lessons, setLessons] = useState<PracticeLesson[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState('All');
  const [studyFilter, setStudyFilter] = useState('All');
  const [doneMap, setDoneMap] = useState<Record<string, boolean>>(loadProg);

  const [active, setActive] = useState<PracticeLesson | null>(null);
  const [fen, setFen] = useState(new Chess().fen());
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [bestUci, setBestUci] = useState<string | null>(null);
  const [bestSan, setBestSan] = useState<string | null>(null);
  const [evalBeforeCp, setEvalBeforeCp] = useState<number>(0);
  const [thinking, setThinking] = useState(false);
  const [status, setStatus] = useState('');
  const [wrongMsg, setWrongMsg] = useState('');
  const [showArrow, setShowArrow] = useState(false);
  const [solved, setSolved] = useState(false);
  const [snapKey, setSnapKey] = useState(0);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const timersRef = useRef<number[]>([]);

  const clearTimers = () => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
  };

  useEffect(() => {
    let alive = true;
    fetchPracticeOnce()
      .then((d) => { if (alive) setLessons(d); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; clearTimers(); };
  }, []);

  const categories = useMemo(() => ['All', ...Array.from(new Set(lessons.map((l) => l.category)))], [lessons]);
  const studies = useMemo(() => {
    const base = category === 'All' ? lessons : lessons.filter((l) => l.category === category);
    return ['All', ...Array.from(new Set(base.map((l) => l.study)))];
  }, [lessons, category]);
  const visible = useMemo(
    () => lessons.filter((l) => (category === 'All' || l.category === category) && (studyFilter === 'All' || l.study === studyFilter)),
    [lessons, category, studyFilter]
  );

  const inspectPosition = async (posFen: string, orient: 'white' | 'black') => {
    try {
      const pvs = await analyzePositionBrowser([], 1, 200_000, 14, { fen: posFen });
      const top = pvs[0];
      if (!top) return null;
      const whiteSign = orient === 'white' ? 1 : -1;
      const cpMover = top.mate !== null ? (top.mate > 0 ? 10000 : -10000) * whiteSign : (top.cp ?? 0) * whiteSign;
      return { uci: top.uci, san: top.san, cpMover, mate: top.mate };
    } catch {
      return null;
    }
  };

  const openLesson = async (l: PracticeLesson) => {
    clearTimers();
    setActive(l);
    setFen(l.fen);
    setLastMove(null);
    setBestUci(null);
    setBestSan(null);
    setShowArrow(false);
    setWrongMsg('');
    setSolved(false);
    setPendingPromo(null);
    setSnapKey((k) => k + 1);
    setStatus(l.mateIn ? `Deliver checkmate in ${l.mateIn}!` : `Find the winning tactic for ${l.orientation}!`);
    setThinking(true);
    const info = await inspectPosition(l.fen, l.orientation);
    if (info) {
      setBestUci(info.uci);
      setBestSan(info.san);
      setEvalBeforeCp(info.cpMover);
    }
    setThinking(false);
  };

  const handleMove = async (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n') => {
    if (!active || thinking || solved) return;
    setPendingPromo(null);
    const ch = new Chess(fen);
    let mv = null;
    try { mv = ch.move({ from, to, promotion: promo }); } catch { return; }
    if (!mv) return;
    const playedUci = `${from}${to}${promo || ''}`;
    const prevFen = fen;
    const prevLast = lastMove;
    const afterFen = ch.fen();
    setFen(afterFen);
    setLastMove([from, to]);
    setWrongMsg('');
    setShowArrow(false);
    playMoveSound({ isCapture: Boolean(mv.captured), isCheck: mv.san.includes('+') || mv.san.includes('#'), isPromo: Boolean(mv.promotion) }, prefs.muted);

    if (ch.isCheckmate()) {
      setSolved(true);
      const next = { ...doneMap, [active.id]: true };
      setDoneMap(next);
      try { localStorage.setItem(PROG_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      setStatus(`Checkmate! "${active.title}" mastered!`);
      playMoveSound({ cls: 'brilliant' }, prefs.muted);
      onToast('Lesson mastered!');
      return;
    }

    setThinking(true);
    const info = await inspectPosition(afterFen, active.orientation);
    const isBest = Boolean(bestUci && playedUci === bestUci);
    const cpDrop = info ? evalBeforeCp - info.cpMover : 0;

    if (!isBest && cpDrop >= 180) {
      playMoveSound({ cls: 'blunder' }, prefs.muted);
      setWrongMsg(`Wrong (${mv.san}) — snapping back${bestSan ? ` to show ${bestSan}` : ''}!`);
      setShowArrow(true);
      const id = window.setTimeout(() => {
        setFen(prevFen);
        setLastMove(prevLast);
        setSnapKey((k) => k + 1);
        setThinking(false);
      }, 320);
      timersRef.current.push(id);
      return;
    }

    // Winning tactical move — celebrate immediately if non-mate goal, or play opponent defense!
    if (!active.mateIn && (isBest || (info && info.cpMover >= 320))) {
      setSolved(true);
      const next = { ...doneMap, [active.id]: true };
      setDoneMap(next);
      try { localStorage.setItem(PROG_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      setStatus(`Clean find (${mv.san})! Keep going or advance to the next pattern!`);
      playMoveSound({ cls: 'great' }, prefs.muted);
      onToast(`Solved: ${mv.san}!`);
      setThinking(false);
      return;
    }

    if (info?.uci) {
      const ch2 = new Chess(afterFen);
      try {
        const opp = ch2.move({ from: info.uci.slice(0, 2), to: info.uci.slice(2, 4), promotion: info.uci[4] || undefined });
        if (opp) {
          const nextFen = ch2.fen();
          setFen(nextFen);
          setLastMove([opp.from, opp.to]);
          playMoveSound({ isCapture: Boolean(opp.captured), isCheck: opp.san.includes('+'), isOpponent: true }, prefs.muted);
          const follow = await inspectPosition(nextFen, active.orientation);
          if (follow) {
            setBestUci(follow.uci);
            setBestSan(follow.san);
            setEvalBeforeCp(follow.cpMover);
          }
        }
      } catch { /* ignore */ }
    }
    setThinking(false);
  };

  const hintArrow: [string, string] | null = showArrow && bestUci ? [bestUci.slice(0, 2), bestUci.slice(2, 4)] : null;

  if (!active) {
    const doneCount = Object.keys(doneMap).length;
    return (
      <div className="endgames-browse">
        <div className="rep-header-bar">
          <div>
            <h2><Sparkles size={19} className="brand-icon" /> Lichess Practice: Checkmates &amp; Tactics</h2>
            <p className="muted-sub">
              Official <code>lichess.org/practice</code> curriculum (Checkmate Patterns I–IV, Pin, Skewer, Fork, Discovered, Double Check, Overloaded, Zwischenzug, Zugzwang, Interference, Greek Gift) · <strong>{doneCount}/{lessons.length}</strong> mastered
            </p>
          </div>
        </div>
        <div className="filter-pills" style={{ marginBottom: 8 }}>
          {categories.map((c) => (
            <button key={c} className={category === c ? 'active' : ''} onClick={() => { setCategory(c); setStudyFilter('All'); }}>
              {c} ({c === 'All' ? lessons.length : lessons.filter((l) => l.category === c).length})
            </button>
          ))}
        </div>
        {studies.length > 2 && (
          <div style={{ marginBottom: 12 }}>
            <select className="compact-select" value={studyFilter} onChange={(e) => setStudyFilter(e.target.value)}>
              {studies.map((s) => <option key={s} value={s}>{s === 'All' ? 'All Studies' : s}</option>)}
            </select>
          </div>
        )}
        {loading && <div className="empty-state">Loading official Lichess Practice lessons…</div>}
        <div className="rep-grid">
          {visible.map((l) => (
            <div key={l.id} className="rep-card">
              <div className="rep-card-top">
                <div className="rep-badges">
                  <span className={`color-pill ${l.orientation}`}>{l.orientation === 'white' ? 'White' : 'Black'}</span>
                  <span className="eco-pill">{l.mateIn ? `Mate in ${l.mateIn}` : l.study}</span>
                </div>
                {doneMap[l.id] && <Star size={13} fill="#f7c548" color="#f7c548" />}
              </div>
              <h3>{l.title}</h3>
              <p className="rep-desc">{l.description}</p>
              <div className="rep-card-actions">
                <button className="primary-btn sm" onClick={() => openLesson(l)}>
                  {doneMap[l.id] ? 'Replay' : 'Solve'}
                </button>
                <a className="icon-link-btn" href={l.sourceUrl} target="_blank" rel="noreferrer" title="Open on Lichess">
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const nextLesson = visible[(visible.findIndex((x) => x.id === active.id) + 1) % Math.max(1, visible.length)] || active;

  return (
    <div className="train-workspace">
      <section className="board-column">
        <div className="train-top-strip">
          <button className="ghost-btn sm" onClick={() => { clearTimers(); setActive(null); }}>
            <ArrowLeft size={14} /> All Practice
          </button>
          <strong>{active.title}</strong>
          <span className="eco-pill">{active.mateIn ? `Mate in ${active.mateIn}` : active.study}</span>
        </div>
        <div className="board-and-eval" style={{ position: 'relative' }}>
          <ChessBoardView
            fen={fen}
            orientation={active.orientation}
            theme={prefs.theme}
            lastMove={lastMove}
            bestArrow={hintArrow}
            showArrows={true}
            showCoords={prefs.showCoords}
            showDests={prefs.showDests}
            animDurationMs={prefs.fastAnim ? 105 : 175}
            snapKey={snapKey}
            interactive={!thinking && !solved}
            playerColor={active.orientation}
            onUserMove={(from, to, isPromo) => {
              if (isPromo && !prefs.autoQueen) {
                setPendingPromo({ from, to });
                return;
              }
              handleMove(from, to, isPromo ? 'q' : undefined);
            }}
          />
          {pendingPromo && (
            <PromotionModal
              color={fen.split(' ')[1] === 'b' ? 'black' : 'white'}
              onPick={(p) => {
                const { from, to } = pendingPromo;
                setPendingPromo(null);
                handleMove(from, to, p);
              }}
              onCancel={() => {
                setPendingPromo(null);
                setSnapKey((k) => k + 1);
              }}
            />
          )}
        </div>
      </section>

      <aside className="sidebar train-side">
        <div className="train-panel-body">
          <div className="drill-card">
            <div className="drill-card-head">
              <span className="eco-pill">{active.study}</span>
              {solved && <span className="solved-chip"><CheckCircle2 size={12} /> Mastered</span>}
            </div>
            <h3>{active.title}</h3>
            {wrongMsg ? (
              <div className="wrong-flash-banner">{wrongMsg}</div>
            ) : (
              <p className="coach-text">{status}</p>
            )}
            <div className="comment-box">{active.description}</div>
            <div className="row-btns wrap">
              {wrongMsg && bestUci && (
                <button className="primary-btn sm" disabled={thinking} onClick={() => handleMove(bestUci.slice(0, 2), bestUci.slice(2, 4), (bestUci[4] as 'q' | 'r' | 'b' | 'n') || undefined)}>
                  Play {bestSan || 'Best'} →
                </button>
              )}
              <button className="ghost-btn sm" disabled={!bestUci} onClick={() => setShowArrow(true)}>
                <Lightbulb size={13} /> Show Arrow{bestSan && showArrow ? ` (${bestSan})` : ''}
              </button>
              <button className="ghost-btn sm" onClick={() => openLesson(active)}>
                <RotateCcw size={13} /> Reset
              </button>
              <button className="primary-btn sm" onClick={() => openLesson(nextLesson)}>
                Next Lesson →
              </button>
              <a className="ghost-btn sm" href={active.sourceUrl} target="_blank" rel="noreferrer">
                Lichess <ExternalLink size={11} />
              </a>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
};
