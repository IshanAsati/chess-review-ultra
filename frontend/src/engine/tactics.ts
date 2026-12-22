// Browser-native tactical analyzer (SEE sacrifice detection, material & motifs) using chess.js.

import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { SacrificeInfo } from '../types';

const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const STARTING_COUNTS: Record<'p' | 'n' | 'b' | 'r' | 'q', number> = {
  p: 8,
  n: 2,
  b: 2,
  r: 2,
  q: 1,
};

const TYPE_ORDER: Array<'q' | 'r' | 'b' | 'n' | 'p'> = ['q', 'r', 'b', 'n', 'p'];
const FILES = 'abcdefgh';

function sqCoords(sq: string): [number, number] {
  return [FILES.indexOf(sq[0]), parseInt(sq[1], 10) - 1];
}

function coordsToSq(f: number, r: number): Square | null {
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return `${FILES[f]}${r + 1}` as Square;
}

export function computeMaterialAndCaptures(fen: string): {
  materialDiffWhite: number;
  capturedByWhite: string[];
  capturedByBlack: string[];
} {
  const ch = new Chess(fen);
  let wMat = 0;
  let bMat = 0;
  const wCounts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  const bCounts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };

  for (const row of ch.board()) {
    for (const p of row) {
      if (!p || p.type === 'k') continue;
      if (p.color === 'w') {
        wMat += PIECE_VALUES[p.type];
        wCounts[p.type]++;
      } else {
        bMat += PIECE_VALUES[p.type];
        bCounts[p.type]++;
      }
    }
  }

  const capturedByWhite: string[] = [];
  const capturedByBlack: string[] = [];
  for (const pt of TYPE_ORDER) {
    for (let i = 0; i < Math.max(0, STARTING_COUNTS[pt] - bCounts[pt]); i++) capturedByWhite.push(pt);
    for (let i = 0; i < Math.max(0, STARTING_COUNTS[pt] - wCounts[pt]); i++) capturedByBlack.push(pt);
  }
  return { materialDiffWhite: wMat - bMat, capturedByWhite, capturedByBlack };
}

export function staticExchangeEval(fen: string, targetSq: Square): number {
  const b = new Chess(fen);
  const target = b.get(targetSq);
  if (!target || target.color === b.turn()) return 0;

  const gains: number[] = [];
  for (let step = 0; step < 16; step++) {
    const legalCaps = b
      .moves({ verbose: true })
      .filter((m) => m.to === targetSq && (m.captured !== undefined || m.flags.includes('e')));
    if (legalCaps.length === 0) break;

    legalCaps.sort((m1, m2) => PIECE_VALUES[m1.piece] - PIECE_VALUES[m2.piece]);
    const mv = legalCaps[0];
    const victim = b.get(targetSq);
    if (!victim) break;

    let gain = PIECE_VALUES[victim.type];
    if (mv.promotion === 'q') gain += 8;
    gains.push(gain);
    b.move(mv);
    if (victim.type === 'k') break;
  }

  if (gains.length === 0) return 0;
  for (let i = gains.length - 2; i >= 0; i--) {
    gains[i] = gains[i] - Math.max(0, gains[i + 1]);
  }
  return gains[0];
}

export function isSimpleRecapture(fenBefore: string, uci: string, prevUci: string | null): boolean {
  if (!prevUci || uci.slice(2, 4) !== prevUci.slice(2, 4)) return false;
  const ch = new Chess(fenBefore);
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  if (!ch.get(to)) return false;
  try {
    ch.move({ from, to, promotion: uci[4] || undefined });
    return staticExchangeEval(ch.fen(), to) <= 0;
  } catch {
    return false;
  }
}

export function detectSacrificeOffer(fenBefore: string, uci: string, allowPawnSac = false): SacrificeInfo | null {
  const bBefore = new Chess(fenBefore);
  const mover: Color = bBefore.turn();
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const movedPiece = bBefore.get(from);
  if (!movedPiece) return null;

  let mv: Move;
  try {
    mv = bBefore.move({ from, to, promotion: uci[4] || undefined });
  } catch {
    return null;
  }
  const capturedVal = mv.captured ? PIECE_VALUES[mv.captured] : 0;
  if (bBefore.isCheckmate() || bBefore.isStalemate()) return null;

  const fenAfter = bBefore.fen();
  const minVal = allowPawnSac ? 1 : 3;
  const oppCaps = bBefore.moves({ verbose: true }).filter((m) => m.captured !== undefined || m.flags.includes('e'));
  if (oppCaps.length === 0) return null;

  const byTarget = new Map<Square, Move[]>();
  for (const cm of oppCaps) {
    const arr = byTarget.get(cm.to) || [];
    arr.push(cm);
    byTarget.set(cm.to, arr);
  }

  const candidates: SacrificeInfo[] = [];
  for (const [sq, caps] of byTarget.entries()) {
    const piece = bBefore.get(sq);
    if (!piece || piece.color !== mover || piece.type === 'k') continue;
    const pVal = PIECE_VALUES[piece.type];
    if (pVal < minVal) continue;

    caps.sort((a, b) => PIECE_VALUES[a.piece] - PIECE_VALUES[b.piece]);
    const bestCap = caps[0];
    const seeAfter = staticExchangeEval(fenAfter, sq);
    const netLoss = seeAfter - capturedVal;
    if (netLoss < 1) continue;

    const isDirect = sq === to;
    const capTxt = mv.captured ? ` for a ${PIECE_NAMES[mv.captured]}` : '';
    const reason = isDirect
      ? `Offered ${PIECE_NAMES[piece.type]} on ${sq}${capTxt} (net -${netLoss})`
      : `Left ${PIECE_NAMES[piece.type]} on ${sq} en prise${mv.captured ? ` while capturing a ${PIECE_NAMES[mv.captured]}` : ''} (net -${netLoss})`;

    candidates.push({
      piece: piece.type.toUpperCase(),
      square: sq,
      value: pVal,
      is_direct_offer: isDirect,
      is_en_prise_offer: !isDirect,
      opponent_capture_uci: `${bestCap.from}${bestCap.to}${bestCap.promotion || ''}`,
      opponent_capture_san: bestCap.san,
      see_loss: netLoss,
      accept_ep_mover: null,
      accept_depth: null,
      reason,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (b.see_loss !== a.see_loss) return b.see_loss - a.see_loss;
    if (Number(b.is_direct_offer) !== Number(a.is_direct_offer)) return Number(b.is_direct_offer) - Number(a.is_direct_offer);
    return b.value - a.value;
  });
  return candidates[0];
}

function getRayTargets(ch: Chess, sq: Square, dirs: Array<[number, number]>): Array<{ sq: Square; piece: { type: PieceSymbol; color: Color } }> {
  const [f0, r0] = sqCoords(sq);
  const out: Array<{ sq: Square; piece: { type: PieceSymbol; color: Color } }> = [];
  for (const [df, dr] of dirs) {
    let f = f0 + df;
    let r = r0 + dr;
    while (f >= 0 && f < 8 && r >= 0 && r < 8) {
      const s = coordsToSq(f, r)!;
      const p = ch.get(s);
      if (p) {
        out.push({ sq: s, piece: p });
        break;
      }
      f += df;
      r += dr;
    }
  }
  return out;
}

const ORTHO: Array<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const DIAG: Array<[number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
const KNIGHT_DIRS: Array<[number, number]> = [
  [2, 1],
  [2, -1],
  [-2, 1],
  [-2, -1],
  [1, 2],
  [1, -2],
  [-1, 2],
  [-1, -2],
];

function getPseudoAttackedSquares(ch: Chess, sq: Square): Square[] {
  const p = ch.get(sq);
  if (!p) return [];
  const [f0, r0] = sqCoords(sq);
  if (p.type === 'p') {
    const dir = p.color === 'w' ? 1 : -1;
    const res: Square[] = [];
    for (const df of [-1, 1]) {
      const s = coordsToSq(f0 + df, r0 + dir);
      if (s) res.push(s);
    }
    return res;
  }
  if (p.type === 'n') {
    return KNIGHT_DIRS.map(([df, dr]) => coordsToSq(f0 + df, r0 + dr)).filter((s): s is Square => s !== null);
  }
  if (p.type === 'k') {
    const res: Square[] = [];
    for (const df of [-1, 0, 1]) {
      for (const dr of [-1, 0, 1]) {
        if (!df && !dr) continue;
        const s = coordsToSq(f0 + df, r0 + dr);
        if (s) res.push(s);
      }
    }
    return res;
  }
  const dirs = p.type === 'r' ? ORTHO : p.type === 'b' ? DIAG : [...ORTHO, ...DIAG];
  return getRayTargets(ch, sq, dirs).map((t) => t.sq);
}

function findKingSq(ch: Chess, color: Color): Square | null {
  const b = ch.board();
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = b[r][f];
      if (p && p.color === color && p.type === 'k') return p.square;
    }
  }
  return null;
}

export function extractTacticalMotifs(fenBefore: string, uci: string): string[] {
  const motifs: string[] = [];
  const ch = new Chess(fenBefore);
  const mover = ch.turn();
  const opp: Color = mover === 'w' ? 'b' : 'w';
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const piece = ch.get(from);
  if (!piece) return motifs;

  let mv: Move;
  try {
    mv = ch.move({ from, to, promotion: uci[4] || undefined });
  } catch {
    return motifs;
  }

  if (ch.isCheckmate()) {
    motifs.push('checkmate');
    const kSq = findKingSq(ch, opp);
    if (kSq && (kSq[1] === '1' || kSq[1] === '8')) {
      const [kf] = sqCoords(kSq);
      const escRank = kSq[1] === '1' ? 1 : 6;
      let blockers = 0;
      for (const df of [-1, 0, 1]) {
        const s = coordsToSq(kf + df, escRank);
        const bp = s ? ch.get(s) : null;
        if (bp && bp.color === opp && bp.type === 'p') blockers++;
      }
      if (blockers >= 2) motifs.push('back_rank_mate');
    }
    return motifs;
  }
  if (ch.isStalemate()) {
    motifs.push('stalemate');
    return motifs;
  }
  if (mv.promotion) motifs.push(`promotion_${PIECE_NAMES[mv.promotion]}`);
  if (mv.flags.includes('k') || mv.flags.includes('q')) motifs.push('castling');

  if (ch.inCheck()) {
    const oppKing = findKingSq(ch, opp);
    if (oppKing) {
      let checkerCount = 0;
      let directCheck = false;
      const b = ch.board();
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = b[r][f];
          if (!p || p.color !== mover) continue;
          if (getPseudoAttackedSquares(ch, p.square).includes(oppKing)) {
            checkerCount++;
            if (p.square === to) directCheck = true;
          }
        }
      }
      if (checkerCount >= 2) motifs.push('double_check');
      else if (directCheck) motifs.push('check');
      else motifs.push('discovered_check');
    } else {
      motifs.push('check');
    }
  }

  // Fork
  const movedAfter = ch.get(to);
  if (movedAfter) {
    const targets: string[] = [];
    for (const tSq of getPseudoAttackedSquares(ch, to)) {
      const tp = ch.get(tSq);
      if (!tp || tp.color !== opp) continue;
      if (tp.type === 'k') targets.push('king');
      else if (PIECE_VALUES[tp.type] >= 3) {
        const defended = ch.isAttacked(tSq, opp);
        if (PIECE_VALUES[tp.type] > PIECE_VALUES[movedAfter.type] || !defended) {
          targets.push(PIECE_NAMES[tp.type]);
        }
      }
    }
    if (targets.length >= 2 && (targets.includes('king') || targets.includes('queen') || targets.includes('rook'))) {
      motifs.push('fork');
    }
  }

  // Pin: enemy non-pawn/non-king piece newly pinned to enemy king along an attack ray
  const oppK = findKingSq(ch, opp);
  if (oppK) {
    const prevBoard = new Chess(fenBefore);
    const isSqPinned = (boardObj: Chess, sq: Square, targetColor: Color, kingSq: Square): boolean => {
      const [kf, kr] = sqCoords(kingSq);
      const [sf, sr] = sqCoords(sq);
      const df = sf - kf;
      const dr = sr - kr;
      if (df !== 0 && dr !== 0 && Math.abs(df) !== Math.abs(dr)) return false;
      const stepF = Math.sign(df);
      const stepR = Math.sign(dr);
      // Between king and piece must be empty
      let cf = kf + stepF;
      let cr = kr + stepR;
      while (cf !== sf || cr !== sr) {
        if (boardObj.get(coordsToSq(cf, cr)!)) return false;
        cf += stepF;
        cr += stepR;
      }
      // Behind piece along same ray must be an enemy slider matching direction
      cf = sf + stepF;
      cr = sr + stepR;
      const enemyColor: Color = targetColor === 'w' ? 'b' : 'w';
      const isDiag = stepF !== 0 && stepR !== 0;
      while (cf >= 0 && cf < 8 && cr >= 0 && cr < 8) {
        const hit = boardObj.get(coordsToSq(cf, cr)!);
        if (hit) {
          if (hit.color !== enemyColor) return false;
          if (hit.type === 'q') return true;
          return isDiag ? hit.type === 'b' : hit.type === 'r';
        }
        cf += stepF;
        cr += stepR;
      }
      return false;
    };
    const bAfter = ch.board();
    outerPin: for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = bAfter[r][f];
        if (!p || p.color !== opp || p.type === 'k' || p.type === 'p') continue;
        if (isSqPinned(ch, p.square, opp, oppK) && !isSqPinned(prevBoard, p.square, opp, oppK)) {
          motifs.push('pin');
          break outerPin;
        }
      }
    }
  }

  // Skewer
  if (movedAfter && (movedAfter.type === 'b' || movedAfter.type === 'r' || movedAfter.type === 'q')) {
    const dirs = movedAfter.type === 'r' ? ORTHO : movedAfter.type === 'b' ? DIAG : [...ORTHO, ...DIAG];
    for (const hit of getRayTargets(ch, to, dirs)) {
      if (hit.piece.color === opp && (hit.piece.type === 'k' || hit.piece.type === 'q')) {
        const [f0, r0] = sqCoords(to);
        const [f1, r1] = sqCoords(hit.sq);
        const df = Math.sign(f1 - f0);
        const dr = Math.sign(r1 - r0);
        let cf = f1 + df;
        let cr = r1 + dr;
        while (cf >= 0 && cf < 8 && cr >= 0 && cr < 8) {
          const behind = ch.get(coordsToSq(cf, cr)!);
          if (behind) {
            if (
              behind.color === opp &&
              PIECE_VALUES[behind.type] >= 3 &&
              PIECE_VALUES[behind.type] < PIECE_VALUES[hit.piece.type]
            ) {
              motifs.push('skewer');
            }
            break;
          }
          cf += df;
          cr += dr;
        }
      }
    }
  }

  if (mv.captured) {
    motifs.push(mv.flags.includes('e') ? 'en_passant' : `capture_${PIECE_NAMES[mv.captured]}`);
  }

  if (movedAfter && PIECE_VALUES[movedAfter.type] >= 3) {
    if (!ch.isAttacked(to, mover) && ch.isAttacked(to, opp)) {
      motifs.push(`leaves_${PIECE_NAMES[movedAfter.type]}_hanging`);
    }
  }

  return motifs;
}

/** True when the move captures an undefended ("free") non-pawn piece or loses nothing via SEE. */
export function isFreeMaterialCapture(fenBefore: string, uci: string): boolean {
  const ch = new Chess(fenBefore);
  const to = uci.slice(2, 4) as Square;
  const victim = ch.get(to);
  if (!victim || victim.color === ch.turn()) return false;
  if (PIECE_VALUES[victim.type] < 3) return false;
  // Undefended hanging piece captured by any piece -> free material
  const opp: Color = ch.turn() === 'w' ? 'b' : 'w';
  return !ch.isAttacked(to, opp);
}

/** Conservative check: moved piece had zero safe legal squares before the move (already trapped). */
export function wasPieceAlreadyTrapped(fenBefore: string, fromSq: string): boolean {
  const ch = new Chess(fenBefore);
  const mover = ch.turn();
  const opp: Color = mover === 'w' ? 'b' : 'w';
  const piece = ch.get(fromSq as Square);
  if (!piece || piece.color !== mover || piece.type === 'p' || piece.type === 'k') return false;
  if (!ch.isAttacked(fromSq as Square, opp)) return false;
  const moves = ch.moves({ square: fromSq as Square, verbose: true });
  for (const mv of moves) {
    const test = new Chess(fenBefore);
    test.move(mv);
    const see = staticExchangeEval(test.fen(), mv.to);
    const capVal = mv.captured ? PIECE_VALUES[mv.captured] : 0;
    if (see - capVal <= 0) return false; // had at least one safe escape!
  }
  return true;
}

/** True if accepting the sacrifice allows immediate mate-in-1 or wins less than offered (poisoned). */
export function isPoisonedOffer(fenAfter: string, oppCaptureUci: string | null): boolean {
  if (!oppCaptureUci || oppCaptureUci.length < 4) return false;
  const ch = new Chess(fenAfter);
  try {
    const mv = ch.move({
      from: oppCaptureUci.slice(0, 2),
      to: oppCaptureUci.slice(2, 4),
      promotion: oppCaptureUci[4] || undefined,
    });
    if (!mv) return false;
    // Check if mover now has mate-in-1 after opponent grabs the piece
    for (const reply of ch.moves({ verbose: true })) {
      ch.move(reply);
      const mated = ch.isCheckmate();
      ch.undo();
      if (mated) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Estimate material lost (in pawn units, mover POV) vs best line using static + PV endpoints. */
export function estimateMaterialLostVsBest(
  fenBefore: string,
  playedUci: string,
  bestPvUci?: string[],
  playedPvUci?: string[]
): number {
  const chBefore = new Chess(fenBefore);
  const mover: Color = chBefore.turn();
  const sign = mover === 'w' ? 1 : -1;

  const evalLineMat = (startFen: string, pv: string[]): number => {
    const c = new Chess(startFen);
    let lastMoverSq = -1;
    let matAtMover = computeMaterialAndCaptures(startFen).materialDiffWhite * sign;
    const maxPlies = Math.min(pv.length, 6);
    for (let i = 0; i < maxPlies; i++) {
      const u = pv[i];
      if (!u || u.length < 4) break;
      try {
        const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
        if (!mv) break;
        // Stop reading on quiet position belonging to opponent (so opponent capture hasn't been left hanging!)
        if (c.turn() !== mover && i >= 1) {
          matAtMover = computeMaterialAndCaptures(c.fen()).materialDiffWhite * sign;
          lastMoverSq = i;
        }
      } catch {
        break;
      }
    }
    if (lastMoverSq === -1) return computeMaterialAndCaptures(c.fen()).materialDiffWhite * sign;
    return matAtMover;
  };

  // Immediate hanging / captured check after played move
  const afterPlayed = new Chess(fenBefore);
  try {
    afterPlayed.move({ from: playedUci.slice(0, 2), to: playedUci.slice(2, 4), promotion: playedUci[4] || undefined });
  } catch {
    return 0;
  }
  const baseMat = computeMaterialAndCaptures(fenBefore).materialDiffWhite * sign;
  const bestMat = bestPvUci && bestPvUci.length > 0 ? evalLineMat(fenBefore, bestPvUci) : baseMat;
  const playedMat =
    playedPvUci && playedPvUci.length > 0
      ? evalLineMat(afterPlayed.fen(), playedPvUci)
      : computeMaterialAndCaptures(afterPlayed.fen()).materialDiffWhite * sign;
  return Math.max(0, Math.round((bestMat - playedMat) * 10) / 10);
}
