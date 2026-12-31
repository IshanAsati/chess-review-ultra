import React from 'react';
import { ChevronDown, ChevronUp, Cpu, Plus } from 'lucide-react';
import { formatEvalText, type PVLine } from '../types';

interface Props {
  enabled: boolean;
  expanded: boolean;
  searching: boolean;
  engineLabel: string;
  multipv: number;
  depth: number;
  nodes: number;
  nps: number;
  turnColor: 'white' | 'black';
  startMoveNumber: number;
  lines: PVLine[];
  isFallbackCached?: boolean;
  masked?: boolean;
  isGameOver?: boolean;
  terminalLabel?: string;
  isPausedReview?: boolean;
  onToggleEnabled: () => void;
  onToggleExpanded: () => void;
  onChangeMultiPv: (n: number) => void;
  onPlayPvMoves: (pv: PVLine, upToIndex: number) => void;
  onHoverPv?: (uci: string | null) => void;
  onHoverPvLine?: (pv: PVLine | null) => void;
}

function formatNodes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function evalPillClass(pv: PVLine): string {
  if (pv.mate !== null && pv.mate !== undefined) return pv.mate >= 0 ? 'eval-white' : 'eval-black';
  if ((pv.cp ?? 0) >= 0) return 'eval-white';
  return 'eval-black';
}

export const EngineLinesDrawer: React.FC<Props> = ({
  enabled,
  expanded,
  searching,
  engineLabel,
  multipv,
  depth,
  nodes,
  nps,
  turnColor,
  startMoveNumber,
  lines,
  isFallbackCached = false,
  masked = false,
  isGameOver = false,
  terminalLabel = '#',
  isPausedReview = false,
  onToggleEnabled,
  onToggleExpanded,
  onChangeMultiPv,
  onPlayPvMoves,
  onHoverPv,
  onHoverPvLine,
}) => {
  const lead = lines[0];
  const displayDepth = depth || lead?.depth || 0;

  // Format numbered SAN tokens exactly like Lichess & Chess.com (e.g., 10... Qe6 11. Bxd7+ Nxd7)
  const formatToken = (san: string, idx: number): string => {
    const startWhite = turnColor === 'white';
    const isWhitePly = startWhite ? idx % 2 === 0 : idx % 2 === 1;
    const mvNum = startMoveNumber + Math.floor((idx + (startWhite ? 0 : 1)) / 2);
    if (isWhitePly) return `${mvNum}. ${san}`;
    if (idx === 0) return `${mvNum}... ${san}`;
    return san;
  };

  return (
    <div className={`engine-drawer ${enabled ? 'on' : 'off'} ${expanded ? 'open' : 'closed'}`}>
      <div className="engine-drawer-head">
        <button
          className={`eng-switch ${enabled && !masked ? 'on' : ''}`}
          onClick={onToggleEnabled}
          disabled={masked}
          title={masked ? 'Hidden during Retry' : enabled ? 'Turn live engine OFF' : 'Turn live engine ON'}
          aria-pressed={enabled && !masked}
        >
          <span className="eng-switch-thumb" />
        </button>

        <button className="eng-head-main" onClick={onToggleExpanded} title="Toggle Engine Lines dropdown">
          {masked ? (
            <span className="eng-eval-pill neutral">?</span>
          ) : isGameOver ? (
            <span className={`eng-eval-pill ${terminalLabel === '1-0' ? 'eval-white' : terminalLabel === '0-1' ? 'eval-black' : 'neutral'}`}>
              {terminalLabel}
            </span>
          ) : lead ? (
            <span className={`eng-eval-pill ${evalPillClass(lead)}`}>{formatEvalText(lead)}</span>
          ) : (
            <span className="eng-eval-pill neutral">—</span>
          )}
          <div className="eng-head-info">
            <div className="eng-title-line">
              <Cpu size={11} />
              <span>{masked ? 'Hidden during Retry' : engineLabel}</span>
              {!masked && !isGameOver && !isPausedReview && searching && <span className="eng-pulse-dot" />}
            </div>
            <div className="eng-sub-line">
              {masked
                ? 'Solve the position to reveal lines'
                : isPausedReview
                ? 'Paused during review'
                : isGameOver
                ? 'Game over · No legal moves'
                : `${displayDepth > 0 ? `d${displayDepth}` : enabled && searching ? 'Searching…' : enabled ? 'Ready' : isFallbackCached ? 'Cached' : 'Off'}${nodes > 0 ? ` · ${formatNodes(nodes)} n` : ''}${nps > 0 ? ` · ${formatNodes(nps)}/s` : ''}`}
            </div>
          </div>
        </button>

        <div className="eng-head-right">
          <select
            className="eng-mpv-select"
            value={multipv}
            onChange={(e) => onChangeMultiPv(Number(e.target.value))}
            title="Number of engine lines (MultiPV)"
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'line' : 'lines'}
              </option>
            ))}
          </select>
          <button
            className="eng-chev-btn"
            onClick={onToggleExpanded}
            aria-label={expanded ? 'Collapse engine lines' : 'Expand engine lines'}
          >
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>

      {expanded && !masked && (
        <div
          className="engine-drawer-body"
          onMouseLeave={() => {
            onHoverPv?.(null);
            onHoverPvLine?.(null);
          }}
        >
          {lines.length === 0 ? (
            <div className="eng-empty">
              {isPausedReview
                ? 'Live lines resume once Game Review finishes.'
                : isGameOver
                ? 'Position is terminal — no legal moves.'
                : enabled
                ? searching
                  ? 'Calculating top lines…'
                  : 'Waiting for position…'
                : 'Flip the switch above to stream live Stockfish 19 MultiPV lines.'}
            </div>
          ) : (
            lines.slice(0, multipv).map((pv) => (
              <div
                key={`${pv.rank}-${pv.uci}`}
                className="eng-pv-line"
                onMouseEnter={() => {
                  onHoverPv?.(pv.uci || null);
                  onHoverPvLine?.(pv);
                }}
              >
                <button
                  className={`eng-pv-score ${evalPillClass(pv)}`}
                  onClick={() => onPlayPvMoves(pv, 0)}
                  title={`Play ${pv.san} on the board`}
                >
                  {formatEvalText(pv)}
                </button>
                <div className="eng-pv-tokens">
                  {pv.pv_san.slice(0, 10).map((san, idx) => (
                    <button
                      key={`${pv.rank}-${idx}`}
                      className="eng-tok"
                      onClick={() => onPlayPvMoves(pv, idx)}
                      title={`Jump to ${formatToken(san, idx)}`}
                    >
                      {formatToken(san, idx)}
                    </button>
                  ))}
                </div>
                <button
                  className="eng-play-btn"
                  onClick={() => onPlayPvMoves(pv, 0)}
                  title={`Explore line starting with ${pv.san}`}
                >
                  <Plus size={13} strokeWidth={2.5} />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
