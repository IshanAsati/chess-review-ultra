import React from 'react';
import { CLASS_META, type MoveClass, type SkillVerdict } from '../types';

interface Props {
  cls: MoveClass;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'board';
  title?: string;
}

const GRADIENTS: Record<MoveClass, [string, string]> = {
  genius: ['#9a52ff', '#6d28d9'],
  brilliant: ['#26d0c8', '#0d8c86'],
  great: ['#689ec7', '#3c6a8f'],
  tricky: ['#9f6df0', '#6334b3'],
  best: ['#96cb5a', '#649630'],
  excellent: ['#9bc54f', '#618828'],
  good: ['#95b864', '#5f7e38'],
  book: ['#cc9b6e', '#8f6239'],
  forced: ['#959ba2', '#5b6168'],
  inaccuracy: ['#fbd154', '#d49d17'],
  mistake: ['#f59d38', '#c6670e'],
  miss: ['#f47363', '#bd3b2e'],
  blunder: ['#e0423d', '#a21e1a'],
};

const SIZE_PX: Record<NonNullable<Props['size']>, number> = {
  xs: 17,
  sm: 20,
  md: 24,
  lg: 34,
  board: 28,
};

function renderGlyph(cls: MoveClass): React.ReactNode {
  switch (cls) {
    case 'genius':
      return (
        <g fill="#fff" transform="translate(12 12) skewX(-8) translate(-12 -12)">
          {[7.0, 12.0, 17.0].map((x) => (
            <g key={x}>
              <path
                d={`M${x - 1.2} 7.05a1.2 1.2 0 0 1 2.4 0l-.42 6.15a.78.78 0 0 1-1.56 0z`}
              />
              <circle cx={x} cy={16.9} r={1.22} />
            </g>
          ))}
        </g>
      );
    case 'brilliant':
      return (
        <text
          x="12"
          y="16.2"
          textAnchor="middle"
          fill="#fff"
          fontSize="11.5"
          fontWeight="900"
          fontFamily="'Inter', system-ui, sans-serif"
          letterSpacing="-0.6"
        >
          !!
        </text>
      );
    case 'great':
      return (
        <text
          x="12"
          y="16.6"
          textAnchor="middle"
          fill="#fff"
          fontSize="13.5"
          fontWeight="900"
          fontFamily="'Inter', system-ui, sans-serif"
        >
          !
        </text>
      );
    case 'tricky':
      return (
        <text
          x="12"
          y="16.2"
          textAnchor="middle"
          fill="#fff"
          fontSize="10.8"
          fontWeight="900"
          fontFamily="'Inter', system-ui, sans-serif"
          letterSpacing="-0.5"
        >
          !?
        </text>
      );
    case 'inaccuracy':
      return (
        <text
          x="12"
          y="16.2"
          textAnchor="middle"
          fill="#2a1d02"
          fontSize="10.8"
          fontWeight="900"
          fontFamily="'Inter', system-ui, sans-serif"
          letterSpacing="-0.5"
        >
          ?!
        </text>
      );
    case 'mistake':
      return (
        <text
          x="12"
          y="16.6"
          textAnchor="middle"
          fill="#fff"
          fontSize="13"
          fontWeight="900"
          fontFamily="'Inter', system-ui, sans-serif"
        >
          ?
        </text>
      );
    case 'blunder':
      return (
        <text
          x="12"
          y="16.1"
          textAnchor="middle"
          fill="#fff"
          fontSize="10.8"
          fontWeight="900"
          fontFamily="'Inter', system-ui, sans-serif"
          letterSpacing="-0.7"
        >
          ??
        </text>
      );
    case 'best':
      return (
        <path
          d="M12 5.4l1.95 4.05 4.45.62-3.24 3.12.78 4.41L12 15.5l-3.94 2.1.78-4.41-3.24-3.12 4.45-.62L12 5.4z"
          fill="#fff"
          stroke="#fff"
          strokeWidth="0.6"
          strokeLinejoin="round"
        />
      );
    case 'excellent':
      return (
        <path
          d="M9.6 10.7L12.1 6.2c.5-.8 1.7-.4 1.6.6l-.3 2.5h3.1c1 0 1.7.9 1.4 1.9l-1 4.1c-.2.8-.9 1.3-1.7 1.3H9.6v-5.9zm-1.5 0H6.3c-.4 0-.7.3-.7.7v4.5c0 .4.3.7.7.7h1.8v-5.9z"
          fill="#fff"
        />
      );
    case 'good':
      return (
        <path
          d="M6.8 12.6l3.3 3.3 7.1-7.4"
          fill="none"
          stroke="#fff"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'book':
      return (
        <g fill="#fff">
          <path d="M11.4 8.2C10.1 7.4 8.2 7.2 6.5 7.7c-.3.1-.5.4-.5.7v7.3c0 .4.4.7.8.6 1.5-.4 3.2-.2 4.6.6V8.2z" />
          <path d="M12.6 8.2c1.3-.8 3.2-1 4.9-.5.3.1.5.4.5.7v7.3c0 .4-.4.7-.8.6-1.5-.4-3.2-.2-4.6.6V8.2z" />
        </g>
      );
    case 'forced':
      return (
        <g fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 12h9" />
          <path d="M13 8.5l3.5 3.5L13 15.5" />
        </g>
      );
    case 'miss':
      return (
        <path
          d="M8.1 8.1l7.8 7.8M15.9 8.1l-7.8 7.8"
          fill="none"
          stroke="#fff"
          strokeWidth="2.75"
          strokeLinecap="round"
        />
      );
  }
}

export const ClassIcon: React.FC<Props> = ({ cls, size = 'md', title }) => {
  const px = SIZE_PX[size];
  const [c1, c2] = GRADIENTS[cls];
  const meta = CLASS_META[cls];
  const gradId = `cg-badge-${cls}-${size}`;

  return (
    <span
      className={`cls-svg-wrap cls-size-${size}`}
      style={{ width: px, height: px }}
      title={title ?? meta.label}
      aria-label={meta.label}
    >
      <svg viewBox="0 0 24 24" width={px} height={px} className="cls-svg">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={c1} />
            <stop offset="100%" stopColor={c2} />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="11" fill={`url(#${gradId})`} />
        <circle
          cx="12"
          cy="12"
          r="10.4"
          fill="none"
          stroke={size === 'board' ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.28)'}
          strokeWidth={size === 'board' ? '1.6' : '1'}
        />
        {renderGlyph(cls)}
      </svg>
    </span>
  );
};

export const VerdictIcon: React.FC<{ verdict: SkillVerdict; size?: 'xs' | 'sm' | 'md'; title?: string }> = ({
  verdict,
  size = 'md',
  title,
}) => <ClassIcon cls={verdict} size={size} title={title} />;
