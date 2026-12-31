import React, { useEffect, useState } from 'react';
import { Database, RefreshCw } from 'lucide-react';
import {
  fetchLichessExplorer,
  type ExplorerMove,
  type ExplorerResponse,
} from '../training/explorerAndGaps';

interface Props {
  fen: string;
  ply: number;
  disabled?: boolean;
  onSelectMove: (uci: string, san: string) => void;
  onHoverMove?: (uci: string | null) => void;
}

function formatGames(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export const OpeningExplorerCard: React.FC<Props> = ({
  fen,
  ply,
  disabled = false,
  onSelectMove,
  onHoverMove,
}) => {
  const [source, setSource] = useState<'masters' | 'lichess'>('masters');
  const [data, setData] = useState<ExplorerResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forceLoad, setForceLoad] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const tooDeep = ply > 36 && !forceLoad;

  useEffect(() => {
    setForceLoad(false);
  }, [fen]);

  useEffect(() => {
    if (disabled || tooDeep) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      fetchLichessExplorer(fen, source)
        .then((res) => {
          if (alive) setData(res);
        })
        .catch((err) => {
          if (alive) {
            setData(null);
            setError(err instanceof Error ? err.message : 'Explorer unavailable');
          }
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [fen, source, disabled, tooDeep, retryTick]);

  const handleRowHover = (m: ExplorerMove | null) => {
    onHoverMove?.(m ? m.uci : null);
  };

  if (disabled) return null;

  return (
    <div className="explorer-card" onMouseLeave={() => handleRowHover(null)}>
      <div className="explorer-card-head">
        <span className="section-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Database size={12} /> Opening Explorer
        </span>
        <div className="explorer-src-seg" role="tablist" aria-label="Explorer database">
          <button
            type="button"
            role="tab"
            aria-selected={source === 'masters'}
            className={source === 'masters' ? 'active' : ''}
            onClick={() => setSource('masters')}
          >
            Masters
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === 'lichess'}
            className={source === 'lichess' ? 'active' : ''}
            onClick={() => setSource('lichess')}
          >
            Lichess
          </button>
        </div>
      </div>

      {tooDeep ? (
        <div className="explorer-empty">
          <span>Past typical opening depth (ply {ply}).</span>
          <button type="button" className="ghost-btn sm" onClick={() => setForceLoad(true)}>
            Query database
          </button>
        </div>
      ) : loading ? (
        <div className="explorer-empty">Loading {source} games…</div>
      ) : error ? (
        <div className="explorer-empty">
          <span>{error}</span>
          <button
            type="button"
            className="ghost-btn sm"
            onClick={() => setRetryTick((t) => t + 1)}
          >
            <RefreshCw size={11} /> Retry
          </button>
        </div>
      ) : !data || data.moves.length === 0 ? (
        <div className="explorer-empty">No {source} games found for this position.</div>
      ) : (
        <>
          <div className="explorer-meta">
            <span className="explorer-opening">
              {data.openingName
                ? data.openingEco
                  ? `${data.openingEco} · ${data.openingName}`
                  : data.openingName
                : 'Position stats'}
            </span>
            <span className="explorer-total">{formatGames(data.total)} games</span>
          </div>
          <div className="explorer-list">
            {data.moves.slice(0, 8).map((m) => {
              const tot = Math.max(1, m.games);
              const wp = Math.round((m.white / tot) * 100);
              const dp = Math.round((m.draws / tot) * 100);
              const bp = Math.max(0, 100 - wp - dp);
              return (
                <button
                  key={m.uci}
                  type="button"
                  className="explorer-row explorer-row-btn"
                  onClick={() => onSelectMove(m.uci, m.san)}
                  onMouseEnter={() => handleRowHover(m)}
                  title={`Play ${m.san} (${wp}% White · ${dp}% Draw · ${bp}% Black)`}
                >
                  <span className="explorer-san">{m.san}</span>
                  <span className="explorer-cnt">{formatGames(m.games)}</span>
                  <div className="wdl-bar" aria-label={`White ${wp}%, Draw ${dp}%, Black ${bp}%`}>
                    <div className="wdl-w" style={{ width: `${wp}%` }} />
                    <div className="wdl-d" style={{ width: `${dp}%` }} />
                    <div className="wdl-b" style={{ width: `${bp}%` }} />
                  </div>
                  <span className="explorer-pct">{wp}%</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
