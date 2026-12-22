import React from 'react';
import type { BotExpression, BotProfile } from './botsData';

interface Props {
  bot: BotProfile;
  size?: number;
  expression?: BotExpression;
  className?: string;
}

export const BotAvatar: React.FC<Props> = ({ bot, size = 56, expression = 'neutral', className = '' }) => {
  const { kind, bg1, bg2, accent, skin, hair, outfit } = bot.avatar;
  const gradId = `ba-${bot.id}-${size}`;

  const renderMouth = () => {
    if (expression === 'happy') {
      return <path d="M24 38c3.5 4.2 12.5 4.2 16 0" fill="none" stroke="#3b261b" strokeWidth="2.2" strokeLinecap="round" />;
    }
    if (expression === 'smug') {
      return <path d="M25 39c4 2 10 1 14-2" fill="none" stroke="#3b261b" strokeWidth="2.2" strokeLinecap="round" />;
    }
    if (expression === 'shocked') {
      return <ellipse cx="32" cy="39.5" rx="3.4" ry="4.2" fill="#3b261b" />;
    }
    if (expression === 'tilted') {
      return <path d="M25 40.5c4-3 10-3 14 0" fill="none" stroke="#3b261b" strokeWidth="2.2" strokeLinecap="round" />;
    }
    return <path d="M26 39h12" fill="none" stroke="#3b261b" strokeWidth="2" strokeLinecap="round" />;
  };

  const renderEyes = (color = '#1b1a17') => {
    if (expression === 'happy') {
      return (
        <>
          <path d="M23 30c1.5-2.2 4-2.2 5.5 0" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
          <path d="M35.5 30c1.5-2.2 4-2.2 5.5 0" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
        </>
      );
    }
    if (expression === 'shocked') {
      return (
        <>
          <circle cx="25.5" cy="29.5" r="3.4" fill="#fff" stroke={color} strokeWidth="1.2" />
          <circle cx="25.5" cy="29.5" r="1.4" fill={color} />
          <circle cx="38.5" cy="29.5" r="3.4" fill="#fff" stroke={color} strokeWidth="1.2" />
          <circle cx="38.5" cy="29.5" r="1.4" fill={color} />
        </>
      );
    }
    return (
      <>
        <circle cx="25.5" cy="30" r="2.1" fill={color} />
        <circle cx="38.5" cy="30" r="2.1" fill={color} />
        {expression === 'tilted' && (
          <>
            <path d="M22 26l6 2" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
            <path d="M42 26l-6 2" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
          </>
        )}
      </>
    );
  };

  const renderCharacter = () => {
    if (kind === 'cat') {
      return (
        <>
          <path d="M16 58c2-10 8-14 16-14s14 4 16 14" fill={outfit} />
          <polygon points="18,22 23,11 29,20" fill={hair} />
          <polygon points="46,22 41,11 35,20" fill={hair} />
          <polygon points="21,21 23,14 27,20" fill="#ffd2c2" />
          <polygon points="43,21 41,14 37,20" fill="#ffd2c2" />
          <circle cx="32" cy="31" r="15" fill={skin} />
          {renderEyes('#1e1912')}
          <polygon points="30,34 34,34 32,36.5" fill="#d46b5f" />
          <path d="M12 33h10M13 37h9M42 33h10M42 37h9" stroke="#7a4c1d" strokeWidth="1.4" strokeLinecap="round" />
          {/* Bow tie */}
          <polygon points="32,47 25,43 25,51" fill={accent} />
          <polygon points="32,47 39,43 39,51" fill={accent} />
          <circle cx="32" cy="47" r="2.2" fill="#e67e22" />
        </>
      );
    }

    if (kind === 'crt') {
      return (
        <>
          <rect x="18" y="47" width="28" height="14" rx="6" fill={outfit} />
          <rect x="13" y="13" width="38" height="31" rx="6" fill="#2c3a4c" stroke={accent} strokeWidth="2" />
          <rect x="17" y="17" width="30" height="23" rx="3" fill="#0d141d" />
          <line x1="32" y1="7" x2="32" y2="13" stroke={accent} strokeWidth="2" />
          <circle cx="32" cy="6" r="2.5" fill={accent} />
          {expression === 'shocked' ? (
            <>
              <rect x="22" y="24" width="6" height="6" rx="1" fill="#ff6b6b" />
              <rect x="36" y="24" width="6" height="6" rx="1" fill="#ff6b6b" />
              <rect x="27" y="33" width="10" height="3" fill="#ff6b6b" />
            </>
          ) : (
            <>
              <rect x="22" y="25" width="6" height="4" rx="1" fill={accent} />
              <rect x="36" y="25" width="6" height="4" rx="1" fill={accent} />
              <path d="M24 34h16" stroke={accent} strokeWidth="2.2" strokeLinecap="round" />
            </>
          )}
        </>
      );
    }

    if (kind === 'hydra') {
      return (
        <>
          <path d="M12 60c2-11 9-16 20-16s18 5 20 16" fill={outfit} />
          <polygon points="32,8 50,18 47,40 32,48 17,40 14,18" fill="#18202c" stroke="#26f0df" strokeWidth="1.8" />
          <polygon points="32,8 50,18 47,40 32,48" fill="rgba(157,109,240,0.28)" />
          {/* Left core SF teal, Right core Lc0 purple */}
          <path d="M19 28h10l-2 4h-6z" fill="#26f0df" />
          <path d="M45 28H35l2 4h6z" fill="#a772ff" />
          <circle cx="32" cy="18" r="2.2" fill="#fff" />
          <path d="M26 39h12" stroke="#26f0df" strokeWidth="1.8" strokeDasharray="3 2" />
        </>
      );
    }

    if (kind === 'crab') {
      return (
        <>
          <circle cx="14" cy="24" r="7" fill={skin} />
          <polygon points="14,18 9,14 14,22 19,14" fill={bg2} />
          <circle cx="50" cy="24" r="7" fill={skin} />
          <polygon points="50,18 45,14 50,22 55,14" fill={bg2} />
          <ellipse cx="32" cy="39" rx="16" ry="12" fill={skin} />
          <line x1="25" y1="29" x2="24" y2="21" stroke={skin} strokeWidth="3" strokeLinecap="round" />
          <line x1="39" y1="29" x2="40" y2="21" stroke={skin} strokeWidth="3" strokeLinecap="round" />
          <circle cx="24" cy="20" r="3.5" fill="#fff" /><circle cx="24" cy="20" r="1.5" fill="#111" />
          <circle cx="40" cy="20" r="3.5" fill="#fff" /><circle cx="40" cy="20" r="1.5" fill="#111" />
          {renderMouth()}
        </>
      );
    }

    if (kind === 'ghost') {
      return (
        <>
          <path d="M16 54V31c0-10 7-17 16-17s16 7 16 17v23l-6-4-5 4-5-4-5 4-5-4-6 4z" fill={skin} />
          {renderEyes('#18202c')}
          <ellipse cx="32" cy="39" rx="4" ry="5" fill="#18202c" opacity="0.85" />
          <path d="M45 16c2 2 2 6 0 8" stroke={accent} strokeWidth="2" fill="none" strokeLinecap="round" />
        </>
      );
    }

    if (kind === 'omega') {
      return (
        <>
          <path d="M12 60c2-11 9-16 20-16s18 5 20 16" fill={outfit} />
          <circle cx="32" cy="30" r="16" fill="#0d0e14" stroke={accent} strokeWidth="2.4" />
          <text x="32" y="38" textAnchor="middle" fill={accent} fontSize="24" fontWeight="900" fontFamily="Georgia, serif">Ω</text>
          <circle cx="32" cy="11" r="2.2" fill={accent} />
        </>
      );
    }

    if (kind === 'cyborg') {
      return (
        <>
          <path d="M12 60c2-11 9-16 20-16s18 5 20 16" fill={outfit} />
          <rect x="27" y="40" width="10" height="8" rx="3" fill="#708090" />
          <ellipse cx="32" cy="30" rx="13.5" ry="15" fill={skin} />
          <path d="M32 15v30a13.5 15 0 0 0 0-30z" fill="#3a4556" />
          <path d="M17 27c2-11 28-11 30 0-7-5-22-5-30 0z" fill={hair} />
          <circle cx="25.5" cy="30" r="2.2" fill="#1d1b18" />
          <rect x="35" y="27.5" width="9" height="5" rx="2" fill={accent} />
          {renderMouth()}
        </>
      );
    }

    if (kind === 'astronaut') {
      return (
        <>
          <path d="M10 61c2-13 10-18 22-18s20 5 22 18" fill={outfit} />
          <circle cx="32" cy="30" r="17.5" fill={outfit} stroke={accent} strokeWidth="2" />
          <ellipse cx="32" cy="30" rx="12" ry="10.5" fill={skin} />
          <path d="M23 25c2-3 8-4 13-2" stroke="#fff" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.65" />
          <circle cx="27" cy="31" r="1.6" fill={accent} />
          <circle cx="37" cy="31" r="1.6" fill={accent} />
        </>
      );
    }

    if (kind === 'ninja') {
      return (
        <>
          <path d="M12 60c2-11 9-16 20-16s18 5 20 16" fill={outfit} />
          <ellipse cx="32" cy="30" rx="14" ry="15" fill="#1b1c24" />
          <rect x="19" y="25" width="26" height="9" rx="3" fill={skin} />
          <rect x="18" y="18" width="28" height="4.5" rx="2" fill={accent} />
          <path d="M46 20l6-3-2 7z" fill={accent} />
          {renderEyes('#111')}
        </>
      );
    }

    return (
      <>
        {/* Shoulders / outfit */}
        <path d="M11 61c2-12 9-17 21-17s19 5 21 17" fill={outfit} />
        {kind === 'hikaru' && (
          <>
            {/* Iconic pineapple Hawaiian shirt accents */}
            <circle cx="21" cy="52" r="2.2" fill={accent} opacity="0.9" />
            <circle cx="42" cy="54" r="2" fill={accent} opacity="0.85" />
            <circle cx="31" cy="57" r="1.8" fill="#ff9f43" opacity="0.8" />
            <path d="M25 45l7 7 7-7" fill="#fff" opacity="0.9" />
          </>
        )}
        {kind === 'norse' && <path d="M26 45l6 10 6-10M32 48v12" stroke={accent} strokeWidth="2" fill="none" />}
        {kind === 'grandma' && (
          <path d="M24 46c2 4 14 4 16 0" fill="none" stroke="#fff" strokeWidth="2.5" strokeDasharray="2 2.5" />
        )}

        {/* Back hair / hood */}
        {(kind === 'oracle' || kind === 'goth') && (
          <path d="M13 39C13 18 21 8 32 8s19 10 19 31l-4 7H17l-4-7z" fill={outfit} stroke={accent} strokeWidth="1" />
        )}
        {kind === 'yumi' && <path d="M16 29c0-11 7-17 16-17s16 6 16 17v11H16V29z" fill={hair} />}
        {kind === 'grandma' && <circle cx="32" cy="12" r="7" fill={hair} />}
        {kind === 'viking' && (
          <>
            <path d="M16 28c0-10 7-16 16-16s16 6 16 16l3 23H45l-3-16H22l-3 16h-6z" fill={hair} />
          </>
        )}

        {/* Neck & head */}
        <rect x="27" y="40" width="10" height="8" rx="3" fill={skin} />
        <ellipse cx="32" cy="30" rx="13.5" ry="15" fill={skin} />

        {/* Hairstyles */}
        {kind === 'hikaru' && (
          <path d="M18 27c0-9 6-14 14-14 7 0 13 4 14 12-4-2-7-3-10-1-2-4-6-4-10-1-3-1-6 1-8 4z" fill={hair} />
        )}
        {kind === 'rookie' && (
          <>
            <path d="M18 25c2-11 26-11 28 0z" fill="#e74c3c" />
            <rect x="36" y="21" width="14" height="4" rx="2" fill="#c0392b" />
          </>
        )}
        {kind === 'intern' && (
          <path d="M18 27c1-11 27-11 28 0-6-5-18-5-28 0z" fill={hair} />
        )}
        {kind === 'punk' && (
          <path d="M18 26l4-12 6 6 4-10 4 9 6-5 4 12c-7-4-21-4-28 0z" fill={hair} />
        )}
        {kind === 'professor' && (
          <>
            <path d="M17 28c0-8 4-13 8-13v6c-3 2-4 5-4 8h-4zM47 28c0-8-4-13-8-13v6c3 2 4 5 4 8h4z" fill={hair} />
            <path d="M23 41c4 3 14 3 18 0" fill="none" stroke={hair} strokeWidth="3" strokeLinecap="round" />
          </>
        )}
        {kind === 'italian' && (
          <>
            <path d="M18 24c2-10 26-10 28 0z" fill="#6b1d14" />
            <path d="M22 35c3-2 7-1 10 1 3-2 7-3 10-1-2 3-7 3-10 1-3 2-8 2-10-1z" fill={hair} />
          </>
        )}
        {kind === 'insomniac' && (
          <>
            <path d="M17 27c2-13 28-13 30 0-5-5-25-5-30 0z" fill={hair} />
            {/* Headphones */}
            <path d="M15 30a17 17 0 0 1 34 0" fill="none" stroke={accent} strokeWidth="3" />
            <rect x="13" y="26" width="5" height="11" rx="2.5" fill={accent} />
            <rect x="46" y="26" width="5" height="11" rx="2.5" fill={accent} />
          </>
        )}
        {kind === 'mason' && (
          <>
            <path d="M18 25c2-10 26-10 28 0z" fill={accent} />
            <path d="M19 33c0 9 5 13 13 13s13-4 13-13c-4 4-22 4-26 0z" fill={hair} />
          </>
        )}
        {kind === 'prodigy' && (
          <>
            <path d="M18 27c1-12 27-12 28 0-6-5-16-6-28 0z" fill={hair} />
            <polygon points="41,17 42.3,20 45.5,20.2 43,22.2 43.8,25.3 41,23.6 38.2,25.3 39,22.2 36.5,20.2 39.7,20" fill={accent} />
          </>
        )}
        {kind === 'duke' && (
          <>
            <rect x="21" y="5" width="22" height="13" rx="2" fill="#18171c" />
            <rect x="16" y="17" width="32" height="3.5" rx="1.5" fill="#18171c" />
            <rect x="21" y="14.5" width="22" height="2.5" fill={accent} />
          </>
        )}
        {kind === 'dj' && (
          <>
            <path d="M17 22c3-9 27-9 30 0z" fill={accent} />
            <path d="M13 22h38l-3 3H16z" fill="#00c4ab" />
          </>
        )}
        {kind === 'norse' && (
          <path d="M18 26c1-10 10-13 17-12 6 1 10 4 11 11-5-4-14-4-28 1z" fill={hair} />
        )}
        {kind === 'grandma' && (
          <path d="M19 26c1-8 25-8 26 0-5-4-21-4-26 0z" fill={hair} />
        )}
        {kind === 'chef' && (
          <>
            <circle cx="23" cy="13" r="6.5" fill="#fff" />
            <circle cx="32" cy="11" r="7.5" fill="#fff" />
            <circle cx="41" cy="13" r="6.5" fill="#fff" />
            <rect x="19" y="16" width="26" height="8" rx="2" fill="#f1f1f1" />
          </>
        )}
        {kind === 'sleepy' && (
          <>
            <path d="M18 24c4-14 26-14 28 0z" fill={outfit} />
            <path d="M40 12l9 7-4 5z" fill={outfit} />
            <circle cx="49" cy="19" r="3" fill={accent} />
          </>
        )}
        {kind === 'pirate' && (
          <>
            <path d="M15 24c2-12 32-12 34 0z" fill="#1d1b20" />
            <path d="M12 24h40l-3 4H15z" fill="#1d1b20" />
            <circle cx="25.5" cy="30" r="4" fill="#111" />
            <path d="M18 26l28 8" stroke="#111" strokeWidth="1.5" />
          </>
        )}
        {kind === 'detective' && (
          <>
            <path d="M16 25c2-11 30-11 32 0z" fill="#4a3c31" />
            <rect x="13" y="23" width="38" height="3.5" rx="1.5" fill="#3a2f26" />
          </>
        )}
        {kind === 'witch' && (
          <>
            <polygon points="32,2 20,23 44,23" fill="#1c1129" />
            <ellipse cx="32" cy="23" rx="20" ry="3.8" fill="#1c1129" />
            <rect x="22" y="19" width="20" height="3" fill={accent} />
          </>
        )}
        {kind === 'boxer' && (
          <>
            <rect x="18" y="19" width="28" height="5" rx="2" fill={accent} />
            <path d="M19 20c3-8 23-8 26 0" fill={hair} />
          </>
        )}
        {kind === 'scientist' && (
          <>
            <path d="M14 26l5-10 5 6 4-9 4 8 5-7 5 9 4-4-2 9c-7-4-22-4-30 0z" fill={hair} />
            <circle cx="25.5" cy="30" r="4.8" fill="rgba(76,201,240,0.2)" stroke="#4cc9f0" strokeWidth="1.6" />
            <circle cx="38.5" cy="30" r="4.8" fill="rgba(76,201,240,0.2)" stroke="#4cc9f0" strokeWidth="1.6" />
          </>
        )}
        {kind === 'pharaoh' && (
          <>
            <path d="M15 26c2-14 32-14 34 0l4 20H11z" fill={accent} />
            <path d="M18 19h28M16 25h32" stroke="#1d1b20" strokeWidth="2.5" />
            <path d="M18 26c2-9 26-9 28 0z" fill="#d4a017" />
          </>
        )}
        {kind === 'samurai' && (
          <>
            <path d="M14 24c2-12 34-12 36 0z" fill="#2b2d42" />
            <path d="M32 10l-9-6 7 10zM32 10l9-6-7 10z" fill={accent} />
          </>
        )}
        {kind === 'monk' && (
          <path d="M22 18c4-2 16-2 20 0" stroke={hair} strokeWidth="2" opacity="0.5" fill="none" />
        )}

        {/* Eyes & eyewear */}
        {kind === 'dj' ? (
          <>
            <rect x="20" y="27" width="10" height="5.5" rx="1.5" fill="#111" stroke={accent} strokeWidth="1.2" />
            <rect x="34" y="27" width="10" height="5.5" rx="1.5" fill="#111" stroke={accent} strokeWidth="1.2" />
            <line x1="30" y1="29.5" x2="34" y2="29.5" stroke={accent} strokeWidth="1.4" />
          </>
        ) : (
          renderEyes(kind === 'oracle' ? accent : '#1d1b18')
        )}

        {kind === 'hikaru' && (
          <>
            <rect x="20.5" y="26.2" width="10" height="7" rx="1.8" fill="none" stroke="#1d1b1a" strokeWidth="1.9" />
            <rect x="33.5" y="26.2" width="10" height="7" rx="1.8" fill="none" stroke="#1d1b1a" strokeWidth="1.9" />
            <line x1="30.5" y1="29.2" x2="33.5" y2="29.2" stroke="#1d1b1a" strokeWidth="1.8" />
          </>
        )}
        {kind === 'intern' && (
          <>
            <circle cx="25.5" cy="30" r="4.6" fill="none" stroke="#2d2926" strokeWidth="1.6" />
            <circle cx="38.5" cy="30" r="4.6" fill="none" stroke="#2d2926" strokeWidth="1.6" />
            <line x1="30.1" y1="30" x2="33.9" y2="30" stroke="#2d2926" strokeWidth="1.6" />
          </>
        )}
        {kind === 'professor' && (
          <>
            <circle cx="25.5" cy="30" r="4.4" fill="none" stroke={accent} strokeWidth="1.5" />
            <circle cx="38.5" cy="30" r="4.4" fill="none" stroke={accent} strokeWidth="1.5" />
            <line x1="30" y1="30" x2="34" y2="30" stroke={accent} strokeWidth="1.4" />
          </>
        )}
        {kind === 'duke' && (
          <>
            <circle cx="38.5" cy="30" r="5" fill="rgba(255,255,255,0.12)" stroke={accent} strokeWidth="1.6" />
            <path d="M43.5 32l2 10" stroke={accent} strokeWidth="1" />
          </>
        )}
        {kind === 'oracle' && <circle cx="32" cy="20" r="2.2" fill={accent} />}

        {/* Mouth */}
        {renderMouth()}
      </>
    );
  };

  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={`bot-avatar-svg ${className}`}
      aria-label={bot.name}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={bg1} />
          <stop offset="100%" stopColor={bg2} />
        </linearGradient>
        <clipPath id={`${gradId}-clip`}>
          <circle cx="32" cy="32" r="30" />
        </clipPath>
      </defs>
      <circle cx="32" cy="32" r="30" fill={`url(#${gradId})`} />
      <g clipPath={`url(#${gradId}-clip)`}>{renderCharacter()}</g>
      <circle cx="32" cy="32" r="30" fill="none" stroke={accent} strokeWidth="1.8" strokeOpacity="0.65" />
    </svg>
  );
};
