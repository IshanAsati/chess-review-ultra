"""Pydantic data models for V2 API requests, analysis results, skill badges, and clock stats."""

from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field

BiasMode = Literal["chesscom", "engine", "lichess"]
EngineType = Literal["hybrid", "lc0", "stockfish"]
Strictness = Literal["chesscom", "strict", "generous"]
PresetKey = Literal["fast", "balanced", "deep", "ultra"]
GamePhase = Literal["opening", "middlegame", "endgame"]
MoveClass = Literal[
    "brilliant",
    "great",
    "tricky",
    "best",
    "excellent",
    "good",
    "book",
    "forced",
    "inaccuracy",
    "mistake",
    "miss",
    "blunder",
]
SkillVerdict = Literal["best", "excellent", "good", "inaccuracy", "mistake", "blunder"]


class EvalSnapshot(BaseModel):
    """Normalized evaluation from WHITE's perspective."""
    cp: Optional[int] = None
    mate: Optional[int] = None
    wdl_w: Optional[int] = None
    wdl_d: Optional[int] = None
    wdl_l: Optional[int] = None
    ep_white: float
    depth: int = 0
    seldepth: int = 0
    nodes: int = 0
    nps: int = 0
    is_tb_sentinel: bool = False
    tb_label: Optional[str] = None
    source: Literal["stockfish", "lc0", "hybrid", "syzygy_local", "lichess_tb7", "terminal"] = "stockfish"


class PVLine(BaseModel):
    rank: int
    uci: str
    san: str
    cp: Optional[int] = None
    mate: Optional[int] = None
    wdl_w: Optional[int] = None
    wdl_d: Optional[int] = None
    wdl_l: Optional[int] = None
    ep_mover: float
    pv_uci: list[str]
    pv_san: list[str]
    depth: int = 0
    nodes: int = 0


class SacrificeInfo(BaseModel):
    piece: str
    square: str
    value: int
    is_direct_offer: bool
    is_en_prise_offer: bool
    opponent_capture_uci: Optional[str] = None
    opponent_capture_san: Optional[str] = None
    see_loss: int
    accept_ep_mover: Optional[float] = None
    accept_depth: Optional[int] = None
    reason: str


class SkillBadge(BaseModel):
    category: Literal["Opening", "Tactics", "Strategy", "Endgame"]
    verdict: SkillVerdict
    score: float
    count: int
    detail: str


class ClockStats(BaseModel):
    has_clocks: bool = False
    avg_sec_per_move: Optional[float] = None
    low_clock_moves: int = 0
    rushed_blunders: int = 0
    deep_think_blunders: int = 0
    calm_accuracy: Optional[float] = None
    pressure_accuracy: Optional[float] = None


class MoveReview(BaseModel):
    ply: int
    move_number: int
    color: Literal["white", "black"]
    san: str
    uci: str
    from_sq: str
    to_sq: str
    fen_before: str
    fen_after: str
    phase: GamePhase
    is_book: bool = False
    is_forced: bool = False
    is_garbage_time: bool = False
    opening_eco: Optional[str] = None
    opening_name: Optional[str] = None
    eval_before: EvalSnapshot
    eval_after: EvalSnapshot
    best_move_uci: Optional[str] = None
    best_move_san: Optional[str] = None
    threat_uci: Optional[str] = None
    threat_san: Optional[str] = None
    opp_gap_after: Optional[float] = None
    # Hybrid Lc0 Neural Oracle fields
    policy_prior: Optional[float] = None
    best_policy_prior: Optional[float] = None
    opp_best_policy: Optional[float] = None
    policy_entropy: Optional[float] = None
    sharpness: Optional[float] = None
    lc0_wdl_w: Optional[int] = None
    lc0_wdl_d: Optional[int] = None
    lc0_wdl_l: Optional[int] = None
    lc0_ep_white: Optional[float] = None
    engine_disagreement: Optional[float] = None
    is_fortress_suspect: bool = False
    blunder_type: Optional[str] = None
    top_pvs: list[PVLine] = Field(default_factory=list)
    played_ep_mover: float
    best_ep_mover: float
    ep_loss: float
    cp_loss: int = 0
    classification: MoveClass
    secondary_flags: list[str] = Field(default_factory=list)
    classification_reason: str = ""
    sacrifice: Optional[SacrificeInfo] = None
    motifs: list[str] = Field(default_factory=list)
    material_diff_white: int = 0
    captured_by_white: list[str] = Field(default_factory=list)
    captured_by_black: list[str] = Field(default_factory=list)
    clock_seconds: Optional[float] = None
    time_spent_seconds: Optional[float] = None
    time_tag: Optional[str] = None
    caps_move_accuracy: Optional[float] = None
    lichess_move_accuracy: Optional[float] = None
    is_key_moment: bool = False
    is_puzzle_candidate: bool = False
    coach_comment: str = ""
    verified_pass: int = 1


class PlayerPhaseStats(BaseModel):
    opening: Optional[float] = None
    middlegame: Optional[float] = None
    endgame: Optional[float] = None


class PlayerSummary(BaseModel):
    name: str
    rating: Optional[int] = None
    caps_accuracy: float
    lichess_accuracy: float
    acpl: float
    active_acpl: float = 0.0
    garbage_pct: float = 0.0
    game_rating: int
    pure_perf_rating: int
    perf_ci: int
    phase_caps_accuracy: PlayerPhaseStats
    phase_lichess_accuracy: PlayerPhaseStats
    skills: list[SkillBadge] = Field(default_factory=list)
    clock_stats: ClockStats = Field(default_factory=ClockStats)
    blunder_taxonomy: dict[str, int] = Field(default_factory=dict)
    avg_complexity: float = 0.0
    avg_sharpness: float = 0.0
    avg_surprise_hits: int = 0
    counts: dict[str, int]
    non_book_moves: int


class KeyMoment(BaseModel):
    ply: int
    move_number: int
    color: Literal["white", "black"]
    san: str
    classification: MoveClass
    title: str
    description: str
    is_puzzle: bool = False
    best_move_uci: Optional[str] = None
    best_move_san: Optional[str] = None


class GameMeta(BaseModel):
    event: str = "Local Review"
    site: str = ""
    date: str = ""
    white: str = "White"
    black: str = "Black"
    white_elo: Optional[int] = None
    black_elo: Optional[int] = None
    result: str = "*"
    time_control: str = ""
    eco: Optional[str] = None
    opening_name: Optional[str] = None
    termination: str = ""
    link: str = ""


class ReviewSettings(BaseModel):
    engine_type: EngineType = "hybrid"
    preset: PresetKey = "balanced"
    bias_mode: BiasMode = "chesscom"
    strictness: Strictness = "chesscom"
    white_rating_override: Optional[int] = None
    black_rating_override: Optional[int] = None
    threads: Optional[int] = None
    hash_mb: Optional[int] = None
    online_tb7: bool = True
    use_cache: bool = True


class FullReview(BaseModel):
    id: str
    created_at: str
    pgn: str
    meta: GameMeta
    settings: ReviewSettings
    engine_name: str
    syzygy_files: int
    book_entries: int
    opening_eco: Optional[str] = None
    opening_name: Optional[str] = None
    phase_transitions: dict[str, Optional[int]]
    initial_eval: EvalSnapshot
    moves: list[MoveReview]
    white_summary: PlayerSummary
    black_summary: PlayerSummary
    key_moments: list[KeyMoment]
    coach_summary: str
    elapsed_seconds: float


class ReviewRequest(BaseModel):
    pgn: str
    settings: ReviewSettings = Field(default_factory=ReviewSettings)


class ReclassifyRequest(BaseModel):
    review: FullReview
    bias_mode: BiasMode = "chesscom"
    strictness: Strictness = "chesscom"
    white_rating_override: Optional[int] = None
    black_rating_override: Optional[int] = None


class PositionAnalyzeRequest(BaseModel):
    moves_uci: list[str]
    engine_type: EngineType = "lc0"
    multipv: int = 3
    nodes: int = 3_000
    depth: int = 22


class FetchUrlRequest(BaseModel):
    url: str
    username: Optional[str] = None


class ChessformerAnalyzeRequest(BaseModel):
    """Hybrid analysis-first engine request: >=3000 Elo objective oracle + Chessformer heads."""
    fen: str
    self_elo: int = 1200
    oppo_elo: int = 1200
    nodes: int = 8000
    multipv: int = 5
