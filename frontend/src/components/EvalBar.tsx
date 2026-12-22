import React from 'react';
import { formatEvalText, type EvalSnapshot } from '../types';

interface Props {
  evalSnap: EvalSnapshot;
  flipped: boolean;
}

export const EvalBar: React.FC<Props> = ({ evalSnap, flipped }) => {
  // Smooth Chess.com-style bar driven directly by Expected Points [0..1]
  const whitePct = Math.max(4, Math.min(96, evalSnap.ep_white * 100));
  const label = formatEvalText(evalSnap);
  const whiteAdvantage = evalSnap.ep_white >= 0.5;

  const topColor = flipped ? '#f2f2f2' : '#262421';
  const bottomColor = flipped ? '#262421' : '#f2f2f2';
  const fillPct = flipped ? whitePct : 100 - whitePct;

  const showLabelAtBottom = flipped ? !whiteAdvantage : whiteAdvantage;

  return (
    <div
      className="eval-bar"
      title={`Eval ${label} | EP ${(evalSnap.ep_white * 100).toFixed(1)}%${
        evalSnap.wdl_w !== null
          ? ` | WDL ${evalSnap.wdl_w}/${evalSnap.wdl_d}/${evalSnap.wdl_l}`
          : ''
      }`}
    >
      <div className="eval-bar-bg" style={{ backgroundColor: bottomColor }}>
        <div
          className="eval-bar-fill"
          style={{ height: `${fillPct}%`, backgroundColor: topColor }}
        />
      </div>
      <span
        className={`eval-bar-label ${showLabelAtBottom ? 'bottom' : 'top'} ${
          whiteAdvantage ? 'dark-text' : 'light-text'
        }`}
      >
        {label.replace(/^\+/, '')}
      </span>
    </div>
  );
};
