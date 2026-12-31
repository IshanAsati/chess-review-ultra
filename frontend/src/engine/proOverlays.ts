import { Chess } from 'chess.js';
import type { MoveReview, PVLine } from '../types';
import { attackersOf, pieceAt, removeAt } from '../humanReview/chessUtils';
import {
  adjacentSquares,
  extractMotifs,
  findKing,
  MOTIF_LABELS,
} from '../humanReview/motifExtractor';
import type { Color, MotifHit, Square } from '../humanReview/types';
import {
  computeCheckmateCage,
  parseUci,
  type ArrowSpec,
  type OverlayModel,
  type RaySpec,
  type RingSpec,
  type TintSpec,
} from '../humanReview/visualOverlays';

export interface ProOverlayToggles {
  cage: boolean;
  boxes: boolean;
  lines: boolean;
  best: boolean;
}

export const DEFAULT_PRO_OVERLAY_TOGGLES: ProOverlayToggles = {
  cage: true,
  boxes: true,
  lines: true,
  best: true,
};

export type FocusBoxKind =
  | 'sacrifice'
  | 'pin'
  | 'skewer'
  | 'fork'
  | 'overload'
  | 'hanging'
  | 'back-rank'
  | 'destination'
  | 'check';

export interface FocusBox {
  id: string;
  square: Square;
  color: string;
  kind: FocusBoxKind;
  layer: 'cage' | 'boxes' | 'best';
  label?: string;
}

export interface EscapeTick {
  id: string;
  square: Square;
  color: string;
  layer: 'cage';
}

export interface SequenceStep {
  id: string;
  step: number;
  from: Square;
  to: Square;
  side: 'mover' | 'reply';
  color: string;
  dashed?: boolean;
  san?: string;
}

export interface OverlayLegendItem {
  id: string;
  color: string;
  label: string;
  kind: 'cage' | 'box' | 'line' | 'best';
}

export interface ProOverlayResult {
  model: OverlayModel;
  boxes: FocusBox[];
  escapeTicks: EscapeTick[];
  sequence: SequenceStep[];
  legend: OverlayLegendItem[];
  modeLabel: string | null;
}

export interface BuildProOverlaysInput {
  move: MoveReview | null;
  fen: string;
  showAll: boolean;
  toggles: ProOverlayToggles;
  hoverPvLine?: PVLine | null;
  isPuzzleUnsolved?: boolean;
  isExploringVariation?: boolean;
  coachHighlight?: 'green' | 'red' | 'yellow' | 'blue' | null;
}

const BOX_COLORS = {
  sacrifice: '#dcb360', // Brass
  fork: '#e68a19',      // Amber
  pin: '#4ea8de',       // Steel Blue
  skewer: '#9b72cf',    // Violet
  overload: '#b37feb',  // Soft Purple
  hanging: '#dc4446',   // Crimson
  backRank: '#e68a19',  // Amber
  destination: '#2fb350', // Emerald
  check: '#dc4446',     // Crimson
} as const;

const LINE_COLORS = {
  best: '#2fb350',
  reply: '#6ea8dc',
  threat: '#e68a19',
  played: '#dc4446',
  pin: '#4ea8de',
  skewer: '#9b72cf',
  discovered: '#d9a441',
  overload: '#b37feb',
  backRank: '#e68a19',
} as const;

export function emptyProOverlays(): ProOverlayResult {
  return {
    model: { mode: 'none', arrows: [], rays: [], tints: [], rings: [] },
    boxes: [],
    escapeTicks: [],
    sequence: [],
    legend: [],
    modeLabel: null,
  };
}

function isValidSq(sq: string | undefined | null): sq is Square {
  return Boolean(sq && sq.length === 2 && /^[a-h][1-8]$/.test(sq));
}

function buildPvSequence(
  pv: PVLine,
  idPrefix: string,
  maxSteps = 4,
): SequenceStep[] {
  const steps: SequenceStep[] = [];
  const limit = Math.min(maxSteps, pv.pv_uci.length);
  for (let i = 0; i < limit; i++) {
    const parsed = parseUci(pv.pv_uci[i]);
    if (!parsed || parsed.from === parsed.to) continue;
    const isMover = i % 2 === 0;
    steps.push({
      id: `${idPrefix}-seq-${i + 1}`,
      step: i + 1,
      from: parsed.from,
      to: parsed.to,
      side: isMover ? 'mover' : 'reply',
      color: isMover ? LINE_COLORS.best : LINE_COLORS.reply,
      dashed: i >= 2,
      san: pv.pv_san?.[i],
    });
  }
  return steps;
}

function computeLightCheckCage(fen: string): {
  tints: TintSpec[];
  rings: RingSpec[];
  arrows: ArrowSpec[];
  escapeTicks: EscapeTick[];
  coveredCount: number;
  blockedCount: number;
} | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  if (!chess.inCheck() || chess.isCheckmate()) return null;

  const kingColor: Color = chess.turn();
  const attackerColor: Color = kingColor === 'w' ? 'b' : 'w';
  const kingSq = findKing(chess, kingColor);
  if (!kingSq) return null;

  let withoutKing: Chess;
  try {
    withoutKing = new Chess(fen);
    removeAt(withoutKing, kingSq);
  } catch {
    withoutKing = chess;
  }

  const tints: TintSpec[] = [
    {
      id: 'chk-king',
      square: kingSq,
      color: BOX_COLORS.check,
      opacity: 0.4,
      kind: 'mated-king',
      layer: 'cage',
    },
  ];
  const rings: RingSpec[] = [
    {
      id: 'chk-king-ring',
      square: kingSq,
      color: BOX_COLORS.check,
      radius: 0.42,
      kind: 'king',
      layer: 'cage',
    },
  ];
  const checkers = attackersOf(chess, kingSq, attackerColor);
  const arrows: ArrowSpec[] = checkers.slice(0, 2).map((sq, i) => ({
    id: `chk-arrow-${i}`,
    from: sq,
    to: kingSq,
    color: LINE_COLORS.played,
    width: 0.13,
    opacity: 0.85,
    kind: 'check',
    layer: 'cage',
  }));

  const escapeTicks: EscapeTick[] = [];
  let coveredCount = 0;
  let blockedCount = 0;
  for (const adj of adjacentSquares(kingSq)) {
    const occupant = pieceAt(chess, adj);
    if (occupant && occupant.color === kingColor) {
      blockedCount++;
      tints.push({
        id: `chk-blocked-${adj}`,
        square: adj,
        color: '#64748b',
        opacity: 0.18,
        kind: 'blocked',
        layer: 'cage',
      });
      continue;
    }
    const atk = attackersOf(withoutKing, adj, attackerColor);
    if (atk.length > 0) {
      coveredCount++;
      escapeTicks.push({
        id: `chk-cov-${adj}`,
        square: adj,
        color: '#e68a19',
        layer: 'cage',
      });
    }
  }

  return { tints, rings, arrows, escapeTicks, coveredCount, blockedCount };
}

function addBoxUnique(boxes: FocusBox[], box: FocusBox): void {
  if (!isValidSq(box.square)) return;
  if (boxes.some((b) => b.square === box.square && b.layer === box.layer)) return;
  boxes.push(box);
}

function safeExtractMotifs(move: MoveReview): MotifHit[] {
  try {
    const refutation = move.threat_uci ? [move.threat_uci] : undefined;
    const forcedMateBefore =
      move.eval_before.mate !== null && move.eval_before.mate > 0
        ? move.eval_before.mate
        : null;
    const forcedMateAfterForMover =
      move.eval_after.mate !== null
        ? move.color === 'white'
          ? move.eval_after.mate
          : -move.eval_after.mate
        : null;
    const res = extractMotifs({
      fenBefore: move.fen_before,
      fenAfter: move.fen_after,
      played: {
        from: move.from_sq,
        to: move.to_sq,
        uci: move.uci,
        san: move.san,
      },
      refutationUci: refutation,
      forcedMateBefore,
      forcedMateAfterForMover,
    });
    return res.hits;
  } catch {
    return [];
  }
}

function boxPriority(kind: FocusBoxKind): number {
  switch (kind) {
    case 'sacrifice': return 0;
    case 'fork': return 1;
    case 'pin': return 2;
    case 'skewer': return 3;
    case 'overload': return 4;
    case 'hanging': return 5;
    case 'back-rank': return 6;
    case 'check': return 7;
    default: return 8;
  }
}

function rayPriority(kind: RaySpec['kind']): number {
  switch (kind) {
    case 'pin': return 0;
    case 'skewer': return 1;
    case 'discovered': return 2;
    case 'overload': return 3;
    default: return 4;
  }
}

export function buildProOverlays(input: BuildProOverlaysInput): ProOverlayResult {
  const {
    move,
    fen,
    showAll,
    toggles,
    hoverPvLine,
    isPuzzleUnsolved = false,
    isExploringVariation = false,
    coachHighlight = null,
  } = input;

  // Never leak tactical boxes, cages, or PV lines during an unsolved Retry puzzle.
  if (!showAll || isPuzzleUnsolved) return emptyProOverlays();

  // Live PV hover preview always takes clean priority: draws full 1 -> 2 -> 3 -> 4 sequence line.
  if (hoverPvLine && hoverPvLine.pv_uci.length > 0) {
    const seq = buildPvSequence(hoverPvLine, 'hover', 4);
    if (seq.length === 0) return emptyProOverlays();
    const lastSq = seq[seq.length - 1].to;
    const boxes: FocusBox[] = [
      {
        id: `hover-dest-${lastSq}`,
        square: lastSq,
        color: BOX_COLORS.destination,
        kind: 'destination',
        layer: 'best',
      },
    ];
    const previewText = seq
      .slice(0, 3)
      .map((s) => `${s.step}. ${s.san || `${s.from}${s.to}`}`)
      .join('  ');
    return {
      model: { mode: 'tactical-geometry', arrows: [], rays: [], tints: [], rings: [] },
      boxes,
      escapeTicks: [],
      sequence: seq,
      legend: [
        {
          id: 'hover-pv',
          color: LINE_COLORS.best,
          label: `PV line · ${previewText}`,
          kind: 'line',
        },
      ],
      modeLabel: 'PV sequence',
    };
  }

  // While exploring a user-played side variation, keep the board calm (only Chessground arrows).
  if (isExploringVariation || !move) return emptyProOverlays();

  const arrows: ArrowSpec[] = [];
  const rays: RaySpec[] = [];
  const tints: TintSpec[] = [];
  const rings: RingSpec[] = [];
  const boxes: FocusBox[] = [];
  const escapeTicks: EscapeTick[] = [];
  const sequence: SequenceStep[] = [];
  const legend: OverlayLegendItem[] = [];
  let mode: OverlayModel['mode'] = 'none';
  let modeLabel: string | null = null;

  const allowCage = toggles.cage && !coachHighlight;
  const allowBoxes = toggles.boxes && (!coachHighlight || coachHighlight === 'yellow');
  const allowLines = toggles.lines && (!coachHighlight || coachHighlight === 'red' || coachHighlight === 'blue' || coachHighlight === 'yellow');
  const allowBest = toggles.best && (!coachHighlight || coachHighlight === 'green');

  // 1. Checkmate Cage / Check Cage (from current fen_after)
  if (allowCage) {
    const fullCage = computeCheckmateCage(fen, 'pro-cage');
    if (fullCage) {
      mode = 'checkmate-cage';
      modeLabel = 'Checkmate cage';
      tints.push(...fullCage.tints);
      rings.push(...fullCage.rings);
      arrows.push(...fullCage.arrows.filter((a) => a.kind === 'check' || a.kind === 'cage-defender'));

      const coveredSqs = new Set<Square>();
      for (const a of fullCage.arrows) {
        if (a.kind === 'cage-attack') coveredSqs.add(a.to);
      }
      for (const sq of coveredSqs) {
        escapeTicks.push({
          id: `pro-tick-${sq}`,
          square: sq,
          color: LINE_COLORS.threat,
          layer: 'cage',
        });
      }
      const blockedCount = fullCage.tints.filter((t) => t.kind === 'blocked').length;
      legend.push({
        id: 'legend-cage',
        color: BOX_COLORS.check,
        label: `Mate cage · ${blockedCount} blocked, ${coveredSqs.size} covered`,
        kind: 'cage',
      });
      // Keep checkmate cages iconic and clutter-free (no redundant fork/skewer overlays).
      return {
        model: {
          mode: 'checkmate-cage',
          arrows,
          rays: [],
          tints,
          rings,
        },
        boxes: [],
        escapeTicks,
        sequence: [],
        legend,
        modeLabel,
      };
    } else {
      const checkCage = computeLightCheckCage(fen);
      if (checkCage) {
        mode = 'checkmate-cage';
        modeLabel = 'Check cage';
        tints.push(...checkCage.tints);
        rings.push(...checkCage.rings);
        arrows.push(...checkCage.arrows);
        escapeTicks.push(...checkCage.escapeTicks);
        legend.push({
          id: 'legend-check-cage',
          color: BOX_COLORS.check,
          label: `Check · ${checkCage.blockedCount} blocked, ${checkCage.coveredCount} covered`,
          kind: 'cage',
        });
      }
    }
  }

  // 2. Motif Extraction -> Corner-Bracket Boxes + Clean Tactical Beams
  const hits = safeExtractMotifs(move);

  // Explicit sacrifice box from Pro Engine's deeper SEE / acceptance check
  if (allowBoxes && move.sacrifice?.square && isValidSq(move.sacrifice.square)) {
    const isGenius = move.classification === 'genius';
    const id = `box-sac-${move.sacrifice.square}`;
    addBoxUnique(boxes, {
      id,
      square: move.sacrifice.square,
      color: isGenius ? '#8b3dff' : BOX_COLORS.sacrifice,
      kind: 'sacrifice',
      layer: 'boxes',
      label: isGenius ? 'Genius sacrifice' : 'Sacrifice',
    });
    legend.push({
      id,
      color: isGenius ? '#8b3dff' : BOX_COLORS.sacrifice,
      label: `${isGenius ? 'Genius sacrifice' : 'Sacrifice'} on ${move.sacrifice.square}`,
      kind: 'box',
    });
  }

  const candidateBoxes: FocusBox[] = [];
  const candidateRays: RaySpec[] = [];
  const isMateCage = mode === 'checkmate-cage' && modeLabel === 'Checkmate cage';

  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.type === 'pin' && h.squares.length >= 3) {
      const [attacker, pinned, target] = h.squares;
      candidateBoxes.push({
        id: `box-pin-${pinned}`,
        square: pinned,
        color: BOX_COLORS.pin,
        kind: 'pin',
        layer: 'boxes',
        label: MOTIF_LABELS.pin,
      });
      candidateRays.push({
        id: `ray-pin-${attacker}-${target}`,
        squares: [attacker, pinned, target],
        color: LINE_COLORS.pin,
        width: 0.07,
        opacity: 0.62,
        kind: 'pin',
        layer: 'threats',
      });
      if (allowBoxes || allowLines) {
        legend.push({
          id: `box-pin-${pinned}`,
          color: BOX_COLORS.pin,
          label: `Pin · ${attacker} → ${pinned} → ${target}`,
          kind: allowLines ? 'line' : 'box',
        });
      }
    } else if (h.type === 'skewer' && h.squares.length >= 3) {
      const [attacker, front, back] = h.squares;
      candidateBoxes.push({
        id: `box-skewer-${front}`,
        square: front,
        color: BOX_COLORS.skewer,
        kind: 'skewer',
        layer: 'boxes',
        label: MOTIF_LABELS.skewer,
      });
      candidateRays.push({
        id: `ray-skewer-${attacker}-${back}`,
        squares: [attacker, front, back],
        color: LINE_COLORS.skewer,
        width: 0.07,
        opacity: 0.62,
        kind: 'skewer',
        layer: 'threats',
      });
      if (allowBoxes || allowLines) {
        legend.push({
          id: `box-skewer-${front}`,
          color: BOX_COLORS.skewer,
          label: `Skewer · ${attacker} → ${front} → ${back}`,
          kind: allowLines ? 'line' : 'box',
        });
      }
    } else if (h.type === 'discovered_attack' && h.squares.length >= 3) {
      const [slider, vacated, target] = h.squares;
      candidateRays.push({
        id: `ray-disc-${slider}-${target}`,
        squares: [slider, vacated, target],
        color: LINE_COLORS.discovered,
        width: 0.068,
        opacity: 0.6,
        kind: 'discovered',
        layer: 'threats',
      });
      if (allowLines) {
        legend.push({
          id: `ray-disc-${slider}-${target}`,
          color: LINE_COLORS.discovered,
          label: `Discovered · ${slider} → ${target}`,
          kind: 'line',
        });
      }
    } else if (h.type === 'fork' && h.squares.length >= 2) {
      const forker = h.squares[0];
      candidateBoxes.push({
        id: `box-fork-${forker}`,
        square: forker,
        color: BOX_COLORS.fork,
        kind: 'fork',
        layer: 'boxes',
        label: MOTIF_LABELS.fork,
      });
      for (let t = 1; t < Math.min(3, h.squares.length); t++) {
        arrows.push({
          id: `arrow-fork-${forker}-${h.squares[t]}`,
          from: forker,
          to: h.squares[t],
          color: LINE_COLORS.threat,
          width: 0.095,
          opacity: 0.72,
          kind: 'fork',
          layer: 'threats',
        });
      }
      if (allowBoxes) {
        legend.push({
          id: `box-fork-${forker}`,
          color: BOX_COLORS.fork,
          label: `Fork · ${forker} hits ${h.squares.slice(1, 3).join(', ')}`,
          kind: 'box',
        });
      }
    } else if (h.type === 'overloaded_defender' && h.squares.length >= 2) {
      const def = h.squares[0];
      candidateBoxes.push({
        id: `box-ovl-${def}`,
        square: def,
        color: BOX_COLORS.overload,
        kind: 'overload',
        layer: 'boxes',
        label: MOTIF_LABELS.overloaded_defender,
      });
      if (allowBoxes) {
        legend.push({
          id: `box-ovl-${def}`,
          color: BOX_COLORS.overload,
          label: `Overloaded defender · ${def}`,
          kind: 'box',
        });
      }
    } else if (h.type === 'hanging_piece' && h.squares.length >= 2 && !isMateCage) {
      const [attacker, target] = h.squares;
      candidateBoxes.push({
        id: `box-hang-${target}`,
        square: target,
        color: BOX_COLORS.hanging,
        kind: 'hanging',
        layer: 'boxes',
        label: MOTIF_LABELS.hanging_piece,
      });
      if (allowBoxes) {
        legend.push({
          id: `box-hang-${target}`,
          color: BOX_COLORS.hanging,
          label: `Hanging piece · ${target} (${attacker})`,
          kind: 'box',
        });
      }
    } else if (h.type === 'back_rank_threat' && h.squares.length >= 2 && !isMateCage) {
      const kingSq = h.squares[0];
      candidateBoxes.push({
        id: `box-br-${kingSq}`,
        square: kingSq,
        color: BOX_COLORS.backRank,
        kind: 'back-rank',
        layer: 'boxes',
        label: MOTIF_LABELS.back_rank_threat,
      });
    } else if (h.type === 'sacrifice' && h.squares.length >= 1) {
      candidateBoxes.push({
        id: `box-sac-${h.squares[0]}`,
        square: h.squares[0],
        color: BOX_COLORS.sacrifice,
        kind: 'sacrifice',
        layer: 'boxes',
        label: MOTIF_LABELS.sacrifice,
      });
    }
  }

  if (allowBoxes) {
    candidateBoxes
      .sort((a, b) => boxPriority(a.kind) - boxPriority(b.kind))
      .slice(0, 4)
      .forEach((b) => addBoxUnique(boxes, b));
  }

  if (allowLines && !isMateCage) {
    candidateRays
      .sort((a, b) => rayPriority(a.kind) - rayPriority(b.kind))
      .slice(0, 2)
      .forEach((r) => {
        const key = `${r.kind}:${r.squares.join('-')}`;
        if (!rays.some((x) => `${x.kind}:${x.squares.join('-')}` === key)) {
          rays.push(r);
        }
      });
  }

  // 3. Error / Turning-Point Threat Arrow + Best Move / Numbered Sequence Line
  const isError = ['inaccuracy', 'mistake', 'miss', 'blunder', 'tricky'].includes(move.classification);
  const differsFromBest = Boolean(move.best_move_uci && move.best_move_uci !== move.uci);

  if (allowLines && !isMateCage && isError && move.threat_uci) {
    const parsedThreat = parseUci(move.threat_uci);
    if (parsedThreat && parsedThreat.from !== parsedThreat.to) {
      arrows.push({
        id: 'pro-threat',
        from: parsedThreat.from,
        to: parsedThreat.to,
        color: LINE_COLORS.threat,
        width: 0.135,
        opacity: 0.86,
        kind: 'refutation',
        layer: 'threats',
      });
      legend.push({
        id: 'pro-threat',
        color: LINE_COLORS.threat,
        label: `Threat · ${move.threat_san || `${parsedThreat.from}${parsedThreat.to}`}`,
        kind: 'line',
      });
    }
  }

  // Show multi-ply numbered PV line on serious errors/misses when Lines + Best are active,
  // otherwise show crisp single Best Move arrow.
  const topPv = move.top_pvs?.[0];
  const showNumberedPv =
    allowLines &&
    allowBest &&
    !isMateCage &&
    differsFromBest &&
    ['mistake', 'miss', 'blunder'].includes(move.classification) &&
    topPv &&
    topPv.pv_uci.length >= 2;

  if (showNumberedPv && topPv) {
    const steps = buildPvSequence(topPv, 'pro-best', 3);
    sequence.push(...steps);
    if (steps[0]) {
      legend.push({
        id: 'pro-seq',
        color: LINE_COLORS.best,
        label: `Better line · ${steps.map((s) => `${s.step}. ${s.san || `${s.from}${s.to}`}`).join(' ')}`,
        kind: 'best',
      });
    }
  } else if (
    allowBest &&
    !isMateCage &&
    differsFromBest &&
    move.best_move_uci &&
    ['inaccuracy', 'mistake', 'miss', 'blunder', 'good', 'tricky'].includes(move.classification)
  ) {
    const parsedBest = parseUci(move.best_move_uci);
    if (parsedBest && parsedBest.from !== parsedBest.to) {
      arrows.push({
        id: 'pro-best',
        from: parsedBest.from,
        to: parsedBest.to,
        color: LINE_COLORS.best,
        width: 0.14,
        opacity: 0.88,
        kind: 'best',
        layer: 'best',
      });
      addBoxUnique(boxes, {
        id: `box-best-${parsedBest.to}`,
        square: parsedBest.to,
        color: BOX_COLORS.destination,
        kind: 'destination',
        layer: 'best',
      });
      legend.push({
        id: 'pro-best',
        color: LINE_COLORS.best,
        label: `Best · ${move.best_move_san || `${parsedBest.from}${parsedBest.to}`}`,
        kind: 'best',
      });
    }
  }

  // Filter arrows down cleanly (never bury the board!)
  const visibleArrows = allowLines || allowCage || allowBest
    ? arrows.filter((a) => {
        if (a.layer === 'cage') return allowCage;
        if (a.layer === 'best') return allowBest;
        return allowLines;
      })
    : [];

  if (mode === 'none') {
    if (isError && differsFromBest && (visibleArrows.length > 0 || sequence.length > 0)) {
      mode = 'punishment-trio';
      modeLabel = 'Better line & threat';
    } else if (visibleArrows.length > 0 || rays.length > 0 || boxes.length > 0 || sequence.length > 0) {
      mode = 'tactical-geometry';
      modeLabel = 'Tactical motifs';
    }
  }

  // Deduplicate legend by id & cap at 4 quiet items
  const dedupedLegend: OverlayLegendItem[] = [];
  for (const item of legend) {
    if (!dedupedLegend.some((x) => x.id === item.id || x.label === item.label)) {
      dedupedLegend.push(item);
    }
  }

  return {
    model: {
      mode,
      arrows: visibleArrows,
      rays,
      tints,
      rings,
    },
    boxes: boxes.slice(0, 5),
    escapeTicks,
    sequence,
    legend: dedupedLegend.slice(0, 4),
    modeLabel,
  };
}
