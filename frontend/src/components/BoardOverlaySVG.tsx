import type { FocusBox, EscapeTick, SequenceStep } from '../engine/proOverlays';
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
  if (arrow.kind === 'best') return 0.9;
  if (arrow.kind === 'refutation' || arrow.kind === 'cage-attack') return 0.86;
  if (arrow.kind === 'played' || arrow.kind === 'check') return 0.82;
  return 0.72;
}

function pairKey(a: Square, b: Square): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function computeArrowGeom(
  from: Square,
  to: Square,
  orientation: 'white' | 'black',
  shaftWidth: number,
  startTrim = 0.24,
  endTrim = 0.14,
  curveOffset = 0,
): {
  pathD: string;
  head: string;
  badgePos: { x: number; y: number };
} | null {
  const p1 = squareToCenter(from, orientation);
  const p2 = squareToCenter(to, orientation);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return null;

  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  // Adapt trims cleanly for short 1-square moves so arrowheads stay crisp.
  const effectiveStart = Math.min(startTrim, len * 0.25);
  const effectiveEnd = Math.min(endTrim, len * 0.14);
  const headLen = Math.min(len * 0.44, Math.max(0.27, shaftWidth * 2.4));
  const headHalf = Math.max(0.17, shaftWidth * 1.52);

  const tip = { x: p2.x - ux * effectiveEnd, y: p2.y - uy * effectiveEnd };
  const start = { x: p1.x + ux * effectiveStart, y: p1.y + uy * effectiveStart };

  if (Math.abs(curveOffset) > 0.005) {
    const mid = {
      x: (start.x + tip.x) * 0.5 + px * curveOffset,
      y: (start.y + tip.y) * 0.5 + py * curveOffset,
    };
    const tx = tip.x - mid.x;
    const ty = tip.y - mid.y;
    const tlen = Math.hypot(tx, ty) || 1;
    const tux = tx / tlen;
    const tuy = ty / tlen;
    const tpx = -tuy;
    const tpy = tux;
    const base = { x: tip.x - tux * headLen, y: tip.y - tuy * headLen };
    const shaftEnd = { x: base.x + tux * 0.03, y: base.y + tuy * 0.03 };
    const left = { x: base.x + tpx * headHalf, y: base.y + tpy * headHalf };
    const right = { x: base.x - tpx * headHalf, y: base.y - tpy * headHalf };
    return {
      pathD: `M${start.x.toFixed(3)},${start.y.toFixed(3)} Q${mid.x.toFixed(3)},${mid.y.toFixed(3)} ${shaftEnd.x.toFixed(3)},${shaftEnd.y.toFixed(3)}`,
      head: `${tip.x.toFixed(3)},${tip.y.toFixed(3)} ${left.x.toFixed(3)},${left.y.toFixed(3)} ${right.x.toFixed(3)},${right.y.toFixed(3)}`,
      // Point on quadratic curve at t = 0.48
      badgePos: {
        x: 0.2704 * start.x + 0.4992 * mid.x + 0.2304 * shaftEnd.x,
        y: 0.2704 * start.y + 0.4992 * mid.y + 0.2304 * shaftEnd.y,
      },
    };
  }

  const base = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const shaftEnd = { x: base.x + ux * 0.03, y: base.y + uy * 0.03 };
  const left = { x: base.x + px * headHalf, y: base.y + py * headHalf };
  const right = { x: base.x - px * headHalf, y: base.y - py * headHalf };
  return {
    pathD: `M${start.x.toFixed(3)},${start.y.toFixed(3)} L${shaftEnd.x.toFixed(3)},${shaftEnd.y.toFixed(3)}`,
    head: `${tip.x.toFixed(3)},${tip.y.toFixed(3)} ${left.x.toFixed(3)},${left.y.toFixed(3)} ${right.x.toFixed(3)},${right.y.toFixed(3)}`,
    badgePos: {
      x: (start.x + base.x) * 0.5,
      y: (start.y + base.y) * 0.5,
    },
  };
}

function CleanArrow({
  arrow,
  orientation,
  curveOffset,
  dimmed,
}: {
  arrow: ArrowSpec;
  orientation: 'white' | 'black';
  curveOffset: number;
  dimmed: boolean;
}) {
  const isSecondary = arrow.kind === 'cage-defender';
  const shaftWidth = isSecondary ? 0.1 : 0.138;
  const geom = computeArrowGeom(
    arrow.from,
    arrow.to,
    orientation,
    shaftWidth,
    arrow.kind === 'cage-attack' ? 0.28 : 0.24,
    0.13,
    curveOffset,
  );
  if (!geom) return null;
  const color = resolveArrowColor(arrow);
  const opacity = dimmed ? 0.18 : resolveArrowOpacity(arrow);
  return (
    <g opacity={opacity} filter="url(#hrArrowShadow)" style={{ transition: 'opacity 140ms ease' }}>
      <path
        d={geom.pathD}
        fill="none"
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
  dimmed,
}: {
  ray: RaySpec;
  orientation: 'white' | 'black';
  dimmed: boolean;
}) {
  if (ray.squares.length < 2) return null;
  const first = ray.squares[0];
  const last = ray.squares[ray.squares.length - 1];
  const p1 = squareToCenter(first, orientation);
  const p2 = squareToCenter(last, orientation);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return null;

  const color =
    ray.kind === 'pin'
      ? '#4ea8de'
      : ray.kind === 'skewer'
        ? '#9b72cf'
        : ray.kind === 'overload'
          ? '#b37feb'
          : '#d9a441';
  const opacity = dimmed ? 0.14 : 0.56;

  return (
    <g opacity={opacity} style={{ transition: 'opacity 140ms ease' }}>
      <line
        x1={p1.x}
        y1={p1.y}
        x2={p2.x}
        y2={p2.y}
        stroke={color}
        strokeWidth={0.078}
        strokeLinecap="round"
        strokeDasharray={ray.kind === 'discovered' ? '0.18 0.14' : undefined}
      />
      {ray.squares.slice(1).map((sq, idx) => {
        const c = squareToCenter(sq, orientation);
        const isEnd = idx === ray.squares.length - 2;
        return (
          <circle
            key={`${ray.id}-node-${sq}`}
            cx={c.x}
            cy={c.y}
            r={isEnd ? 0.105 : 0.08}
            fill={isEnd ? color : '#131211'}
            stroke={color}
            strokeWidth={0.04}
          />
        );
      })}
    </g>
  );
}

/** Crisp architectural L-bracket corner reticle framing a key square without tinting pieces. */
function CornerFocusBox({
  box,
  orientation,
  dimmed,
}: {
  box: FocusBox;
  orientation: 'white' | 'black';
  dimmed: boolean;
}) {
  const c = squareToCenter(box.square, orientation);
  const half = 0.455;
  const arm = 0.21;
  const x0 = c.x - half;
  const y0 = c.y - half;
  const x1 = c.x + half;
  const y1 = c.y + half;
  const isDest = box.kind === 'destination';
  const strokeW = isDest ? 0.052 : 0.068;
  const opacity = dimmed ? 0.16 : isDest ? 0.72 : 0.92;

  const corners = [
    `M${x0},${y0 + arm} L${x0},${y0} L${x0 + arm},${y0}`,
    `M${x1 - arm},${y0} L${x1},${y0} L${x1},${y0 + arm}`,
    `M${x1},${y1 - arm} L${x1},${y1} L${x1 - arm},${y1}`,
    `M${x0 + arm},${y1} L${x0},${y1} L${x0},${y1 - arm}`,
  ].join(' ');

  return (
    <g opacity={opacity} filter="url(#hrBoxShadow)" style={{ transition: 'opacity 140ms ease' }}>
      <rect
        x={x0 + 0.02}
        y={y0 + 0.02}
        width={half * 2 - 0.04}
        height={half * 2 - 0.04}
        rx={0.08}
        fill="none"
        stroke={box.color}
        strokeWidth={0.024}
        opacity={0.34}
      />
      <path
        d={corners}
        fill="none"
        stroke={box.color}
        strokeWidth={strokeW}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
}

/** Subtle corner-dot indicator marking an adjacent king-escape square covered by an enemy piece. */
function EscapeControlTick({
  tick,
  orientation,
  dimmed,
}: {
  tick: EscapeTick;
  orientation: 'white' | 'black';
  dimmed: boolean;
}) {
  const c = squareToCenter(tick.square, orientation);
  return (
    <g opacity={dimmed ? 0.14 : 0.72} style={{ transition: 'opacity 140ms ease' }}>
      <rect
        x={c.x - 0.43}
        y={c.y - 0.43}
        width={0.86}
        height={0.86}
        rx={0.09}
        fill={tick.color}
        opacity={0.14}
      />
      <line
        x1={c.x - 0.24}
        y1={c.y - 0.24}
        x2={c.x + 0.24}
        y2={c.y + 0.24}
        stroke={tick.color}
        strokeWidth={0.042}
        strokeLinecap="round"
        opacity={0.5}
      />
      <line
        x1={c.x + 0.24}
        y1={c.y - 0.24}
        x2={c.x - 0.24}
        y2={c.y + 0.24}
        stroke={tick.color}
        strokeWidth={0.042}
        strokeLinecap="round"
        opacity={0.5}
      />
    </g>
  );
}

/** Multi-ply numbered sequence step (1 -> 2 -> 3 -> 4) with dark-rimmed circular step badge. */
function SequenceArrow({
  step,
  orientation,
  curveOffset,
  dimmed,
}: {
  step: SequenceStep;
  orientation: 'white' | 'black';
  curveOffset: number;
  dimmed: boolean;
}) {
  const shaftWidth = step.dashed ? 0.095 : 0.125;
  const geom = computeArrowGeom(step.from, step.to, orientation, shaftWidth, 0.24, 0.13, curveOffset);
  if (!geom) return null;
  const opacity = dimmed ? 0.2 : step.dashed ? 0.78 : 0.94;
  const bx = geom.badgePos.x;
  const by = geom.badgePos.y;

  return (
    <g opacity={opacity} filter="url(#hrArrowShadow)" style={{ transition: 'opacity 140ms ease' }}>
      <path
        d={geom.pathD}
        fill="none"
        stroke={step.color}
        strokeWidth={shaftWidth}
        strokeLinecap="round"
        strokeDasharray={step.dashed ? '0.2 0.15' : undefined}
      />
      <polygon points={geom.head} fill={step.color} strokeLinejoin="round" />
      <circle cx={bx} cy={by} r={0.145} fill={step.color} stroke="#131211" strokeWidth={0.04} />
      <text
        x={bx}
        y={by + 0.055}
        textAnchor="middle"
        fill="#131211"
        fontSize={0.175}
        fontWeight={800}
        fontFamily="Inter, system-ui, sans-serif"
      >
        {step.step}
      </text>
    </g>
  );
}

export function BoardOverlaySVG({
  model,
  orientation,
  boxes = [],
  escapeTicks = [],
  sequence = [],
  focusedId = null,
}: {
  model: OverlayModel | null;
  orientation: 'white' | 'black';
  boxes?: FocusBox[];
  escapeTicks?: EscapeTick[];
  sequence?: SequenceStep[];
  focusedId?: string | null;
}) {
  if (!model && boxes.length === 0 && escapeTicks.length === 0 && sequence.length === 0) {
    return null;
  }

  const cageTints = model ? model.tints.filter((t) => t.kind === 'mated-king' || t.kind === 'blocked') : [];
  const kingRings = model ? model.rings.filter((r) => r.layer === 'cage' && r.kind.includes('king')) : [];
  const rays = model ? model.rays.slice(0, 2) : [];

  // Prioritize best + refutation + check/played + fork arrows, capped cleanly at 3.
  const orderedArrows = model
    ? [...model.arrows]
        .sort((a, b) => {
          const rank = (k: ArrowSpec['kind']) =>
            k === 'best' ? 0 : k === 'refutation' || k === 'cage-attack' ? 1 : k === 'check' || k === 'played' ? 2 : 3;
          return rank(a.kind) - rank(b.kind);
        })
        .slice(0, 3)
    : [];

  const hasContent =
    orderedArrows.length + rays.length + cageTints.length + kingRings.length + boxes.length + escapeTicks.length + sequence.length > 0;
  if (!hasContent) return null;

  // Anti-overlap curve offsets for arrows/sequence steps that share the same square corridor.
  const seenPairs = new Map<string, number>();
  const nextCurve = (from: Square, to: Square): number => {
    const key = pairKey(from, to);
    const count = seenPairs.get(key) ?? 0;
    seenPairs.set(key, count + 1);
    if (count === 0) return 0;
    return count % 2 === 1 ? 0.24 : -0.24;
  };

  const isDimmed = (id: string, kindMatches?: boolean): boolean => {
    if (!focusedId) return false;
    if (focusedId === 'legend-cage' || focusedId === 'legend-check-cage') return !kindMatches;
    return id !== focusedId && !kindMatches;
  };

  return (
    <svg
      viewBox="0 0 8 8"
      preserveAspectRatio="none"
      className="hr-board-overlay"
      aria-hidden="true"
    >
      <defs>
        <filter id="hrArrowShadow" x="-15%" y="-15%" width="130%" height="130%">
          <feDropShadow dx="0" dy="0.032" stdDeviation="0.034" floodColor="#000" floodOpacity="0.34" />
        </filter>
        <filter id="hrBoxShadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="0.018" stdDeviation="0.022" floodColor="#000" floodOpacity="0.4" />
        </filter>
        <radialGradient id="hrMateGlow" cx="50%" cy="50%" r="52%">
          <stop offset="42%" stopColor="#dc4446" stopOpacity="0.0" />
          <stop offset="100%" stopColor="#dc4446" stopOpacity="0.48" />
        </radialGradient>
      </defs>

      {/* Layer 1: Mate/check king halo & blocked cage tiles */}
      {cageTints.map((tint) => {
        const c = squareToCenter(tint.square, orientation);
        const dim = isDimmed(tint.id, focusedId === 'legend-cage' || focusedId === 'legend-check-cage');
        if (tint.kind === 'mated-king') {
          return (
            <rect
              key={tint.id}
              x={c.x - 0.5}
              y={c.y - 0.5}
              width={1}
              height={1}
              fill="url(#hrMateGlow)"
              opacity={dim ? 0.2 : 1}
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
            opacity={dim ? 0.08 : 0.22}
          />
        );
      })}

      {/* Layer 2: Enemy-controlled escape-square indicators */}
      {escapeTicks.map((tick) => (
        <EscapeControlTick
          key={tick.id}
          tick={tick}
          orientation={orientation}
          dimmed={isDimmed(tick.id, focusedId === 'legend-cage' || focusedId === 'legend-check-cage')}
        />
      ))}

      {/* Layer 3: Tactical rays (pin / skewer / discovered / overload) */}
      {rays.map((ray) => (
        <CleanTacticalRay
          key={ray.id}
          ray={ray}
          orientation={orientation}
          dimmed={isDimmed(ray.id, Boolean(focusedId && focusedId.startsWith('box-') && ray.id.includes(focusedId.slice(4))))}
        />
      ))}

      {/* Layer 4: Architectural corner-bracket focus boxes */}
      {boxes.map((box) => (
        <CornerFocusBox
          key={box.id}
          box={box}
          orientation={orientation}
          dimmed={isDimmed(box.id, box.kind === 'destination' && focusedId === 'hover-pv')}
        />
      ))}

      {/* Layer 5: Mated/checked king ring */}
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
            opacity={isDimmed(ring.id, focusedId === 'legend-cage' || focusedId === 'legend-check-cage') ? 0.2 : 0.78}
          />
        );
      })}

      {/* Layer 6: Primary arrows (with anti-overlap curve bending) */}
      {orderedArrows.map((arrow) => (
        <CleanArrow
          key={arrow.id}
          arrow={arrow}
          orientation={orientation}
          curveOffset={nextCurve(arrow.from, arrow.to)}
          dimmed={isDimmed(
            arrow.id,
            arrow.layer === 'cage' && (focusedId === 'legend-cage' || focusedId === 'legend-check-cage'),
          )}
        />
      ))}

      {/* Layer 7: Multi-ply numbered PV sequence lines (1 -> 2 -> 3 -> 4) */}
      {sequence.map((step) => (
        <SequenceArrow
          key={step.id}
          step={step}
          orientation={orientation}
          curveOffset={nextCurve(step.from, step.to)}
          dimmed={isDimmed(step.id, focusedId === 'pro-seq' || focusedId === 'hover-pv')}
        />
      ))}
    </svg>
  );
}
