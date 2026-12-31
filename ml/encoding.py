"""Board/state encoding shared by data prep, training, search and ONNX export.

Square indexing matches python-chess and chess.js mapping used in the frontend:
    a1 = 0, b1 = 1, ..., h1 = 7, a2 = 8, ..., h8 = 63.
All learned heads are evaluated from the side-to-move (STM) perspective.

Feature channels per board square (CH = 28):
    0..11  piece planes: white P,N,B,R,Q,K then black P,N,B,R,Q,K
    12     side to move is black (broadcast)
    13..16 castling rights WK, WQ, BK, BQ (broadcast)
    17..24 en-passant file one-hot (broadcast, zero when no ep square)
    25     en-passant active flag (broadcast)
    26     repetition plane: min(max(reps - 1, 0), 2) / 2
    27     rule50 halfmove clock: min(rule50, 100) / 100
"""

from __future__ import annotations

import math

import numpy as np

N_SQUARES = 64
N_FEATURE_CHANNELS = 28
N_CONCEPTS = 6
CONCEPT_NAMES = [
    "material",
    "king_safety",
    "piece_activity",
    "pawn_structure",
    "space",
    "initiative",
]

ELO_MIN = 600
ELO_MAX = 2400
ELO_STEP = 100
NUM_ELO_BUCKETS = (ELO_MAX - ELO_MIN) // ELO_STEP + 1  # 600..2400 inclusive -> 19 bins
EVAL_BANDS = [800, 1200, 1600, 2000]

PROMO_ORDER = ["q", "r", "b", "n"]  # policy promotion classes
PROMO_TO_CHAR = {i: c for i, c in enumerate(PROMO_ORDER)}
PROMO_TO_IDX = {c: i for i, c in enumerate(PROMO_ORDER)}

# Relative geometry bias: exact (df, dr) displacement bucket, 15x15 = 225 buckets.
REL_OFFSET = 7
REL_BUCKETS_PER_AXIS = 2 * REL_OFFSET + 1
N_REL_BUCKETS = REL_BUCKETS_PER_AXIS * REL_BUCKETS_PER_AXIS


def elo_to_bucket(elo: int | float | None) -> int:
    if elo is None or (isinstance(elo, float) and math.isnan(elo)):
        elo = 1200
    elo = max(ELO_MIN, min(ELO_MAX, int(elo)))
    return (elo - ELO_MIN) // ELO_STEP


def bucket_to_elo(bucket: int) -> int:
    return ELO_MIN + int(bucket) * ELO_STEP


def make_rel_buckets() -> np.ndarray:
    """[64, 64] long array of relative displacement buckets indexed by (from, to)."""
    sq = np.arange(64)
    file_ = sq % 8
    rank_ = sq // 8
    df = file_[:, None] - file_[None, :]
    dr = rank_[:, None] - rank_[None, :]
    return ((df + REL_OFFSET) * REL_BUCKETS_PER_AXIS + (dr + REL_OFFSET)).astype(np.int64)


def wdl_from_cp(cp_stm: float, draw_bias: float = -0.1, temp: float = 220.0) -> np.ndarray:
    """Soft WDL target distribution [Win, Draw, Loss] from a centipawn eval (STM POV)."""
    x = max(-2000.0, min(2000.0, float(cp_stm))) / temp
    logits = np.array([x, draw_bias, -x], dtype=np.float64)
    logits -= logits.max()
    e = np.exp(logits)
    return (e / e.sum()).astype(np.float32)


def ep_from_wdl(wdl: np.ndarray) -> float:
    """Expected points (Win + 0.5 * Draw) from a WDL distribution."""
    return float(wdl[0] + 0.5 * wdl[1])


def flip_wdl(wdl: np.ndarray) -> np.ndarray:
    return wdl[..., ::-1]


# ---------------------------------------------------------------------------
# Board extraction helpers
# ---------------------------------------------------------------------------

def board_arrays(board) -> dict:
    """Extract compact arrays from a python-chess Board.

    Returns pieces uint8[64] (0 empty, 1-6 white P,N,B,R,Q,K, 7-12 black).
    """
    pieces = np.zeros(64, dtype=np.uint8)
    for sq, piece in board.piece_map().items():
        pt = piece.piece_type  # 1..6 matches PAWN..KING
        color_offset = 0 if piece.color == chess_white() else 6
        pieces[sq] = color_offset + pt
    castling = 0
    if board.has_kingside_castling_rights(chess_white()):
        castling |= 1
    if board.has_queenside_castling_rights(chess_white()):
        castling |= 2
    if board.has_kingside_castling_rights(chess_black()):
        castling |= 4
    if board.has_queenside_castling_rights(chess_black()):
        castling |= 8
    return {
        "pieces": pieces,
        "turn": np.uint8(0 if board.turn == chess_white() else 1),
        "castling": np.uint8(castling),
        "ep": np.int16(board.ep_square if board.ep_square is not None else -1),
        "rule50": np.uint8(min(100, board.halfmove_clock)),
    }


def chess_white():
    import chess

    return chess.WHITE


def chess_black():
    import chess

    return chess.BLACK


# ---------------------------------------------------------------------------
# Feature construction (numpy, vectorized over batch)
# ---------------------------------------------------------------------------

def features_from_arrays_batch(
    pieces: np.ndarray,
    turn: np.ndarray,
    castling: np.ndarray,
    ep: np.ndarray,
    rule50: np.ndarray,
    rep: np.ndarray,
) -> np.ndarray:
    """(N, 64, CH) float32 features from compact per-position arrays."""
    pieces = np.asarray(pieces, dtype=np.uint8)
    n = pieces.shape[0]
    feat = np.zeros((n, N_SQUARES, N_FEATURE_CHANNELS), dtype=np.float32)

    for k in range(12):
        feat[:, :, k] = pieces == (k + 1)
    feat[:, :, 12] = (np.asarray(turn).reshape(n, 1) != 0).astype(np.float32)

    castling = np.asarray(castling).reshape(n).astype(np.int64)
    for b in range(4):
        feat[:, :, 13 + b] = ((castling >> b) & 1).astype(np.float32)[:, None]

    ep = np.asarray(ep).reshape(n).astype(np.int64)
    ep_valid = ep >= 0
    ep_file = np.where(ep_valid, ep % 8, 0)
    for f in range(8):
        feat[:, :, 17 + f] = ((ep_file == f) & ep_valid).astype(np.float32)[:, None]
    feat[:, :, 25] = ep_valid.astype(np.float32)[:, None]

    rep = np.asarray(rep).reshape(n).astype(np.float32)
    feat[:, :, 26] = (np.clip(rep - 1.0, 0.0, 2.0) / 2.0)[:, None]

    rule50 = np.asarray(rule50).reshape(n).astype(np.float32)
    feat[:, :, 27] = (np.clip(rule50, 0.0, 100.0) / 100.0)[:, None]
    return feat


def features_from_arrays(
    pieces, turn, castling, ep, rule50, rep
) -> np.ndarray:
    """Single-position variant -> (64, CH) float32."""
    out = features_from_arrays_batch(
        np.asarray(pieces)[None, :],
        np.asarray([turn]),
        np.asarray([castling]),
        np.asarray([ep]),
        np.asarray([rule50]),
        np.asarray([rep]),
    )
    return out[0]


def encode_board_numpy(board, reps: int = 1) -> np.ndarray:
    """(64, CH) features from a python-chess Board."""
    arr = board_arrays(board)
    return features_from_arrays(
        arr["pieces"], arr["turn"], arr["castling"], arr["ep"], arr["rule50"], reps
    )


def encode_fen_numpy(fen: str, reps: int = 1) -> np.ndarray:
    import chess

    return encode_board_numpy(chess.Board(fen), reps)


def legal_fromto_mask_bool(board) -> np.ndarray:
    """[4096] bool mask of legal from*64+to pairs (promotions collapsed)."""
    mask = np.zeros(4096, dtype=bool)
    for move in board.legal_moves:
        mask[move.from_square * 64 + move.to_square] = True
    return mask


def pack_mask(mask: np.ndarray) -> np.ndarray:
    return np.packbits(mask.astype(np.uint8), bitorder="little")


def unpack_mask(packed: np.ndarray) -> np.ndarray:
    return np.unpackbits(packed, bitorder="little").astype(bool)


# ---------------------------------------------------------------------------
# Deterministic concept heuristic targets (STM POV, each in [0, 1])
# ---------------------------------------------------------------------------

def _sigmoid(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-x))


def compute_concepts(board) -> np.ndarray:
    """Heuristic 6 concept targets for the side to move: [0..1], higher = better."""
    import chess

    stm = board.turn
    them = not stm

    # 1. Material (from STM POV).
    values = {chess.PAWN: 1.0, chess.KNIGHT: 3.0, chess.BISHOP: 3.0, chess.ROOK: 5.0, chess.QUEEN: 9.0}
    mat = 0.0
    for sq, piece in board.piece_map().items():
        v = values.get(piece.piece_type, 0.0)
        mat += v if piece.color == stm else -v
    material = _sigmoid(mat / 4.0)

    # 2. King safety: pawn shield in front of own king + enemy attackers around king.
    king_sq = board.king(stm)
    king_safety = 0.5
    if king_sq is not None:
        kf, kr = king_sq % 8, king_sq // 8
        fwd = 1 if stm == chess.WHITE else -1
        shield = 0
        open_files = 0
        for f in range(max(0, kf - 1), min(7, kf + 1) + 1):
            file_has_shield = False
            for d in (1, 2):
                r = kr + fwd * d
                if 0 <= r < 8:
                    p = board.piece_at(r * 8 + f)
                    if p is not None and p.piece_type == chess.PAWN and p.color == stm:
                        shield += 1
                        file_has_shield = True
            if not file_has_shield:
                open_files += 1
        attackers = len(board.attackers(them, king_sq))
        raw = 0.8 * shield - 1.2 * attackers - 0.4 * open_files
        king_safety = _sigmoid(raw / 2.0)

    # 3. Piece activity: legal mobility + attacks on the 4 central squares.
    mobility = board.legal_moves.count()
    center = [chess.D4, chess.E4, chess.D5, chess.E5]
    center_attacks = 0
    for c in center:
        center_attacks += len(board.attackers(stm, c))
    piece_activity = 0.65 * min(1.0, mobility / 40.0) + 0.35 * min(1.0, center_attacks / 10.0)

    # 4. Pawn structure: passed vs doubled / isolated.
    passed = 0
    doubled = 0
    isolated = 0
    own_pawns = board.pieces(chess.PAWN, stm)
    enemy_pawns = board.pieces(chess.PAWN, them)
    own_file_counts = [len(own_pawns & chess.BB_FILES[f]) for f in range(8)]
    enemy_file_counts = [len(enemy_pawns & chess.BB_FILES[f]) for f in range(8)]
    for sq in own_pawns:
        f, r = sq % 8, sq // 8
        if own_file_counts[f] > 1:
            doubled += 1
        adjacent = sum(own_file_counts[af] for af in (f - 1, f + 1) if 0 <= af < 8)
        if adjacent == 0:
            isolated += 1
        # passed: no enemy pawn on same/adjacent files ahead of this pawn
        blocked = False
        for esq in enemy_pawns:
            ef, er = esq % 8, esq // 8
            if abs(ef - f) <= 1 and (
                (er > r) if stm == chess.WHITE else (er < r)
            ):
                blocked = True
                break
        if not blocked:
            passed += 1
    pawn_raw = passed * 0.9 - doubled * 0.8 - isolated * 0.5
    pawn_structure = _sigmoid(pawn_raw / 2.0)

    # 5. Space: own pawns occupying the central 4x4 (c-f files, ranks 3-6) + central pawn control.
    center_space = 0
    for sq in own_pawns:
        f, r = sq % 8, sq // 8
        if 2 <= f <= 5 and 2 <= r <= 5:
            center_space += 1
    center_attacks_pawns = 0
    for c in center:
        center_attacks_pawns += len([a for a in board.attackers(stm, c) if board.piece_at(a).piece_type == chess.PAWN])
    space = min(1.0, (center_space + 0.5 * center_attacks_pawns) / 8.0)

    # 6. Initiative: forcing moves available (checks, captures) + being in check.
    checks = 0
    captures = 0
    for move in board.legal_moves:
        if board.is_capture(move):
            captures += 1
        if board.gives_check(move):
            checks += 1
    in_check = 0.25 if board.is_check() else 0.0
    initiative = min(1.0, checks * 0.45 + captures * 0.12 + in_check) if not board.is_game_over() else 0.0

    return np.array(
        [material, king_safety, piece_activity, pawn_structure, space, initiative],
        dtype=np.float32,
    )
