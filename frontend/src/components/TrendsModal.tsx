import React, { useEffect, useState } from 'react';
import { BarChart3, X } from 'lucide-react';
import { computeLocalAnalytics } from '../engine/storage';
import { CLASS_META, type MoveClass } from '../types';
import { ClassIcon } from './ClassIcon';

interface TrendData {
  games_count: number;
  trend: { id: string; label: string; white_acc: number; black_acc: number; white_gr: number; black_gr: number }[];
  openings: { name: string; games: number; avg_acc: number }[];
  totals: Record<string, number>;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onLoadReview: (id: string) => void;
  backendOnline: boolean;
}

export const TrendsModal: React.FC<Props> = ({ open, onClose, onLoadReview, backendOnline }) => {
  const [data, setData] = useState<TrendData | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const load = async () => {
      const local = await computeLocalAnalytics();
      if (backendOnline) {
        try {
          const r = await fetch('/api/analytics');
          if (r.ok) {
            const apiData = (await r.json()) as TrendData;
            if (apiData.games_count > 0 && local.games_count === 0) {
              if (active) setData(apiData);
              return;
            }
            if (apiData.games_count > 0 && local.games_count > 0) {
              const seen = new Set(local.trend.map((t) => t.id));
              const extraTrend = apiData.trend.filter((t) => !seen.has(t.id));
              if (extraTrend.length > 0) {
                const mergedTotals: Record<string, number> = { ...local.totals };
                const mergedTrend = [...extraTrend, ...local.trend];
                if (active) {
                  setData({
                    games_count: mergedTrend.length,
                    trend: mergedTrend,
                    openings: local.openings.length >= apiData.openings.length ? local.openings : apiData.openings,
                    totals: mergedTotals,
                  });
                  return;
                }
              }
            }
          }
        } catch {
          // keep local IndexedDB analytics
        }
      }
      if (active) setData(local);
    };
    load();
    return () => {
      active = false;
    };
  }, [open, backendOnline]);

  if (!open) return null;

  const badgeOrder: MoveClass[] = ['genius', 'brilliant', 'great', 'tricky', 'inaccuracy', 'mistake', 'miss', 'blunder'];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <BarChart3 size={18} className="brand-icon" /> Multi-Game Trends &amp; Analytics
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          {!data ? (
            <div className="empty-state">Loading saved review stats...</div>
          ) : data.games_count === 0 ? (
            <div className="empty-state">Analyze a few games first to unlock trends!</div>
          ) : (
            <>
              <div className="trends-pills">
                {badgeOrder.map((cls) => {
                  const meta = CLASS_META[cls];
                  return (
                    <div key={cls} className="trend-stat-pill">
                      <ClassIcon cls={cls} size="sm" />
                      <strong>{data.totals[cls] || 0}</strong>
                      <small>{meta.label}</small>
                    </div>
                  );
                })}
              </div>

              <div className="trends-section">
                <div className="section-title">Recent Reviewed Games ({data.games_count})</div>
                <div className="games-list">
                  {data.trend
                    .slice()
                    .reverse()
                    .map((g) => (
                      <button
                        key={g.id}
                        className="game-list-item"
                        onClick={() => {
                          onLoadReview(g.id);
                          onClose();
                        }}
                      >
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{g.label}</span>
                        <span className="muted-sm" style={{ fontFamily: "'JetBrains Mono', monospace" }}>
                          {g.white_acc.toFixed(1)}% (GR {g.white_gr}) vs {g.black_acc.toFixed(1)}% (GR {g.black_gr})
                        </span>
                      </button>
                    ))}
                </div>
              </div>

              <div className="trends-section">
                <div className="section-title">Openings Breakdown</div>
                <div className="games-list">
                  {data.openings.map((o) => (
                    <div key={o.name} className="opening-stat-row">
                      <span>{o.name}</span>
                      <span className="muted-sm">
                        {o.games} game(s) · avg {o.avg_acc}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
