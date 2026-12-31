import type { Chess } from 'chess.js';
import type { Color } from './types';

type ChessSquare = Parameters<Chess['get']>[0];

export const toChessSquare = (sq: string): ChessSquare => sq as ChessSquare;

export function pieceAt(chess: Chess, sq: string) {
  return chess.get(toChessSquare(sq));
}

export function attackersOf(chess: Chess, sq: string, color: Color): string[] {
  return chess.attackers(toChessSquare(sq), color);
}

export function isAttackedBy(chess: Chess, sq: string, color: Color): boolean {
  return chess.isAttacked(toChessSquare(sq), color);
}

export function removeAt(chess: Chess, sq: string): void {
  chess.remove(toChessSquare(sq));
}
