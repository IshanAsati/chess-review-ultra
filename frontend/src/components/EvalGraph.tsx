import React, { useMemo } from 'react';
import { CLASS_META, formatEvalText, type EvalSnapshot, type MoveReview } from '../types';

interface Props {
  initialEval: EvalSnapshot;
  moves: MoveReview[];
  currentPly: number;
  phaseTransitions: { middlegame_ply: number | null; endgame_ply: number | null };
  onSelectPly: (ply: number) => void;
}

export const EvalGraph: React.FC<Props> = ({
  initialEval,
  moves,
  currentPly,
  phaseTransitions,
  onSelectPly,
}) => {
  const W = 520;
  const H = 96;
  const totalPlies = moves.length;

  const { points, garbageBands, hasClocks, maxTime } = useMemo(() => {
    const arr: { ply: number; y: number; x: number; ep: number; cls?: string; label: string }[] = [
      { ply: 0, ep: initialEval.ep_white, x: 0, y: H - initialEval.ep_white * H, label: `Start (${formatEvalText(initialEval)})` },
    ];
    const gb: { x: number; w: number }[] = [];
    let anyClk = false;
    let maxT = 10;
    const stepW = totalPlies > 0 ? W / totalPlies : 0;
    moves.forEach((m, idx) => {
      const ply = idx + 1;
      const ep = m.eval_after.ep_white;
      const x = totalPlies > 0 ? (ply / totalPlies) * W : 0;
      arr.push({
        ply,
        ep,
        x,
        y: H - Math.max(0.02, Math.min(0.98, ep)) * H,
        cls: m.classification,
        label: `${m.move_number}${m.color === 'white' ? '.' : '...'} ${m.san} (${formatEvalText(m.eval_after)})`,
      });
      if (m.is_garbage_time) gb.push({ x: (idx / totalPlies) * W, w: stepW + 0.5 });
      if (m.time_spent_seconds !== null && m.time_spent_seconds > 0) {
        anyClk = true;
        if (m.time_spent_seconds > maxT) maxT = Math.min(60, m.time_spent_seconds);
      }
    });
    return { points: arr, garbageBands: gb, hasClocks: anyClk, maxTime: maxT };
  }, [initialEval, moves, totalPlies]);

  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaWhiteD = `${pathD} L${W},${H} L0,${H} Z`;
  const cursorX = totalPlies > 0 ? (currentPly / totalPlies) * W : 0;
  const mgX = phaseTransitions.middlegame_ply && totalPlies > 0 ? (phaseTransitions.middlegame_ply / totalPlies) * W : null;
  const egX = phaseTransitions.endgame_ply && totalPlies > 0 ? (phaseTransitions.endgame_ply / totalPlies) * W : null;

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (totalPlies === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSelectPly(Math.round(frac * totalPlies));
  };

  return (
    <div className="eval-graph-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="eval-graph-svg" onClick={handleClick}>
        <rect x={0} y={0} width={W} height={H} fill="#1f1e1b" />
        <path d={areaWhiteD} fill="#eceae6" fillOpacity={0.92} />
        {/* Decided / garbage-time subtle tint */}
        {garbageBands.map((b, i) => (
          <rect key={i} x={b.x} y={0} width={b.w} height={H} fill="#0e0d0c" fillOpacity={0.14} />
        ))}
        <line x1={0} y1={H / 2} x2={W} y2={H / 2} stroke="#dcb360" strokeOpacity={0.5} strokeDasharray="3,3" strokeWidth={1} />
        {mgX !== null && <line x1={mgX} y1={0} x2={mgX} y2={H} stroke="#fff" strokeOpacity={0.22} strokeWidth={1} />}
        {egX !== null && <line x1={egX} y1={0} x2={egX} y2={H} stroke="#fff" strokeOpacity={0.22} strokeWidth={1} />}
        <path d={pathD} fill="none" stroke="#9b9892" strokeWidth={1.3} />
        {points.map((p) => {
          if (!['genius', 'brilliant', 'great', 'tricky', 'miss', 'blunder'].includes(p.cls || '')) return null;
          const meta = CLASS_META[p.cls as keyof typeof CLASS_META];
          return (
            <circle key={p.ply} cx={p.x} cy={p.y} r={3.8} fill={meta.bg} stroke="#1b1a17" strokeWidth={1.2}>
              <title>{p.label}</title>
            </circle>
          );
        })}
        <line x1={cursorX} y1={0} x2={cursorX} y2={H} stroke="#dcb360" strokeWidth={2} />
        {points[currentPly] && (
          <circle cx={points[currentPly].x} cy={points[currentPly].y} r={4.2} fill="#dcb360" stroke="#131211" strokeWidth={1.5} />
        )}
      </svg>

      {/* Move-time sparkline strip */}
      {hasClocks && (
        <svg viewBox={`0 0 ${W} 18`} preserveAspectRatio="none" className="clock-sparkline" onClick={handleClick}>
          <rect x={0} y={0} width={W} height={18} fill="#161412" />
          {moves.map((m, idx) => {
            const t = Math.min(maxTime, m.time_spent_seconds || 0);
            const bh = Math.max(1.5, (t / maxTime) * 15);
            const x = totalPlies > 0 ? (idx / totalPlies) * W : 0;
            const bw = totalPlies > 0 ? Math.max(1.4, W / totalPlies - 0.5) : 2;
            const fill =
              m.clock_seconds !== null && m.clock_seconds <= 15
                ? '#ca3431'
                : m.clock_seconds !== null && m.clock_seconds <= 30
                ? '#e58f2a'
                : m.color === 'white'
                ? '#d6d0c4'
                : '#dcb360';
            return (
              <rect
                key={m.ply}
                x={x}
                y={18 - bh}
                width={bw}
                height={bh}
                fill={fill}
                fillOpacity={currentPly === m.ply ? 1 : 0.65}
              >
                <title>{`${m.move_number}${m.color === 'white' ? '.' : '...'} ${m.san}: ${(m.time_spent_seconds || 0).toFixed(1)}s`}</title>
              </rect>
            );
          })}
        </svg>
      )}

      <div className="eval-graph-phases">
        <button
          className="phase-jump-btn"
          onClick={() => onSelectPly(Math.min(moves.length, 1))}
          title="Jump to Opening"
        >
          Opening
        </button>
        {phaseTransitions.middlegame_ply !== null && (
          <button
            className="phase-jump-btn"
            onClick={() => onSelectPly(phaseTransitions.middlegame_ply!)}
            title={`Jump to Middlegame (ply ${phaseTransitions.middlegame_ply})`}
          >
            Middlegame
          </button>
        )}
        {phaseTransitions.endgame_ply !== null && (
          <button
            className="phase-jump-btn"
            onClick={() => onSelectPly(phaseTransitions.endgame_ply!)}
            title={`Jump to Endgame (ply ${phaseTransitions.endgame_ply})`}
          >
            Endgame
          </button>
        )}
      </div>
    </div>
  );
};
