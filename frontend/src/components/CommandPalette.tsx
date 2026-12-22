import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { CLASS_META, type FullReview, type BoardTheme, type MoveClass } from '../types';
import type { TrainSubTab } from '../training/types';
import { ClassIcon } from './ClassIcon';

interface Props {
  open: boolean;
  onClose: () => void;
  review: FullReview | null;
  onJumpToPly: (ply: number) => void;
  onFlip: () => void;
  onToggleSound: () => void;
  onToggleArrows: () => void;
  onTheme: (t: BoardTheme) => void;
  onOpenImport: () => void;
  onOpenTrends: () => void;
  onOpenTrain?: (tab: TrainSubTab) => void;
  onExportPgn: () => void;
}

interface Action {
  id: string;
  label: string;
  hint?: string;
  cls?: MoveClass;
  run: () => void;
}

export const CommandPalette: React.FC<Props> = ({
  open,
  onClose,
  review,
  onJumpToPly,
  onFlip,
  onToggleSound,
  onToggleArrows,
  onTheme,
  onOpenImport,
  onOpenTrends,
  onOpenTrain,
  onExportPgn,
}) => {
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const actions = useMemo<Action[]>(() => {
    const base: Action[] = [
      { id: 'import', label: 'New Review / Import PGN or Chess.com URL', hint: 'Action', run: onOpenImport },
      ...(onOpenTrain
        ? [
            { id: 'tr-rep', label: 'Train: Opening Repertoires (Listudy SRS)', hint: 'Train', run: () => onOpenTrain('repertoires') },
            { id: 'tr-puz', label: 'Train: Rated Puzzles & Chess Ultra Elo', hint: 'Train', run: () => onOpenTrain('puzzles') },
            { id: 'tr-tac', label: 'Train: Tactics by Motif', hint: 'Train', run: () => onOpenTrain('tactics') },
            { id: 'tr-rush', label: 'Train: Puzzle Rush (3 Min)', hint: 'Train', run: () => onOpenTrain('rush') },
            { id: 'tr-end', label: 'Train: Endgame Practice (Lichess TB7)', hint: 'Train', run: () => onOpenTrain('endgames') },
            { id: 'tr-mis', label: 'Train: My Review Mistakes', hint: 'Train', run: () => onOpenTrain('mistakes') },
          ]
        : []),
      { id: 'trends', label: 'Open Multi-Game Trends & Analytics', hint: 'Action', run: onOpenTrends },
      { id: 'flip', label: 'Flip Board', hint: 'F', run: onFlip },
      { id: 'sound', label: 'Toggle Sound Effects', hint: 'Audio', run: onToggleSound },
      { id: 'arrows', label: 'Toggle Best & Threat Arrows', hint: 'Visual', run: onToggleArrows },
      { id: 'thm-g', label: 'Board Theme: Classic Green', hint: 'Theme', run: () => onTheme('green') },
      { id: 'thm-w', label: 'Board Theme: Walnut Wood', hint: 'Theme', run: () => onTheme('wood') },
      { id: 'thm-b', label: 'Board Theme: Ice Blue', hint: 'Theme', run: () => onTheme('blue') },
      { id: 'thm-s', label: 'Board Theme: Modern Slate', hint: 'Theme', run: () => onTheme('slate') },
    ];
    if (review) {
      base.push({ id: 'export', label: 'Export Annotated PGN', hint: 'Export', run: onExportPgn });
      for (const m of review.moves) {
        const meta = CLASS_META[m.classification];
        base.push({
          id: `mv-${m.ply}`,
          label: `${m.move_number}${m.color === 'white' ? '.' : '...'} ${m.san} (${meta.label})`,
          cls: m.classification,
          run: () => onJumpToPly(m.ply),
        });
      }
    }
    return base;
  }, [review, onJumpToPly, onFlip, onToggleSound, onToggleArrows, onTheme, onOpenImport, onOpenTrends, onOpenTrain, onExportPgn]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return actions.slice(0, 14);
    return actions.filter((a) => a.label.toLowerCase().includes(s)).slice(0, 16);
  }, [q, actions]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="palette-card" onClick={(e) => e.stopPropagation()}>
        <div className="palette-search">
          <Search size={16} />
          <input
            ref={inputRef}
            placeholder="Jump to move (e.g. '22. g4', 'blunder', 'brilliant') or run command..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered[0]) {
                filtered[0].run();
                onClose();
              }
            }}
          />
          <kbd>ESC</kbd>
        </div>
        <div className="palette-list">
          {filtered.map((a) => (
            <button
              key={a.id}
              className="palette-item"
              onClick={() => {
                a.run();
                onClose();
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {a.cls && <ClassIcon cls={a.cls} size="xs" />}
                {a.label}
              </span>
              {a.hint && <span className="palette-hint">{a.hint}</span>}
            </button>
          ))}
          {filtered.length === 0 && <div className="empty-state">No matching commands or moves.</div>}
        </div>
      </div>
    </div>
  );
};
