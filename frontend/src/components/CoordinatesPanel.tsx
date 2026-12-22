import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, RotateCcw, Timer, Trophy } from 'lucide-react';
import { ChessBoardView } from './ChessBoardView';
import { playGameEventSound, playMoveSound } from '../sound';
import type { UserPrefs } from './SettingsModal';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['1', '2', '3', '4', '5', '6', '7', '8'];
const COORD_KEY = 'chess_ultra_coord_best_v1';
const EMPTY_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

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
  const [active, setActive] = useState(false);
  const [timeLeft, setTimeLeft] = useState(30);
  const [target, setTarget] = useState('e4');
  const [score, setScore] = useState(0);
  const [wrongCount, setWrongCount] = useState(0);
  const [streak, setStreak] = useState(0);
  const [best, setBest] = useState<number>(() => {
    try { return Number(localStorage.getItem(COORD_KEY) || '0') || 0; } catch { return 0; }
  });
  const [flash, setFlash] = useState<{ sq: string; ok: boolean } | null>(null);
  const [done, setDone] = useState(false);
  const timerRef = useRef<number | null>(null);
  const boardWrapRef = useRef<HTMLDivElement | null>(null);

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
    return () => { if (timerRef.current) window.clearInterval(timerRef.current); };
  }, [active, prefs.muted]);

  useEffect(() => {
    if (done && score > best) {
      setBest(score);
      try { localStorage.setItem(COORD_KEY, String(score)); } catch { /* ignore */ }
      onToast(`New Coordinate Record: ${score}!`);
    }
  }, [done, score, best, onToast]);

  const start = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    const o: 'white' | 'black' = sideChoice === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : sideChoice;
    setOrientation(o);
    setScore(0);
    setWrongCount(0);
    setStreak(0);
    setTimeLeft(30);
    setDone(false);
    setFlash(null);
    setTarget(randomSquare());
    setActive(true);
  }, [sideChoice]);

  const handleBoardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!active || !boardWrapRef.current) return;
    const rect = boardWrapRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (x < 0 || x >= 1 || y < 0 || y >= 1) return;
    const col = Math.floor(x * 8);
    const row = Math.floor(y * 8);
    const file = orientation === 'white' ? FILES[col] : FILES[7 - col];
    const rank = orientation === 'white' ? RANKS[7 - row] : RANKS[row];
    const clicked = `${file}${rank}`;
    if (clicked === target) {
      setScore((s) => s + 1);
      setStreak((st) => st + 1);
      setFlash({ sq: clicked, ok: true });
      playMoveSound({ cls: 'great' }, prefs.muted);
      setTarget(randomSquare(target));
    } else {
      setWrongCount((w) => w + 1);
      setStreak(0);
      setFlash({ sq: clicked, ok: false });
      playMoveSound({ cls: 'blunder' }, prefs.muted);
    }
    window.setTimeout(() => setFlash(null), 220);
  };

  const acc = score + wrongCount > 0 ? Math.round((score / (score + wrongCount)) * 100) : 100;

  return (
    <div className="train-workspace">
      <section className="board-column">
        <div className="train-top-strip">
          <Compass size={15} className="brand-icon" />
          <strong>Coordinate Trainer (Lichess-style)</strong>
          <span className="rush-timer"><Timer size={13} /> {timeLeft}s</span>
          <span className="rush-score-pill">Score: {score}</span>
          <span className="eco-pill">Best: {best}</span>
        </div>

        <div className="board-and-eval" style={{ position: 'relative' }}>
          <div
            ref={boardWrapRef}
            onClick={handleBoardClick}
            style={{ width: '100%', cursor: active ? 'crosshair' : 'default', position: 'relative' }}
          >
            <ChessBoardView
              fen={EMPTY_FEN}
              orientation={orientation}
              theme={prefs.theme}
              showCoords={showLabels}
              showArrows={false}
              showDests={false}
              interactive={false}
            />
            {active && (
              <div className="coord-target-overlay" aria-live="polite">
                {target}
              </div>
            )}
            {flash && (() => {
              const col = orientation === 'white' ? FILES.indexOf(flash.sq[0]) : 7 - FILES.indexOf(flash.sq[0]);
              const row = orientation === 'white' ? 7 - RANKS.indexOf(flash.sq[1]) : RANKS.indexOf(flash.sq[1]);
              return (
                <div
                  className={`coord-flash ${flash.ok ? 'ok' : 'bad'}`}
                  style={{ left: `${col * 12.5}%`, top: `${row * 12.5}%` }}
                />
              );
            })()}
          </div>
        </div>
      </section>

      <aside className="sidebar train-side">
        <div className="train-panel-body">
          <div className="mode-hero-card" style={{ padding: 18 }}>
            <Trophy size={28} style={{ color: '#f7c548' }} />
            <h3 style={{ margin: '4px 0' }}>{done ? `Round Complete: ${score}` : 'Find Squares Under Pressure'}</h3>
            <p className="muted-sub">Click the target coordinate as fast as you can in <strong>30 seconds</strong> — huge boost for reading PGNs, blindfold play, and calculation!</p>
            <div className="hero-mini-stats" style={{ margin: '8px 0' }}>
              <div><strong>{score}</strong><span>Score</span></div>
              <div><strong>{streak}</strong><span>Streak</span></div>
              <div><strong>{acc}%</strong><span>Accuracy</span></div>
              <div><strong>{best}</strong><span>Best</span></div>
            </div>
            <div className="setup-field" style={{ width: '100%' }}>
              <span>Perspective</span>
              <div className="seg-group">
                {(['white', 'random', 'black'] as const).map((s) => (
                  <button key={s} className={sideChoice === s ? 'active' : ''} onClick={() => setSideChoice(s)}>
                    {s === 'white' ? 'White' : s === 'black' ? 'Black' : 'Random'}
                  </button>
                ))}
              </div>
            </div>
            <label className="checkbox-opt inline-chk" style={{ margin: '6px 0' }}>
              <input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} />
              <span>Show a–h / 1–8 labels (easier)</span>
            </label>
            <button className="primary-btn lg full-w" onClick={start}>
              {active ? <><RotateCcw size={15} /> Restart 30s</> : done ? 'Play Again (30s)' : 'Start 30s Drill'}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
