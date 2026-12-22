import React, { useEffect, useState } from 'react';
import { History, Link2, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';
import {
  fetchChessComPgnByUrl,
  getChessComArchives,
  getChessComMonthlyGames,
} from '../engine/chesscomApi';
import { deleteLocalReview, listLocalHistory } from '../engine/storage';
import type { BiasMode, ChessComGameItem, EngineType, HistoryItem, PresetKey, Strictness } from '../types';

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

interface Props {
  open: boolean;
  onClose: () => void;
  onStartReview: (pgn: string) => void;
  onLoadHistory: (id: string) => void;
  backendOnline: boolean;
  engineType: EngineType;
  setEngineType: (e: EngineType) => void;
  preset: PresetKey;
  setPreset: (p: PresetKey) => void;
  biasMode: BiasMode;
  setBiasMode: (b: BiasMode) => void;
  strictness: Strictness;
  setStrictness: (s: Strictness) => void;
  onlineTb7: boolean;
  setOnlineTb7: (v: boolean) => void;
}

export const ImportModal: React.FC<Props> = ({
  open,
  onClose,
  onStartReview,
  onLoadHistory,
  backendOnline,
  engineType,
  setEngineType,
  preset,
  setPreset,
  biasMode,
  setBiasMode,
  strictness,
  setStrictness,
  onlineTb7,
  setOnlineTb7,
}) => {
  const [tab, setTab] = useState<'chesscom' | 'pgn' | 'history'>('chesscom');
  const [pgn, setPgn] = useState('');
  const [gameUrl, setGameUrl] = useState('');
  const [username, setUsername] = useState(() => localStorage.getItem('crl_user') || '');
  const [archives, setArchives] = useState<{ year: string; month: string; label: string }[]>([]);
  const [selectedArchive, setSelectedArchive] = useState('');
  const [games, setGames] = useState<ChessComGameItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<HistoryItem[]>([]);

  useEffect(() => {
    if (!open || tab !== 'history') return;
    let active = true;
    const load = async () => {
      const local = await listLocalHistory(40);
      let remote: HistoryItem[] = [];
      if (backendOnline) {
        try {
          const r = await fetch('/api/history');
          if (r.ok) {
            const d = await r.json();
            remote = (d.items || []) as HistoryItem[];
          }
        } catch {
          // keep local IndexedDB only
        }
      }
      const seen = new Set<string>();
      const merged: HistoryItem[] = [];
      for (const item of [...local, ...remote].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
      if (active) setHistory(merged.slice(0, 40));
    };
    load();
    return () => {
      active = false;
    };
  }, [open, tab, backendOnline]);

  if (!open) return null;

  const rememberUser = (u: string) => {
    setUsername(u);
    try {
      localStorage.setItem('crl_user', u);
    } catch {
      // ignore
    }
  };

  const handleFetchUrl = async () => {
    if (!gameUrl.trim()) return;
    setLoading(true);
    setError('');
    try {
      let resolvedPgn = '';
      if (backendOnline) {
        const res = await fetch('/api/chesscom/fetch-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: gameUrl.trim(), username: username.trim() || null }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Could not resolve game URL.');
        resolvedPgn = data.pgn;
      } else {
        const data = await fetchChessComPgnByUrl(gameUrl.trim(), username.trim() || null);
        resolvedPgn = data.pgn;
      }
      onStartReview(resolvedPgn);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch game.');
    } finally {
      setLoading(false);
    }
  };

  const fetchMonthGames = async (user: string, year: string, month: string) => {
    setLoading(true);
    setError('');
    try {
      if (backendOnline) {
        const res = await fetch(`/api/chesscom/${encodeURIComponent(user)}/games/${year}/${month}?limit=40`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Could not load games.');
        setGames(data.games || []);
      } else {
        setGames(await getChessComMonthlyGames(user, year, month, 40));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load monthly games.');
    } finally {
      setLoading(false);
    }
  };

  const fetchChessComArchives = async () => {
    if (!username.trim()) return;
    setLoading(true);
    setError('');
    setGames([]);
    try {
      let list: { year: string; month: string; label: string }[] = [];
      if (backendOnline) {
        const res = await fetch(`/api/chesscom/${encodeURIComponent(username.trim())}/archives`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Could not load archives.');
        list = data.archives || [];
      } else {
        list = await getChessComArchives(username.trim());
      }
      setArchives(list);
      if (list.length > 0) {
        setSelectedArchive(list[0].label);
        await fetchMonthGames(username.trim(), list[0].year, list[0].month);
      } else {
        setError('No public games found for this user.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reach Chess.com API.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteHistory = async (id: string) => {
    if (backendOnline) {
      await fetch(`/api/history/${id}`, { method: 'DELETE' }).catch(() => null);
    }
    await deleteLocalReview(id);
    setHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const runBtnLabel =
    engineType === 'hybrid-wasm'
      ? 'Run Browser Hybrid Review'
      : engineType === 'wasm'
      ? 'Run Browser SF19 Review'
      : engineType === 'hybrid'
      ? 'Run Hybrid ULTRA Review'
      : engineType === 'lc0'
      ? 'Run Lc0 GPU Review'
      : 'Run SF19 3-Pass Review';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>New Game Review</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="options-grid">
          <label>
            <span>Engine</span>
            <select value={engineType} onChange={(e) => setEngineType(e.target.value as EngineType)}>
              {backendOnline && (
                <>
                  <option value="hybrid">Hybrid ULTRA (SF19 + Lc0 RTX 4050 Oracle)</option>
                  <option value="lc0">Lc0 v0.32.1 (RTX 4050 CUDA FP16)</option>
                  <option value="stockfish">Stockfish 19 (CPU 12T NNUE)</option>
                </>
              )}
              <option value="wasm">Stockfish 19 WASM (Fastest · ~4s in browser)</option>
              <option value="hybrid-wasm">Lc0 Hybrid Edition (SF19 + Lc0 791556 · WebGPU ~20s, slower on CPU)</option>
            </select>
          </label>
          <label>
            <span>Strength Preset</span>
            <select value={preset} onChange={(e) => setPreset(e.target.value as PresetKey)}>
              {engineType === 'wasm' || engineType === 'hybrid-wasm' ? (
                <>
                  <option value="fast">
                    {engineType === 'hybrid-wasm'
                      ? 'Fast (SF19 d11→d13 + Lc0 791556 oracle)'
                      : 'Fast (~5–12s, d11→d13 browser WASM)'}
                  </option>
                  <option value="balanced">
                    {engineType === 'hybrid-wasm'
                      ? 'Balanced (SF19 d14→d16 + Lc0 791556 oracle)'
                      : 'Balanced (~15–30s, d14→d16 browser WASM)'}
                  </option>
                  <option value="deep">Deep (d17→d19 browser WASM)</option>
                  <option value="ultra">Ultra (d19→d21 browser WASM)</option>
                </>
              ) : engineType === 'lc0' ? (
                <>
                  <option value="fast">Fast (~5s, 800→2.5k GPU nodes)</option>
                  <option value="balanced">Balanced (~15s, 3k→8k GPU nodes)</option>
                  <option value="deep">Deep (~45s, 10k→25k GPU nodes)</option>
                  <option value="ultra">Ultra (25k→60k GPU nodes)</option>
                </>
              ) : engineType === 'hybrid' ? (
                <>
                  <option value="fast">Fast (SF19 500k + Lc0 80n oracle)</option>
                  <option value="balanced">Balanced ULTRA (SF19 2M + Lc0 80n oracle)</option>
                  <option value="deep">Deep Forensic (SF19 6M + Lc0 180n oracle)</option>
                  <option value="ultra">Ultra (SF19 15M + Lc0 180n oracle)</option>
                </>
              ) : (
                <>
                  <option value="fast">Fast (~500k nodes, d18)</option>
                  <option value="balanced">Balanced Chess.com+ (2M nodes, d22)</option>
                  <option value="deep">Deep Forensic (6M nodes, d26)</option>
                  <option value="ultra">Ultra (15M nodes, d30)</option>
                </>
              )}
            </select>
          </label>
          <label>
            <span>Scoring Bias</span>
            <select value={biasMode} onChange={(e) => setBiasMode(e.target.value as BiasMode)}>
              <option value="chesscom">Chess.com V2 (Calibrated)</option>
              <option value="engine">Engine-True (WDL)</option>
              <option value="lichess">Lichess (Fixed 2300 Sigmoid)</option>
            </select>
          </label>
          <label>
            <span>Brilliant / Great / Tricky Bar</span>
            <select value={strictness} onChange={(e) => setStrictness(e.target.value as Strictness)}>
              <option value="chesscom">Chess.com-like</option>
              <option value="strict">Strict</option>
              <option value="generous">Generous</option>
            </select>
          </label>
          <label className="checkbox-opt">
            <input type="checkbox" checked={onlineTb7} onChange={(e) => setOnlineTb7(e.target.checked)} />
            <span>Online 7-piece Syzygy (Lichess API)</span>
          </label>
        </div>

        <div className="modal-tabs">
          <button className={tab === 'chesscom' ? 'active' : ''} onClick={() => setTab('chesscom')}>
            <Search size={14} /> Chess.com URL / User
          </button>
          <button className={tab === 'pgn' ? 'active' : ''} onClick={() => setTab('pgn')}>
            <Upload size={14} /> Paste / Upload PGN
          </button>
          <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>
            <History size={14} /> Saved Reviews
          </button>
        </div>

        {tab === 'chesscom' && (
          <div className="modal-body">
            <div className="chesscom-search-row">
              <input
                type="text"
                placeholder="Chess.com username (saved locally)"
                value={username}
                onChange={(e) => rememberUser(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && fetchChessComArchives()}
              />
              <button className="primary-btn" onClick={fetchChessComArchives} disabled={loading}>
                {loading ? '...' : 'Browse Games'}
              </button>
            </div>
            <div className="chesscom-search-row">
              <input
                type="text"
                placeholder="Or paste game review URL: https://www.chess.com/analysis/game/live/..."
                value={gameUrl}
                onChange={(e) => setGameUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleFetchUrl()}
              />
              <button className="ghost-btn" onClick={handleFetchUrl} disabled={loading || !gameUrl.trim()}>
                <Link2 size={14} /> Fetch URL
              </button>
            </div>
            {archives.length > 0 && (
              <div className="archive-select-row">
                <select
                  value={selectedArchive}
                  onChange={(e) => {
                    const label = e.target.value;
                    setSelectedArchive(label);
                    const [yr, mo] = label.split('-');
                    fetchMonthGames(username.trim(), yr, mo);
                  }}
                >
                  {archives.map((a) => (
                    <option key={a.label} value={a.label}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {error && <div className="error-banner">{error}</div>}
            <div className="games-list">
              {games.map((g, i) => (
                <button
                  key={`${g.url}-${i}`}
                  className="game-list-item"
                  aria-label={`${g.white} (${g.white_rating ?? '?'}) vs ${g.black} (${g.black_rating ?? '?'}) — ${g.white_result}, ${g.time_class}`}
                  onClick={() => {
                    onStartReview(g.pgn);
                    onClose();
                  }}
                >
                  <div className="game-list-players">
                    <span>
                      <span className="inline-dot white" /> <strong>{g.white}</strong> ({g.white_rating ?? '?'}) — {g.white_result}
                    </span>
                    <span>
                      <span className="inline-dot black" /> <strong>{g.black}</strong> ({g.black_rating ?? '?'}) — {g.black_result}
                    </span>
                  </div>
                  <div className="game-list-meta">
                    <span className="tag">{g.time_class}</span>
                    <span className="tag subtle">{g.time_control}</span>
                  </div>
                </button>
              ))}
              {!loading && games.length === 0 && !error && (
                <div className="empty-state">
                  Enter your Chess.com username or paste a game URL to import directly in the browser.
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'pgn' && (
          <div className="modal-body">
            <textarea
              className="pgn-textarea"
              placeholder="Paste full PGN here..."
              value={pgn}
              onChange={(e) => setPgn(e.target.value)}
              rows={9}
            />
            <div className="modal-actions-row">
              <div className="sample-btns">
                <label className="ghost-btn file-label">
                  <Upload size={14} /> Upload .pgn
                  <input type="file" accept=".pgn,.txt" onChange={(e) => e.target.files?.[0]?.text().then(setPgn)} hidden />
                </label>
                <button className="ghost-btn" onClick={() => setPgn(OPERA_GAME_PGN)}>
                  <Sparkles size={14} /> Opera Game (!!)
                </button>
              </div>
              <button
                className="primary-btn"
                disabled={!pgn.trim()}
                onClick={() => {
                  onStartReview(pgn.trim());
                  onClose();
                }}
              >
                {runBtnLabel}
              </button>
            </div>
          </div>
        )}

        {tab === 'history' && (
          <div className="modal-body">
            <div className="games-list">
              {history.map((item) => (
                <div key={item.id} className="history-row">
                  <button
                    className="game-list-item"
                    onClick={() => {
                      onLoadHistory(item.id);
                      onClose();
                    }}
                  >
                    <div className="game-list-players">
                      <span>
                        <strong>{item.white}</strong> ({item.white_acc.toFixed(1)}%) vs <strong>{item.black}</strong> ({item.black_acc.toFixed(1)}%)
                      </span>
                      <span className="muted-sm">
                        {item.result} · {item.opening_name || 'Unknown Opening'} · {item.preset}
                      </span>
                    </div>
                  </button>
                  <button className="icon-btn danger" onClick={() => handleDeleteHistory(item.id)} aria-label="Delete saved review">
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
              {history.length === 0 && (
                <div className="empty-state">No saved reviews yet — analyzed games persist in your browser!</div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
