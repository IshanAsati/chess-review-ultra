export type Color = 'w' | 'b';

export type Square = string;

/** A UCI score plus optional Stockfish WDL (per-mille, side-to-move perspective). */
export interface RawScore {
  type: 'cp' | 'mate';
  value: number;
  wdl?: [number, number, number];
}

export interface EngineLine {
  multipv: number;
  uci: string;
  pvUci: string[];
  score: RawScore;
  depth?: number;
  nodes?: number;
}

export interface EngineAnalysis {
  fen: string;
  sideToMove: Color;
  lines: EngineLine[];
  nodes?: number;
  terminal?: 'checkmate' | 'stalemate' | 'draw' | null;
}

export type MoveClassification =
  | 'genius'
  | 'brilliant'
  | 'great'
  | 'practical_best'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'missed_tactic';

export type MotifTag =
  | 'hanging_piece'
  | 'fork'
  | 'pin'
  | 'skewer'
  | 'discovered_attack'
  | 'back_rank_threat'
  | 'overloaded_defender'
  | 'missed_mate'
  | 'checkmate'
  | 'sacrifice';

export interface MotifHit {
  type: MotifTag;
  /** Structured geometry: attacker / pinned / target or forker / target squares. */
  squares: Square[];
  /** The side the motif belongs to (attacker or defender). */
  side: Color;
  uci?: string;
}

export interface MoveRef {
  uci: string;
  san: string;
  from: Square;
  to: Square;
  promotion?: string;
  piece?: string;
  captured?: string;
}

export type Phase = 'opening' | 'middlegame' | 'endgame';

export type PolicySource = 'webgpu' | 'wasm' | 'heuristic-fallback' | 'none';

export interface PolicyResult {
  probabilities: Record<string, number>;
  source: PolicySource;
  modelLabel?: string;
  wdl?: { loss: number; draw: number; win: number };
}

export interface FactPacket {
  ply: number;
  moveNumber: number;
  playerElo: number;
  playerColor: Color;
  phase: Phase;
  playedMove: string;
  humanBestMove: string | null;
  engineBestMove: string | null;
  deltaEP: number;
  difficulty: number;
  sharpness: number;
  classification: MoveClassification;
  motifs: MotifTag[];
  refutationPV: string[];
}

export interface PlyReport {
  ply: number;
  moveNumber: number;
  color: Color;
  playerColor: Color;
  isPlayerMove: boolean;
  isBook: boolean;
  openingEco?: string | null;
  openingName?: string | null;
  phase: Phase;
  fenBefore: string;
  fenAfter: string;
  played: MoveRef;
  engineBefore: EngineAnalysis;
  engineAfter: EngineAnalysis;
  policy: PolicyResult;
  epBefore: number;
  epAfter: number;
  deltaEP: number;
  sharpness: number;
  difficulty: number;
  engineBestMove: MoveRef | null;
  humanBestMove: MoveRef | null;
  classification: MoveClassification;
  motifs: MotifTag[];
  motifHits: MotifHit[];
  refutationPV: string[];
  refutationUci: string[];
  factPacket: FactPacket;
  coachText: string;
  pass: 1 | 2;
  critical: boolean;
  missedTactic: boolean;
  opponentBlunderedPrevious: boolean;
  inaccuracies: string[];
}
