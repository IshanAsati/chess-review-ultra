export type BiasMode = 'chesscom' | 'engine' | 'lichess';
export type EngineType = 'hybrid-wasm' | 'wasm' | 'hybrid' | 'lc0' | 'stockfish';
export type Strictness = 'chesscom' | 'strict' | 'generous';
export type PresetKey = 'fast' | 'balanced' | 'deep' | 'ultra';
export type GamePhase = 'opening' | 'middlegame' | 'endgame';
export type BoardTheme = 'green' | 'wood' | 'blue' | 'slate';
export type SkillVerdict = 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export type MoveClass =
  | 'genius'
  | 'brilliant'
  | 'great'
  | 'tricky'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'forced'
  | 'inaccuracy'
  | 'mistake'
  | 'miss'
  | 'blunder';

export interface EvalSnapshot {
  cp: number | null;
  mate: number | null;
  wdl_w: number | null;
  wdl_d: number | null;
  wdl_l: number | null;
  ep_white: number;
  depth: number;
  seldepth: number;
  nodes: number;
  nps: number;
  is_tb_sentinel?: boolean;
  tb_label?: string | null;
  source: 'stockfish' | 'lc0' | 'hybrid' | 'syzygy_local' | 'lichess_tb7' | 'terminal';
}

export interface PVLine {
  rank: number;
  uci: string;
  san: string;
  cp: number | null;
  mate: number | null;
  wdl_w: number | null;
  wdl_d: number | null;
  wdl_l: number | null;
  ep_mover: number;
  pv_uci: string[];
  pv_san: string[];
  depth: number;
  nodes: number;
}

export interface SacrificeInfo {
  piece: string;
  square: string;
  value: number;
  is_direct_offer: boolean;
  is_en_prise_offer: boolean;
  opponent_capture_uci: string | null;
  opponent_capture_san: string | null;
  see_loss: number;
  accept_ep_mover: number | null;
  accept_depth: number | null;
  reason: string;
}

export interface SkillBadge {
  category: 'Opening' | 'Tactics' | 'Strategy' | 'Endgame';
  verdict: SkillVerdict;
  score: number;
  count: number;
  detail: string;
}

export interface ClockStats {
  has_clocks: boolean;
  avg_sec_per_move: number | null;
  low_clock_moves: number;
  rushed_blunders: number;
  deep_think_blunders: number;
  calm_accuracy: number | null;
  pressure_accuracy: number | null;
}

export interface MoveReview {
  ply: number;
  move_number: number;
  color: 'white' | 'black';
  san: string;
  uci: string;
  from_sq: string;
  to_sq: string;
  fen_before: string;
  fen_after: string;
  phase: GamePhase;
  is_book: boolean;
  is_forced: boolean;
  is_garbage_time?: boolean;
  opening_eco: string | null;
  opening_name: string | null;
  eval_before: EvalSnapshot;
  eval_after: EvalSnapshot;
  best_move_uci: string | null;
  best_move_san: string | null;
  threat_uci?: string | null;
  threat_san?: string | null;
  opp_gap_after?: number | null;
  policy_prior?: number | null;
  best_policy_prior?: number | null;
  opp_best_policy?: number | null;
  policy_entropy?: number | null;
  sharpness?: number | null;
  lc0_wdl_w?: number | null;
  lc0_wdl_d?: number | null;
  lc0_wdl_l?: number | null;
  lc0_ep_white?: number | null;
  cf_wdl_w?: number | null;
  cf_wdl_d?: number | null;
  cf_wdl_l?: number | null;
  cf_ep_white?: number | null;
  cf_blunder_prob?: number | null;
  cf_policy_prior?: number | null;
  cf_top_policy?: number | null;
  cf_concepts?: Record<string, number> | null;
  cf_concept_deltas?: Record<string, number> | null;
  engine_disagreement?: number | null;
  is_fortress_suspect?: boolean;
  blunder_type?: string | null;
  top_pvs: PVLine[];
  played_ep_mover: number;
  best_ep_mover: number;
  ep_loss: number;
  cp_loss: number;
  classification: MoveClass;
  secondary_flags: string[];
  classification_reason: string;
  sacrifice: SacrificeInfo | null;
  motifs: string[];
  material_diff_white?: number;
  captured_by_white?: string[];
  captured_by_black?: string[];
  clock_seconds: number | null;
  time_spent_seconds: number | null;
  time_tag?: string | null;
  caps_move_accuracy: number | null;
  lichess_move_accuracy: number | null;
  is_key_moment: boolean;
  is_puzzle_candidate: boolean;
  coach_comment: string;
  verified_pass: number;
  first_depth_best?: number | null;
  material_lost?: number | null;
}

export interface PlayerPhaseStats {
  opening: number | null;
  middlegame: number | null;
  endgame: number | null;
}

export interface PlayerSummary {
  name: string;
  rating: number | null;
  caps_accuracy: number;
  lichess_accuracy: number;
  acpl: number;
  active_acpl?: number;
  garbage_pct?: number;
  game_rating: number;
  pure_perf_rating: number;
  perf_ci: number;
  phase_caps_accuracy: PlayerPhaseStats;
  phase_lichess_accuracy: PlayerPhaseStats;
  skills?: SkillBadge[];
  clock_stats?: ClockStats;
  blunder_taxonomy?: Record<string, number>;
  avg_complexity?: number;
  avg_sharpness?: number;
  avg_surprise_hits?: number;
  counts: Record<MoveClass, number>;
  non_book_moves: number;
}

export interface KeyMoment {
  ply: number;
  move_number: number;
  color: 'white' | 'black';
  san: string;
  classification: MoveClass;
  title: string;
  description: string;
  is_puzzle: boolean;
  best_move_uci: string | null;
  best_move_san: string | null;
}

export interface GameMeta {
  event: string;
  site: string;
  date: string;
  white: string;
  black: string;
  white_elo: number | null;
  black_elo: number | null;
  result: string;
  time_control: string;
  eco: string | null;
  opening_name: string | null;
  termination: string;
  link: string;
}

export interface ReviewSettings {
  engine_type?: EngineType;
  preset: PresetKey;
  bias_mode: BiasMode;
  strictness: Strictness;
  white_rating_override: number | null;
  black_rating_override: number | null;
  threads: number | null;
  hash_mb: number | null;
  online_tb7: boolean;
  use_cache: boolean;
}

export interface FullReview {
  id: string;
  created_at: string;
  pgn: string;
  meta: GameMeta;
  settings: ReviewSettings;
  engine_name: string;
  syzygy_files: number;
  book_entries: number;
  opening_eco: string | null;
  opening_name: string | null;
  phase_transitions: { middlegame_ply: number | null; endgame_ply: number | null };
  initial_eval: EvalSnapshot;
  moves: MoveReview[];
  white_summary: PlayerSummary;
  black_summary: PlayerSummary;
  key_moments: KeyMoment[];
  coach_summary: string;
  elapsed_seconds: number;
}

export interface HealthInfo {
  status: string;
  engine_name: string;
  default_engine?: EngineType;
  available_engines?: {
    hybrid?: { available: boolean; backend: string };
    'hybrid-wasm'?: { available: boolean; backend: string };
    lc0: { available: boolean; path: string | null; weights: string | null; backend: string };
    stockfish: { available: boolean; path: string | null };
  };
  stockfish_path?: string;
  syzygy_files: number;
  book_entries: number;
  polyglot_book: string | null;
  default_threads: number;
  default_hash_mb: number;
  presets: Record<string, { key: string; label: string; description: string }>;
}

export interface HistoryItem {
  id: string;
  white: string;
  black: string;
  result: string;
  opening_name: string;
  white_acc: number;
  black_acc: number;
  preset: string;
  created_at: string;
}

export interface ChessComGameItem {
  url: string;
  time_class: string;
  time_control: string;
  end_time: number;
  rated: boolean;
  white: string;
  white_rating: number | null;
  white_result: string;
  black: string;
  black_rating: number | null;
  black_result: string;
  eco_url: string;
  pgn: string;
}

export const BOARD_THEMES: Record<BoardTheme, { label: string; light: string; dark: string }> = {
  green: { label: 'Classic Green', light: '#ebecd0', dark: '#739552' },
  wood: { label: 'Walnut Wood', light: '#f0d9b5', dark: '#b58863' },
  blue: { label: 'Ice Blue', light: '#dee3e6', dark: '#8ca2ad' },
  slate: { label: 'Modern Slate', light: '#cbd2d9', dark: '#52606d' },
};

export const CLASS_META: Record<
  MoveClass,
  { label: string; symbol: string; color: string; bg: string; text: string }
> = {
  genius: { label: 'Genius', symbol: '!!!', color: '#a864ff', bg: '#7c3aed', text: '#ffffff' },
  brilliant: { label: 'Brilliant', symbol: '!!', color: '#26c6be', bg: '#1baca6', text: '#ffffff' },
  great: { label: 'Great', symbol: '!', color: '#70a5cf', bg: '#4e84b0', text: '#ffffff' },
  tricky: { label: 'Tricky', symbol: '!?', color: '#ad7ff2', bg: '#7c4dcc', text: '#ffffff' },
  best: { label: 'Best', symbol: '★', color: '#90c755', bg: '#77ae40', text: '#ffffff' },
  excellent: { label: 'Excellent', symbol: 'E', color: '#96c24f', bg: '#6e9a3d', text: '#ffffff' },
  good: { label: 'Good', symbol: 'G', color: '#8eb15d', bg: '#6b8c47', text: '#ffffff' },
  book: { label: 'Book', symbol: 'B', color: '#d5a47d', bg: '#a87d56', text: '#ffffff' },
  forced: { label: 'Forced', symbol: 'F', color: '#b0b6bc', bg: '#697077', text: '#ffffff' },
  inaccuracy: { label: 'Inaccuracy', symbol: '?!', color: '#f7c548', bg: '#e0aa22', text: '#241a03' },
  mistake: { label: 'Mistake', symbol: '?', color: '#f09732', bg: '#d97818', text: '#ffffff' },
  miss: { label: 'Miss', symbol: 'X', color: '#f17162', bg: '#d04d40', text: '#ffffff' },
  blunder: { label: 'Blunder', symbol: '??', color: '#e04843', bg: '#c02d28', text: '#ffffff' },
};

export const CLASS_ORDER: MoveClass[] = [
  'genius',
  'brilliant',
  'great',
  'tricky',
  'book',
  'best',
  'excellent',
  'good',
  'forced',
  'inaccuracy',
  'mistake',
  'miss',
  'blunder',
];

export const VERDICT_META: Record<SkillVerdict, { symbol: string; bg: string; color: string; text: string }> = {
  best: { symbol: '★', bg: '#81b64c', color: '#fff', text: 'Best' },
  excellent: { symbol: '👍', bg: '#6e9a3d', color: '#fff', text: 'Great' },
  good: { symbol: '✓', bg: '#739552', color: '#fff', text: 'Good' },
  inaccuracy: { symbol: '?!', bg: '#d9a426', color: '#1f1a06', text: 'Inacc.' },
  mistake: { symbol: '?', bg: '#d97820', color: '#fff', text: 'Mistake' },
  blunder: { symbol: '??', bg: '#ca3431', color: '#fff', text: 'Blunder' },
};

export function formatEvalText(ev: {
  cp: number | null;
  mate: number | null;
  is_tb_sentinel?: boolean;
  tb_label?: string | null;
}): string {
  if (ev.is_tb_sentinel && ev.tb_label) {
    return ev.tb_label === 'TB Win' ? 'TB+' : 'TB-';
  }
  if (ev.mate !== null && ev.mate !== undefined) {
    return ev.mate >= 0 ? `M${ev.mate}` : `-M${Math.abs(ev.mate)}`;
  }
  if (ev.cp === null || ev.cp === undefined) return '0.00';
  if (Math.abs(ev.cp) >= 9500) return ev.cp > 0 ? '1-0' : '0-1';
  if (Math.abs(ev.cp) >= 5000) return ev.cp > 0 ? 'TB+' : 'TB-';
  const val = ev.cp / 100;
  return val >= 0 ? `+${val.toFixed(2)}` : val.toFixed(2);
}

export function formatClock(sec: number | null): string | null {
  if (sec === null || sec === undefined || sec < 0) return null;
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const PIECE_GLYPHS: Record<string, string> = {
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
};

export const BLUNDER_TYPE_META: Record<string, { label: string; color: string }> = {
  walked_into_mate: { label: 'Walked into Mate', color: '#e04f4c' },
  missed_mate: { label: 'Missed Mate', color: '#ee6b5b' },
  hanging_piece: { label: 'Hanging Piece', color: '#ca3431' },
  fortress_break: { label: 'Fortress Break', color: '#9c6ade' },
  missed_tactic: { label: 'Missed Tactic', color: '#e58f2a' },
  time_trouble: { label: 'Time Trouble', color: '#f7c045' },
  instinctive_trap: { label: 'Instinctive Trap', color: '#d97820' },
  opening_slip: { label: 'Opening Slip', color: '#d5a47d' },
  endgame_technique: { label: 'Endgame Technique', color: '#5c8bb0' },
  positional_drift: { label: 'Positional Drift', color: '#9ea3a8' },
};
