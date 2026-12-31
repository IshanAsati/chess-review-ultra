import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, RotateCcw, Timer, Trophy } from 'lucide-react';
import { ChessBoardView } from './ChessBoardView';
import { playGameEventSound, playMoveSound } from '../sound';
import type { UserPrefs } from './SettingsModal';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['1', '2', '3', '4', '5', '6', '7', '8'];
const COORD_KEY = 'chess_ultra_coord_best_v1';
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLANK_FEN = '8/8/8/8/8/8/8/8 w - - 0 1';

function randomSquare(prev?: string): string {
  for (let i = 0; i < 8; i++) {
    const sq = `${FILES[Math.floor(Math.random() * 8)]}${RANKS[Math.floor(Math.random() * 8)]}`;
    if (sq !== prev) return sq;
  }
  return 'e4';
}

interface Props {
  prefs: UserPrefs;
  onToast: (msg: string) => void;
}

export const CoordinatesPanel: React.FC<Props> = ({ prefs, onToast }) => {
  const [sideChoice, setSideChoice] = useState<'white' | 'random' | 'black'>('white');
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [showLabels, setShowLabels] = useState(false);
  const [showPieces, setShowPieces] = useState(true);
  const [active, setActive] = useState(false);
  const [timeLeft, setTimeLeft] = useState(30);
  const [target, setTarget] = useState('e4');
  const [score, setScore] = useState(0);
  const [wrongCount, setWrongCount] = useState(0);
  const [streak, setStreak] = useState(0);
  const [lastMiss, setLastMiss] = useState<{ clicked: string; target: string } | null>(null);
  const [best, setBest] = useState<number>(() => {
    try {
      return Number(localStorage.getItem(COORD_KEY) || '0') || 0;
    } catch {
      return 0;
    }
  });
  const [flash, setFlash] = useState<{ sq: string; ok: boolean } | null>(null);
  const [done, setDone] = useState(false);
  const timerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const hitLayerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    timerRef.current = window.setInterval(() => {
      setTimeLeft((t) => {
        if (t <= 1) {
          if (timerRef.current) window.clearInterval(timerRef.current);
          setActive(false);
          setDone(true);
          playGameEventSound('win', prefs.muted);
          return 0;
        }
        return t - 1;
      });
    }, 1000);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [active, prefs.muted]);

  useEffect(() => {
    if (done && score > best) {
      setBest(score);
      try {
        localStorage.setItem(COORD_KEY, String(score));
      } catch {
        /* ignore */
      }
      onToast(`New best: ${score}`);
    }
  }, [done, score, best, onToast]);

  const scheduleFlash = useCallback((sq: string, ok: boolean) => {
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    setFlash({ sq, ok });
    flashTimerRef.current = window.setTimeout(() => {
      setFlash(null);
      flashTimerRef.current = null;
    }, 260);
  }, []);

  const start = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    const o: 'white' | 'black' =
      sideChoice === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : sideChoice;
    setOrientation(o);
    setScore(0);
    setWrongCount(0);
    setStreak(0);
    setLastMiss(null);
    setTimeLeft(30);
    setDone(false);
    setFlash(null);
    setTarget(randomSquare());
    setActive(true);
  }, [sideChoice]);

  const handleBoardPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!active || !hitLayerRef.current) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      const rect = hitLayerRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = (e.clientX - rect.left) / rect.width;
      const y = (e.clientY - rect.top) / rect.height;
      if (x < 0 || x >= 1 || y < 0 || y >= 1) return;
      const col = Math.min(7, Math.max(0, Math.floor(x * 8)));
      const row = Math.min(7, Math.max(0, Math.floor(y * 8)));
      const file = orientation === 'white' ? FILES[col] : FILES[7 - col];
      const rank = orientation === 'white' ? RANKS[7 - row] : RANKS[row];
      const clicked = `${file}${rank}`;

      if (clicked === target) {
        setScore((s) => s + 1);
        setStreak((st) => st + 1);
        setLastMiss(null);
        scheduleFlash(clicked, true);
        playMoveSound({ cls: 'great' }, prefs.muted);
        setTarget(randomSquare(target));
      } else {
        setWrongCount((w) => w + 1);
        setStreak(0);
        setLastMiss({ clicked, target });
        scheduleFlash(clicked, false);
        playMoveSound({ cls: 'blunder' }, prefs.muted);
      }
    },
    [active, orientation, target, prefs.muted, scheduleFlash],
  );

  const acc = score + wrongCount > 0 ? Math.round((score / (score + wrongCount)) * 100) : 100;

  const coordOverlay = (
    <div
      ref={hitLayerRef}
      className={`coord-hit-layer ${active ? 'active' : ''}`}
      onPointerDown={handleBoardPointerDown}
      role="application"
      aria-label={active ? `Click square ${target}` : 'Coordinate trainer board'}
    >
      {active && (
        <div className="coord-target-overlay" aria-live="polite">
          {target}
        </div>
      )}
      {flash &&
        (() => {
          const col =
            orientation === 'white' ? FILES.indexOf(flash.sq[0]) : 7 - FILES.indexOf(flash.sq[0]);
          const row =
            orientation === 'white' ? 7 - RANKS.indexOf(flash.sq[1]) : RANKS.indexOf(flash.sq[1]);
          return (
            <div
              className={`coord-flash ${flash.ok ? 'ok' : 'bad'}`}
              style={{ left: `${col * 12.5}%`, top: `${row * 12.5}%` }}
            />
          );
        })()}
    </div>
  );

  return (
    <div className="train-workspace">
      <section className="board-column">
        <div className="train-top-strip">
          <Compass size={15} className="brand-icon" />
          <strong>Coordinates</strong>
          {active && <span className="coord-target-pill">Find {target}</span>}
          <span className="rush-timer">
            <Timer size={13} /> {timeLeft}s
          </span>
          <span className="rush-score-pill">Score: {score}</span>
          <span className="eco-pill">Best: {best}</span>
        </div>

        <div className="board-and-eval" style={{ position: 'relative' }}>
          <ChessBoardView
            key={`coord-board-${showLabels}`}
            fen={showPieces ? START_FEN : BLANK_FEN}
            orientation={orientation}
            theme={prefs.theme}
            showCoords={showLabels}
            showArrows={false}
            showDests={false}
            interactive={false}
            overlay={coordOverlay}
          />
        </div>
      </section>

      <aside className="sidebar train-side">
        <div className="train-panel-body">
          <div className="mode-hero-card" style={{ padding: 18 }}>
            <Trophy size={26} style={{ color: '#dcb360' }} />
            <h3 style={{ margin: '4px 0' }}>
              {done ? `Round complete: ${score}` : 'Find squares on the board'}
            </h3>
            <p className="muted-sub">
              Click each target coordinate as quickly as you can in <strong>30 seconds</strong>.
            </p>
            {lastMiss && active && (
              <div className="coord-miss-note">
                Clicked <strong>{lastMiss.clicked}</strong> — target is <strong>{lastMiss.target}</strong>
              </div>
            )}
            <div className="hero-mini-stats" style={{ margin: '8px 0' }}>
              <div>
                <strong>{score}</strong>
                <span>Score</span>
              </div>
              <div>
                <strong>{streak}</strong>
                <span>Streak</span>
              </div>
              <div>
                <strong>{acc}%</strong>
                <span>Accuracy</span>
              </div>
              <div>
                <strong>{best}</strong>
                <span>Best</span>
              </div>
            </div>
            <div className="setup-field" style={{ width: '100%' }}>
              <span>Perspective</span>
              <div className="seg-group">
                {(['white', 'random', 'black'] as const).map((s) => (
                  <button
                    key={s}
                    className={sideChoice === s ? 'active' : ''}
                    onClick={() => {
                      setSideChoice(s);
                      if (!active && s !== 'random') setOrientation(s);
                    }}
                  >
                    {s === 'white' ? 'White' : s === 'black' ? 'Black' : 'Random'}
                  </button>
                ))}
              </div>
            </div>
            <label className="checkbox-opt inline-chk" style={{ margin: '4px 0' }}>
              <input
                type="checkbox"
                checked={showLabels}
                onChange={(e) => setShowLabels(e.target.checked)}
              />
              <span>Show a–h / 1–8 labels</span>
            </label>
            <label className="checkbox-opt inline-chk" style={{ margin: '0 0 6px' }}>
              <input
                type="checkbox"
                checked={showPieces}
                onChange={(e) => setShowPieces(e.target.checked)}
              />
              <span>Show starting pieces</span>
            </label>
            <button className="primary-btn lg full-w" onClick={start}>
              {active ? (
                <>
                  <RotateCcw size={15} /> Restart 30s
                </>
              ) : done ? (
                'Play Again (30s)'
              ) : (
                'Start 30s Drill'
              )}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
