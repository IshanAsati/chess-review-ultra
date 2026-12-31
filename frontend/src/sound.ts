// Authentic Chess.com-inspired wooden piece acoustics synthesized via Web Audio API.
// Zero external MP3 dependencies — instant, offline-ready, crisp tactile wood resonance.

let audioCtx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function getNoiseBuffer(c: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf;
  const len = Math.floor(c.sampleRate * 0.12);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    // Exponentially decaying noise bursts resemble real wood-on-wood transients
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (c.sampleRate * 0.012));
  }
  noiseBuf = buf;
  return buf;
}

// Single tactile wooden piece-on-board tap ("thock")
function woodTap(
  c: AudioContext,
  delay: number,
  opts: { bodyFreq: number; clickFreq: number; gain: number; duration?: number; hard?: boolean }
) {
  const t = c.currentTime + delay;
  const dur = opts.duration ?? 0.085;

  // 1. Hollow wooden board body resonance
  const osc = c.createOscillator();
  const bodyGain = c.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(opts.bodyFreq * 1.35, t);
  osc.frequency.exponentialRampToValueAtTime(opts.bodyFreq * 0.58, t + dur);

  bodyGain.gain.setValueAtTime(0.0001, t);
  bodyGain.gain.linearRampToValueAtTime(opts.gain * 0.9, t + 0.003);
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

  const bodyFilter = c.createBiquadFilter();
  bodyFilter.type = 'lowpass';
  bodyFilter.frequency.setValueAtTime(opts.hard ? 1300 : 880, t);

  osc.connect(bodyFilter);
  bodyFilter.connect(bodyGain);
  bodyGain.connect(c.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);

  // 2. Crisp surface impact transient (piece base touching square)
  const src = c.createBufferSource();
  src.buffer = getNoiseBuffer(c);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(opts.clickFreq, t);
  bp.Q.setValueAtTime(opts.hard ? 2.4 : 1.8, t);

  const clickGain = c.createGain();
  clickGain.gain.setValueAtTime(opts.gain * (opts.hard ? 0.95 : 0.65), t);
  clickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);

  src.connect(bp);
  bp.connect(clickGain);
  clickGain.connect(c.destination);
  src.start(t);
  src.stop(t + 0.06);
}

function softBell(c: AudioContext, freq: number, delay: number, dur: number, gainVal: number, endFreq?: number) {
  const t = c.currentTime + delay;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, t);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(gainVal, t + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

export function playMoveSound(
  opts: {
    isCapture?: boolean;
    isCheck?: boolean;
    isCastle?: boolean;
    isPromo?: boolean;
    isOpponent?: boolean;
    cls?: string;
  },
  muted: boolean
) {
  if (muted) return;
  const c = getCtx();
  if (!c) return;

  if (opts.isCastle) {
    // Classic double-thock: King then Rook
    woodTap(c, 0, { bodyFreq: 195, clickFreq: 1650, gain: 0.22, duration: 0.08 });
    woodTap(c, 0.085, { bodyFreq: 165, clickFreq: 1420, gain: 0.2, duration: 0.075 });
    return;
  }

  if (opts.isPromo) {
    woodTap(c, 0, { bodyFreq: 210, clickFreq: 2100, gain: 0.22, hard: true });
    softBell(c, 587.33, 0.02, 0.14, 0.055);
    softBell(c, 880, 0.08, 0.22, 0.055);
    return;
  }

  if (opts.isCheck) {
    // Wooden strike + crisp Chess.com-style warning ping
    woodTap(c, 0, { bodyFreq: 205, clickFreq: 2250, gain: 0.23, hard: true });
    softBell(c, 920, 0.006, 0.095, 0.048, 690);
    return;
  }

  if (opts.isCapture) {
    // Punchy two-layer wood knock (captured piece lifted + attacker lands hard)
    woodTap(c, 0, { bodyFreq: 245, clickFreq: 2650, gain: 0.24, duration: 0.06, hard: true });
    woodTap(c, 0.022, { bodyFreq: 145, clickFreq: 1380, gain: 0.26, duration: 0.095, hard: true });
    if (opts.cls === 'genius' || opts.cls === 'brilliant') {
      softBell(c, 523.25, 0.06, 0.16, 0.05);
      softBell(c, 783.99, 0.12, 0.22, 0.05);
      if (opts.cls === 'genius') softBell(c, 1046.5, 0.19, 0.28, 0.055);
    }
    return;
  }

  // Review accent hints layered subtly over wood thock (never overpowering arcade noise)
  if (opts.cls === 'genius' || opts.cls === 'brilliant') {
    woodTap(c, 0, { bodyFreq: 205, clickFreq: 1950, gain: 0.2 });
    softBell(c, 523.25, 0.03, 0.15, 0.045);
    softBell(c, 659.25, 0.09, 0.16, 0.045);
    softBell(c, 1046.5, 0.15, 0.26, 0.05);
    if (opts.cls === 'genius') softBell(c, 1318.5, 0.22, 0.34, 0.055);
    return;
  }
  if (opts.cls === 'great') {
    woodTap(c, 0, { bodyFreq: 200, clickFreq: 1850, gain: 0.2 });
    softBell(c, 659.25, 0.03, 0.14, 0.042);
    softBell(c, 880, 0.09, 0.2, 0.042);
    return;
  }
  if (opts.cls === 'blunder') {
    woodTap(c, 0, { bodyFreq: 150, clickFreq: 1200, gain: 0.22 });
    softBell(c, 195, 0.03, 0.16, 0.042, 138);
    return;
  }

  // Standard move: warm Chess.com wooden thock (opponent slightly softer & deeper)
  if (opts.isOpponent) {
    woodTap(c, 0, { bodyFreq: 168, clickFreq: 1450, gain: 0.21, duration: 0.078 });
  } else {
    woodTap(c, 0, { bodyFreq: 202, clickFreq: 1820, gain: 0.23, duration: 0.075 });
  }
}

export function playGameEventSound(event: 'start' | 'win' | 'loss' | 'draw' | 'lowTime' | 'illegal', muted: boolean) {
  if (muted) return;
  const c = getCtx();
  if (!c) return;

  if (event === 'start') {
    softBell(c, 523.25, 0, 0.14, 0.055);
    softBell(c, 659.25, 0.09, 0.22, 0.06);
  } else if (event === 'win') {
    softBell(c, 523.25, 0, 0.18, 0.06);
    softBell(c, 659.25, 0.08, 0.2, 0.06);
    softBell(c, 783.99, 0.16, 0.34, 0.065);
  } else if (event === 'loss') {
    softBell(c, 392, 0, 0.18, 0.055);
    softBell(c, 329.63, 0.11, 0.22, 0.05);
    softBell(c, 261.63, 0.22, 0.34, 0.05);
  } else if (event === 'draw') {
    softBell(c, 440, 0, 0.22, 0.05);
    softBell(c, 440, 0.14, 0.28, 0.045);
  } else if (event === 'lowTime') {
    woodTap(c, 0, { bodyFreq: 420, clickFreq: 2900, gain: 0.11, duration: 0.04 });
  } else if (event === 'illegal') {
    woodTap(c, 0, { bodyFreq: 130, clickFreq: 950, gain: 0.14, duration: 0.05 });
  }
}
