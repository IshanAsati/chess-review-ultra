import { attackersOf, pieceAt, removeAt } from "./chessUtils";
import { Chess } from 'chess.js';
import type { MotifHit, MoveClassification, Square } from './types';
import { adjacentSquares, findKing } from './motifExtractor';

export type OverlayLayer = 'base' | 'cage' | 'threats' | 'best';
export type OverlayMode =
  | 'checkmate-cage'
  | 'punishment-trio'
  | 'tactical-geometry'
  | 'none';

export type ArrowKind =
  | 'played'
  | 'refutation'
  | 'best'
  | 'check'
  | 'cage-attack'
  | 'cage-defender'
  | 'fork'
  | 'hanging'
  | 'discovered';

export type RayKind =
  | 'pin'
  | 'skewer'
  | 'overload'
  | 'back-rank'
  | 'discovered';

export type TintKind = 'blocked' | 'mated-king' | 'played' | 'refutation' | 'best';

export interface ArrowSpec {
  id: string;
  from: Square;
  to: Square;
  color: string;
  width: number;
  opacity: number;
  dashed?: boolean;
  pulsing?: boolean;
  kind: ArrowKind;
  layer: OverlayLayer;
}

export interface RaySpec {
  id: string;
  squares: Square[];
  color: string;
  width: number;
  opacity: number;
  dashed?: boolean;
  pulsing?: boolean;
  kind: RayKind;
  layer: OverlayLayer;
}

export interface TintSpec {
  id: string;
  square: Square;
  color: string;
  opacity: number;
  kind: TintKind;
  layer: OverlayLayer;
}

export interface RingSpec {
  id: string;
  square: Square;
  color: string;
  radius: number;
  dashed?: boolean;
  pulsing?: boolean;
  kind: string;
  layer: OverlayLayer;
}

export interface OverlayModel {
  mode: OverlayMode;
  arrows: ArrowSpec[];
  rays: RaySpec[];
  tints: TintSpec[];
  rings: RingSpec[];
}

export interface OverlayToggles {
  cage: boolean;
  threats: boolean;
  best: boolean;
}

export const PALETTE = {
  played: '#ef4444',
  refutation: '#f97316',
  best: '#22c55e',
  check: '#dc2626',
  cageAttack: '#f97316',
  cageDefender: '#eab308',
  blocked: '#64748b',
  pin: '#38bdf8',
  skewer: '#a855f7',
  fork: '#f59e0b',
  discovered: '#22d3ee',
  overload: '#e879f9',
  hanging: '#fb7185',
  backRank: '#f97316',
  sacrifice: '#fbbf24',
} as const;

export function parseUci(uci: string | null | undefined): { from: Square; to: Square } | null {
  if (!uci || uci.length < 4) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

export function squareToCenter(
  sq: Square,
  orientation: 'white' | 'black',
): { x: number; y: number } {
  const f = sq.charCodeAt(0) - 97;
  const r = Number(sq[1]) - 1;
  if (f < 0 || f > 7 || r < 0 || r > 7) return { x: 0.5, y: 0.5 };
  return orientation === 'white'
    ? { x: f + 0.5, y: 7 - r + 0.5 }
    : { x: 7 - f + 0.5, y: r + 0.5 };
}

function emptyModel(mode: OverlayMode): OverlayModel {
  return { mode, arrows: [], rays: [], tints: [], rings: [] };
}

/**
 * Checkmate Cage overlay computed from the mated position.
 * - thick red arrow from every checking piece to the king
 * - gray tint for friendly blockers on the 8 adjacent squares
 * - thin red/orange arrow from every enemy piece attacking each free enemy/empty adjacent square
 * - dashed yellow/red defender arrow when the checker could otherwise be captured by the king
 */
export function computeCheckmateCage(
  fenAfter: string,
  idPrefix = 'cage',
): OverlayModel | null {
  let chess: Chess;
  try {
    chess = new Chess(fenAfter);
  } catch {
    return null;
  }
  if (!chess.isCheckmate()) return null;

  const matedColor = chess.turn();
  const attackerColor = matedColor === 'w' ? 'b' : 'w';
  const kingSq = findKing(chess, matedColor);
  if (!kingSq) return null;

  const model = emptyModel('checkmate-cage');
  // Adjacent-square attack maps must be computed with the mated king removed:
  // otherwise the king itself blocks sliders from covering flight squares
  // (e.g. a rook covering the whole back rank behind the king).
  let withoutKing: Chess;
  try {
    withoutKing = new Chess(fenAfter);
    removeAt(withoutKing, kingSq);
  } catch {
    withoutKing = chess;
  }
  model.tints.push({
    id: `${idPrefix}-king`,
    square: kingSq,
    color: PALETTE.check,
    opacity: 0.55,
    kind: 'mated-king',
    layer: 'cage',
  });
  model.rings.push({
    id: `${idPrefix}-king-ring`,
    square: kingSq,
    color: PALETTE.check,
    radius: 0.43,
    pulsing: true,
    kind: 'king',
    layer: 'cage',
  });

  const checkers = attackersOf(chess, kingSq, attackerColor);
  checkers.forEach((sq, i) => {
    model.arrows.push({
      id: `${idPrefix}-check-${i}`,
      from: sq,
      to: kingSq,
      color: PALETTE.check,
      width: 0.14,
      opacity: 0.95,
      kind: 'check',
      layer: 'cage',
    });
  });

  const adjacent = adjacentSquares(kingSq);
  for (const adj of adjacent) {
    const piece = pieceAt(chess, adj);
    if (piece && piece.color === matedColor) {
      model.tints.push({
        id: `${idPrefix}-blocked-${adj}`,
        square: adj,
        color: PALETTE.blocked,
        opacity: 0.55,
        kind: 'blocked',
        layer: 'cage',
      });
      continue;
    }
    const attackers = attackersOf(withoutKing, adj, attackerColor);
    attackers.forEach((attackerSq, i) => {
      model.arrows.push({
        id: `${idPrefix}-attack-${adj}-${i}`,
        from: attackerSq,
        to: adj,
        color: PALETTE.cageAttack,
        width: 0.06,
        opacity: 0.52,
        kind: 'cage-attack',
        layer: 'cage',
      });
    });
  }

  // If the checker sits adjacent to the king, a king capture would otherwise be
  // possible; show the enemy defender(s) that make that square off-limits.
  for (const checkerSq of checkers) {
    if (!adjacent.includes(checkerSq)) continue;
    const defenders = attackersOf(withoutKing, checkerSq, attackerColor).filter(
      (sq) => sq !== checkerSq,
    );
    defenders.forEach((defenderSq, i) => {
      model.arrows.push({
        id: `${idPrefix}-defend-${checkerSq}-${i}`,
        from: defenderSq,
        to: checkerSq,
        color: PALETTE.cageDefender,
        width: 0.07,
        opacity: 0.88,
        dashed: true,
        kind: 'cage-defender',
        layer: 'cage',
      });
    });
  }

  return dedupeModel(model);
}

export interface TrioInput {
  playedUci: string;
  refutationUci?: string | null;
  humanBestUci?: string | null;
  idPrefix?: string;
}

/** Red played arrow, pulsing orange refutation arrow, green human-best arrow. */
export function computePunishmentTrio(input: TrioInput): OverlayModel {
  const model = emptyModel('punishment-trio');
  const prefix = input.idPrefix ?? 'trio';
  const played = parseUci(input.playedUci);
  if (played) {
    model.arrows.push({
      id: `${prefix}-played`,
      from: played.from,
      to: played.to,
      color: PALETTE.played,
      width: 0.12,
      opacity: 0.92,
      kind: 'played',
      layer: 'base',
    });
    model.tints.push({
      id: `${prefix}-played-tint`,
      square: played.to,
      color: PALETTE.played,
      opacity: 0.22,
      kind: 'played',
      layer: 'base',
    });
  }
  const refutation = parseUci(input.refutationUci);
  if (refutation) {
    model.arrows.push({
      id: `${prefix}-refutation`,
      from: refutation.from,
      to: refutation.to,
      color: PALETTE.refutation,
      width: 0.1,
      opacity: 0.9,
      pulsing: true,
      kind: 'refutation',
      layer: 'threats',
    });
    model.tints.push({
      id: `${prefix}-refutation-tint`,
      square: refutation.to,
      color: PALETTE.refutation,
      opacity: 0.18,
      kind: 'refutation',
      layer: 'threats',
    });
  }
  const best = parseUci(input.humanBestUci);
  if (best && input.humanBestUci !== input.playedUci) {
    model.arrows.push({
      id: `${prefix}-best`,
      from: best.from,
      to: best.to,
      color: PALETTE.best,
      width: 0.11,
      opacity: 0.92,
      kind: 'best',
      layer: 'best',
    });
    model.tints.push({
      id: `${prefix}-best-tint`,
      square: best.to,
      color: PALETTE.best,
      opacity: 0.2,
      kind: 'best',
      layer: 'best',
    });
  }
  return model;
}

/** Pin/skewer rays, fork V-arrows, overloaded-defender rings/lines, etc. */
export function computeTacticalGeometry(
  hits: MotifHit[],
  idPrefix = 'motif',
): OverlayModel {
  const model = emptyModel('tactical-geometry');
  hits.forEach((hit, idx) => {
    const id = `${idPrefix}-${hit.type}-${idx}`;
    const squares = hit.squares;
    switch (hit.type) {
      case 'pin': {
        if (squares.length < 3) break;
        model.rays.push({
          id,
          squares: squares.slice(0, 3),
          color: PALETTE.pin,
          width: 0.065,
          opacity: 0.55,
          kind: 'pin',
          layer: 'threats',
        });
        model.rings.push({
          id: `${id}-ring`,
          square: squares[1],
          color: PALETTE.pin,
          radius: 0.36,
          kind: 'pinned',
          layer: 'threats',
        });
        break;
      }
      case 'skewer': {
        if (squares.length < 3) break;
        model.rays.push({
          id,
          squares: squares.slice(0, 3),
          color: PALETTE.skewer,
          width: 0.065,
          opacity: 0.55,
          kind: 'skewer',
          layer: 'threats',
        });
        model.rings.push({
          id: `${id}-ring`,
          square: squares[1],
          color: PALETTE.skewer,
          radius: 0.36,
          kind: 'skewered',
          layer: 'threats',
        });
        break;
      }
      case 'discovered_attack': {
        if (squares.length < 3) break;
        model.rays.push({
          id,
          squares: squares.slice(0, 3),
          color: PALETTE.discovered,
          width: 0.055,
          opacity: 0.5,
          dashed: true,
          kind: 'discovered',
          layer: 'threats',
        });
        model.rings.push({
          id: `${id}-ring`,
          square: squares[2],
          color: PALETTE.discovered,
          radius: 0.34,
          kind: 'target',
          layer: 'threats',
        });
        break;
      }
      case 'fork': {
        if (squares.length < 2) break;
        const forker = squares[0];
        for (let i = 1; i < squares.length; i++) {
          model.arrows.push({
            id: `${id}-arm-${i}`,
            from: forker,
            to: squares[i],
            color: PALETTE.fork,
            width: 0.085,
            opacity: 0.82,
            kind: 'fork',
            layer: 'threats',
          });
        }
        model.rings.push({
          id: `${id}-ring`,
          square: forker,
          color: PALETTE.fork,
          radius: 0.36,
          dashed: true,
          kind: 'forker',
          layer: 'threats',
        });
        break;
      }
      case 'overloaded_defender': {
        if (squares.length < 2) break;
        const defender = squares[0];
        model.rings.push({
          id: `${id}-ring`,
          square: defender,
          color: PALETTE.overload,
          radius: 0.4,
          pulsing: true,
          kind: 'overloaded',
          layer: 'threats',
        });
        for (let i = 1; i < squares.length; i++) {
          model.rays.push({
            id: `${id}-guard-${i}`,
            squares: [defender, squares[i]],
            color: PALETTE.overload,
            width: 0.045,
            opacity: 0.55,
            dashed: true,
            kind: 'overload',
            layer: 'threats',
          });
        }
        break;
      }
      case 'hanging_piece': {
        if (squares.length < 2) break;
        const [attacker, target] = squares;
        model.rings.push({
          id: `${id}-ring`,
          square: target,
          color: PALETTE.hanging,
          radius: 0.38,
          dashed: true,
          pulsing: true,
          kind: 'hanging',
          layer: 'threats',
        });
        model.arrows.push({
          id: `${id}-arrow`,
          from: attacker,
          to: target,
          color: PALETTE.hanging,
          width: 0.055,
          opacity: 0.55,
          dashed: true,
          kind: 'hanging',
          layer: 'threats',
        });
        break;
      }
      case 'back_rank_threat': {
        if (squares.length < 2) break;
        model.rays.push({
          id,
          squares: [squares[1], squares[0]],
          color: PALETTE.backRank,
          width: 0.05,
          opacity: 0.45,
          dashed: true,
          kind: 'back-rank',
          layer: 'threats',
        });
        model.rings.push({
          id: `${id}-ring`,
          square: squares[0],
          color: PALETTE.backRank,
          radius: 0.4,
          pulsing: true,
          kind: 'king',
          layer: 'threats',
        });
        break;
      }
      case 'sacrifice': {
        if (squares.length < 1) break;
        model.rings.push({
          id: `${id}-ring`,
          square: squares[0],
          color: PALETTE.sacrifice,
          radius: 0.34,
          dashed: true,
          kind: 'sacrifice',
          layer: 'threats',
        });
        break;
      }
      default:
        break;
    }
  });
  return dedupeModel(model);
}

export interface BuildOverlayInput {
  fenAfter: string;
  playedUci: string;
  classification: MoveClassification;
  motifHits: MotifHit[];
  refutationUci?: string | null;
  humanBestUci?: string | null;
  deltaEP?: number;
}

const HAS_CONTENT = (m: OverlayModel): boolean =>
  m.arrows.length + m.rays.length + m.tints.length + m.rings.length > 0;

/** Automatic mode selection: cage > punishment trio > tactical geometry. */
export function buildOverlayModel(input: BuildOverlayInput): OverlayModel {
  const cage = computeCheckmateCage(input.fenAfter);
  if (cage) return cage;

  const tactical = computeTacticalGeometry(input.motifHits);
  const isError =
    input.classification === 'blunder' ||
    input.classification === 'mistake' ||
    input.classification === 'missed_tactic';

  if (isError) {
    const trio = computePunishmentTrio({
      playedUci: input.playedUci,
      refutationUci: input.refutationUci,
      humanBestUci: input.humanBestUci,
    });
    const merged = mergeModels(trio, tactical, 'punishment-trio');
    return merged;
  }

  const model: OverlayModel = {
    ...tactical,
    mode: HAS_CONTENT(tactical) ? 'tactical-geometry' : 'none',
  };

  const best = parseUci(input.humanBestUci);
  if (
    best &&
    input.humanBestUci !== input.playedUci &&
    (input.deltaEP ?? 0) > 0.03
  ) {
    addArrowWithTint(model, {
      from: best.from,
      to: best.to,
      color: PALETTE.best,
      width: 0.11,
      opacity: 0.9,
      kind: 'best',
      layer: 'best',
      id: 'auto-best',
    });
    model.mode = 'tactical-geometry';
  }

  return dedupeModel(model);
}

function addArrowWithTint(
  model: OverlayModel,
  spec: {
    id: string;
    from: Square;
    to: Square;
    color: string;
    width: number;
    opacity: number;
    kind: ArrowKind;
    layer: OverlayLayer;
    dashed?: boolean;
    pulsing?: boolean;
  },
): void {
  if (model.arrows.some((a) => a.from === spec.from && a.to === spec.to)) return;
  const idx = model.arrows.length;
  model.arrows.push({ ...spec, id: `${spec.id}-${idx}` });
  if (spec.layer === 'best') {
    model.tints.push({
      id: `${spec.id}-tint-${idx}`,
      square: spec.to,
      color: spec.color,
      opacity: 0.2,
      kind: 'best',
      layer: 'best',
    });
  }
}

function mergeModels(a: OverlayModel, b: OverlayModel, mode: OverlayMode): OverlayModel {
  const out = emptyModel(mode);
  const add = (src: OverlayModel) => {
    src.arrows.forEach((s) => addArrowWithTint(out, s));
    src.rays.forEach((s) => {
      const key = `${s.kind}:${s.squares.join('-')}`;
      if (!out.rays.some((r) => `${r.kind}:${r.squares.join('-')}` === key)) {
        out.rays.push(s);
      }
    });
    src.tints.forEach((s) => {
      if (!out.tints.some((t) => t.square === s.square && t.layer === s.layer)) {
        out.tints.push(s);
      }
    });
    src.rings.forEach((s) => {
      if (!out.rings.some((r) => r.square === s.square && r.kind === s.kind)) {
        out.rings.push(s);
      }
    });
  };
  add(a);
  add(b);
  return out;
}

function dedupeModel(model: OverlayModel): OverlayModel {
  const arrows: ArrowSpec[] = [];
  for (const a of model.arrows) {
    if (!arrows.some((x) => x.from === a.from && x.to === a.to && x.kind === a.kind)) {
      arrows.push({ ...a, id: `${a.id}-${arrows.length}` });
    }
  }
  const rays: RaySpec[] = [];
  for (const r of model.rays) {
    const key = `${r.kind}:${r.squares.join('-')}`;
    if (!rays.some((x) => `${x.kind}:${x.squares.join('-')}` === key)) {
      rays.push({ ...r, id: `${r.id}-${rays.length}` });
    }
  }
  const tints: TintSpec[] = [];
  for (const t of model.tints) {
    if (!tints.some((x) => x.square === t.square && x.kind === t.kind)) {
      tints.push({ ...t, id: `${t.id}-${tints.length}` });
    }
  }
  const rings: RingSpec[] = [];
  for (const g of model.rings) {
    if (!rings.some((x) => x.square === g.square && x.kind === g.kind)) {
      rings.push({ ...g, id: `${g.id}-${rings.length}` });
    }
  }
  return { ...model, arrows, rays, tints, rings };
}

/** Apply the UI layer toggles (Checkmate Cage / Threats / Best Move). */
export function applyOverlayToggles(
  model: OverlayModel,
  toggles: OverlayToggles,
): OverlayModel {
  const visible = (layer: OverlayLayer): boolean => {
    if (layer === 'base') return true;
    if (layer === 'cage') return toggles.cage;
    if (layer === 'threats') return toggles.threats;
    if (layer === 'best') return toggles.best;
    return true;
  };
  return {
    mode: model.mode,
    arrows: model.arrows.filter((a) => visible(a.layer)),
    rays: model.rays.filter((r) => visible(r.layer)),
    tints: model.tints.filter((t) => visible(t.layer)),
    rings: model.rings.filter((g) => visible(g.layer)),
  };
}
