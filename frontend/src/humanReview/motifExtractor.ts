import { pieceAt, attackersOf, isAttackedBy, removeAt } from "./chessUtils";
import { Chess } from 'chess.js';
import type { Color, MotifHit, MotifTag, MoveRef, Square } from './types';

const FILES = 'abcdefgh';
const PIECE_VALUE: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

const positive = (c: Color): Color => (c === 'w' ? 'b' : 'w');

export function pieceValue(type: string | undefined | null): number {
  if (!type) return 0;
  return PIECE_VALUE[type.toLowerCase()] ?? 0;
}

function fileIdx(sq: string): number {
  return sq.charCodeAt(0) - 97;
}

function rankIdx(sq: string): number {
  return Number(sq[1]) - 1;
}

function sqName(file: number, rank: number): Square {
  return `${FILES[file]}${rank + 1}`;
}

function onBoard(file: number, rank: number): boolean {
  return file >= 0 && file < 8 && rank >= 0 && rank < 8;
}

function stepBetween(from: Square, to: Square): [number, number] | null {
  const dx = fileIdx(to) - fileIdx(from);
  const dy = rankIdx(to) - rankIdx(from);
  if (dx === 0 && dy === 0) return null;
  if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) return null;
  return [Math.sign(dx), Math.sign(dy)];
}

export function squaresBetween(from: Square, to: Square): Square[] {
  const step = stepBetween(from, to);
  if (!step) return [];
  const out: Square[] = [];
  let f = fileIdx(from) + step[0];
  let r = rankIdx(from) + step[1];
  const tf = fileIdx(to);
  const tr = rankIdx(to);
  while (f !== tf || r !== tr) {
    out.push(sqName(f, r));
    f += step[0];
    r += step[1];
  }
  return out;
}

function sliderMatches(pieceType: string, dx: number, dy: number): boolean {
  if (pieceType === 'q') return true;
  if (pieceType === 'b') return dx !== 0 && dy !== 0;
  if (pieceType === 'r') return dx === 0 || dy === 0;
  return false;
}

interface PieceOnBoard {
  square: Square;
  type: string;
  color: Color;
}

function allPieces(chess: Chess): PieceOnBoard[] {
  const out: PieceOnBoard[] = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell) out.push({ square: cell.square, type: cell.type, color: cell.color });
    }
  }
  return out;
}

export function findKing(chess: Chess, color: Color): Square | null {
  for (const p of allPieces(chess)) {
    if (p.type === 'k' && p.color === color) return p.square;
  }
  return null;
}

export function adjacentSquares(sq: Square): Square[] {
  const f = fileIdx(sq);
  const r = rankIdx(sq);
  const out: Square[] = [];
  for (let df = -1; df <= 1; df++) {
    for (let dr = -1; dr <= 1; dr++) {
      if (df === 0 && dr === 0) continue;
      if (onBoard(f + df, r + dr)) out.push(sqName(f + df, r + dr));
    }
  }
  return out;
}

function findPins(chess: Chess, attackerColor: Color): MotifHit[] {
  const victimColor = positive(attackerColor);
  const kingSq = findKing(chess, victimColor);
  if (!kingSq) return [];
  const hits: MotifHit[] = [];
  for (const p of allPieces(chess)) {
    if (p.color !== attackerColor) continue;
    if (p.type !== 'b' && p.type !== 'r' && p.type !== 'q') continue;
    const step = stepBetween(p.square, kingSq);
    if (!step) continue;
    if (!sliderMatches(p.type, fileIdx(kingSq) - fileIdx(p.square), rankIdx(kingSq) - rankIdx(p.square))) {
      continue;
    }
    const between = squaresBetween(p.square, kingSq);
    const piecesBetween = between
      .map((sq) => ({ sq, piece: pieceAt(chess, sq) }))
      .filter((x) => x.piece);
    if (piecesBetween.length !== 1) continue;
    const pinned = piecesBetween[0];
    if (pinned.piece!.color !== victimColor) continue;
    hits.push({
      type: 'pin',
      squares: [p.square, pinned.sq, kingSq],
      side: attackerColor,
    });
  }
  return hits;
}

function findSkewers(chess: Chess, attackerColor: Color): MotifHit[] {
  const victimColor = positive(attackerColor);
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];
  const hits: MotifHit[] = [];
  for (const p of allPieces(chess)) {
    if (p.color !== attackerColor) continue;
    if (p.type !== 'b' && p.type !== 'r' && p.type !== 'q') continue;
    for (const [dx, dy] of dirs) {
      if (!sliderMatches(p.type, dx, dy)) continue;
      const found: Array<{ sq: Square; piece: PieceOnBoard }> = [];
      let f = fileIdx(p.square) + dx;
      let r = rankIdx(p.square) + dy;
      while (onBoard(f, r)) {
        const sq = sqName(f, r);
        const cell = pieceAt(chess, sq);
        if (cell) {
          found.push({ sq, piece: { square: sq, type: cell.type, color: cell.color } });
          if (found.length === 2) break;
        }
        f += dx;
        r += dy;
      }
      if (found.length < 2) continue;
      const front = found[0];
      const back = found[1];
      if (front.piece.color !== victimColor || back.piece.color !== victimColor) continue;
      // Back piece being the king is an absolute pin, not a skewer.
      if (back.piece.type === 'k') continue;
      const frontValue = front.piece.type === 'k' ? Infinity : pieceValue(front.piece.type);
      if (frontValue > pieceValue(back.piece.type)) {
        hits.push({
          type: 'skewer',
          squares: [p.square, front.sq, back.sq],
          side: attackerColor,
        });
      }
    }
  }
  return hits;
}

function findForks(after: Chess, played: MoveRef, moverColor: Color): MotifHit[] {
  const forker = pieceAt(after, played.to);
  if (!forker || forker.color !== moverColor) return [];
  const enemyColor = positive(moverColor);
  const targets: Array<{ sq: Square; value: number; isKing: boolean }> = [];
  for (const p of allPieces(after)) {
    if (p.color !== enemyColor) continue;
    const attackers = attackersOf(after, p.square, moverColor);
    if (!attackers.includes(played.to)) continue;
    targets.push({
      sq: p.square,
      value: p.type === 'k' ? 0 : pieceValue(p.type),
      isKing: p.type === 'k',
    });
  }
  if (targets.length < 2) return [];
  const hasKing = targets.some((t) => t.isKing);
  const nonKing = targets.filter((t) => !t.isKing);
  const nonKingSum = nonKing.reduce((a, t) => a + t.value, 0);
  const forkerValue = pieceValue(forker.type);
  const isFork = hasKing
    ? nonKing.length >= 1 && nonKingSum >= 2
    : nonKingSum >= forkerValue + 1;
  if (!isFork) return [];
  targets.sort((a, b) => b.value - a.value || a.sq.localeCompare(b.sq));
  return [
    {
      type: 'fork',
      squares: [played.to, ...targets.slice(0, 3).map((t) => t.sq)],
      side: moverColor,
      uci: played.uci,
    },
  ];
}

function findDiscoveredAttacks(
  before: Chess,
  after: Chess,
  played: MoveRef,
  moverColor: Color,
): MotifHit[] {
  const enemyColor = positive(moverColor);
  const hits: MotifHit[] = [];
  for (const slider of allPieces(after)) {
    if (slider.color !== moverColor) continue;
    if (slider.type !== 'b' && slider.type !== 'r' && slider.type !== 'q') continue;
    if (slider.square === played.to) continue;
    const enemyTargets: Array<{ sq: Square; value: number; isKing: boolean }> = [];
    for (const target of allPieces(after)) {
      if (target.color !== enemyColor) continue;
      const afterAttackers = attackersOf(after, target.square, moverColor);
      if (!afterAttackers.includes(slider.square)) continue;
      const beforeAttackers = attackersOf(before, target.square, moverColor);
      if (beforeAttackers.includes(slider.square)) continue;
      const between = squaresBetween(slider.square, target.square);
      if (!between.includes(played.from)) continue;
      enemyTargets.push({
        sq: target.square,
        value: target.type === 'k' ? 100 : pieceValue(target.type),
        isKing: target.type === 'k',
      });
    }
    if (enemyTargets.length === 0) continue;
    enemyTargets.sort((a, b) => b.value - a.value || a.sq.localeCompare(b.sq));
    hits.push({
      type: 'discovered_attack',
      squares: [slider.square, played.from, enemyTargets[0].sq],
      side: moverColor,
      uci: played.uci,
    });
  }
  return hits;
}

function findHangingPieces(
  after: Chess,
  played: MoveRef,
  moverColor: Color,
  refutationUci?: string[],
): MotifHit[] {
  if (after.isGameOver()) return [];
  const enemyColor = positive(moverColor);
  if (after.turn() !== enemyColor) return [];
  const refFrom = refutationUci?.[0]?.slice(0, 2);
  const refTo = refutationUci?.[0]?.slice(2, 4);
  const byTarget = new Map<Square, { hit: MotifHit; value: number; refuting: boolean }>();
  for (const mv of after.moves({ verbose: true })) {
    if (!mv.captured) continue;
    const targetPiece = pieceAt(after, mv.to);
    if (!targetPiece || targetPiece.color !== moverColor) continue;
    const targetValue = pieceValue(mv.captured);
    const attackerValue = pieceValue(mv.piece);
    const defenders = attackersOf(after, mv.to, moverColor);
    const refuting = refFrom === mv.from && refTo === mv.to;
    if (targetValue < 3 && !refuting) continue;
    const undefended = defenders.length === 0;
    const wonByCheaper = defenders.length > 0 && attackerValue < targetValue - 0.5;
    if (!(undefended || wonByCheaper || refuting)) continue;
    const existing = byTarget.get(mv.to);
    const hit: MotifHit = {
      type: 'hanging_piece',
      squares: [mv.from, mv.to],
      side: enemyColor,
      uci: played.uci,
    };
    if (!existing || (refuting && !existing.refuting) || targetValue > existing.value) {
      byTarget.set(mv.to, { hit, value: targetValue, refuting: refuting || existing?.refuting || false });
    }
  }
  // Also honour a refutation capture even if it is not in the legal capture list above.
  if (refFrom && refTo) {
    const attacker = pieceAt(after, refFrom);
    const victim = pieceAt(after, refTo);
    if (
      attacker &&
      victim &&
      attacker.color === enemyColor &&
      victim.color === moverColor &&
      victim.type !== 'k' &&
      !byTarget.has(refTo)
    ) {
      byTarget.set(refTo, {
        hit: {
          type: 'hanging_piece',
          squares: [refFrom, refTo],
          side: enemyColor,
          uci: played.uci,
        },
        value: pieceValue(victim.type),
        refuting: true,
      });
    }
  }
  return [...byTarget.values()]
    .sort((a, b) => b.value - a.value || a.hit.squares[1].localeCompare(b.hit.squares[1]))
    .slice(0, 4)
    .map((x) => x.hit);
}

function findOverloadedDefenders(after: Chess): MotifHit[] {
  const hits: MotifHit[] = [];
  for (const color of ['w', 'b'] as Color[]) {
    const enemyColor = positive(color);
    const pieces = allPieces(after);
    const friendly = pieces.filter((p) => p.color === color);
    const attacked = friendly.filter((p) => attackersOf(after, p.square, enemyColor).length > 0);
    for (const defender of friendly) {
      const guarded: Square[] = [];
      for (const target of attacked) {
        if (target.square === defender.square) continue;
        const defenders = attackersOf(after, target.square, color);
        if (defenders.length === 1 && defenders[0] === defender.square) {
          guarded.push(target.square);
        }
      }
      if (guarded.length >= 2) {
        hits.push({
          type: 'overloaded_defender',
          squares: [defender.square, ...guarded.slice(0, 2)],
          side: color,
        });
      }
    }
  }
  return hits;
}

function findBackRankThreat(after: Chess, matedKing?: Square): MotifHit[] {
  const hits: MotifHit[] = [];
  for (const color of ['w', 'b'] as Color[]) {
    const kingSq = findKing(after, color);
    if (!kingSq) continue;
    const backRank = color === 'w' ? 0 : 7;
    if (rankIdx(kingSq) !== backRank) continue;
    const enemyColor = positive(color);
    const enemyRooksAndQueens = allPieces(after).filter(
      (p) => p.color === enemyColor && (p.type === 'r' || p.type === 'q') && rankIdx(p.square) === backRank,
    );
    if (enemyRooksAndQueens.length === 0) continue;
    const attacker = enemyRooksAndQueens.sort(
      (a, b) => pieceValue(b.type) - pieceValue(a.type) || a.square.localeCompare(b.square),
    )[0];
    let withoutKing: Chess;
    try {
      withoutKing = new Chess(after.fen());
      removeAt(withoutKing, kingSq);
    } catch {
      withoutKing = after;
    }
    const flight = adjacentSquares(kingSq).filter((sq) => {
      const cell = pieceAt(after, sq);
      if (cell && cell.color === color) return false;
      return !isAttackedBy(withoutKing, sq, enemyColor);
    }).length;
    const between = squaresBetween(kingSq, attacker.square);
    const ownBlockers = between.filter((sq) => pieceAt(after, sq)?.color === color).length;
    const inCheckFromAttacker = between.length === 0 || between.every((sq) => !pieceAt(after, sq));
    if (flight <= 1 && (ownBlockers >= 1 || (inCheckFromAttacker && after.isCheck()))) {
      hits.push({
        type: 'back_rank_threat',
        squares: [kingSq, attacker.square],
        side: enemyColor,
      });
    }
    if (matedKing && matedKing === kingSq && hits.length > 0) break;
  }
  return hits;
}

function findSacrifice(
  before: Chess,
  after: Chess,
  played: MoveRef,
  moverColor: Color,
): MotifHit | null {
  const beforePiece = pieceAt(before, played.from);
  if (!beforePiece) return null;
  const originalValue = pieceValue(beforePiece.type);
  if (originalValue < 3) return null;
  if (played.captured && pieceValue(played.captured) >= originalValue) return null;
  const landed = pieceAt(after, played.to);
  if (!landed || landed.color !== moverColor || landed.type === 'k') return null;
  const enemyColor = positive(moverColor);
  const attackers = attackersOf(after, played.to, enemyColor);
  if (attackers.length === 0) return null;
  const defenders = attackersOf(after, played.to, moverColor);
  const attackerVals = attackers
    .map((sq) => pieceAt(after, sq))
    .filter((p): p is NonNullable<typeof p> => Boolean(p) && p!.type !== 'k')
    .map((p) => pieceValue(p.type));
  const minAttacker = attackerVals.length ? Math.min(...attackerVals) : Infinity;
  const landedValue = pieceValue(landed.type);
  const sacrificed = defenders.length === 0 || minAttacker < landedValue;
  if (!sacrificed) return null;
  return {
    type: 'sacrifice',
    squares: [played.to],
    side: moverColor,
    uci: played.uci,
  };
}

export interface MotifContext {
  fenBefore: string;
  fenAfter: string;
  played: MoveRef;
  refutationUci?: string[];
  /** Positive n means the mover had mate in n before moving. */
  forcedMateBefore?: number | null;
  /** Positive n means the mover still has a forced mate after moving. */
  forcedMateAfterForMover?: number | null;
}

export interface MotifExtraction {
  tags: MotifTag[];
  hits: MotifHit[];
}

/**
 * Deterministic motif extraction from before/after FENs (plus the engine PV).
 * Uses chess.js attack maps; no heuristics from the language model.
 */
export function extractMotifs(ctx: MotifContext): MotifExtraction {
  const before = new Chess(ctx.fenBefore);
  const after = new Chess(ctx.fenAfter);
  const moverColor = before.turn();
  const hits: MotifHit[] = [];

  const afterIsCheckmate = after.isCheckmate();
  if (afterIsCheckmate) {
    const matedColor = after.turn();
    const kingSq = findKing(after, matedColor);
    const checkers = kingSq ? attackersOf(after, kingSq, moverColor) : [];
    if (kingSq) {
      hits.push({
        type: 'checkmate',
        squares: [kingSq, ...checkers],
        side: moverColor,
        uci: ctx.played.uci,
      });
    }
  }

  const beforeMate =
    typeof ctx.forcedMateBefore === 'number' && ctx.forcedMateBefore > 0;
  const afterMate =
    typeof ctx.forcedMateAfterForMover === 'number' && ctx.forcedMateAfterForMover > 0;
  if (beforeMate && !afterIsCheckmate && !afterMate) {
    hits.push({
      type: 'missed_mate',
      squares: [],
      side: moverColor,
      uci: ctx.played.uci,
    });
  }

  // Back-rank threat: for a checkmate this is the classic back-rank mate;
  // otherwise it flags a king trapped on its back rank.
  const backRankHits = findBackRankThreat(after);
  for (const hit of backRankHits) hits.push(hit);

  // Forks created by the moved piece.
  for (const hit of findForks(after, ctx.played, moverColor)) hits.push(hit);

  // Pins & skewers: newly created, or involving the moved piece as attacker.
  const pinKeysBefore = new Set(
    ([...findPins(before, 'w'), ...findPins(before, 'b')] as MotifHit[]).map(
      (h) => `${h.type}:${h.squares.join('-')}`,
    ),
  );
  for (const hit of [...findPins(after, 'w'), ...findPins(after, 'b')]) {
    const key = `${hit.type}:${hit.squares.join('-')}`;
    if (hit.squares[0] === ctx.played.to || !pinKeysBefore.has(key)) {
      hits.push({ ...hit, uci: ctx.played.uci });
    }
  }
  const skewerKeysBefore = new Set(
    ([...findSkewers(before, 'w'), ...findSkewers(before, 'b')] as MotifHit[]).map(
      (h) => `${h.type}:${h.squares.join('-')}`,
    ),
  );
  for (const hit of [...findSkewers(after, 'w'), ...findSkewers(after, 'b')]) {
    const key = `${hit.type}:${hit.squares.join('-')}`;
    if (hit.squares[0] === ctx.played.to || !skewerKeysBefore.has(key)) {
      hits.push({ ...hit, uci: ctx.played.uci });
    }
  }

  // Discovered attacks created by vacating the from-square.
  for (const hit of findDiscoveredAttacks(before, after, ctx.played, moverColor)) hits.push(hit);

  // Hanging pieces (legal captures by the opponent).
  for (const hit of findHangingPieces(after, ctx.played, moverColor, ctx.refutationUci)) {
    hits.push(hit);
  }

  // Overloaded defenders that are newly created by this move.
  const overloadBefore = new Set(
    findOverloadedDefenders(before).map((h) => `${h.type}:${h.squares.join('-')}`),
  );
  for (const hit of findOverloadedDefenders(after)) {
    if (!overloadBefore.has(`${hit.type}:${hit.squares.join('-')}`)) {
      hits.push({ ...hit, uci: ctx.played.uci });
    }
  }

  const sacrifice = findSacrifice(before, after, ctx.played, moverColor);
  if (sacrifice) hits.push(sacrifice);

  const tags: MotifTag[] = [];
  for (const hit of hits) {
    if (!tags.includes(hit.type)) tags.push(hit.type);
  }
  return { tags, hits };
}

/** Positive tactics/sacrifice motifs used by the brilliant gate. */
export function isSacrificeOrTacticMotif(tags: MotifTag[]): boolean {
  return tags.some((t) =>
    [
      'sacrifice',
      'fork',
      'pin',
      'skewer',
      'discovered_attack',
      'back_rank_threat',
      'overloaded_defender',
      'checkmate',
    ].includes(t),
  );
}

export const MOTIF_LABELS: Record<MotifTag, string> = {
  hanging_piece: 'Hanging piece',
  fork: 'Fork',
  pin: 'Pin',
  skewer: 'Skewer',
  discovered_attack: 'Discovered attack',
  back_rank_threat: 'Back-rank threat',
  overloaded_defender: 'Overloaded defender',
  missed_mate: 'Missed mate',
  checkmate: 'Checkmate',
  sacrifice: 'Sacrifice',
};
