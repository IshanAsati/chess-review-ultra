export type TrainSubTab =
  | 'repertoires'
  | 'practice'
  | 'puzzles'
  | 'tactics'
  | 'coords'
  | 'rush'
  | 'streak'
  | 'endgames'
  | 'mistakes';

export interface RepNode {
  san: string;
  uci: string;
  fen: string;
  comment: string;
  arrows?: Array<{ orig: string; dest: string; color: 'green' | 'red' | 'yellow' | 'blue' }>;
  children: RepNode[];
}

export interface RepertoireChapter {
  id: string;
  title: string;
  orientation?: 'white' | 'black';
  chapterUrl?: string;
  root: RepNode;
}

export interface Repertoire {
  id: string;
  title: string;
  eco: string;
  orientation: 'white' | 'black';
  tags: string[];
  description: string;
  source: 'lichess' | 'listudy' | 'custom' | 'eco';
  sourceUrl?: string;
  annotator?: string;
  chapters: RepertoireChapter[];
  createdAt?: number;
}

export type FsrsRating = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy

export interface SrsCardState {
  key: string; // `${repId}:${epd}:${expectedUci}`
  repId: string;
  box: number; // 0..5 Leitner mirror for compact badge display
  dueAt: number; // epoch ms
  seen: number;
  correct: number;
  lapses: number;
  streak: number;
  lastReviewedAt: number;
  // FSRS DSR fields (optional for seamless migration from legacy Leitner cards)
  stability?: number; // days until R drops to desiredRetention
  difficulty?: number; // 1..10 intrinsic hardness
  intervalDays?: number; // last scheduled interval in days
}

export interface SrsStore {
  cards: Record<string, SrsCardState>;
  dailyStreak: number;
  lastPracticeDay: string; // YYYY-MM-DD
  todayReviews: number;
  desiredRetention?: number; // 0.75..0.97 (default 0.90)
  dailyCap?: number; // 0 = unlimited, else max reviews/day target
}

// Compact tuple stored in puzzles.json / puzzles_pack.json / IndexedDB:
// [id, fen, movesUciSpaceSep, rating, themesSpaceSep]
export type PuzzleTuple = [string, string, string, number, string];

export interface PuzzleItem {
  id: string;
  fen: string;
  moves: string[]; // moves[0] is opponent's triggering move; moves[1], [3]... are player moves
  rating: number;
  themes: string[];
  source: 'lichess' | 'daily' | 'review';
  sourceUrl?: string;
  note?: string;
}

export interface LinkedAccount {
  platform: 'chesscom' | 'lichess';
  username: string;
  fetchedAt: number;
  puzzleRating: number | null;
  puzzleRd?: number | null;
  rushBest?: number | null;
  rapidRating?: number | null;
  blitzRating?: number | null;
  avatarUrl?: string | null;
}

export interface ThemeStat {
  attempts: number;
  solved: number;
}

export interface PuzzleProfile {
  account: LinkedAccount | null;
  baselineRating: number;
  rating: number;
  rd: number;
  peakRating: number;
  solved: number;
  attempted: number;
  streak: number;
  bestStreak: number;
  rushBest: number;
  streakModeBest: number;
  history: Array<{ t: number; r: number; d: number; ok: boolean; pid: string }>;
  recentIds: string[];
  bookmarks: string[];
  themeStats: Record<string, ThemeStat>;
}

export interface EndgameItem {
  id: string;
  category: string;
  title: string;
  goal: 'win' | 'draw';
  fen: string;
  orientation: 'white' | 'black';
  hint: string;
  description: string;
  sourceUrl?: string;
  annotator?: string;
  solutionUci?: string[];
  solutionSan?: string[];
}

export interface EndgameProgress {
  completed: Record<string, { stars: number; bestMoves: number; completedAt: number }>;
}

export const PUZZLE_THEME_LABELS: Record<string, string> = {
  mateIn1: 'Mate in 1',
  mateIn2: 'Mate in 2',
  mateIn3: 'Mate in 3',
  fork: 'Fork',
  pin: 'Pin',
  skewer: 'Skewer',
  discoveredAttack: 'Discovered Attack',
  doubleCheck: 'Double Check',
  deflection: 'Deflection',
  attraction: 'Attraction',
  sacrifice: 'Sacrifice',
  backRankMate: 'Back-Rank Mate',
  smotheredMate: 'Smothered Mate',
  hangingPiece: 'Hanging Piece',
  trappedPiece: 'Trapped Piece',
  quietMove: 'Quiet Move',
  intermezzo: 'Intermezzo',
  promotion: 'Promotion',
  opening: 'Opening',
  endgame: 'Endgame',
  clearance: 'Clearance',
  xRayAttack: 'X-Ray Attack',
  zugzwang: 'Zugzwang',
  crushing: 'Crushing',
  advancedPawn: 'Advanced Pawn',
  enPassant: 'En Passant',
};

export const TACTIC_MOTIFS = [
  'fork',
  'pin',
  'skewer',
  'discoveredAttack',
  'mateIn1',
  'mateIn2',
  'mateIn3',
  'backRankMate',
  'smotheredMate',
  'sacrifice',
  'deflection',
  'attraction',
  'hangingPiece',
  'trappedPiece',
  'intermezzo',
  'quietMove',
  'promotion',
  'clearance',
  'xRayAttack',
  'doubleCheck',
  'zugzwang',
  'endgame',
  'opening',
];
