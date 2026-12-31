import type { OverlayModel, ArrowSpec, RaySpec } from '../humanReview/visualOverlays';
import { squareToCenter } from '../humanReview/visualOverlays';
import type { Square } from '../humanReview/types';

interface Point {
  x: number;
  y: number;
}

function trimmedArrow(
  from: Square,
  to: Square,
  orientation: 'white' | 'black',
  width: number,
  startTrim = 0.12,
  endTrim = 0.24,
): { line: { x1: number; y1: number; x2: number; y2: number }; head: string } {
  const p1 = squareToCenter(from, orientation);
  const p2 = squareToCenter(to, orientation);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.max(0.16, width * 1.9);
  const headHalf = Math.max(0.085, width * 1.15);
  const tip = { x: p2.x - ux * endTrim, y: p2.y - uy * endTrim };
  const base = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const start = { x: p1.x + ux * startTrim, y: p1.y + uy * startTrim };
  const px = -uy;
  const py = ux;
  const left = { x: base.x + px * headHalf, y: base.y + py * headHalf };
  const right = { x: base.x - px * headHalf, y: base.y - py * headHalf };
  return {
    line: { x1: start.x, y1: start.y, x2: base.x, y2: base.y },
    head: `${tip.x.toFixed(3)},${tip.y.toFixed(3)} ${left.x.toFixed(3)},${left.y.toFixed(3)} ${right.x.toFixed(3)},${right.y.toFixed(3)}`,
  };
}

function RayShape({
  ray,
  orientation,
}: {
  ray: RaySpec;
  orientation: 'white' | 'black';
}) {
  if (ray.squares.length < 2) return null;
  const pts = ray.squares.map((sq) => squareToCenter(sq, orientation));
  if (ray.kind === 'overload') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return (
      <g opacity={ray.opacity}>
        <g className={ray.pulsing ? 'hr-pulse' : undefined}>
          <line
            x1={a.x}
            y1={a.y}
            x2={b.x}
            y2={b.y}
            stroke={ray.color}
            strokeWidth={ray.width}
            strokeLinecap="round"
            strokeDasharray={ray.dashed ? '0.12 0.12' : undefined}
          />
        </g>
      </g>
    );
  }
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  const dx = last.x - prev.x;
  const dy = last.y - prev.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.max(0.16, ray.width * 2);
  const headHalf = Math.max(0.085, ray.width * 1.25);
  const tip = { x: last.x - ux * 0.24, y: last.y - uy * 0.24 };
  const base = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const px = -uy;
  const py = ux;
  const left = { x: base.x + px * headHalf, y: base.y + py * headHalf };
  const right = { x: base.x - px * headHalf, y: base.y - py * headHalf };
  const linePoints = [...pts.slice(0, -1), base]
    .map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)
    .join(' ');
  return (
    <g opacity={ray.opacity}>
      <g className={ray.pulsing ? 'hr-pulse' : undefined}>
        <polyline
          points={linePoints}
          fill="none"
          stroke={ray.color}
          strokeWidth={ray.width}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={ray.dashed ? '0.12 0.1' : undefined}
        />
        <polygon
          points={`${tip.x.toFixed(3)},${tip.y.toFixed(3)} ${left.x.toFixed(3)},${left.y.toFixed(3)} ${right.x.toFixed(3)},${right.y.toFixed(3)}`}
          fill={ray.color}
        />
      </g>
    </g>
  );
}

function ArrowShape({
  arrow,
  orientation,
}: {
  arrow: ArrowSpec;
  orientation: 'white' | 'black';
}) {
  const { line, head } = trimmedArrow(
    arrow.from,
    arrow.to,
    orientation,
    arrow.width,
    arrow.kind === 'cage-attack' ? 0.2 : 0.12,
    arrow.kind === 'cage-attack' ? 0.18 : 0.24,
  );
  return (
    <g opacity={arrow.opacity}>
      <g className={arrow.pulsing ? 'hr-pulse' : undefined}>
        <line
          x1={line.x1}
          y1={line.y1}
          x2={line.x2}
          y2={line.y2}
          stroke={arrow.color}
          strokeWidth={arrow.width}
          strokeLinecap="round"
          strokeDasharray={arrow.dashed ? '0.13 0.11' : undefined}
        />
        <polygon points={head} fill={arrow.color} />
      </g>
    </g>
  );
}

export function BoardOverlaySVG({
  model,
  orientation,
}: {
  model: OverlayModel | null;
  orientation: 'white' | 'black';
}) {
  if (!model) return null;
  const hasContent =
    model.arrows.length + model.rays.length + model.tints.length + model.rings.length > 0;
  if (!hasContent) return null;

  return (
    <svg
      viewBox="0 0 8 8"
      preserveAspectRatio="none"
      className="hr-board-overlay"
      aria-hidden="true"
    >
      {model.tints.map((tint) => {
        const c = squareToCenter(tint.square, orientation);
        return (
          <rect
            key={tint.id}
            x={c.x - 0.5}
            y={c.y - 0.5}
            width={1}
            height={1}
            fill={tint.color}
            opacity={tint.opacity}
          />
        );
      })}

      {model.rays.map((ray) => (
        <RayShape key={ray.id} ray={ray} orientation={orientation} />
      ))}

      {model.rings.map((ring) => {
        const c = squareToCenter(ring.square, orientation);
        return (
          <g key={ring.id} opacity={ring.pulsing ? undefined : 0.85}>
            <g className={ring.pulsing ? 'hr-pulse' : undefined}>
              <circle
                cx={c.x}
                cy={c.y}
                r={ring.radius}
                fill="none"
                stroke={ring.color}
                strokeWidth={0.045}
                strokeDasharray={ring.dashed ? '0.09 0.07' : undefined}
                opacity={0.9}
              />
            </g>
          </g>
        );
      })}

      {model.arrows.map((arrow) => (
        <ArrowShape key={arrow.id} arrow={arrow} orientation={orientation} />
      ))}
    </svg>
  );
}
