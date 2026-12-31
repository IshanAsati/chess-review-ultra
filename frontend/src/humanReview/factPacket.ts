import { CLASSIFICATION_LABELS, MOVE_SYMBOL } from './evalMath';
import type { FactPacket, MotifTag, MoveClassification } from './types';

const ERROR_CLASSES: MoveClassification[] = [
  'inaccuracy',
  'mistake',
  'blunder',
  'missed_tactic',
];

const round4 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10000) / 10000;
};

export type FactPacketInput = FactPacket;

/** Strict JSON-serializable fact packet. Never contains NaN/undefined. */
export function buildFactPacket(input: FactPacketInput): FactPacket {
  const motifs: MotifTag[] = [];
  for (const m of input.motifs) {
    if (!motifs.includes(m)) motifs.push(m);
  }
  return {
    ply: input.ply,
    moveNumber: input.moveNumber,
    playerElo: Number.isFinite(input.playerElo) ? input.playerElo : 1200,
    playerColor: input.playerColor,
    phase: input.phase,
    playedMove: input.playedMove,
    humanBestMove: input.humanBestMove ?? null,
    engineBestMove: input.engineBestMove ?? null,
    deltaEP: round4(input.deltaEP),
    difficulty: round4(input.difficulty),
    sharpness: round4(input.sharpness),
    classification: input.classification,
    motifs,
    refutationPV: input.refutationPV.filter((s) => typeof s === 'string').slice(0, 5),
  };
}

const fmtEP = (n: number): string => (Number.isFinite(n) ? Math.max(0, n) : 0).toFixed(2);

function joinClauses(clauses: string[]): string {
  if (clauses.length === 0) return '';
  if (clauses.length === 1) return clauses[0];
  if (clauses.length === 2) return `${clauses[0]} and ${clauses[1]}`;
  return `${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}`;
}

function goodMotifPhrases(motifs: Set<MotifTag>): string[] {
  const out: string[] = [];
  if (motifs.has('fork')) out.push('a fork appears');
  if (motifs.has('pin')) out.push('a pin appears');
  if (motifs.has('skewer')) out.push('a skewer appears');
  if (motifs.has('discovered_attack')) out.push('a discovered attack opens up');
  if (motifs.has('back_rank_threat')) out.push('a back-rank threat appears');
  if (motifs.has('overloaded_defender')) out.push('an overloaded defender appears');
  if (motifs.has('sacrifice')) out.push('it gives up material');
  return out;
}

function errorMotifPhrases(motifs: Set<MotifTag>): string[] {
  const out: string[] = [];
  if (motifs.has('hanging_piece')) out.push('a piece is left hanging');
  if (motifs.has('fork')) out.push('a fork appears');
  if (motifs.has('pin')) out.push('a pin appears');
  if (motifs.has('skewer')) out.push('a skewer appears');
  if (motifs.has('discovered_attack')) out.push('a discovered attack opens up');
  if (motifs.has('back_rank_threat')) out.push('the back rank is exposed');
  if (motifs.has('overloaded_defender')) out.push('a defender is overloaded');
  if (motifs.has('sacrifice')) out.push('material is given up');
  return out;
}

/**
 * Deterministic template verbalizer. Builds exactly one concise sentence using
 * only fields that exist in the Fact Packet; it never invents moves or claims.
 */
export function verbalizeFactPacket(p: FactPacket): string {
  const motifs = new Set(p.motifs);
  const symbol = MOVE_SYMBOL[p.classification] ?? '';
  const label = (CLASSIFICATION_LABELS[p.classification]?.label ?? p.classification).toLowerCase();
  const best = p.humanBestMove ?? p.engineBestMove;
  const reply = p.refutationPV[0] ?? null;
  const isError = ERROR_CLASSES.includes(p.classification);

  if (motifs.has('checkmate')) {
    return `${p.playedMove} is checkmate — the king has no legal escape.`;
  }

  if (motifs.has('missed_mate')) {
    const mateMove = p.engineBestMove;
    const kept =
      mateMove && mateMove !== p.playedMove ? ` and ${mateMove} kept the forced mate` : '';
    return `Missed forced mate: ${p.playedMove}${symbol} loses ${fmtEP(p.deltaEP)} expected points${kept}.`;
  }

  if (p.classification === 'missed_tactic') {
    const clauses = errorMotifPhrases(motifs).slice(0, 2);
    if (best && best !== p.playedMove) clauses.push(`${best} was the move to play`);
    if (reply) clauses.push(`the best reply starts with ${reply}`);
    return `Missed tactic: ${p.playedMove}${symbol} loses ${fmtEP(p.deltaEP)} expected points${clauses.length ? ` — ${joinClauses(clauses)}` : ''}.`;
  }

  if (isError) {
    const clauses = errorMotifPhrases(motifs).slice(0, 2);
    if (best && best !== p.playedMove) clauses.push(`${best} was the best move`);
    if (reply) clauses.push(`the refutation starts with ${reply}`);
    return `${p.playedMove}${symbol} is a ${label} and loses ${fmtEP(p.deltaEP)} expected points${clauses.length ? ` — ${joinClauses(clauses)}` : ''}.`;
  }

  const phrases = goodMotifPhrases(motifs).slice(0, 2);
  const motifClause = phrases.length ? ` — ${joinClauses(phrases)}` : '';
  const sharpClause = p.sharpness >= 0.12 ? `, sharpness ${p.sharpness.toFixed(2)}` : '';
  return `${p.playedMove} is a ${label} move (ΔEP ${fmtEP(p.deltaEP)}${sharpClause})${motifClause}.`;
}

export function serializeFactPacket(p: FactPacket): string {
  return JSON.stringify(p);
}

export interface EnhancementOptions {
  endpoint?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Optional async hook: sends the strict Fact Packet to the LLM proxy route.
 * Falls back to the deterministic template on any error or timeout, or when
 * the server response is not explicitly marked as LLM-generated.
 */
export async function enhanceCoachText(
  packet: FactPacket,
  options: EnhancementOptions = {},
): Promise<{ text: string; source: 'llm' | 'template' }> {
  const template = verbalizeFactPacket(packet);
  const endpoint = options.endpoint ?? '/api/human-review-coach';
  const timeoutMs = options.timeoutMs ?? 4500;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ packet }),
      signal: controller.signal,
    });
    if (!res.ok) return { text: template, source: 'template' };
    const data: unknown = await res.json();
    if (
      data &&
      typeof data === 'object' &&
      'text' in data &&
      'source' in data &&
      (data as { source: unknown }).source === 'llm' &&
      typeof (data as { text: unknown }).text === 'string' &&
      (data as { text: string }).text.trim().length > 0
    ) {
      return { text: (data as { text: string }).text.trim(), source: 'llm' };
    }
    return { text: template, source: 'template' };
  } catch {
    return { text: template, source: 'template' };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
