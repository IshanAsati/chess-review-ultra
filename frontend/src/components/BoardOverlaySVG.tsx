import type { OverlayModel, ArrowSpec, RaySpec } from '../humanReview/visualOverlays';
import { squareToCenter } from '../humanReview/visualOverlays';
import type { Square } from '../humanReview/types';

// Refined Chessground-proportioned arrow palette (no neon cyan/pink clashes).
function resolveArrowColor(arrow: ArrowSpec): string {
  switch (arrow.kind) {
    case 'best':
      return '#2fb350';
    case 'refutation':
    case 'cage-attack':
    case 'fork':
      return '#e68a19';
    case 'played':
    case 'check':
    case 'hanging':
      return '#dc4446';
    case 'cage-defender':
      return '#cfa823';
    default:
      return arrow.color;
  }
}

function resolveArrowOpacity(arrow: ArrowSpec): number {
  if (arrow.kind === 'best') return 0.88;
  if (arrow.kind === 'refutation' || arrow.kind === 'cage-attack') return 0.84;
  if (arrow.kind === 'played' || arrow.kind === 'check') return 0.78;
  return 0.68;
}

function chessgroundArrow(
  from: Square,
  to: Square,
  orientation: 'white' | 'black',
  shaftWidth: number,
  startTrim = 0.25,
  endTrim = 0.14,
): { shaft: { x1: number; y1: number; x2: number; y2: number }; head: string } | null {
  const p1 = squareToCenter(from, orientation);
  const p2 = squareToCenter(to, orientation);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return null;
  const ux = dx / len;
  const uy = dy / len;
  // Adapt trims cleanly for short 1-square moves (e.g., b2 -> b3) so arrows stay crisp!
  const effectiveStart = Math.min(startTrim, len * 0.26);
  const effectiveEnd = Math.min(endTrim, len * 0.14);
  const headLen = Math.min(len * 0.44, Math.max(0.28, shaftWidth * 2.45));
  const headHalf = Math.max(0.18, shaftWidth * 1.55);
  const tip = { x: p2.x - ux * effectiveEnd, y: p2.y - uy * effectiveEnd };
  const base = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const start = { x: p1.x + ux * effectiveStart, y: p1.y + uy * effectiveStart };
  const px = -uy;
  const py = ux;
  const left = { x: base.x + px * headHalf, y: base.y + py * headHalf };
  const right = { x: base.x - px * headHalf, y: base.y - py * headHalf };
  return {
    shaft: { x1: start.x, y1: start.y, x2: base.x + ux * 0.03, y2: base.y + uy * 0.03 },
    head: `${tip.x.toFixed(3)},${tip.y.toFixed(3)} ${left.x.toFixed(3)},${left.y.toFixed(3)} ${right.x.toFixed(3)},${right.y.toFixed(3)}`,
  };
}

function CleanArrow({
  arrow,
  orientation,
}: {
  arrow: ArrowSpec;
  orientation: 'white' | 'black';
}) {
  const isSecondary = arrow.kind === 'cage-defender';
  const shaftWidth = isSecondary ? 0.105 : 0.14;
  const geom = chessgroundArrow(
    arrow.from,
    arrow.to,
    orientation,
    shaftWidth,
    arrow.kind === 'cage-attack' ? 0.28 : 0.24,
    0.13,
  );
  if (!geom) return null;
  const color = resolveArrowColor(arrow);
  const opacity = resolveArrowOpacity(arrow);
  return (
    <g opacity={opacity} filter="url(#hrArrowShadow)">
      <line
        x1={geom.shaft.x1}
        y1={geom.shaft.y1}
        x2={geom.shaft.x2}
        y2={geom.shaft.y2}
        stroke={color}
        strokeWidth={shaftWidth}
        strokeLinecap="round"
      />
      <polygon points={geom.head} fill={color} strokeLinejoin="round" />
    </g>
  );
}

function CleanTacticalRay({
  ray,
  orientation,
}: {
  ray: RaySpec;
  orientation: 'white' | 'black';
}) {
  if (ray.squares.length < 2) return null;
  // Soft, solid, low-weight tapered line — no dashed spaghetti across pieces.
  const first = ray.squares[0];
  const last = ray.squares[ray.squares.length - 1];
  const geom = chessgroundArrow(first, last, orientation, 0.085, 0.28, 0.22);
  if (!geom) return null;
  const color =
    ray.kind === 'pin'
      ? '#4ea8de'
      : ray.kind === 'skewer'
        ? '#9b72cf'
        : '#d9a441';
  return (
    <g opacity={0.48}>
      <line
        x1={geom.shaft.x1}
        y1={geom.shaft.y1}
        x2={geom.shaft.x2}
        y2={geom.shaft.y2}
        stroke={color}
        strokeWidth={0.075}
        strokeLinecap="round"
      />
      <polygon points={geom.head} fill={color} />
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

  // Keep the board calm: only highlight mated-king / blocked cage squares subtly
  // (never tint occupied pieces pink/olive/lime), and only render crisp rings on the mated king.
  const cageTints = model.tints.filter((t) => t.kind === 'mated-king' || t.kind === 'blocked');
  const kingRings = model.rings.filter((r) => r.layer === 'cage' && r.kind.includes('king'));
  // Show subtle tactical rays only when we're not already drawing blunder-punishment arrows.
  const rays = model.mode === 'tactical-geometry' ? model.rays.slice(0, 2) : [];
  // Cap arrows to 3 clean non-cluttering moves (prioritize best + refutation + played).
  const orderedArrows = [...model.arrows]
    .sort((a, b) => {
      const rank = (k: ArrowSpec['kind']) =>
        k === 'best' ? 0 : k === 'refutation' || k === 'cage-attack' ? 1 : k === 'played' ? 2 : 3;
      return rank(a.kind) - rank(b.kind);
    })
    .slice(0, 3);

  const hasContent =
    orderedArrows.length + rays.length + cageTints.length + kingRings.length > 0;
  if (!hasContent) return null;

  return (
    <svg
      viewBox="0 0 8 8"
      preserveAspectRatio="none"
      className="hr-board-overlay"
      aria-hidden="true"
    >
      <defs>
        <filter id="hrArrowShadow" x="-15%" y="-15%" width="130%" height="130%">
          <feDropShadow dx="0" dy="0.035" stdDeviation="0.038" floodColor="#000" floodOpacity="0.32" />
        </filter>
        <radialGradient id="hrMateGlow" cx="50%" cy="50%" r="52%">
          <stop offset="45%" stopColor="#dc4446" stopOpacity="0.0" />
          <stop offset="100%" stopColor="#dc4446" stopOpacity="0.46" />
        </radialGradient>
      </defs>

      {cageTints.map((tint) => {
        const c = squareToCenter(tint.square, orientation);
        if (tint.kind === 'mated-king') {
          return (
            <rect
              key={tint.id}
              x={c.x - 0.5}
              y={c.y - 0.5}
              width={1}
              height={1}
              fill="url(#hrMateGlow)"
            />
          );
        }
        return (
          <rect
            key={tint.id}
            x={c.x - 0.44}
            y={c.y - 0.44}
            width={0.88}
            height={0.88}
            rx={0.1}
            fill="#1e2430"
            opacity={0.2}
          />
        );
      })}

      {kingRings.map((ring) => {
        const c = squareToCenter(ring.square, orientation);
        return (
          <circle
            key={ring.id}
            cx={c.x}
            cy={c.y}
            r={0.42}
            fill="none"
            stroke="#dc4446"
            strokeWidth={0.05}
            opacity={0.72}
          />
        );
      })}

      {rays.map((ray) => (
        <CleanTacticalRay key={ray.id} ray={ray} orientation={orientation} />
      ))}

      {orderedArrows.map((arrow) => (
        <CleanArrow key={arrow.id} arrow={arrow} orientation={orientation} />
      ))}
    </svg>
  );
}
