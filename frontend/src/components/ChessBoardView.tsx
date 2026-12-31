import React, { useEffect, useMemo, useRef } from 'react';
import { Chess, type Square } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { BOARD_THEMES, CLASS_META, type BoardTheme, type MoveClass } from '../types';
import { ClassIcon } from './ClassIcon';

import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';

interface Props {
  fen: string;
  orientation: 'white' | 'black';
  theme: BoardTheme;
  lastMove?: [string, string] | null;
  bestArrow?: [string, string] | null;
  threatArrow?: [string, string] | null;
  badge?: { square: string; cls: MoveClass } | null;
  interactive?: boolean;
  playerColor?: 'white' | 'black'; // Optional: restricts moves & enables premove while opponent thinks!
  allowPremove?: boolean;
  onPremoveSet?: (orig: string, dest: string) => void;
  onPremoveUnset?: () => void;
  onUserMove?: (from: string, to: string, isPromo?: boolean) => void;
  showArrows?: boolean;
  showThreat?: boolean;
  extraShapes?: Array<{ orig: string; dest?: string; brush: 'green' | 'red' | 'yellow' | 'blue' }>;
  showCoords?: boolean;
  showDests?: boolean;
  animDurationMs?: number;
  clearShapesKey?: number;
  snapKey?: number;
  overlay?: React.ReactNode;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

function squareToPercent(sq: string, orientation: 'white' | 'black'): { left: number; top: number } {
  const fileIdx = FILES.indexOf(sq[0]);
  const rankNum = parseInt(sq[1], 10);
  if (fileIdx < 0 || Number.isNaN(rankNum)) return { left: -20, top: -20 };
  const col = orientation === 'white' ? fileIdx : 7 - fileIdx;
  const row = orientation === 'white' ? 8 - rankNum : rankNum - 1;
  return { left: (col + 0.84) * 12.5, top: (row + 0.14) * 12.5 };
}

function getDests(fen: string): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  try {
    const chess = new Chess(fen);
    for (const m of chess.moves({ verbose: true })) {
      const from = m.from as Key;
      const list = dests.get(from) || [];
      if (!list.includes(m.to as Key)) list.push(m.to as Key);
      dests.set(from, list);
    }
  } catch {
    // ignore invalid fen
  }
  return dests;
}

export const ChessBoardView: React.FC<Props> = ({
  fen,
  orientation,
  theme,
  lastMove,
  bestArrow,
  threatArrow,
  badge,
  interactive = true,
  playerColor,
  allowPremove = false,
  onPremoveSet,
  onPremoveUnset,
  onUserMove,
  showArrows = true,
  showThreat = true,
  extraShapes,
  showCoords = true,
  showDests = true,
  animDurationMs = 135,
  clearShapesKey = 0,
  snapKey = 0,
  overlay,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onUserMove);
  const onPreSetRef = useRef(onPremoveSet);
  const onPreUnsetRef = useRef(onPremoveUnset);
  const fenRef = useRef(fen);
  onMoveRef.current = onUserMove;
  onPreSetRef.current = onPremoveSet;
  onPreUnsetRef.current = onPremoveUnset;
  fenRef.current = fen;

  const turnColor = useMemo<'white' | 'black'>(() => (fen.split(' ')[1] === 'b' ? 'black' : 'white'), [fen]);
  const inCheck = useMemo(() => {
    try {
      return new Chess(fen).inCheck();
    } catch {
      return false;
    }
  }, [fen]);

  const buildAfterHandler = () => (orig: Key, dest: Key) => {
    if (!onMoveRef.current) return;
    try {
      const chess = new Chess(fenRef.current);
      const piece = chess.get(orig as Square);
      const isPromo =
        piece?.type === 'p' &&
        ((piece.color === 'w' && dest[1] === '8') || (piece.color === 'b' && dest[1] === '1'));
      onMoveRef.current(orig, dest, isPromo);
    } catch {
      onMoveRef.current(orig, dest, false);
    }
  };

  useEffect(() => {
    if (!containerRef.current) return;
    const movableColor = interactive ? playerColor ?? turnColor : allowPremove ? playerColor : undefined;
    const api = Chessground(containerRef.current, {
      fen,
      orientation,
      coordinates: showCoords,
      animation: { enabled: animDurationMs > 0, duration: animDurationMs },
      highlight: { lastMove: true, check: true },
      drawable: { enabled: true, visible: true, eraseOnClick: true, autoShapes: [] },
      selectable: { enabled: true },
      movable: {
        free: false,
        color: movableColor,
        showDests,
        dests: interactive && (!playerColor || playerColor === turnColor) ? getDests(fen) : new Map(),
        events: { after: buildAfterHandler() },
      },
      premovable: {
        enabled: allowPremove,
        showDests: true,
        castle: true,
        events: {
          set: (orig, dest) => onPreSetRef.current?.(orig, dest),
          unset: () => onPreUnsetRef.current?.(),
        },
      },
    });
    cgRef.current = api;
    return () => {
      api.destroy();
      cgRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const api = cgRef.current;
    if (!api) return;
    const shapes: DrawShape[] = [];
    if (showArrows) {
      if (extraShapes && extraShapes.length > 0) {
        for (const es of extraShapes) {
          if (es.dest && es.dest !== es.orig) {
            shapes.push({ orig: es.orig as Key, dest: es.dest as Key, brush: es.brush });
          } else {
            shapes.push({ orig: es.orig as Key, brush: es.brush });
          }
        }
      }
      if (bestArrow) {
        const dupBest = extraShapes?.some(
          (es) => es.brush === 'green' && es.orig === bestArrow[0] && es.dest === bestArrow[1]
        );
        if (!dupBest) {
          if (bestArrow[0] === bestArrow[1]) shapes.push({ orig: bestArrow[0] as Key, brush: 'yellow' });
          else shapes.push({ orig: bestArrow[0] as Key, dest: bestArrow[1] as Key, brush: 'green' });
        }
      }
      if (showThreat && threatArrow) {
        const dupThreat = extraShapes?.some(
          (es) => es.brush === 'red' && es.orig === threatArrow[0] && es.dest === threatArrow[1]
        );
        if (!dupThreat) shapes.push({ orig: threatArrow[0] as Key, dest: threatArrow[1] as Key, brush: 'red' });
      }
    }
    const isMyTurn = !playerColor || playerColor === turnColor;
    const movableColor = interactive && isMyTurn ? (playerColor ?? turnColor) : allowPremove ? playerColor : undefined;

    api.set({
      fen,
      orientation,
      coordinates: showCoords,
      turnColor,
      check: inCheck,
      animation: { enabled: animDurationMs > 0, duration: animDurationMs },
      lastMove: lastMove ? [lastMove[0] as Key, lastMove[1] as Key] : undefined,
      movable: {
        free: false,
        color: movableColor,
        showDests,
        dests: interactive && isMyTurn ? getDests(fen) : new Map(),
        events: { after: buildAfterHandler() },
      },
      premovable: {
        enabled: allowPremove,
        showDests: true,
        castle: true,
        events: {
          set: (orig, dest) => onPreSetRef.current?.(orig, dest),
          unset: () => onPreUnsetRef.current?.(),
        },
      },
      drawable: { autoShapes: shapes },
    });
    api.setAutoShapes(shapes);
  }, [fen, orientation, turnColor, inCheck, lastMove, bestArrow, threatArrow, extraShapes, interactive, playerColor, allowPremove, showArrows, showThreat, showCoords, showDests, animDurationMs, snapKey]);

  useEffect(() => {
    if (clearShapesKey > 0 && cgRef.current) {
      cgRef.current.setShapes([]);
      cgRef.current.cancelPremove();
    }
  }, [clearShapesKey]);

  const badgePos = badge ? squareToPercent(badge.square, orientation) : null;
  const badgeMeta = badge ? CLASS_META[badge.cls] : null;
  const hintRingSq = bestArrow && bestArrow[0] === bestArrow[1] ? bestArrow[0] : null;
  const hintRingPos = hintRingSq ? (() => {
    const file = hintRingSq.charCodeAt(0) - 97;
    const rank = parseInt(hintRingSq[1], 10) - 1;
    const col = orientation === 'white' ? file : 7 - file;
    const row = orientation === 'white' ? 7 - rank : rank;
    return { left: col * 12.5, top: row * 12.5 };
  })() : null;
  const colors = BOARD_THEMES[theme];

  return (
    <div
      className="board-stage"
      style={
        {
          '--sq-light': colors.light,
          '--sq-dark': colors.dark,
        } as React.CSSProperties
      }
    >
      <div ref={containerRef} className="chessground-host" />
      {hintRingPos && (
        <div
          className="hint-square-ring"
          style={{ left: `${hintRingPos.left}%`, top: `${hintRingPos.top}%` }}
        />
      )}
      {badge && badgePos && badgeMeta && (
        <div
          className="board-move-badge-wrap"
          style={{
            left: `clamp(15px, ${badgePos.left}%, calc(100% - 15px))`,
            top: `clamp(15px, ${badgePos.top}%, calc(100% - 15px))`,
          }}
          title={badgeMeta.label}
        >
          <ClassIcon cls={badge.cls} size="board" title={badgeMeta.label} />
        </div>
      )}
      {overlay}
    </div>
  );
};
