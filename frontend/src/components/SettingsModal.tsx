import React, { useEffect } from 'react';
import { Keyboard, Rainbow, Settings2, Volume2, VolumeX, X } from 'lucide-react';
import { BOARD_THEMES, type BoardTheme } from '../types';

export type ReviewArrowMode = 'both' | 'coach' | 'best' | 'off';

export interface UserPrefs {
  theme: BoardTheme;
  muted: boolean;
  autoQueen: boolean;
  showCoords: boolean;
  showDests: boolean;
  fastAnim: boolean;
  showArrowsDefault: boolean;
  arrowMode?: ReviewArrowMode;
  showTimeSpent?: boolean;
  rainbowMode?: boolean;
}

interface Props {
  open: boolean;
  onClose: () => void;
  prefs: UserPrefs;
  onUpdate: (patch: Partial<UserPrefs>) => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ['← / →', 'Previous / Next move (Review & Live Bot Match)'],
  ['↑ / Home', 'Jump to starting position'],
  ['↓ / End', 'Jump to final / live move'],
  ['Space', 'Toggle auto-play in Game Review'],
  ['N / Shift+N', 'Next / Previous key moment'],
  ['F', 'Flip board orientation'],
  ['A', 'Toggle best & threat arrows'],
  ['H', 'Show engine Hint arrow (Bot Match)'],
  ['Z', 'Takeback last turn (Bot Match)'],
  ['R', 'Retry mistake puzzle (Review)'],
  ['M', 'Mute / Unmute wooden sounds'],
  ['1 / 2 / 3', 'Switch Review / Moves / Analysis tab'],
  ['Ctrl+K', 'Open Command Palette / Move Jump'],
  ['?', 'Toggle this Settings & Shortcuts panel'],
];

export const SettingsModal: React.FC<Props> = ({ open, onClose, prefs, onUpdate }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings2 size={18} className="brand-icon" /> Settings &amp; Keyboard Shortcuts
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="section-title">Board &amp; Gameplay</div>
          <div className="prefs-grid">
            <div className="pref-item">
              <span>Board Theme</span>
              <div className="theme-swatches">
                {(Object.keys(BOARD_THEMES) as BoardTheme[]).map((t) => (
                  <button
                    key={t}
                    className={`swatch-btn ${prefs.theme === t ? 'active' : ''}`}
                    onClick={() => onUpdate({ theme: t })}
                    title={BOARD_THEMES[t].label}
                  >
                    <span style={{ background: `linear-gradient(135deg, ${BOARD_THEMES[t].light} 50%, ${BOARD_THEMES[t].dark} 50%)` }} />
                    <small>{BOARD_THEMES[t].label.split(' ')[1] || t}</small>
                  </button>
                ))}
              </div>
            </div>

            <label className="pref-toggle">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {prefs.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                Wooden Piece Sounds
              </span>
              <input
                type="checkbox"
                checked={!prefs.muted}
                onChange={(e) => onUpdate({ muted: !e.target.checked })}
              />
            </label>

            <label className="pref-toggle">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Rainbow size={14} />
                Rainbow Mode
              </span>
              <input
                type="checkbox"
                checked={Boolean(prefs.rainbowMode)}
                onChange={(e) => onUpdate({ rainbowMode: e.target.checked })}
              />
            </label>

            <label className="pref-toggle">
              <span>Always Auto-Promote to Queen</span>
              <input
                type="checkbox"
                checked={prefs.autoQueen}
                onChange={(e) => onUpdate({ autoQueen: e.target.checked })}
              />
            </label>

            <label className="pref-toggle">
              <span>Show Board Coordinates (a–h, 1–8)</span>
              <input
                type="checkbox"
                checked={prefs.showCoords}
                onChange={(e) => onUpdate({ showCoords: e.target.checked })}
              />
            </label>

            <label className="pref-toggle">
              <span>Show Legal Move Dots</span>
              <input
                type="checkbox"
                checked={prefs.showDests}
                onChange={(e) => onUpdate({ showDests: e.target.checked })}
              />
            </label>

            <label className="pref-toggle">
              <span>Snappy Piece Animations</span>
              <input
                type="checkbox"
                checked={prefs.fastAnim}
                onChange={(e) => onUpdate({ fastAnim: e.target.checked })}
              />
            </label>

            <div className="pref-item">
              <span>Review Arrow Mode</span>
              <select
                className="compact-select"
                value={prefs.arrowMode ?? 'both'}
                onChange={(e) => onUpdate({ arrowMode: e.target.value as ReviewArrowMode })}
              >
                <option value="both">Coach Arrows + Best Move</option>
                <option value="coach">Coach Arrows Only</option>
                <option value="best">Best Move Only</option>
                <option value="off">Off</option>
              </select>
            </div>

            <label className="pref-toggle">
              <span>Show Time Spent On Move</span>
              <input
                type="checkbox"
                checked={prefs.showTimeSpent ?? true}
                onChange={(e) => onUpdate({ showTimeSpent: e.target.checked })}
              />
            </label>
          </div>

          <div className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 }}>
            <Keyboard size={14} /> Keyboard Shortcuts
          </div>
          <div className="shortcuts-list">
            {SHORTCUTS.map(([k, desc]) => (
              <div className="shortcut-row" key={k}>
                <kbd>{k}</kbd>
                <span>{desc}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
