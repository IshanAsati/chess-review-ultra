// High-resolution 1080x1350 sharable flex-card renderer for Genius (!!!) & Brilliant (!!) moves.
// Zero external dependencies, zero CORS taint, authentic vector Cburnett pieces from chessground.

import { Chess } from 'chess.js';
import cburnettCss from 'chessground/assets/chessground.cburnett.css?raw';

export type ShareCardTheme = 'obsidian' | 'ivory' | 'pride';

const PRIDE_SPECTRUM = ['#e40303', '#ff8c00', '#ffed00', '#008026', '#24408e', '#732982'];
const PROGRESS_CHEVRONS = ['#5bcefa', '#f5a9b8', '#ffffff', '#613915', '#000000'];

function drawProgressPrideFlag(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  ctx.save();
  roundRect(ctx, x, y, w, h, 4);
  ctx.clip();
  const sh = h / PRIDE_SPECTRUM.length;
  PRIDE_SPECTRUM.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(x, y + i * sh, w, sh + 0.6);
  });
  // Inclusive chevron stripes (trans + BIPOC)
  PROGRESS_CHEVRONS.forEach((col, i) => {
    const reach = w * (0.48 - i * 0.068);
    const base = h * (i * 0.075);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x - 1, y - 1 + base * 0.5);
    ctx.lineTo(x + reach, y + h / 2);
    ctx.lineTo(x - 1, y + h + 1 - base * 0.5);
    ctx.closePath();
    ctx.fill();
  });
  ctx.restore();
}

function makePrideGradient(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0.0, '#e40303');
  g.addColorStop(0.18, '#ff8c00');
  g.addColorStop(0.34, '#ffed00');
  g.addColorStop(0.52, '#00c853');
  g.addColorStop(0.68, '#5bcefa');
  g.addColorStop(0.84, '#7b5cff');
  g.addColorStop(1.0, '#f582b8');
  return g;
}

export interface ShareCardInput {
  fenAfter: string;
  moveNumber: number;
  color: 'white' | 'black';
  san: string;
  fromSq: string;
  toSq: string;
  cls: 'genius' | 'brilliant';
  orientation?: 'white' | 'black';
  evalLabel?: string | null;
  rarityLabel?: string | null;
  rarityTitle?: string | null;
  modeLabel?: string | null;
  playersLine?: string | null;
  subtitle?: string | null;
  theme?: ShareCardTheme;
}

const PIECE_URIS: Record<string, string> = {};
for (const m of cburnettCss.matchAll(
  /piece\.(pawn|knight|bishop|rook|queen|king)\.(white|black)\s*\{\s*background-image:\s*url\(['"](data:image\/svg\+xml;base64,[^'"]+)['"]\)/g,
)) {
  const typeMap: Record<string, string> = {
    pawn: 'p',
    knight: 'n',
    bishop: 'b',
    rook: 'r',
    queen: 'q',
    king: 'k',
  };
  const key = `${m[2] === 'white' ? 'w' : 'b'}${typeMap[m[1]]}`;
  PIECE_URIS[key] = m[3];
}

const imgCache = new Map<string, Promise<HTMLImageElement>>();

function loadPieceImage(key: string): Promise<HTMLImageElement | null> {
  const uri = PIECE_URIS[key];
  if (!uri) return Promise.resolve(null);
  let p = imgCache.get(key);
  if (!p) {
    p = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = uri;
    });
    imgCache.set(key, p);
  }
  return p.catch(() => null);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCrown(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 24;
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(5, 17);
  ctx.lineTo(19, 17);
  ctx.lineTo(19, 19);
  ctx.lineTo(5, 19);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(5, 15);
  ctx.lineTo(3.5, 7);
  ctx.lineTo(8, 10.5);
  ctx.lineTo(12, 5);
  ctx.lineTo(16, 10.5);
  ctx.lineTo(20.5, 7);
  ctx.lineTo(19, 15);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawBadgeVector(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  cls: 'genius' | 'brilliant',
  ringColor: string | null,
) {
  ctx.save();
  const fill = cls === 'genius' ? '#7c3aed' : '#0f9b94';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();

  if (ringColor) {
    ctx.lineWidth = Math.max(2, radius * 0.11);
    ctx.strokeStyle = ringColor;
    ctx.stroke();
  }

  // Crisp geometric exclamation marks (scaled from 24x24 viewBox)
  ctx.translate(cx, cy);
  const sc = radius / 12;
  ctx.scale(sc, sc);
  ctx.transform(1, 0, Math.tan((-8 * Math.PI) / 180), 1, 0, 0);
  ctx.fillStyle = '#ffffff';

  const xs = cls === 'genius' ? [-5.0, 0, 5.0] : [-2.85, 2.85];
  for (const x of xs) {
    // Tapered stem with rounded caps
    ctx.beginPath();
    ctx.arc(x, -4.95, 1.2, Math.PI, 0, false);
    ctx.lineTo(x + 0.78, 1.2);
    ctx.arc(x, 1.2, 0.78, 0, Math.PI, false);
    ctx.closePath();
    ctx.fill();

    // Dot
    ctx.beginPath();
    ctx.arc(x, 4.9, 1.22, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function sqToCoords(sq: string, orientation: 'white' | 'black'): [number, number] | null {
  const f = 'abcdefgh'.indexOf(sq[0]);
  const r = parseInt(sq[1], 10) - 1;
  if (f < 0 || Number.isNaN(r) || r < 0 || r > 7) return null;
  const col = orientation === 'white' ? f : 7 - f;
  const row = orientation === 'white' ? 7 - r : r;
  return [col, row];
}

export async function renderShareCardCanvas(
  canvas: HTMLCanvasElement,
  input: ShareCardInput,
): Promise<void> {
  const W = 1080;
  const H = 1350;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isGenius = input.cls === 'genius';
  const isPride = input.theme === 'pride';
  const theme = input.theme ?? 'obsidian';
  const p =
    theme === 'ivory'
      ? {
          bg: '#f4efe6',
          panel: '#fbf8f2',
          border: '#d6cebf',
          borderStrong: isGenius ? 'rgba(109,40,217,0.48)' : 'rgba(13,140,134,0.46)',
          text: '#171512',
          muted: '#5f594f',
          dim: '#837b6f',
          brand: '#996f1d',
          accent: isGenius ? '#6d28d9' : '#0d8c86',
          accentSolid: isGenius ? '#7c3aed' : '#0f9b94',
          lightSq: '#eee8da',
          darkSq: '#7c9375',
          hlFrom: isGenius ? 'rgba(124,58,237,0.20)' : 'rgba(13,140,134,0.20)',
          hlTo: isGenius ? 'rgba(124,58,237,0.38)' : 'rgba(13,140,134,0.36)',
          coordLight: '#5a6b54',
          coordDark: '#efeadd',
        }
      : theme === 'pride'
      ? {
          bg: '#120f1c',
          panel: '#191426',
          border: '#3b3154',
          borderStrong: '#5bcefa',
          text: '#fff9fc',
          muted: '#cbbcd9',
          dim: '#9a89ae',
          brand: '#ffed00',
          accent: '#f5a9b8',
          accentSolid: isGenius ? '#7c3aed' : '#0f9b94',
          lightSq: '#d8d0e8',
          darkSq: '#5d4a82',
          hlFrom: 'rgba(91,206,250,0.36)',
          hlTo: 'rgba(245,169,184,0.52)',
          coordLight: '#49386b',
          coordDark: '#e9e2f5',
        }
      : {
          bg: '#11100f',
          panel: '#1a1816',
          border: '#322f2a',
          borderStrong: isGenius ? 'rgba(168,100,255,0.52)' : 'rgba(38,208,200,0.48)',
          text: '#f5f1e9',
          muted: '#a8a092',
          dim: '#7a7367',
          brand: '#dcb360',
          accent: isGenius ? '#a864ff' : '#26d0c8',
          accentSolid: isGenius ? '#7c3aed' : '#0f9b94',
          lightSq: '#b9c2c9',
          darkSq: '#5d6e7b',
          hlFrom: isGenius ? 'rgba(168,100,255,0.28)' : 'rgba(38,208,200,0.26)',
          hlTo: isGenius ? 'rgba(168,100,255,0.46)' : 'rgba(38,208,200,0.42)',
          coordLight: '#495863',
          coordDark: '#cfd6dc',
        };

  const fontSans = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";

  // 1. Flat editorial canvas background + double hairline architectural frame
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, W, H);

  roundRect(ctx, 28, 28, W - 56, H - 56, 28);
  ctx.fillStyle = p.panel;
  ctx.fill();
  ctx.lineWidth = isPride ? 5 : 1.5;
  ctx.strokeStyle = isPride ? makePrideGradient(ctx, 28, 28, W - 28, H - 28) : p.border;
  ctx.stroke();

  // Subtle corner accent ticks
  const tick = 22;
  const pad = 46;
  ctx.lineWidth = 3.5;
  const drawTick = (pts: Array<[number, number]>, color: string) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.stroke();
  };
  drawTick([[pad, pad + tick], [pad, pad], [pad + tick, pad]], isPride ? '#e40303' : p.accent);
  drawTick([[W - pad - tick, pad], [W - pad, pad], [W - pad, pad + tick]], isPride ? '#ffed00' : p.accent);
  drawTick([[pad, H - pad - tick], [pad, H - pad], [pad + tick, H - pad]], isPride ? '#5bcefa' : p.accent);
  drawTick([[W - pad - tick, H - pad], [W - pad, H - pad], [W - pad, H - pad - tick]], isPride ? '#f582b8' : p.accent);

  // 2. Top brand bar
  const M = 84;
  drawCrown(ctx, M, 62, 28, p.brand);
  ctx.fillStyle = p.text;
  ctx.font = `700 22px ${fontSans}`;
  ctx.textBaseline = 'middle';
  ctx.fillText('CHESS ULTRA', M + 38, 77);
  if (isPride) {
    drawProgressPrideFlag(ctx, M + 200, 64, 38, 24);
  }

  // Domain pill
  const domain = 'chessfor.smartfools.in';
  ctx.font = `600 17px ${fontSans}`;
  const domW = ctx.measureText(domain).width + 28;
  roundRect(ctx, W - M - domW, 58, domW, 38, 19);
  ctx.fillStyle = p.bg;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.border;
  ctx.stroke();
  ctx.fillStyle = p.muted;
  ctx.fillText(domain, W - M - domW + 14, 78);

  // Divider (full Progress Pride ribbon on Pride theme!)
  if (isPride) {
    const barY = 111;
    const fullW = W - M * 2;
    ctx.save();
    roundRect(ctx, M, barY, fullW, 6, 3);
    ctx.clip();
    const stripeCols = [...PRIDE_SPECTRUM, '#5bcefa', '#f5a9b8'];
    const sw = fullW / stripeCols.length;
    stripeCols.forEach((col, i) => {
      ctx.fillStyle = col;
      ctx.fillRect(M + i * sw, barY, sw + 0.6, 6);
    });
    ctx.restore();
  } else {
    ctx.strokeStyle = p.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M, 114);
    ctx.lineTo(W - M, 114);
    ctx.stroke();
  }

  // 3. Hero classification header
  drawBadgeVector(ctx, M + 44, 186, 44, input.cls, isPride ? '#ffffff' : null);

  const label = isPride
    ? `${isGenius ? 'GENIUS MOVE' : 'BRILLIANT MOVE'}  ·  PRIDE EDITION`
    : isGenius
    ? 'GENIUS MOVE'
    : 'BRILLIANT MOVE';
  const tagline = isGenius
    ? "A sacrifice that's very hard to spot."
    : 'A strong sacrifice that pays off.';
  const moveStr = `${input.moveNumber}${input.color === 'white' ? '.' : '...'} ${input.san}`;

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = isPride ? makePrideGradient(ctx, M + 108, 140, M + 560, 160) : p.accent;
  ctx.font = `700 18px ${fontSans}`;
  ctx.fillText(label, M + 108, 158);

  ctx.fillStyle = p.text;
  ctx.font = `800 58px ${fontSans}`;
  ctx.fillText(moveStr, M + 108, 212);

  ctx.fillStyle = p.muted;
  ctx.font = `500 20px ${fontSans}`;
  ctx.fillText(tagline, M + 108, 240);

  // 4. Crisp 8x8 chessboard
  const boardSize = 840;
  const bx = (W - boardSize) / 2;
  const by = 276;
  const sqSize = boardSize / 8;
  const orientation = input.orientation ?? input.color;

  // Board frame
  roundRect(ctx, bx - 6, by - 6, boardSize + 12, boardSize + 12, 18);
  ctx.fillStyle = p.bg;
  ctx.fill();
  ctx.lineWidth = isPride ? 5 : 2;
  ctx.strokeStyle = isPride ? makePrideGradient(ctx, bx, by, bx + boardSize, by + boardSize) : p.borderStrong;
  ctx.stroke();

  ctx.save();
  roundRect(ctx, bx, by, boardSize, boardSize, 12);
  ctx.clip();

  const fromC = sqToCoords(input.fromSq, orientation);
  const toC = sqToCoords(input.toSq, orientation);

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const isLight = (row + col) % 2 === 0;
      ctx.fillStyle = isLight ? p.lightSq : p.darkSq;
      ctx.fillRect(bx + col * sqSize, by + row * sqSize, sqSize, sqSize);

      if (fromC && fromC[0] === col && fromC[1] === row) {
        ctx.fillStyle = p.hlFrom;
        ctx.fillRect(bx + col * sqSize, by + row * sqSize, sqSize, sqSize);
      }
      if (toC && toC[0] === col && toC[1] === row) {
        ctx.fillStyle = p.hlTo;
        ctx.fillRect(bx + col * sqSize, by + row * sqSize, sqSize, sqSize);
      }
    }
  }

  // Coordinates
  ctx.font = `700 13px ${fontSans}`;
  ctx.textBaseline = 'top';
  for (let row = 0; row < 8; row++) {
    const rankLabel = orientation === 'white' ? String(8 - row) : String(row + 1);
    const isLight = row % 2 === 0;
    ctx.fillStyle = isLight ? p.coordLight : p.coordDark;
    ctx.fillText(rankLabel, bx + 6, by + row * sqSize + 5);
  }
  ctx.textBaseline = 'bottom';
  for (let col = 0; col < 8; col++) {
    const fileLabel = orientation === 'white' ? 'abcdefgh'[col] : 'hgfedcba'[col];
    const isLight = (7 + col) % 2 === 0;
    ctx.fillStyle = isLight ? p.coordLight : p.coordDark;
    const w = ctx.measureText(fileLabel).width;
    ctx.fillText(fileLabel, bx + (col + 1) * sqSize - w - 6, by + boardSize - 5);
  }

  // Origin-to-destination move line beneath pieces
  if (fromC && toC) {
    const x1 = bx + (fromC[0] + 0.5) * sqSize;
    const y1 = by + (fromC[1] + 0.5) * sqSize;
    const x2 = bx + (toC[0] + 0.5) * sqSize;
    const y2 = by + (toC[1] + 0.5) * sqSize;
    ctx.save();
    ctx.strokeStyle = isPride ? makePrideGradient(ctx, x1, y1, x2, y2) : p.accent;
    ctx.globalAlpha = isPride ? 0.9 : 0.65;
    ctx.lineWidth = isPride ? 9 : 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  // Draw pieces using chessground's authentic Cburnett SVG sprites
  const ch = new Chess(input.fenAfter);
  const board = ch.board();
  const tasks: Array<Promise<void>> = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (!piece) continue;
      const drawCol = orientation === 'white' ? c : 7 - c;
      const drawRow = orientation === 'white' ? r : 7 - r;
      const key = `${piece.color}${piece.type}`;
      tasks.push(
        loadPieceImage(key).then((img) => {
          if (!img) return;
          const padPx = 4;
          ctx.drawImage(
            img,
            bx + drawCol * sqSize + padPx,
            by + drawRow * sqSize + padPx,
            sqSize - padPx * 2,
            sqSize - padPx * 2,
          );
        }),
      );
    }
  }
  await Promise.all(tasks);
  ctx.restore();

  // Floating destination classification badge (rendered outside clip so edge files never clip!)
  if (toC) {
    const badgeR = 26;
    const rawCx = bx + (toC[0] + 0.84) * sqSize;
    const rawCy = by + (toC[1] + 0.16) * sqSize;
    const clampedCx = Math.max(bx + badgeR - 2, Math.min(bx + boardSize - badgeR + 2, rawCx));
    const clampedCy = Math.max(by + badgeR - 2, Math.min(by + boardSize - badgeR + 2, rawCy));
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    drawBadgeVector(ctx, clampedCx, clampedCy, badgeR, input.cls, '#ffffff');
    ctx.restore();
  }

  // 5. Three-column editorial stat strip
  const sy = 1146;
  const sh = 82;
  roundRect(ctx, bx, sy, boardSize, sh, 14);
  ctx.fillStyle = p.bg;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.border;
  ctx.stroke();

  const stats: Array<[string, string]> = [
    ['EVAL', input.evalLabel || 'Winning'],
    [input.rarityTitle || 'RARITY', input.rarityLabel || (isGenius ? 'Hard to spot' : 'Sound sacrifice')],
    ['SOURCE', input.modeLabel || 'Chess Ultra'],
  ];

  const colW = boardSize / 3;
  stats.forEach(([k, v], i) => {
    const cx = bx + colW * i + colW / 2;
    if (i > 0) {
      ctx.strokeStyle = p.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx + colW * i, sy + 16);
      ctx.lineTo(bx + colW * i, sy + sh - 16);
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = p.dim;
    ctx.font = `700 13px ${fontSans}`;
    ctx.fillText(k.toUpperCase(), cx, sy + 27);
    ctx.fillStyle = i === 1 ? p.accent : p.text;
    ctx.font = `700 22px ${fontSans}`;
    ctx.fillText(v.slice(0, 22), cx, sy + 56);
  });
  ctx.textAlign = 'left';

  // 6. Footer matchup + tagline
  const fy = 1272;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = p.text;
  ctx.font = `700 21px ${fontSans}`;
  ctx.fillText((input.playersLine || 'Analyzed on Chess Ultra').slice(0, 44), bx, fy);

  if (input.subtitle) {
    ctx.fillStyle = p.muted;
    ctx.font = `500 16px ${fontSans}`;
    ctx.fillText(input.subtitle.slice(0, 56), bx, fy + 26);
  }

  // Right callout
  const cta = 'Analyze your games free';
  ctx.font = `600 16px ${fontSans}`;
  const ctaW = ctx.measureText(cta).width;
  ctx.fillStyle = p.brand;
  ctx.fillText(cta, bx + boardSize - ctaW, fy + 4);
}
