import React, { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import {
  BarChart3,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FlipVertical2,
  Pause,
  Play,
  Sparkles,
  Swords,
} from 'lucide-react';
import { BotAvatar } from '../bots/BotAvatar';
import { loadBotRecords } from '../bots/botEngine';
import { BOTS } from '../bots/botsData';
import { listLocalHistory } from '../engine/storage';
import type { BoardTheme, HistoryItem, MoveClass } from '../types';
import type { TrainSubTab } from '../training/types';
import { ChessBoardView } from './ChessBoardView';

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

const KEY_ANNOTATIONS: Record<number, { cls: MoveClass; note: string }> = {
  19: { cls: 'brilliant', note: 'Sacrifices the knight to crack open the black king.' },
  21: { cls: 'great', note: 'Pins the knight on d7 and keeps every tempo.' },
  25: { cls: 'best', note: 'Exchanges the rook to pile onto the pin.' },
  31: { cls: 'brilliant', note: 'Queen deflection that forces mate on d8.' },
  33: { cls: 'best', note: 'Back-rank checkmate with bishop and rook.' },
};

interface ShowcaseFrame {
  ply: number;
  fen: string;
  label: string;
  lastMove: [string, string] | null;
  toSq: string | null;
  bestArrow: [string, string] | null;
}

function buildOperaFrames(): ShowcaseFrame[] {
  const ch = new Chess();
  ch.loadPgn(OPERA_GAME_PGN);
  const hist = ch.history({ verbose: true });
  const replay = new Chess();
  const frames: ShowcaseFrame[] = [
    { ply: 0, fen: replay.fen(), label: 'Start position', lastMove: null, toSq: null, bestArrow: null },
  ];
  hist.forEach((mv, idx) => {
    replay.move(mv);
    const ply = idx + 1;
    const mvNum = Math.floor(idx / 2) + 1;
    const isWhite = idx % 2 === 0;
    const nextMv = hist[idx + 1];
    const hintArrow: [string, string] | null =
      nextMv && KEY_ANNOTATIONS[ply + 1] ? [nextMv.from, nextMv.to] : null;
    frames.push({
      ply,
      fen: replay.fen(),
      label: `${mvNum}${isWhite ? '.' : '...'} ${mv.san}`,
      lastMove: [mv.from, mv.to],
      toSq: mv.to,
      bestArrow: hintArrow,
    });
  });
  return frames;
}

interface Props {
  backendOnline: boolean;
  theme: BoardTheme;
  showCoords: boolean;
  onPlayBots: (botId?: string) => void;
  onOpenReview: () => void;
  onImportGame: () => void;
  onReviewSample: (pgn: string) => void;
  onLoadHistory: (id: string) => void;
  onOpenTrain: (tab?: TrainSubTab) => void;
  onOpenTrends: () => void;
}

export const HomeView: React.FC<Props> = ({
  backendOnline,
  theme,
  showCoords,
  onPlayBots,
  onOpenReview,
  onImportGame,
  onReviewSample,
  onLoadHistory,
  onOpenTrain,
  onOpenTrends,
}) => {
  const frames = useMemo(() => buildOperaFrames(), []);
  const featured = useMemo(() => BOTS.filter((b) => b.featured), []);
  const recs = useMemo(() => loadBotRecords(), []);
  const [recent, setRecent] = useState<HistoryItem[]>([]);

  // Start right on 10. Nxb5!! — calm, iconic chess immediately on load.
  const [ply, setPly] = useState(19);
  const [flipped, setFlipped] = useState(false);
  const [playing, setPlaying] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    let alive = true;
    listLocalHistory(5)
      .then((items) => {
        if (alive) setRecent(items);
      })
      .catch(() => {
        // leave empty if IndexedDB is unavailable
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    const isFinal = ply >= frames.length - 1;
    const delay = isFinal ? 3600 : KEY_ANNOTATIONS[ply] ? 2400 : 1400;
    const timer = window.setTimeout(() => {
      setPly((p) => (p >= frames.length - 1 ? 18 : p + 1));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [playing, ply, frames.length]);

  const frame = frames[ply] || frames[0];
  const note = KEY_ANNOTATIONS[ply] || null;
  const badge = note && frame.toSq ? { square: frame.toSq, cls: note.cls } : null;

  const stepTo = (nextPly: number) => {
    setPlaying(false);
    setPly(Math.max(0, Math.min(frames.length - 1, nextPly)));
  };

  return (
    <div className="home-studio">
      <div className="home-studio-inner">
        <section className="studio-hero">
        <div className="studio-copy">
          <h1 className="studio-title">
            Chess Ultra
            <span className="studio-tagline">Understand every move you play.</span>
          </h1>
          <p className="studio-desc">
            Review games with {backendOnline ? 'Stockfish 19 and Lc0' : 'browser Stockfish 19 and Lc0'}, spar with 36
            personality bots, and drill openings from your own mistakes.
          </p>

          <div className="studio-actions">
            <button className="primary-btn lg" onClick={onImportGame}>
              <Sparkles size={16} /> Review a game
            </button>
            <button className="ghost-btn lg" onClick={() => onPlayBots('hikaru')}>
              <Swords size={16} /> Play 36 bots
            </button>
          </div>

          <nav className="studio-links" aria-label="Quick destinations">
            <button type="button" onClick={() => onOpenTrain('repertoires')}>
              <BookOpen size={14} /> Openings &amp; puzzles
            </button>
            <button type="button" onClick={onOpenTrends}>
              <BarChart3 size={14} /> Multi-game trends
            </button>
          </nav>
        </div>

        <div className="studio-showcase">
          <div className="studio-board-frame">
            <ChessBoardView
              fen={frame.fen}
              orientation={flipped ? 'black' : 'white'}
              theme={theme}
              lastMove={frame.lastMove}
              bestArrow={frame.bestArrow}
              badge={badge}
              showArrows={Boolean(frame.bestArrow)}
              showCoords={showCoords}
              showDests={false}
              interactive={false}
              animDurationMs={240}
            />
          </div>
          <div className="studio-board-caption">
            <div className="studio-caption-text">
              <strong>Morphy vs. Duke Karl, 1858</strong>
              <span>
                {frame.label}
                {note ? ` — ${note.note}` : ''}
              </span>
            </div>
            <div className="studio-board-ctrls">
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => stepTo(ply - 1)}
                disabled={ply <= 0}
                aria-label="Previous move"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => setPlaying((v) => !v)}
                aria-label={playing ? 'Pause showcase' : 'Play showcase'}
              >
                {playing ? <Pause size={14} /> : <Play size={14} />}
              </button>
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => stepTo(ply + 1)}
                disabled={ply >= frames.length - 1}
                aria-label="Next move"
              >
                <ChevronRight size={16} />
              </button>
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => setFlipped((v) => !v)}
                aria-label="Flip board"
              >
                <FlipVertical2 size={14} />
              </button>
              <span className="ctrl-spacer" />
              <button
                type="button"
                className="ghost-btn sm"
                onClick={() => onReviewSample(OPERA_GAME_PGN)}
              >
                Analyze
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="studio-shelf">
        <div className="studio-pane">
          <div className="studio-pane-head">
            <h2>Recent reviews</h2>
            <button type="button" className="studio-head-link" onClick={onOpenReview}>
              Open review
            </button>
          </div>
          {recent.length > 0 ? (
            <div className="studio-list">
              {recent.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="studio-row"
                  onClick={() => onLoadHistory(item.id)}
                >
                  <div className="studio-row-main">
                    <strong>
                      {item.white} vs. {item.black}
                    </strong>
                    <span>
                      {item.opening_name || 'Analyzed game'} ({item.result})
                    </span>
                  </div>
                  <div className="studio-row-metric">
                    <strong>{item.white_acc.toFixed(0)}%</strong>
                    <span>{item.black_acc.toFixed(0)}%</span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="studio-empty">
              <p>No saved games yet. Import from Chess.com or inspect Morphy&apos;s Opera Game to start your review history.</p>
              <div className="row-btns">
                <button type="button" className="ghost-btn sm" onClick={onImportGame}>
                  Import from Chess.com
                </button>
                <button type="button" className="ghost-btn sm" onClick={() => onReviewSample(OPERA_GAME_PGN)}>
                  Review Opera Game
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="studio-pane">
          <div className="studio-pane-head">
            <h2>Featured bots</h2>
            <button type="button" className="studio-head-link" onClick={() => onPlayBots()}>
              All 36 bots
            </button>
          </div>
          <div className="studio-list">
            {featured.map((bot) => {
              const rec = recs[bot.id];
              return (
                <button
                  key={bot.id}
                  type="button"
                  className="studio-row studio-bot-row"
                  onClick={() => onPlayBots(bot.id)}
                >
                  <BotAvatar bot={bot} size={42} expression={bot.id === 'hikaru' ? 'smug' : 'happy'} />
                  <div className="studio-row-main">
                    <div className="studio-bot-line">
                      {bot.title && <span className="bot-title-badge">{bot.title}</span>}
                      <strong>{bot.name}</strong>
                    </div>
                    <span>{bot.style}</span>
                  </div>
                  <div className="studio-row-metric">
                    <span className="rating-pill">{bot.rating}</span>
                    {rec && <small>{rec.w}-{rec.d}-{rec.l}</small>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>
      </div>
    </div>
  );
};
