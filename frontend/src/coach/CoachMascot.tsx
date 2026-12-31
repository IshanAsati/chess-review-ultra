import React from 'react';
import type { CoachMood } from './coachBrain';

interface Props {
  mood: CoachMood;
  onClick?: () => void;
  title?: string;
}

/**
 * Minimal geometric coach companion: a flat tilted rounded-square tile with
 * expressive pill eyes. Zero decorative gradients, respects prefers-reduced-motion.
 */
export const CoachMascot: React.FC<Props> = ({ mood, onClick, title }) => {
  return (
    <button
      type="button"
      className={`coach-mascot mood-${mood}`}
      onClick={onClick}
      title={title ?? 'Tap for a quick hint'}
      aria-label="Chess coach"
    >
      <span className="coach-mascot-tile">
        <span className="coach-mascot-eyes">
          <span className="coach-eye left" />
          <span className="coach-eye right" />
        </span>
      </span>
    </button>
  );
};
