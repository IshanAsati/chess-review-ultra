import React, { useEffect, useState } from 'react';
import { Chess } from 'chess.js';
import { Save, X } from 'lucide-react';
import { BotAvatar } from '../bots/BotAvatar';
import type { BotAvatarSpec, BotEngineMode, BotProfile, BotTier } from '../bots/botsData';

const AVATAR_KINDS: BotAvatarSpec['kind'][] = [
  'cat', 'crab', 'sleepy', 'rookie', 'intern', 'chef', 'grandma', 'ghost',
  'italian', 'pirate', 'crt', 'detective', 'punk', 'ninja', 'professor', 'witch',
  'insomniac', 'boxer', 'mason', 'scientist', 'prodigy', 'astronaut', 'goth',
  'pharaoh', 'duke', 'samurai', 'yumi', 'monk', 'dj', 'cyborg', 'viking',
  'oracle', 'hikaru', 'norse', 'hydra', 'omega',
];

interface Props {
  open: boolean;
  editing?: BotProfile | null;
  onClose: () => void;
  onSave: (bot: BotProfile) => void;
}

export const CustomBotModal: React.FC<Props> = ({ open, editing, onClose, onSave }) => {
  const [name, setName] = useState('My Sparring Bot');
  const [title, setTitle] = useState('BOT');
  const [rating, setRating] = useState(1400);
  const [tier, setTier] = useState<BotTier>('Club');
  const [style, setStyle] = useState('Custom Fighter');
  const [tagline, setTagline] = useState('Built right inside Chess Ultra.');

  const [engineMode, setEngineMode] = useState<BotEngineMode>('sf-elo');
  const [skill, setSkill] = useState(10);
  const [uciElo, setUciElo] = useState(1450);
  const [depth, setDepth] = useState(8);
  const [blunderRate, setBlunderRate] = useState(0.08);
  const [temp, setTemp] = useState(90);
  const [lc0Temp, setLc0Temp] = useState(0.3);
  const [captureBias, setCaptureBias] = useState(0);
  const [checkBias, setCheckBias] = useState(0);
  const [openingSan, setOpeningSan] = useState('');

  const [kind, setKind] = useState<BotAvatarSpec['kind']>('cyborg');
  const [bg1, setBg1] = useState('#2b5876');
  const [bg2, setBg2] = useState('#4e4376');
  const [accent, setAccent] = useState('#81b64c');
  const [skin, setSkin] = useState('#e8c19e');
  const [hair, setHair] = useState('#202028');
  const [outfit, setOutfit] = useState('#1d2430');

  const [startLine, setStartLine] = useState('Let’s play! Bring your best.');
  const [captureLine, setCaptureLine] = useState('Gotcha! Clean capture.');
  const [checkLine, setCheckLine] = useState('Check! Mind your king.');
  const [blunderLine, setBlunderLine] = useState('Ooh, big slip!');
  const [queenLine, setQueenLine] = useState('WAIT—is that a free queen?!');
  const [winLine, setWinLine] = useState('GG! That was fun.');
  const [loseLine, setLoseLine] = useState('Well played! You beat my bot.');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setName(editing.name);
      setTitle(editing.title || '');
      setRating(editing.rating);
      setTier(editing.tier);
      setStyle(editing.style);
      setTagline(editing.tagline);
      setEngineMode(editing.strength.engineMode || 'sf-skill');
      setSkill(editing.strength.skill);
      setUciElo(editing.strength.uciElo ?? Math.max(1320, Math.min(3190, editing.rating)));
      setDepth(editing.strength.depth);
      setBlunderRate(editing.strength.blunderRate);
      setTemp(editing.strength.temp);
      setLc0Temp(editing.strength.lc0Temp ?? 0.3);
      setCaptureBias(editing.strength.captureBias ?? 0);
      setCheckBias(editing.strength.checkBias ?? 0);
      setOpeningSan((editing.strength.openingMoves || []).join(' '));
      setKind(editing.avatar.kind);
      setBg1(editing.avatar.bg1);
      setBg2(editing.avatar.bg2);
      setAccent(editing.avatar.accent);
      setSkin(editing.avatar.skin);
      setHair(editing.avatar.hair);
      setOutfit(editing.avatar.outfit);
      setStartLine(editing.lines.gameStart?.[0] || '');
      setCaptureLine(editing.lines.botCapture?.[0] || '');
      setCheckLine(editing.lines.botCheck?.[0] || '');
      setBlunderLine(editing.lines.playerBlunder?.[0] || '');
      setQueenLine(editing.lines.playerQueenBlunder?.[0] || '');
      setWinLine(editing.lines.botWin?.[0] || '');
      setLoseLine(editing.lines.playerWin?.[0] || '');
    }
    setErr('');
  }, [open, editing]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const previewBot: BotProfile = {
    id: editing?.id || 'preview',
    name: name.trim() || 'Custom Bot',
    title: title.trim() || undefined,
    rating,
    tier,
    style: style.trim() || 'Custom',
    tagline,
    isCustom: true,
    strength: {
      engineMode,
      skill,
      uciElo,
      depth,
      multipv: 3,
      blunderRate,
      temp,
      lc0Temp,
      captureBias,
      checkBias,
      thinkMs: [280, 650],
    },
    avatar: { kind, bg1, bg2, accent, skin, hair, outfit },
    lines: {},
  };

  const handleSubmit = () => {
    if (!name.trim()) {
      setErr('Give your bot a name.');
      return;
    }
    let openingMoves: string[] | undefined;
    if (openingSan.trim()) {
      const ch = new Chess();
      const parsed: string[] = [];
      for (const tok of openingSan.trim().split(/\s+/)) {
        if (/^\d+\.+$/.test(tok)) continue;
        try {
          const mv = ch.move(tok);
          if (mv) parsed.push(`${mv.from}${mv.to}${mv.promotion || ''}`);
          else throw new Error(tok);
        } catch {
          setErr(`Invalid opening move: "${tok}" (use SAN or UCI like: e4 e5 Nf3 Nc6)`);
          return;
        }
      }
      if (parsed.length > 0) openingMoves = parsed;
    }

    onSave({
      id: editing?.id || `custom-${Date.now()}`,
      name: name.trim(),
      title: title.trim() || undefined,
      rating: Math.max(100, Math.min(3500, rating)),
      tier,
      style: style.trim() || 'Custom Style',
      tagline: tagline.trim() || 'Custom Chess Ultra bot.',
      isCustom: true,
      strength: {
        engineMode,
        skill,
        uciElo: engineMode === 'sf-elo' ? Math.max(1320, Math.min(3190, uciElo)) : undefined,
        depth,
        multipv: engineMode === 'sf-elo' ? 1 : 3,
        blunderRate,
        temp,
        lc0Temp: engineMode === 'lc0' ? lc0Temp : undefined,
        captureBias,
        checkBias,
        openingMoves,
        thinkMs: [280, 650],
      },
      avatar: { kind, bg1, bg2, accent, skin, hair, outfit },
      lines: {
        gameStart: startLine.trim() ? [startLine.trim()] : undefined,
        botCapture: captureLine.trim() ? [captureLine.trim()] : undefined,
        botCheck: checkLine.trim() ? [checkLine.trim()] : undefined,
        playerBlunder: blunderLine.trim() ? [blunderLine.trim()] : undefined,
        playerQueenBlunder: queenLine.trim() ? [queenLine.trim()] : undefined,
        botWin: winLine.trim() ? [winLine.trim()] : undefined,
        playerWin: loseLine.trim() ? [loseLine.trim()] : undefined,
      },
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card custom-bot-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{editing ? `Edit ${editing.name}` : 'Create Custom Bot'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="custom-bot-grid">
          <div className="custom-bot-preview">
            <BotAvatar bot={previewBot} size={96} expression="smug" />
            <strong>{name || 'Custom Bot'}</strong>
            <div className="muted-tiny">{title ? `${title} · ` : ''}{rating} · {tier}</div>
            <div className="color-pickers">
              <label>BG1 <input type="color" value={bg1} onChange={(e) => setBg1(e.target.value)} /></label>
              <label>BG2 <input type="color" value={bg2} onChange={(e) => setBg2(e.target.value)} /></label>
              <label>Acc <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} /></label>
              <label>Skin <input type="color" value={skin} onChange={(e) => setSkin(e.target.value)} /></label>
              <label>Hair <input type="color" value={hair} onChange={(e) => setHair(e.target.value)} /></label>
              <label>Coat <input type="color" value={outfit} onChange={(e) => setOutfit(e.target.value)} /></label>
            </div>
            <label className="field-label" style={{ width: '100%' }}>Avatar Style</label>
            <select className="compact-select full" value={kind} onChange={(e) => setKind(e.target.value as BotAvatarSpec['kind'])}>
              {AVATAR_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </div>

          <div className="custom-bot-fields">
            <div className="row-2">
              <div>
                <label className="field-label">Name</label>
                <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={28} />
              </div>
              <div>
                <label className="field-label">Title Badge</label>
                <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="GM / IM / AI" maxLength={5} />
              </div>
            </div>
            <div className="row-2">
              <div>
                <label className="field-label">Display Rating ({rating})</label>
                <input type="range" min={100} max={3500} step={25} value={rating} onChange={(e) => setRating(Number(e.target.value))} />
              </div>
              <div>
                <label className="field-label">Tier</label>
                <select className="compact-select full" value={tier} onChange={(e) => setTier(e.target.value as BotTier)}>
                  {(['Beginner', 'Club', 'Master', 'Chaos', 'Boss'] as BotTier[]).map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div className="row-2">
              <div>
                <label className="field-label">Style Label</label>
                <input className="text-input" value={style} onChange={(e) => setStyle(e.target.value)} />
              </div>
              <div>
                <label className="field-label">Engine Core</label>
                <select className="compact-select full" value={engineMode} onChange={(e) => setEngineMode(e.target.value as BotEngineMode)}>
                  <option value="sf-elo">SF19 Native UCI Elo (1320–3190)</option>
                  <option value="sf-skill">SF19 Skill + Personality</option>
                  <option value="lc0">Lc0 791556 Neural Policy</option>
                  <option value="hybrid">Hybrid (Lc0 + SF19)</option>
                </select>
              </div>
            </div>

            {engineMode === 'sf-elo' ? (
              <div className="row-2">
                <div>
                  <label className="field-label">UCI_Elo: <strong>{uciElo}</strong></label>
                  <input type="range" min={1320} max={3190} step={20} value={uciElo} onChange={(e) => setUciElo(Number(e.target.value))} />
                </div>
                <div>
                  <label className="field-label">Depth cap: <strong>{depth}</strong></label>
                  <input type="range" min={2} max={18} value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
                </div>
              </div>
            ) : engineMode === 'lc0' ? (
              <div>
                <label className="field-label">Lc0 Policy Temperature: <strong>{lc0Temp.toFixed(2)}</strong> (low = sharp, high = creative/human)</label>
                <input type="range" min={0.05} max={1.4} step={0.05} value={lc0Temp} onChange={(e) => setLc0Temp(Number(e.target.value))} />
              </div>
            ) : (
              <div className="row-2">
                <div>
                  <label className="field-label">Skill Level: <strong>{skill}/20</strong></label>
                  <input type="range" min={0} max={20} value={skill} onChange={(e) => setSkill(Number(e.target.value))} />
                </div>
                <div>
                  <label className="field-label">Search Depth: <strong>{depth}</strong></label>
                  <input type="range" min={1} max={16} value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
                </div>
              </div>
            )}

            {engineMode !== 'sf-elo' && engineMode !== 'lc0' && (
              <div className="row-2">
                <div>
                  <label className="field-label">Blunder Rate: <strong>{Math.round(blunderRate * 100)}%</strong></label>
                  <input type="range" min={0} max={0.7} step={0.02} value={blunderRate} onChange={(e) => setBlunderRate(Number(e.target.value))} />
                </div>
                <div>
                  <label className="field-label">Randomness (Temp): <strong>{temp} cp</strong></label>
                  <input type="range" min={0} max={500} step={10} value={temp} onChange={(e) => setTemp(Number(e.target.value))} />
                </div>
              </div>
            )}

            <div className="row-2">
              <div>
                <label className="field-label">Capture Bias: <strong>{captureBias}</strong></label>
                <input type="range" min={-100} max={250} step={10} value={captureBias} onChange={(e) => setCaptureBias(Number(e.target.value))} />
              </div>
              <div>
                <label className="field-label">Check Bias: <strong>{checkBias}</strong></label>
                <input type="range" min={-100} max={250} step={10} value={checkBias} onChange={(e) => setCheckBias(Number(e.target.value))} />
              </div>
            </div>

            <div>
              <label className="field-label">Opening Book Line (optional — e.g. <code>1. e4 c6 2. d4 d5</code>)</label>
              <input className="text-input" value={openingSan} onChange={(e) => setOpeningSan(e.target.value)} placeholder="Leave blank for free choice" />
            </div>
            <div>
              <label className="field-label">Tagline</label>
              <input className="text-input" value={tagline} onChange={(e) => setTagline(e.target.value)} />
            </div>

            <div className="row-2">
              <input className="text-input" placeholder="Game Start line" value={startLine} onChange={(e) => setStartLine(e.target.value)} />
              <input className="text-input" placeholder="Capture line" value={captureLine} onChange={(e) => setCaptureLine(e.target.value)} />
              <input className="text-input" placeholder="Check line" value={checkLine} onChange={(e) => setCheckLine(e.target.value)} />
              <input className="text-input" placeholder="Player Blunder line" value={blunderLine} onChange={(e) => setBlunderLine(e.target.value)} />
              <input className="text-input" placeholder="Queen Blunder line" value={queenLine} onChange={(e) => setQueenLine(e.target.value)} />
              <input className="text-input" placeholder="Bot Win / Loss line" value={winLine} onChange={(e) => setWinLine(e.target.value)} />
            </div>
            <input className="text-input" placeholder="Player Win line" value={loseLine} onChange={(e) => setLoseLine(e.target.value)} />

            {err && <div className="error-banner">{err}</div>}
            <div className="row-btns" style={{ justifyContent: 'flex-end' }}>
              <button className="ghost-btn sm" onClick={onClose}>Cancel</button>
              <button className="primary-btn sm" onClick={handleSubmit}>
                <Save size={14} /> {editing ? 'Save Bot' : 'Create Bot'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
