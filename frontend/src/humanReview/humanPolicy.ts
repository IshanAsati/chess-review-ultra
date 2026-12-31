import { attackersOf, pieceAt } from "./chessUtils";
import { Chess } from 'chess.js';
import { clamp01 } from './evalMath';

const HPIECE_VALUE: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

const valueOf = (type: string | undefined | null): number =>
  type ? (HPIECE_VALUE[type.toLowerCase()] ?? 0) : 0;

const CENTER = new Set(['d4', 'e4', 'd5', 'e5']);

function isExtendedCenter(sq: string): boolean {
  const f = sq.charCodeAt(0) - 97;
  const r = Number(sq[1]) - 1;
  return f >= 2 && f <= 5 && r >= 2 && r <= 5;
}

interface VerboseMove {
  color: 'w' | 'b';
  from: string;
  to: string;
  piece: string;
  captured?: string;
  promotion?: string;
  flags: string;
}

export function moveToUci(mv: Pick<VerboseMove, 'from' | 'to' | 'promotion'>): string {
  return `${mv.from}${mv.to}${mv.promotion ?? ''}`;
}

function scoreMove(fen: string, board: Chess, mv: VerboseMove, eloFactor: number): number {
  const moverColor = mv.color;
  const enemyColor = moverColor === 'w' ? 'b' : 'w';
  const fullmove = Number(fen.split(' ')[5]) || 1;
  const castlingRights = fen.split(' ')[2] ?? '-';
  const homeRank = moverColor === 'w' ? '1' : '8';

  const attackedBefore = attackersOf(board, mv.from, enemyColor)
    .filter((sq) => pieceAt(board, sq)?.type !== 'k');
  const movedWasAttacked = attackedBefore.length > 0;

  let score = 0;
  board.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
  try {
    const afterPiece = pieceAt(board, mv.to);
    const movedValue = valueOf(afterPiece?.type ?? mv.piece);
    const capturedValue = valueOf(mv.captured);
    const inCheck = board.isCheck();
    const isMate = board.isCheckmate();
    const castled = mv.flags.includes('k') || mv.flags.includes('q');

    const greed = 0.22 + 0.12 * (1 - eloFactor);
    const safetyAwareness = 0.4 + 0.5 * eloFactor;
    const positional = 0.35 + 0.65 * eloFactor;

    if (mv.captured) {
      score += greed * Math.min(capturedValue, 9);
      if (capturedValue >= 5) score += 0.22;
    }
    if (mv.promotion) score += 0.32 * valueOf(mv.promotion);

    if (isMate) {
      score += 2.6;
    } else if (inCheck) {
      score += 0.26 + 0.16 * (1 - eloFactor);
    }
    if (castled) score += 0.5;

    if (CENTER.has(mv.to)) {
      score += (mv.piece === 'p' ? 0.36 : 0.22) * positional;
    } else if (isExtendedCenter(mv.to)) {
      score += 0.1 * positional;
    }

    if ((mv.piece === 'n' || mv.piece === 'b') && mv.from[1] === homeRank) {
      score += 0.2 + 0.15 * eloFactor;
    }

    const toFile = mv.to.charCodeAt(0) - 97;
    const toRank = Number(mv.to[1]) - 1;
    if (mv.piece === 'n' && (toFile === 0 || toFile === 7 || toRank === 0 || toRank === 7)) {
      score -= 0.18;
    }

    if (fullmove <= 4 && !mv.captured && !inCheck) {
      if (mv.piece === 'q') score -= 0.12 + 0.2 * eloFactor;
      if (mv.piece === 'r' && mv.from[1] === homeRank) score -= 0.08 + 0.12 * eloFactor;
    }

    if (mv.piece === 'k' && !castled && castlingRights !== '-') {
      score -= 0.28 + 0.12 * eloFactor;
    }

    if (mv.piece === 'p') {
      const dir = moverColor === 'w' ? 1 : -1;
      const fromRank = Number(mv.from[1]) - 1;
      const progress = (toRank - fromRank) * dir;
      if (progress > 0) score += 0.05 * progress * (0.7 + 0.3 * eloFactor);
    }

    if (mv.piece !== 'k' && afterPiece) {
      const enemyAttackers = attackersOf(board, mv.to, enemyColor);
      const defenders = attackersOf(board, mv.to, moverColor);
      if (enemyAttackers.length > 0) {
        const attackerVals = enemyAttackers.map((sq) => valueOf(pieceAt(board, sq)?.type));
        const minAtt = attackerVals.length ? Math.min(...attackerVals) : Infinity;
        if (defenders.length === 0) {
          score -= safetyAwareness * 0.5 * Math.min(movedValue, 9);
        } else if (minAtt < movedValue - 0.5) {
          score -= safetyAwareness * 0.22 * (movedValue - minAtt);
        }
      }
      if (mv.captured) {
        const recapturers = attackersOf(board, mv.to, enemyColor)
          .filter((sq) => pieceAt(board, sq)?.type !== 'k');
        if (recapturers.length > 0) {
          score += 0.06 * capturedValue - 0.12 * Math.max(0, movedValue - capturedValue);
        }
      }
    }

    if (mv.piece !== 'k' && movedWasAttacked) {
      const attackersAfter = attackersOf(board, mv.to, enemyColor);
      const defendersAfter = attackersOf(board, mv.to, moverColor);
      const stillHanging = attackersAfter.length > 0 && defendersAfter.length === 0;
      if (!stillHanging) score += safetyAwareness * 0.14 * Math.min(movedValue, 5);
    }
  } finally {
    board.undo();
  }

  return score;
}

/**
 * Heuristic human-plausibility policy used when Maia ONNX weights are absent.
 * Returns a normalized probability for every legal move (UCI keyed).
 */
export function computeHeuristicPolicy(
  fen: string,
  elo: number,
): Record<string, number> {
  const board = new Chess(fen);
  const moves = board.moves({ verbose: true }) as VerboseMove[];
  if (moves.length === 0) return {};
  if (moves.length === 1) return { [moveToUci(moves[0])]: 1 };

  const eloFactor = clamp01((elo - 600) / 1800);
  const temperature = 0.95 - 0.73 * eloFactor;
  const scores = moves.map((mv) => scoreMove(fen, board, mv, eloFactor));
  const maxScore = Math.max(...scores);
  const weights = scores.map((s) => Math.exp((s - maxScore) / temperature));
  const total = weights.reduce((a, b) => a + b, 0);
  const probs: Record<string, number> = {};
  moves.forEach((mv, i) => {
    probs[moveToUci(mv)] = weights[i] / total;
  });
  return probs;
}
