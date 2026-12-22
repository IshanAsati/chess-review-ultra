import React from 'react';
import { ArrowRight, BookOpen, Brain, Cpu, Sparkles, Swords, Trophy } from 'lucide-react';
import { BotAvatar } from '../bots/BotAvatar';
import { loadBotRecords } from '../bots/botEngine';
import { BOTS } from '../bots/botsData';
import type { TrainSubTab } from '../training/types';

interface Props {
  backendOnline: boolean;
  onPlayBots: (botId?: string) => void;
  onOpenReview: () => void;
  onOpenTrain: (tab?: TrainSubTab) => void;
  onOpenTrends: () => void;
}

export const HomeView: React.FC<Props> = ({ backendOnline, onPlayBots, onOpenReview, onOpenTrain, onOpenTrends }) => {
  const featured = BOTS.filter((b) => b.featured);
  const recs = loadBotRecords();
  const totalWins = Object.values(recs).reduce((a, r) => a + r.w, 0);
  const totalGames = Object.values(recs).reduce((a, r) => a + r.w + r.l + r.d, 0);

  return (
    <div className="home-view">
      <section className="home-hero">
        <div className="hero-badge">
          <Brain size={13} />
          <span>
            {backendOnline
              ? 'Local Hybrid Ready · SF19 + Lc0 CUDA RTX 4050 + Browser ONNX'
              : '100% In-Browser · Stockfish 19 WASM + Lc0 791556 ONNX'}
          </span>
        </div>
        <h1>
          Play <span className="grad-text">{BOTS.length} Bots &amp; Engines</span> &amp; Run{' '}
          <span className="grad-green">Hybrid Game Reviews</span>
        </h1>
        <p className="hero-sub">
          Challenge expressive SVG characters from <strong>150</strong> to <strong>3400</strong>, build custom bots, play{' '}
          <strong>Stockfish 19 (UCI Elo)</strong> &amp; <strong>Lc0 791556</strong> directly, and drill with{' '}
          <strong>FSRS spaced repetition</strong> + live Explorer + Gap Finder.
        </p>
        <div className="hero-ctas">
          <button className="primary-btn lg" onClick={() => onPlayBots('hikaru')}>
            <Swords size={18} /> Play Hikaru &amp; {BOTS.length - 1} More Bots
          </button>
          <button className="ghost-btn lg" onClick={onOpenReview}>
            <Sparkles size={17} /> Open Game Review ULTRA <ArrowRight size={15} />
          </button>
          <button className="ghost-btn lg" onClick={() => onOpenTrain('repertoires')}>
            <BookOpen size={17} /> Train: Repertoires &amp; Puzzles
          </button>
        </div>

        <div className="hero-stats-strip">
          <div>
            <strong>{BOTS.length}</strong>
            <span>Custom SVG Bots</span>
          </div>
          <div>
            <strong>150–3400</strong>
            <span>Rating Range</span>
          </div>
          <div>
            <strong>SF19 + Lc0</strong>
            <span>Browser Hybrid</span>
          </div>
          <div>
            <strong>{totalWins}/{totalGames}</strong>
            <span>Your Bot Wins</span>
          </div>
        </div>
      </section>

      <section className="home-section">
        <div className="home-sec-head">
          <h2>Featured Challengers</h2>
          <button className="ghost-btn sm" onClick={() => onPlayBots()}>
            Browse All {BOTS.length} Bots <ArrowRight size={13} />
          </button>
        </div>
        <div className="featured-bots-grid">
          {featured.map((bot) => (
            <button
              key={bot.id}
              className={`featured-bot-card ${bot.id === 'hikaru' ? 'hikaru-glow' : ''}`}
              onClick={() => onPlayBots(bot.id)}
            >
              <BotAvatar bot={bot} size={74} expression={bot.id === 'hikaru' ? 'smug' : 'happy'} />
              <div className="feat-info">
                <div className="bot-name-row">
                  {bot.title && <span className="bot-title-badge">{bot.title}</span>}
                  <strong>{bot.name}</strong>
                  <span className="rating-pill">{bot.rating}</span>
                </div>
                <p>&ldquo;{bot.tagline}&rdquo;</p>
                <span className="feat-play-link">
                  Play Now <ArrowRight size={12} />
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>

      <section className="home-features-grid">
        <button className="home-feat-card" onClick={onOpenReview}>
          <Cpu size={20} className="brand-icon" />
          <h3>Hybrid Browser Edition</h3>
          <p>
            Combines <strong>Stockfish 19 WASM (1.8 MB)</strong> tactical proofs with real{' '}
            <strong>Lc0 791556 FP16 ONNX (WebGPU / WASM)</strong> policy priors, sharpness, entropy complexity, and
            fortress detection.
          </p>
        </button>
        <button className="home-feat-card" onClick={() => onOpenTrain('repertoires')}>
          <BookOpen size={20} style={{ color: '#26c6be' }} />
          <h3>Better-Than-Listudy Repertoires &amp; Puzzles</h3>
          <p>
            <strong>20 opening repertoires</strong> (FSRS + Explorer + Gap Finder), <strong>154 Lichess Practice lessons</strong>,{' '}
            <strong>Coordinates speed drill</strong>, <strong>20,000 CC0 puzzles</strong>, and <strong>103 TB7 endgames</strong>.
            Open-source data attributed to Lichess (CC0 / Practice), Listudy, Stockfish, and Lc0.
          </p>
        </button>
        <button className="home-feat-card" onClick={onOpenTrends}>
          <Trophy size={20} style={{ color: '#f7c548' }} />
          <h3>Saved History &amp; Trends</h3>
          <p>
            Reviews persist in your browser&apos;s IndexedDB and track your accuracies, openings, Brilliant finds, and
            blunder taxonomy over time.
          </p>
        </button>
      </section>
    </div>
  );
};
