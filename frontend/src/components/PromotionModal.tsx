import React, { useEffect } from 'react';

interface Props {
  color: 'white' | 'black';
  onPick: (piece: 'q' | 'r' | 'b' | 'n') => void;
  onCancel: () => void;
}

const WHITE_GLYPHS: Record<'q' | 'r' | 'b' | 'n', string> = { q: '♕', r: '♖', b: '♗', n: '♘' };
const BLACK_GLYPHS: Record<'q' | 'r' | 'b' | 'n', string> = { q: '♛', r: '♜', b: '♝', n: '♞' };
const LABELS: Record<'q' | 'r' | 'b' | 'n', string> = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };

export const PromotionModal: React.FC<Props> = ({ color, onPick, onCancel }) => {
  const glyphs = color === 'white' ? WHITE_GLYPHS : BLACK_GLYPHS;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'escape' || e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (k === 'q' || k === 'enter') {
        e.preventDefault();
        e.stopPropagation();
        onPick('q');
      } else if (k === 'r') {
        e.preventDefault();
        e.stopPropagation();
        onPick('r');
      } else if (k === 'b') {
        e.preventDefault();
        e.stopPropagation();
        onPick('b');
      } else if (k === 'n') {
        e.preventDefault();
        e.stopPropagation();
        onPick('n');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onPick, onCancel]);

  return (
    <div className="promo-backdrop" onClick={onCancel}>
      <div className="promo-card" onClick={(e) => e.stopPropagation()}>
        <div className="promo-title">Promote Pawn</div>
        <div className="promo-row">
          {(['q', 'r', 'b', 'n'] as const).map((p) => (
            <button key={p} className="promo-btn" onClick={() => onPick(p)} title={`${LABELS[p]} (${p.toUpperCase()})`}>
              <span className="promo-glyph">{glyphs[p]}</span>
              <small>{LABELS[p]}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
