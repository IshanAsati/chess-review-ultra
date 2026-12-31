import React from 'react';
import { Brain, ChevronRight, Clock, Target } from 'lucide-react';
import {
  BLUNDER_TYPE_META,
  CLASS_META,
  CLASS_ORDER,
  type FullReview,
  type KeyMoment,
  type MoveClass,
  type MoveReview,
} from '../types';
import { ClassIcon, VerdictIcon } from './ClassIcon';

interface Props {
  review: FullReview;
  currentPly: number;
  onJumpToPly: (ply: number, flipTo?: 'white' | 'black') => void;
  onFilterAndJump: (label: string, matcher: (m: MoveReview) => boolean, flipTo?: 'white' | 'black') => void;
  onRetryMoment: (km: KeyMoment) => void;
  onStartRetryAll?: () => void;
}

export const ReviewSummaryPanel: React.FC<Props> = ({
  review,
  currentPly,
  onJumpToPly,
  onFilterAndJump,
  onRetryMoment,
  onStartRetryAll,
}) => {
  const ws = review.white_summary;
  const bs = review.black_summary;
  const wSkills = ws.skills || [];
  const bSkills = bs.skills || [];
  const showClocks = Boolean(ws.clock_stats?.has_clocks || bs.clock_stats?.has_clocks);
  const hasNeural = Boolean(
    (ws.avg_complexity ?? 0) > 0 ||
      (bs.avg_complexity ?? 0) > 0 ||
      (ws.avg_sharpness ?? 0) > 0 ||
      (bs.avg_sharpness ?? 0) > 0
  );
  const wTax = ws.blunder_taxonomy || {};
  const bTax = bs.blunder_taxonomy || {};
  const taxKeys = Array.from(new Set([...Object.keys(wTax), ...Object.keys(bTax)])).sort(
    (a, b) => (wTax[b] || 0) + (bTax[b] || 0) - ((wTax[a] || 0) + (bTax[a] || 0))
  );

  // Cycle helper: jump to next matching ply strictly after currentPly, wrapping to first
  const cycleTo = (matches: MoveReview[], flipTo?: 'white' | 'black') => {
    if (matches.length === 0) return;
    const next = matches.find((m) => m.ply > currentPly) || matches[0];
    onJumpToPly(next.ply, flipTo);
  };

  const jumpWorstOrBest = (color: 'white' | 'black', mode: 'worst' | 'best') => {
    const pm = review.moves.filter((m) => m.color === color && !m.is_book && !m.is_forced);
    if (pm.length === 0) return;
    if (mode === 'best') {
      const special = pm.filter((m) => ['genius', 'brilliant', 'great', 'tricky'].includes(m.classification));
      if (special.length > 0) return cycleTo(special, color);
      const top = pm.slice().sort((a, b) => (b.caps_move_accuracy ?? 0) - (a.caps_move_accuracy ?? 0))[0];
      return onJumpToPly(top.ply, color);
    }
    const worst = pm
      .slice()
      .sort((a, b) => (b.ep_loss - a.ep_loss) || (b.cp_loss - a.cp_loss))[0];
    onJumpToPly(worst.ply, color);
  };

  const jumpToSkill = (category: 'Opening' | 'Tactics' | 'Strategy' | 'Endgame', color: 'white' | 'black') => {
    let matches: MoveReview[] = [];
    if (category === 'Opening') {
      matches = review.moves.filter((m) => m.color === color && m.phase === 'opening' && !m.is_book && !m.is_forced);
    } else if (category === 'Endgame') {
      matches = review.moves.filter((m) => m.color === color && m.phase === 'endgame' && !m.is_book && !m.is_forced);
    } else if (category === 'Tactics') {
      matches = review.moves.filter(
        (m) =>
          m.color === color &&
          !m.is_book &&
          !m.is_garbage_time &&
          (['genius', 'brilliant', 'great', 'tricky', 'miss', 'blunder'].includes(m.classification) ||
            (m.sharpness != null && m.sharpness >= 22) ||
            m.cp_loss >= 80)
      );
    } else {
      matches = review.moves.filter(
        (m) =>
          m.color === color &&
          !m.is_book &&
          !m.is_garbage_time &&
          !['genius', 'brilliant', 'great', 'tricky', 'miss', 'blunder'].includes(m.classification)
      );
    }
    if (matches.length === 0) return;
    // Prefer the biggest turning point in that category
    const sorted = matches.slice().sort((a, b) => b.ep_loss - a.ep_loss);
    if (sorted[0].ep_loss >= 0.08 && !matches.some((m) => m.ply === currentPly)) {
      onJumpToPly(sorted[0].ply, color);
    } else {
      cycleTo(matches, color);
    }
  };

  const jumpClass = (cls: MoveClass, color?: 'white' | 'black') => {
    const matches = review.moves.filter((m) => m.classification === cls && (!color || m.color === color));
    if (matches.length === 0) return;
    const label = `${color ? `${color === 'white' ? ws.name : bs.name}: ` : ''}${CLASS_META[cls].label} (${matches.length})`;
    if (matches.length === 1) {
      onJumpToPly(matches[0].ply, color);
    } else {
      cycleTo(matches, color);
    }
    if (matches.length > 1) {
      onFilterAndJump(label, (m) => m.classification === cls && (!color || m.color === color), color);
    }
  };

  const jumpTaxonomy = (taxKey: string, color?: 'white' | 'black') => {
    const matches = review.moves.filter((m) => m.blunder_type === taxKey && (!color || m.color === color));
    if (matches.length === 0) return;
    cycleTo(matches, color);
  };

  const jumpExtremeNeural = (metric: 'complexity' | 'sharpness' | 'surprises', color?: 'white' | 'black') => {
    const pool = review.moves.filter((m) => !m.is_book && (!color || m.color === color));
    if (pool.length === 0) return;
    if (metric === 'surprises') {
      const surp = pool.filter((m) => m.secondary_flags?.includes('surprise_find'));
      if (surp.length > 0) return cycleTo(surp, color);
      const lowP = pool.filter((m) => m.policy_prior != null && m.policy_prior < 0.18 && m.ep_loss <= 0.01);
      return cycleTo(lowP, color);
    }
    const sorted = pool.slice().sort((a, b) =>
      metric === 'complexity'
        ? (b.policy_entropy ?? -1) - (a.policy_entropy ?? -1)
        : (b.sharpness ?? -1) - (a.sharpness ?? -1)
    );
    if (sorted[0]) onJumpToPly(sorted[0].ply, color);
  };

  const biasTag =
    review.settings.bias_mode === 'chesscom'
      ? 'Chess.com V2'
      : review.settings.bias_mode === 'engine'
      ? 'Engine WDL'
      : 'Lichess';

  return (
    <div className="summary-panel">
      {/* Headline Accuracy — clickable to jump to worst error */}
      <div className="acc-header-card">
        <button
          className="acc-col clickable-card-btn"
          onClick={() => jumpWorstOrBest('white', 'worst')}
          title={`Jump to ${ws.name}'s biggest turning point`}
        >
          <div className="acc-player-name">{ws.name}</div>
          <div className="acc-pill white-pill">{ws.caps_accuracy.toFixed(1)}</div>
          <div className="acc-sub">
            Lichess {ws.lichess_accuracy.toFixed(1)}% · ACPL {(ws.active_acpl ?? ws.acpl).toFixed(0)}
          </div>
        </button>
        <div className="acc-center-label">
          <span>ACCURACY</span>
          <small>{biasTag}</small>
        </div>
        <button
          className="acc-col clickable-card-btn"
          onClick={() => jumpWorstOrBest('black', 'worst')}
          title={`Jump to ${bs.name}'s biggest turning point`}
        >
          <div className="acc-player-name">{bs.name}</div>
          <div className="acc-pill black-pill">{bs.caps_accuracy.toFixed(1)}</div>
          <div className="acc-sub">
            Lichess {bs.lichess_accuracy.toFixed(1)}% · ACPL {(bs.active_acpl ?? bs.acpl).toFixed(0)}
          </div>
        </button>
      </div>

      {/* Game Rating + 4-Row Clickable Skill Verdict Matrix */}
      <div className="verdict-card">
        <div className="verdict-gr-row">
          <span className="verdict-label">Game Rating</span>
          <button
            className="gr-chip white-gr clickable-pill"
            onClick={() => jumpWorstOrBest('white', 'best')}
            title={`Pure unanchored perf: ${ws.pure_perf_rating} ±${ws.perf_ci} · Click for best move`}
          >
            {ws.game_rating}
          </button>
          <button
            className="gr-chip black-gr clickable-pill"
            onClick={() => jumpWorstOrBest('black', 'best')}
            title={`Pure unanchored perf: ${bs.pure_perf_rating} ±${bs.perf_ci} · Click for best move`}
          >
            {bs.game_rating}
          </button>
        </div>
        {wSkills.map((sk, idx) => {
          const bSk = bSkills[idx];
          return (
            <div key={sk.category} className="verdict-row">
              <span className="verdict-label">{sk.category}</span>
              <button
                className="verdict-badge-btn"
                onClick={() => jumpToSkill(sk.category, 'white')}
                disabled={sk.count === 0}
                title={`${ws.name} ${sk.category}: ${sk.detail} · Click to inspect`}
              >
                <VerdictIcon verdict={sk.verdict} size="md" />
              </button>
              <button
                className="verdict-badge-btn"
                onClick={() => bSk && jumpToSkill(sk.category, 'black')}
                disabled={!bSk || bSk.count === 0}
                title={bSk ? `${bs.name} ${sk.category}: ${bSk.detail} · Click to inspect` : ''}
              >
                {bSk && <VerdictIcon verdict={bSk.verdict} size="md" />}
              </button>
            </div>
          );
        })}
      </div>

      {/* Coach Blurb — clicking opening jumps to last book move */}
      <button
        className="summary-coach-blurb clickable-blurb"
        onClick={() => {
          const lastBook = review.moves.reduce((acc, m) => (m.is_book ? m.ply : acc), 0);
          onJumpToPly(lastBook || 1);
        }}
        title="Click to jump to the end of book theory"
      >
        <span>{review.coach_summary}</span>
      </button>

      {/* 12-Row Clickable Classification Counts */}
      <div className="counts-card">
        <div className="counts-hint">Click any count or badge to jump to moves</div>
        {CLASS_ORDER.map((cls) => {
          const meta = CLASS_META[cls];
          const wc = ws.counts[cls] || 0;
          const bc = bs.counts[cls] || 0;
          const total = wc + bc;
          if (cls === 'forced' && total === 0) return null;
          return (
            <div className={`count-row ${total > 0 ? 'has-items' : 'zero-row'}`} key={cls}>
              <button
                className="count-num-btn"
                disabled={wc === 0}
                onClick={() => jumpClass(cls, 'white')}
                style={{ color: wc > 0 ? meta.color : '#5b5853' }}
                title={wc > 0 ? `Jump to ${ws.name}'s ${meta.label} move(s)` : undefined}
              >
                {wc}
              </button>
              <button
                className="count-mid-btn"
                disabled={total === 0}
                onClick={() => jumpClass(cls)}
                title={total > 0 ? `Cycle through all ${total} ${meta.label} move(s)` : undefined}
              >
                <ClassIcon cls={cls} size="sm" />
                <span>{meta.label}</span>
              </button>
              <button
                className="count-num-btn"
                disabled={bc === 0}
                onClick={() => jumpClass(cls, 'black')}
                style={{ color: bc > 0 ? meta.color : '#5b5853' }}
                title={bc > 0 ? `Jump to ${bs.name}'s ${meta.label} move(s)` : undefined}
              >
                {bc}
              </button>
            </div>
          );
        })}
      </div>

      {/* Hybrid Lc0 Neural Profile — Clickable */}
      {hasNeural && (
        <div className="phases-card neural-summary-card">
          <div className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Brain size={12} /> Lc0 Neural Profile
          </div>
          <div className="phase-row">
            <button
              className="phase-val-btn white-val"
              onClick={() => jumpExtremeNeural('complexity', 'white')}
              title="Jump to White's most complex position"
            >
              {(ws.avg_complexity ?? 0).toFixed(0)}
            </button>
            <button
              className="phase-label-btn"
              onClick={() => jumpExtremeNeural('complexity')}
              title="Jump to most complex position"
            >
              Complexity (Entropy)
            </button>
            <button
              className="phase-val-btn black-val"
              onClick={() => jumpExtremeNeural('complexity', 'black')}
              title="Jump to Black's most complex position"
            >
              {(bs.avg_complexity ?? 0).toFixed(0)}
            </button>
          </div>
          <div className="phase-row">
            <button
              className="phase-val-btn white-val"
              onClick={() => jumpExtremeNeural('sharpness', 'white')}
              title="Jump to White's sharpest position"
            >
              {(ws.avg_sharpness ?? 0).toFixed(0)}
            </button>
            <button
              className="phase-label-btn"
              onClick={() => jumpExtremeNeural('sharpness')}
              title="Jump to sharpest position"
            >
              Sharpness (4·W·L)
            </button>
            <button
              className="phase-val-btn black-val"
              onClick={() => jumpExtremeNeural('sharpness', 'black')}
              title="Jump to Black's sharpest position"
            >
              {(bs.avg_sharpness ?? 0).toFixed(0)}
            </button>
          </div>
          <div className="phase-row">
            <button
              className="phase-val-btn white-val"
              disabled={(ws.avg_surprise_hits ?? 0) === 0}
              onClick={() => jumpExtremeNeural('surprises', 'white')}
              title="Cycle White's hidden finds (P < 18%)"
            >
              {ws.avg_surprise_hits ?? 0}
            </button>
            <button
              className="phase-label-btn"
              disabled={(ws.avg_surprise_hits ?? 0) + (bs.avg_surprise_hits ?? 0) === 0}
              onClick={() => jumpExtremeNeural('surprises')}
              title="Cycle all hidden finds (P < 18%)"
            >
              Hidden Finds (P&lt;18%)
            </button>
            <button
              className="phase-val-btn black-val"
              disabled={(bs.avg_surprise_hits ?? 0) === 0}
              onClick={() => jumpExtremeNeural('surprises', 'black')}
              title="Cycle Black's hidden finds (P < 18%)"
            >
              {bs.avg_surprise_hits ?? 0}
            </button>
          </div>
        </div>
      )}

      {/* Blunder Taxonomy Breakdown — Clickable */}
      {taxKeys.length > 0 && (
        <div className="phases-card">
          <div className="section-title">Error &amp; Blunder Taxonomy</div>
          {taxKeys.map((k) => {
            const meta = BLUNDER_TYPE_META[k] || { label: k.replace(/_/g, ' '), color: '#a7a49e' };
            const wc = wTax[k] || 0;
            const bc = bTax[k] || 0;
            return (
              <div className="tax-row" key={k}>
                <button
                  className="count-num-btn"
                  disabled={wc === 0}
                  onClick={() => jumpTaxonomy(k, 'white')}
                  style={{ color: wc > 0 ? meta.color : '#5b5853' }}
                  title={wc > 0 ? `Jump to ${ws.name}'s ${meta.label}` : undefined}
                >
                  {wc}
                </button>
                <button
                  className="tax-label-btn"
                  onClick={() => jumpTaxonomy(k)}
                  title={`Cycle all ${meta.label} errors`}
                >
                  <span className="tax-dot" style={{ backgroundColor: meta.color }} />
                  {meta.label}
                </button>
                <button
                  className="count-num-btn"
                  disabled={bc === 0}
                  onClick={() => jumpTaxonomy(k, 'black')}
                  style={{ color: bc > 0 ? meta.color : '#5b5853' }}
                  title={bc > 0 ? `Jump to ${bs.name}'s ${meta.label}` : undefined}
                >
                  {bc}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Clock & Time Pressure Analytics — Clickable */}
      {showClocks && ws.clock_stats && bs.clock_stats && (
        <div className="phases-card">
          <div className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Clock size={12} /> Clock &amp; Time Trouble
          </div>
          <div className="phase-row">
            <span className="phase-val white-val">{ws.clock_stats.avg_sec_per_move ?? '—'}s</span>
            <span className="phase-label">Avg / Move</span>
            <span className="phase-val black-val">{bs.clock_stats.avg_sec_per_move ?? '—'}s</span>
          </div>
          <div className="phase-row">
            <button
              className="phase-val-btn white-val"
              disabled={ws.clock_stats.low_clock_moves === 0}
              onClick={() =>
                cycleTo(
                  review.moves.filter((m) => m.color === 'white' && m.clock_seconds != null && m.clock_seconds <= 30),
                  'white'
                )
              }
            >
              {ws.clock_stats.low_clock_moves}
            </button>
            <span className="phase-label">Moves &le; 30s</span>
            <button
              className="phase-val-btn black-val"
              disabled={bs.clock_stats.low_clock_moves === 0}
              onClick={() =>
                cycleTo(
                  review.moves.filter((m) => m.color === 'black' && m.clock_seconds != null && m.clock_seconds <= 30),
                  'black'
                )
              }
            >
              {bs.clock_stats.low_clock_moves}
            </button>
          </div>
          <div className="phase-row">
            <button
              className="phase-val-btn white-val"
              disabled={ws.clock_stats.rushed_blunders === 0}
              onClick={() =>
                cycleTo(
                  review.moves.filter(
                    (m) =>
                      m.color === 'white' &&
                      ['blunder', 'miss', 'mistake'].includes(m.classification) &&
                      (m.time_spent_seconds ?? 999) <= 2.5
                  ),
                  'white'
                )
              }
            >
              {ws.clock_stats.rushed_blunders}
            </button>
            <span className="phase-label">Rushed Errors (&le;2.5s)</span>
            <button
              className="phase-val-btn black-val"
              disabled={bs.clock_stats.rushed_blunders === 0}
              onClick={() =>
                cycleTo(
                  review.moves.filter(
                    (m) =>
                      m.color === 'black' &&
                      ['blunder', 'miss', 'mistake'].includes(m.classification) &&
                      (m.time_spent_seconds ?? 999) <= 2.5
                  ),
                  'black'
                )
              }
            >
              {bs.clock_stats.rushed_blunders}
            </button>
          </div>
          {(ws.clock_stats.pressure_accuracy !== null || bs.clock_stats.pressure_accuracy !== null) && (
            <div className="phase-row">
              <span className="phase-val white-val">
                {ws.clock_stats.pressure_accuracy !== null ? `${ws.clock_stats.pressure_accuracy.toFixed(0)}%` : '—'}
              </span>
              <span className="phase-label">Accuracy &le; 30s</span>
              <span className="phase-val black-val">
                {bs.clock_stats.pressure_accuracy !== null ? `${bs.clock_stats.pressure_accuracy.toFixed(0)}%` : '—'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Key Moments */}
      {review.key_moments.length > 0 && (
        <div className="moments-card">
          <div className="moments-head-row">
            <div className="section-title" style={{ marginBottom: 0 }}>Key Moments ({review.key_moments.length})</div>
            {onStartRetryAll && review.moves.some((m) => m.best_move_uci && m.best_move_uci !== m.uci && ['blunder', 'miss', 'mistake'].includes(m.classification) && !m.is_garbage_time) && (
              <button className="retry-pill" onClick={onStartRetryAll} title="Practice every mistake/miss from this game back-to-back">
                <Target size={12} /> Retry Mistakes
              </button>
            )}
          </div>
          {review.key_moments.map((km) => (
            <div key={km.ply} className={`moment-row ${currentPly === km.ply ? 'active-moment' : ''}`}>
              <button className="moment-jump" onClick={() => onJumpToPly(km.ply)}>
                <ClassIcon cls={km.classification} size="sm" />
                <div className="moment-text">
                  <div className="moment-title">
                    {km.move_number}
                    {km.color === 'white' ? '.' : '...'} {km.san} · {km.title}
                  </div>
                  <div className="moment-desc">{km.description}</div>
                </div>
                <ChevronRight size={13} className="moment-chevron" />
              </button>
              {km.best_move_uci && km.is_puzzle ? (
                <button className="retry-pill" onClick={() => onRetryMoment(km)}>
                  <Target size={12} /> Retry
                </button>
              ) : km.best_move_uci && ['genius', 'brilliant', 'great', 'tricky'].includes(km.classification) ? (
                <button className="retry-pill subtle" onClick={() => onRetryMoment(km)} title="Try finding this key move yourself">
                  <Target size={12} /> Find
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <div className="meta-footer">
        <div>
          Active ACPL: {ws.active_acpl ?? ws.acpl} / {bs.active_acpl ?? bs.acpl} · Decided plies: {ws.garbage_pct ?? 0}% /{' '}
          {bs.garbage_pct ?? 0}%
        </div>
        <div>
          Pure Perf: {ws.pure_perf_rating} (±{ws.perf_ci}) · {bs.pure_perf_rating} (±{bs.perf_ci})
        </div>
        <div>
          {review.engine_name} · {review.syzygy_files > 0 ? `Syzygy ${review.syzygy_files}` : 'Lichess TB7'} ·{' '}
          {review.elapsed_seconds.toFixed(1)}s
        </div>
      </div>
    </div>
  );
};
