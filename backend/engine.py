"""V2 3-Pass Stockfish 19 Game Review orchestrator (Tricky !?, Threats, TB Sentinels, Skill Badges)."""

from __future__ import annotations

import hashlib
import io
import json
import re
import threading
import time
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import chess
import chess.engine
import chess.pgn

from .cache import AnalysisCache
from .classifier import classify_blunder_type, classify_move
from .coach import generate_game_summary, generate_move_comment, select_key_moments
from .config import (
    BOUNDARY_HYSTERESIS,
    DEFAULT_HASH_MB,
    DEFAULT_THREADS,
    EP_THRESHOLDS,
    LC0_PRESETS,
    PRESETS,
    SYZYGY_DIR,
    discover_lc0,
    discover_lc0_weights,
    discover_stockfish,
)
from .eval_math import (
    caps2_move_accuracy,
    compute_clock_stats,
    compute_player_accuracies,
    compute_skill_badges,
    cp_or_mate_to_ep_white,
    detect_game_phases,
    ep_for_mover,
    estimate_game_rating_v2,
    format_tb_label,
    is_garbage_time_eval,
    is_tb_sentinel_cp,
    lichess_move_accuracy,
    score_to_display_cp,
)
from .models import (
    BiasMode,
    EngineType,
    EvalSnapshot,
    FullReview,
    GameMeta,
    MoveReview,
    PlayerSummary,
    PVLine,
    ReviewSettings,
    SacrificeInfo,
    Strictness,
)
from .lc0_oracle import Lc0NeuralOracle, NeuralPositionInsight
from .openings import OpeningBook
from .tactics import (
    compute_material_and_captures,
    detect_sacrifice_offer,
    estimate_material_lost_vs_best,
    extract_tactical_motifs,
)

CLOCK_RE = re.compile(r"\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]")
ALL_CLASSES = [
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
NAG_MAP = {
    "brilliant": chess.pgn.NAG_BRILLIANT_MOVE,
    "great": chess.pgn.NAG_GOOD_MOVE,
    "tricky": chess.pgn.NAG_SPECULATIVE_MOVE,
    "inaccuracy": chess.pgn.NAG_DUBIOUS_MOVE,
    "mistake": chess.pgn.NAG_MISTAKE,
    "miss": chess.pgn.NAG_MISTAKE,
    "blunder": chess.pgn.NAG_BLUNDER,
}


def _parse_clk(comment: str) -> Optional[float]:
    if not comment:
        return None
    m = CLOCK_RE.search(comment)
    if not m:
        return None
    return float(m.group(1)) * 3600.0 + float(m.group(2)) * 60.0 + float(m.group(3))


def _safe_int(val: Any) -> Optional[int]:
    if val is None:
        return None
    try:
        v = int(str(val).strip())
        return v if v > 0 else None
    except Exception:
        return None


def _count_syzygy_files() -> int:
    if not SYZYGY_DIR.is_dir():
        return 0
    return sum(1 for p in SYZYGY_DIR.iterdir() if p.suffix in (".rtbw", ".rtbz"))


def _history_key(moves_uci: list[str], extra: str = "") -> str:
    return hashlib.sha1(("|".join(moves_uci) + "::" + extra).encode("utf-8")).hexdigest()


def _query_lichess_tb7(fen: str, timeout: float = 2.5) -> Optional[dict[str, Any]]:
    try:
        q = urllib.parse.quote(fen)
        req = urllib.request.Request(
            f"https://tablebase.lichess.ovh/standard?fen={q}",
            headers={"User-Agent": "chess-review-local/2.0"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _tb_category_to_eval(tb: dict[str, Any], side_to_move: chess.Color) -> Optional[dict[str, Any]]:
    cat = tb.get("category")
    if cat not in ("win", "maybe-win", "cursed-win", "draw", "blessed-loss", "maybe-loss", "loss"):
        return None
    dtm = tb.get("dtm")
    if cat == "win":
        mate_stm = int(round(dtm / 2)) if isinstance(dtm, int) and dtm > 0 else None
        cp_stm = 1200 if mate_stm is None else None
        wdl_stm = (1000, 0, 0)
    elif cat == "loss":
        mate_stm = -int(round(abs(dtm) / 2)) if isinstance(dtm, int) and dtm != 0 else None
        cp_stm = -1200 if mate_stm is None else None
        wdl_stm = (0, 0, 1000)
    elif cat in ("maybe-win", "cursed-win"):
        mate_stm = None
        cp_stm = 50 if cat == "cursed-win" else 600
        wdl_stm = (200, 800, 0) if cat == "cursed-win" else (800, 200, 0)
    elif cat in ("maybe-loss", "blessed-loss"):
        mate_stm = None
        cp_stm = -50 if cat == "blessed-loss" else -600
        wdl_stm = (0, 800, 200) if cat == "blessed-loss" else (0, 200, 800)
    else:
        mate_stm = None
        cp_stm = 0
        wdl_stm = (0, 1000, 0)

    sign = 1 if side_to_move == chess.WHITE else -1
    moves = tb.get("moves") or []
    return {
        "cp": cp_stm * sign if cp_stm is not None else None,
        "mate": mate_stm * sign if mate_stm is not None else None,
        "wdl_w": wdl_stm[0] if side_to_move == chess.WHITE else wdl_stm[2],
        "wdl_d": wdl_stm[1],
        "wdl_l": wdl_stm[2] if side_to_move == chess.WHITE else wdl_stm[0],
        "depth": 99,
        "seldepth": 99,
        "nodes": 0,
        "nps": 0,
        "source": "lichess_tb7",
        "best_uci": moves[0]["uci"] if moves else None,
    }


def _pv_uci_to_san(board: chess.Board, pv_uci: list[str], max_len: int = 8) -> list[str]:
    b = board.copy(stack=False)
    sans: list[str] = []
    for u in pv_uci[:max_len]:
        try:
            mv = chess.Move.from_uci(u)
            if mv not in b.legal_moves:
                break
            sans.append(b.san(mv))
            b.push(mv)
        except Exception:
            break
    return sans


def _parse_pgn_game(
    pgn_text: str,
) -> tuple[GameMeta, list[str], list[Optional[float]], list[Optional[float]], Optional[str], Optional[str]]:
    text = (pgn_text or "").strip()
    if not text:
        raise ValueError("PGN text is empty.")

    game = chess.pgn.read_game(io.StringIO(text))
    if game is None:
        raise ValueError("Could not parse PGN.")

    headers = game.headers
    eco_url = headers.get("ECOUrl") or headers.get("Opening")
    meta = GameMeta(
        event=headers.get("Event", "Local Review"),
        site=headers.get("Site", ""),
        date=headers.get("Date", ""),
        white=headers.get("White", "White"),
        black=headers.get("Black", "Black"),
        white_elo=_safe_int(headers.get("WhiteElo")),
        black_elo=_safe_int(headers.get("BlackElo")),
        result=headers.get("Result", "*"),
        time_control=headers.get("TimeControl", ""),
        eco=headers.get("ECO"),
        opening_name=headers.get("Opening"),
        termination=headers.get("Termination", ""),
        link=headers.get("Link", ""),
    )

    moves_uci: list[str] = []
    clocks: list[Optional[float]] = []
    time_spent: list[Optional[float]] = []
    prev_clock: dict[chess.Color, Optional[float]] = {chess.WHITE: None, chess.BLACK: None}

    base_time: Optional[float] = None
    inc_time: float = 0.0
    if meta.time_control and meta.time_control not in ("-", "?"):
        tc_part = meta.time_control.split("+")
        try:
            base_time = float(tc_part[0])
            if len(tc_part) > 1:
                inc_time = float(tc_part[1])
        except ValueError:
            base_time = None

    node = game
    while node.variations:
        nxt = node.variation(0)
        color = node.board().turn
        moves_uci.append(nxt.move.uci())
        raw_comment = " ".join(nxt.comments) if hasattr(nxt, "comments") else getattr(nxt, "comment", "")
        clk = _parse_clk(raw_comment)
        clocks.append(clk)
        if clk is not None:
            if prev_clock[color] is not None:
                spent = max(0.0, prev_clock[color] - clk + inc_time)  # type: ignore[operator]
                time_spent.append(round(spent, 1))
            elif base_time is not None:
                time_spent.append(round(max(0.0, base_time - clk), 1))
            else:
                time_spent.append(None)
            prev_clock[color] = clk
        else:
            time_spent.append(None)
        node = nxt

    start_fen = headers.get("FEN") if headers.get("SetUp") == "1" else None
    if not moves_uci:
        raise ValueError("PGN contains no moves.")
    return meta, moves_uci, clocks, time_spent, start_fen, eco_url


class EngineService:
    def __init__(self):
        self.stockfish_path: Optional[Path] = discover_stockfish()
        self.lc0_path: Optional[Path] = discover_lc0()
        self.lc0_weights: Optional[Path] = discover_lc0_weights(self.lc0_path)
        self.opening_book = OpeningBook()
        self.cache = AnalysisCache()
        self.oracle = Lc0NeuralOracle()
        self._engine: Optional[chess.engine.SimpleEngine] = None
        self._active_type: Optional[EngineType] = None
        self._engine_name: str = "Hybrid (SF19 + Lc0)" if (self.stockfish_path and self.lc0_path) else ("Lc0" if self.lc0_path else "Stockfish")
        self._current_threads: int = 0
        self._current_hash: int = 0
        self._current_syzygy: str = ""
        self._lock = threading.Lock()
        self.syzygy_files: int = _count_syzygy_files()

    def refresh_syzygy_count(self) -> int:
        self.syzygy_files = _count_syzygy_files()
        return self.syzygy_files

    def _ensure_engine(self, engine_type: EngineType, threads: int, hash_mb: int) -> chess.engine.SimpleEngine:
        syzygy_count = self.refresh_syzygy_count()
        syzygy_str = str(SYZYGY_DIR) if syzygy_count >= 10 else ""

        # Hybrid uses Stockfish 19 for Passes 1-3, then Lc0NeuralOracle for Pass 4!
        if engine_type == "hybrid":
            engine_type = "stockfish" if self.stockfish_path else "lc0"
        if engine_type == "lc0" and not self.lc0_path:
            engine_type = "stockfish"
        if engine_type == "stockfish" and not self.stockfish_path:
            engine_type = "lc0"
        if not self.lc0_path and not self.stockfish_path:
            raise FileNotFoundError("No chess engine binary found (neither Lc0 nor Stockfish).")

        if self._engine is not None and self._active_type == engine_type:
            try:
                opts: dict[str, Any] = {}
                if engine_type == "stockfish":
                    if threads != self._current_threads:
                        opts["Threads"] = threads
                    if hash_mb != self._current_hash:
                        opts["Hash"] = hash_mb
                if syzygy_str != self._current_syzygy and syzygy_str:
                    opts["SyzygyPath"] = syzygy_str
                    if engine_type == "stockfish":
                        opts["SyzygyProbeLimit"] = 5
                        opts["Syzygy50MoveRule"] = True
                if opts:
                    self._engine.configure(opts)
                    self._current_threads = threads
                    self._current_hash = hash_mb
                    self._current_syzygy = syzygy_str
                return self._engine
            except Exception:
                self.close()
        elif self._engine is not None:
            self.close()

        if engine_type == "lc0":
            assert self.lc0_path is not None
            eng = chess.engine.SimpleEngine.popen_uci(str(self.lc0_path), cwd=str(self.lc0_path.parent))
            w_name = self.lc0_weights.name if self.lc0_weights else "auto"
            self._engine_name = f"{eng.id.get('name', 'Lc0')} ({w_name})"
            cfg: dict[str, Any] = {
                "Backend": "cuda-fp16",
                "ScoreType": "centipawn",
                "UCI_ShowWDL": True,
            }
            if syzygy_str:
                cfg["SyzygyPath"] = syzygy_str
            eng.configure(cfg)
            self._active_type = "lc0"
        else:
            assert self.stockfish_path is not None
            eng = chess.engine.SimpleEngine.popen_uci(str(self.stockfish_path))
            self._engine_name = eng.id.get("name", "Stockfish")
            cfg = {
                "Threads": threads,
                "Hash": hash_mb,
                "UCI_ShowWDL": True,
            }
            if syzygy_str:
                cfg["SyzygyPath"] = syzygy_str
                cfg["SyzygyProbeLimit"] = 5
                cfg["Syzygy50MoveRule"] = True
            eng.configure(cfg)
            self._active_type = "stockfish"

        self._engine = eng
        self._current_threads = threads
        self._current_hash = hash_mb
        self._current_syzygy = syzygy_str
        return eng

    def get_health(self) -> dict[str, Any]:
        both = self.stockfish_path is not None and self.lc0_path is not None
        default_type: EngineType = "hybrid" if both else ("lc0" if self.lc0_path else "stockfish")
        with self._lock:
            try:
                self._ensure_engine("stockfish" if self.stockfish_path else "lc0", DEFAULT_THREADS, min(DEFAULT_HASH_MB, 512))
                base_name = self._engine_name
                if both:
                    w = self.lc0_weights.name if self.lc0_weights else "auto"
                    name = f"Hybrid · {base_name} + Lc0 v0.32.1 ({w})"
                else:
                    name = base_name
            except Exception as exc:
                name = f"Error: {exc}"
        return {
            "status": "ok",
            "engine_name": name,
            "default_engine": default_type,
            "available_engines": {
                "hybrid": {
                    "available": both,
                    "backend": "SF19 CPU + Lc0 RTX 4050 CUDA FP16 Policy Oracle",
                },
                "lc0": {
                    "available": self.lc0_path is not None,
                    "path": str(self.lc0_path) if self.lc0_path else None,
                    "weights": self.lc0_weights.name if self.lc0_weights else None,
                    "backend": "cuda-fp16 (RTX 4050 GPU)",
                },
                "stockfish": {
                    "available": self.stockfish_path is not None,
                    "path": str(self.stockfish_path) if self.stockfish_path else None,
                },
            },
            "syzygy_files": self.refresh_syzygy_count(),
            "syzygy_dir": str(SYZYGY_DIR),
            "book_entries": self.opening_book.entry_count,
            "polyglot_book": self.opening_book.bin_path.name if self.opening_book.bin_path else None,
            "default_threads": DEFAULT_THREADS,
            "default_hash_mb": DEFAULT_HASH_MB,
            "presets": {k: v.__dict__ for k, v in PRESETS.items()},
            "lc0_presets": {k: v.__dict__ for k, v in LC0_PRESETS.items()},
        }

    def close(self) -> None:
        self.oracle.close()
        if self._engine is not None:
            eng = self._engine
            self._engine = None
            self._active_type = None
            done = threading.Event()

            def _try_quit() -> None:
                try:
                    eng.quit()
                except Exception:
                    pass
                finally:
                    done.set()

            t = threading.Thread(target=_try_quit, daemon=True)
            t.start()
            if not done.wait(timeout=1.5):
                # Lc0 CUDA12 can occasionally stall inside destructor on Windows; force-terminate cleanly
                try:
                    transport = getattr(eng, "protocol", None)
                    if transport is not None and getattr(transport, "transport", None) is not None:
                        transport.transport.kill()
                except Exception:
                    pass
                try:
                    eng.close()
                except Exception:
                    pass

    def _info_to_raw(self, info: dict[str, Any], source: str = "stockfish") -> dict[str, Any]:
        score = info.get("score")
        cp_w: Optional[int] = None
        mate_w: Optional[int] = None
        wdl_w = wdl_d = wdl_l = None
        if score is not None:
            sw = score.white()
            if sw.is_mate():
                mate_w = sw.mate()
            else:
                cp_w = sw.score()
            try:
                wdl = score.white().wdl()
                wdl_w, wdl_d, wdl_l = int(wdl.wins), int(wdl.draws), int(wdl.losses)
            except Exception:
                pass
        if "wdl" in info and info["wdl"] is not None:
            try:
                ww = info["wdl"].white()
                wdl_w, wdl_d, wdl_l = int(ww.wins), int(ww.draws), int(ww.losses)
            except Exception:
                pass

        return {
            "cp": cp_w,
            "mate": mate_w,
            "wdl_w": wdl_w,
            "wdl_d": wdl_d,
            "wdl_l": wdl_l,
            "depth": int(info.get("depth", 0)),
            "seldepth": int(info.get("seldepth", 0)),
            "nodes": int(info.get("nodes", 0)),
            "nps": int(info.get("nps", 0)),
            "pv_uci": [m.uci() for m in info.get("pv", [])],
            "source": source,
        }

    def _terminal_raw(self, board: chess.Board) -> dict[str, Any]:
        if board.is_checkmate():
            wdl = (0, 0, 1000) if board.turn == chess.WHITE else (1000, 0, 0)
            return {
                "cp": None,
                "mate": 0,
                "is_checkmate_terminal": True,
                "loser_is_white": board.turn == chess.WHITE,
                "wdl_w": wdl[0],
                "wdl_d": wdl[1],
                "wdl_l": wdl[2],
                "depth": 0,
                "seldepth": 0,
                "nodes": 0,
                "nps": 0,
                "pv_uci": [],
                "source": "terminal",
            }
        return {
            "cp": 0,
            "mate": None,
            "wdl_w": 0,
            "wdl_d": 1000,
            "wdl_l": 0,
            "depth": 0,
            "seldepth": 0,
            "nodes": 0,
            "nps": 0,
            "pv_uci": [],
            "source": "terminal",
        }

    def _analyse_position(
        self,
        eng: chess.engine.SimpleEngine,
        board: chess.Board,
        moves_uci: list[str],
        *,
        nodes: int,
        depth: int,
        multipv: int = 1,
        root_moves: Optional[list[chess.Move]] = None,
        use_cache: bool = True,
        online_tb7: bool = False,
    ) -> list[dict[str, Any]]:
        if board.is_game_over(claim_draw=True):
            return [self._terminal_raw(board)]

        rm_key = ",".join(m.uci() for m in root_moves) if root_moves else ""
        cache_key = _history_key(
            moves_uci,
            f"{self._engine_name}|n={nodes}|d={depth}|mpv={multipv}|rm={rm_key}|syz={self.syzygy_files > 10}",
        )
        if use_cache and not root_moves:
            cached = self.cache.get(cache_key)
            if cached is not None and isinstance(cached.get("lines"), list):
                return cached["lines"]

        piece_count = len(board.piece_map())
        if online_tb7 and not root_moves and multipv == 1 and 6 <= piece_count <= 7:
            tb = _query_lichess_tb7(board.fen())
            if tb:
                conv = _tb_category_to_eval(tb, board.turn)
                if conv and conv.get("best_uci"):
                    line = {**conv, "pv_uci": [conv["best_uci"]]}
                    if use_cache:
                        self.cache.put(cache_key, {"lines": [line]}, nodes=nodes, multipv=1)
                    return [line]

        limit = (
            chess.engine.Limit(nodes=nodes)
            if self._active_type == "lc0" or depth <= 0
            else chess.engine.Limit(nodes=nodes, depth=depth)
        )
        legal_count = board.legal_moves.count() if root_moves is None else len(root_moves)
        eff_mpv = max(1, min(multipv, legal_count))
        res = eng.analyse(board, limit, multipv=eff_mpv, root_moves=root_moves)
        infos = res if isinstance(res, list) else [res]
        base_src = "lc0" if self._active_type == "lc0" else "stockfish"
        source = "syzygy_local" if (self.syzygy_files >= 10 and piece_count <= 5) else base_src
        lines = [self._info_to_raw(info, source=source) for info in infos]
        if use_cache and not root_moves and lines:
            self.cache.put(cache_key, {"lines": lines}, nodes=nodes, multipv=eff_mpv)
        return lines

    def analyze_single_position(
        self,
        moves_uci: list[str],
        engine_type: EngineType = "hybrid",
        multipv: int = 3,
        nodes: int = 1_500_000,
        depth: int = 22,
    ) -> dict[str, Any]:
        board = chess.Board()
        for u in moves_uci:
            board.push(chess.Move.from_uci(u))

        phys_type: EngineType = "lc0" if engine_type == "lc0" else "stockfish"
        with self._lock:
            eng = self._ensure_engine(phys_type, DEFAULT_THREADS, DEFAULT_HASH_MB)
            eff_nodes = nodes if phys_type == "lc0" else max(500_000, nodes)
            lines = self._analyse_position(
                eng,
                board,
                moves_uci,
                nodes=eff_nodes,
                depth=(0 if phys_type == "lc0" else depth),
                multipv=multipv,
                use_cache=True,
                online_tb7=True,
            )

        pvs: list[dict[str, Any]] = []
        for idx, line in enumerate(lines, start=1):
            pv_san = _pv_uci_to_san(board, line.get("pv_uci", []))
            ep_w = _raw_to_ep_white(line, "chesscom", 1500)
            pvs.append(
                {
                    "rank": idx,
                    "uci": line["pv_uci"][0] if line.get("pv_uci") else "",
                    "san": pv_san[0] if pv_san else "",
                    "cp": line.get("cp"),
                    "mate": line.get("mate"),
                    "wdl_w": line.get("wdl_w"),
                    "wdl_d": line.get("wdl_d"),
                    "wdl_l": line.get("wdl_l"),
                    "ep_white": ep_w,
                    "ep_mover": ep_for_mover(ep_w, "white" if board.turn == chess.WHITE else "black"),
                    "pv_uci": line.get("pv_uci", []),
                    "pv_san": pv_san,
                    "depth": line.get("depth", 0),
                    "nodes": line.get("nodes", 0),
                    "source": line.get("source", "stockfish"),
                }
            )
        return {"fen": board.fen(), "turn": "white" if board.turn == chess.WHITE else "black", "pvs": pvs}

    def run_review(
        self,
        pgn_text: str,
        settings: ReviewSettings,
        emit: Optional[Callable[[dict[str, Any]], None]] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> FullReview:
        t0 = time.time()

        def _send(event: dict[str, Any]) -> None:
            if emit:
                emit(event)

        def _check_cancel() -> None:
            if cancel_event and cancel_event.is_set():
                raise InterruptedError("Analysis cancelled by user.")

        meta, moves_uci, clocks, time_spent, start_fen, eco_url = _parse_pgn_game(pgn_text)
        if start_fen:
            raise ValueError("Custom starting FEN games are not yet supported.")

        eng_type: EngineType = settings.engine_type
        use_hybrid_oracle = eng_type in ("hybrid", "lc0") and self.oracle.available
        phys_type: EngineType = "lc0" if eng_type == "lc0" else "stockfish"
        preset = (LC0_PRESETS if phys_type == "lc0" else PRESETS)[settings.preset]
        threads = settings.threads or DEFAULT_THREADS
        hash_mb = settings.hash_mb or DEFAULT_HASH_MB
        total_plies = len(moves_uci)

        w_rating = settings.white_rating_override or meta.white_elo
        b_rating = settings.black_rating_override or meta.black_elo
        avg_rating = _compute_avg_rating(w_rating, b_rating)

        is_book_list, eco_after, canonical_opening = self.opening_book.classify_game_book(
            moves_uci, header_eco=meta.eco, header_opening_url=eco_url
        )
        phases, phase_transitions = detect_game_phases(moves_uci)
        if canonical_opening:
            meta.eco = meta.eco or canonical_opening.eco
            meta.opening_name = canonical_opening.name

        boards: list[chess.Board] = [chess.Board()]
        for u in moves_uci:
            b = boards[-1].copy(stack=True)
            b.push(chess.Move.from_uci(u))
            boards.append(b)

        forced_flags = [boards[i].legal_moves.count() == 1 for i in range(total_plies)]
        pass_total = 4 if use_hybrid_oracle else 3

        _send({
            "type": "status",
            "stage": "init",
            "message": f"Starting {pass_total}-pass {eng_type.upper()} {preset.label} review ({total_plies} plies)...",
            "total_plies": total_plies,
            "progress": 0.02,
        })

        pos_lines: list[Optional[list[dict[str, Any]]]] = [None] * (total_plies + 1)
        played_override: list[Optional[dict[str, Any]]] = [None] * total_plies
        sac_candidates: list[Optional[SacrificeInfo]] = [None] * total_plies
        verified_pass: list[int] = [1] * total_plies
        neural_insights: list[Optional[NeuralPositionInsight]] = [None] * (total_plies + 1)

        with self._lock:
            eng = self._ensure_engine(phys_type, threads, hash_mb)
            try:
                eng.protocol.send_line("ucinewgame")
            except Exception:
                pass

            last_book_ply = max((idx for idx, bk in enumerate(is_book_list) if bk), default=-1)
            needed = set()
            if last_book_ply >= 0:
                needed.add(last_book_ply + 1)
            for idx in range(total_plies):
                if not is_book_list[idx]:
                    needed.add(idx)
                    needed.add(idx + 1)
            needed_sorted = sorted(needed, reverse=True)

            # PASS 1: MultiPV=1 full-strength ground truth (backwards warms TT hash)
            for step, pos_i in enumerate(needed_sorted, start=1):
                _check_cancel()
                if pos_i < total_plies and forced_flags[pos_i] and (pos_i + 1) in needed and pos_lines[pos_i + 1] is not None:
                    nxt_raw = dict(pos_lines[pos_i + 1][0])
                    nxt_raw["pv_uci"] = [moves_uci[pos_i]] + list(nxt_raw.get("pv_uci", []))
                    pos_lines[pos_i] = [nxt_raw]
                else:
                    pos_lines[pos_i] = self._analyse_position(
                        eng,
                        boards[pos_i],
                        moves_uci[:pos_i],
                        nodes=preset.pass1_nodes,
                        depth=preset.pass1_depth,
                        multipv=1,
                        use_cache=settings.use_cache,
                        online_tb7=settings.online_tb7,
                    )
                if step % 2 == 0 or step == len(needed_sorted):
                    _send({
                        "type": "status",
                        "stage": "pass1",
                        "message": f"Pass 1/3 (MultiPV=1 ground truth): {step}/{len(needed_sorted)} positions",
                        "progress": round(0.04 + 0.54 * (step / max(1, len(needed_sorted))), 3),
                        "ply": pos_i,
                    })

            if pos_lines[0] is None:
                pos_lines[0] = [{"cp": 25, "mate": None, "wdl_w": 180, "wdl_d": 760, "wdl_l": 60, "depth": 0, "seldepth": 0, "nodes": 0, "nps": 0, "pv_uci": [], "source": "stockfish"}]
            for i in range(1, total_plies + 1):
                if pos_lines[i] is None:
                    pos_lines[i] = pos_lines[i - 1]

            # PASS 2: Flag candidates for MultiPV (Great, Brilliant, Tricky traps, and errors >= 0.025 EP)
            pass2_plies_set: set[int] = set()
            for i in range(total_plies):
                if is_book_list[i] or forced_flags[i]:
                    continue
                move = chess.Move.from_uci(moves_uci[i])
                sac = detect_sacrifice_offer(boards[i], move, allow_pawn_sac=False)
                sac_candidates[i] = sac

                before_raw = pos_lines[i][0]
                after_raw = pos_lines[i + 1][0]
                color = "white" if boards[i].turn == chess.WHITE else "black"
                best_uci = before_raw["pv_uci"][0] if before_raw.get("pv_uci") else None
                ep_bm = ep_for_mover(_raw_to_ep_white(before_raw, settings.bias_mode, avg_rating), color)
                ep_am = ep_for_mover(_raw_to_ep_white(after_raw, settings.bias_mode, avg_rating), color)
                approx_loss = 0.0 if best_uci == moves_uci[i] else max(0.0, ep_bm - ep_am)

                if best_uci == moves_uci[i] or sac is not None or approx_loss >= 0.02:
                    pass2_plies_set.add(i)
                # For Tricky (!?) trap detection: also MultiPV the OPPONENT's reply position (i+1)
                if 0.015 <= approx_loss <= 0.16 and not is_garbage_time_eval(before_raw.get("cp"), before_raw.get("mate")):
                    if i + 1 < total_plies and not boards[i + 1].is_game_over(claim_draw=True):
                        pass2_plies_set.add(i + 1)

            pass2_plies = sorted(pass2_plies_set)
            for step, i in enumerate(pass2_plies, start=1):
                _check_cancel()
                if boards[i].is_game_over(claim_draw=True):
                    continue
                mpv_lines = self._analyse_position(
                    eng,
                    boards[i],
                    moves_uci[:i],
                    nodes=preset.pass2_nodes,
                    depth=preset.pass2_depth,
                    multipv=preset.multipv,
                    use_cache=settings.use_cache,
                    online_tb7=False,
                )
                if mpv_lines:
                    p1 = pos_lines[i][0]
                    if p1.get("pv_uci") and mpv_lines[0].get("pv_uci") and p1["pv_uci"][0] == mpv_lines[0]["pv_uci"][0]:
                        pos_lines[i] = [p1] + [ln for ln in mpv_lines if ln.get("pv_uci") and ln["pv_uci"][0] != p1["pv_uci"][0]]
                    else:
                        pos_lines[i] = mpv_lines
                    verified_pass[i] = max(verified_pass[i], 2)
                if step % 2 == 0 or step == len(pass2_plies):
                    _send({
                        "type": "status",
                        "stage": "pass2",
                        "message": f"Pass 2/3 (MultiPV={preset.multipv} gaps & traps): {step}/{len(pass2_plies)} candidates",
                        "progress": round(0.58 + 0.22 * (step / max(1, len(pass2_plies))), 3),
                        "ply": i,
                    })

            # PASS 3: Deep Verification + Apples-to-Apples + Sacrifice Acceptance Proof
            pass3_targets: list[tuple[int, str]] = []
            for i in range(total_plies):
                if is_book_list[i] or forced_flags[i]:
                    continue
                before_raw = pos_lines[i][0]
                after_raw = pos_lines[i + 1][0]
                color = "white" if boards[i].turn == chess.WHITE else "black"
                best_uci = before_raw["pv_uci"][0] if before_raw.get("pv_uci") else None
                ep_bm = ep_for_mover(_raw_to_ep_white(before_raw, settings.bias_mode, avg_rating), color)
                ep_am = ep_for_mover(_raw_to_ep_white(after_raw, settings.bias_mode, avg_rating), color)
                delta = 0.0 if best_uci == moves_uci[i] else max(0.0, ep_bm - ep_am)

                near_boundary = any(abs(delta - t) <= BOUNDARY_HYSTERESIS for t in EP_THRESHOLDS.values())
                is_sac_cand = sac_candidates[i] is not None and delta <= 0.04
                is_big_swing = delta >= 0.14
                mate_flip = (before_raw.get("mate") is not None) != (after_raw.get("mate") is not None)

                if is_sac_cand:
                    pass3_targets.append((i, "sacrifice"))
                elif near_boundary or is_big_swing or mate_flip:
                    pass3_targets.append((i, "verify"))

            for step, (i, kind) in enumerate(pass3_targets, start=1):
                _check_cancel()
                if boards[i].is_game_over(claim_draw=True):
                    continue
                color = "white" if boards[i].turn == chess.WHITE else "black"
                deep_pv1 = self._analyse_position(
                    eng,
                    boards[i],
                    moves_uci[:i],
                    nodes=preset.pass3_nodes,
                    depth=preset.pass3_depth,
                    multipv=1,
                    use_cache=settings.use_cache,
                    online_tb7=False,
                )
                if deep_pv1:
                    d0 = deep_pv1[0]
                    d_uci = d0["pv_uci"][0] if d0.get("pv_uci") else ""
                    others = [ln for ln in (pos_lines[i] or [])[1:] if ln.get("pv_uci") and ln["pv_uci"][0] != d_uci]
                    pos_lines[i] = [d0] + others
                    verified_pass[i] = 3

                best_uci = pos_lines[i][0]["pv_uci"][0] if pos_lines[i][0].get("pv_uci") else None
                played_move = chess.Move.from_uci(moves_uci[i])
                if played_move.uci() != best_uci and not boards[i + 1].is_game_over(claim_draw=True):
                    re_eval = self._analyse_position(
                        eng,
                        boards[i],
                        moves_uci[:i],
                        nodes=max(preset.pass1_nodes, preset.pass3_nodes // 2),
                        depth=preset.pass3_depth,
                        multipv=1,
                        root_moves=[played_move],
                        use_cache=False,
                        online_tb7=False,
                    )
                    if re_eval:
                        played_override[i] = re_eval[0]

                sac = sac_candidates[i]
                if kind == "sacrifice" and sac is not None and sac.opponent_capture_uci:
                    cap_mv = chess.Move.from_uci(sac.opponent_capture_uci)
                    if cap_mv in boards[i + 1].legal_moves:
                        acc_res = self._analyse_position(
                            eng,
                            boards[i + 1],
                            moves_uci[: i + 1],
                            nodes=max(preset.pass1_nodes, preset.pass3_nodes // 2),
                            depth=preset.pass3_depth,
                            multipv=1,
                            root_moves=[cap_mv],
                            use_cache=False,
                            online_tb7=False,
                        )
                        if acc_res:
                            acc_ep_w = _raw_to_ep_white(acc_res[0], settings.bias_mode, avg_rating)
                            sac.accept_ep_mover = round(ep_for_mover(acc_ep_w, color), 4)
                            sac.accept_depth = acc_res[0].get("depth", 0)

                _send({
                    "type": "status",
                    "stage": "pass3",
                    "message": f"Pass 3/{pass_total} (Deep verification & sacrifice proofs): {step}/{len(pass3_targets)}",
                    "progress": round(0.75 + 0.14 * (step / max(1, len(pass3_targets))), 3),
                    "ply": i,
                })

        # PASS 4: Lc0 v0.32.1 Neural Oracle (Policy Prior P:, Entropy, WDL, Sharpness 4*W*L, Fortress check!)
        # ~0.01–0.03s per position on RTX 4050 cuda-fp16 -> whole game finishes in ~2-4 seconds!
        if use_hybrid_oracle:
            oracle_indices = sorted({
                pos_i for i in range(total_plies) if not is_book_list[i]
                for pos_i in (i, i + 1)
                if pos_i <= total_plies and not boards[pos_i].is_game_over(claim_draw=True)
            })
            # Slightly deeper neural pass on sharp/candidate positions, ultra-fast 1-node/60-node on others
            oracle_nodes = 180 if settings.preset in ("deep", "ultra") else 80
            for step, pos_i in enumerate(oracle_indices, start=1):
                _check_cancel()
                ins = self.oracle.query(moves_uci[:pos_i], boards[pos_i].turn == chess.WHITE, nodes=oracle_nodes)
                neural_insights[pos_i] = ins
                if step % 6 == 0 or step == len(oracle_indices):
                    _send({
                        "type": "status",
                        "stage": "pass4",
                        "message": f"Pass 4/4 (Lc0 RTX 4050 policy, sharpness & fortress scan): {step}/{len(oracle_indices)}",
                        "progress": round(0.89 + 0.10 * (step / max(1, len(oracle_indices))), 3),
                        "ply": pos_i,
                    })

        display_engine_name = (
            f"Hybrid · {self._engine_name} + Lc0 v0.32.1"
            if eng_type == "hybrid" and use_hybrid_oracle
            else self._engine_name
        )

        review = _assemble_review(
            review_id=str(uuid.uuid4())[:12],
            pgn=pgn_text,
            meta=meta,
            settings=settings,
            engine_name=display_engine_name,
            syzygy_files=self.syzygy_files,
            book_entries=self.opening_book.entry_count,
            boards=boards,
            moves_uci=moves_uci,
            clocks=clocks,
            time_spent=time_spent,
            is_book_list=is_book_list,
            eco_after=eco_after,
            canonical_opening=(canonical_opening.eco, canonical_opening.name) if canonical_opening else None,
            phases=phases,
            phase_transitions=phase_transitions,
            forced_flags=forced_flags,
            pos_lines=pos_lines,
            played_override=played_override,
            sac_candidates=sac_candidates,
            verified_pass=verified_pass,
            neural_insights=neural_insights,
            elapsed_seconds=round(time.time() - t0, 2),
        )
        _send({"type": "status", "stage": "done", "message": "ULTRA Review complete!", "progress": 1.0})
        return review


def _compute_avg_rating(w_rating: Optional[int], b_rating: Optional[int]) -> int:
    if w_rating and b_rating:
        return int(round((w_rating + b_rating) / 2))
    return w_rating or b_rating or 1500


def _raw_to_ep_white(raw: dict[str, Any], bias_mode: BiasMode, avg_rating: int) -> float:
    if raw.get("is_checkmate_terminal"):
        return 0.0 if raw.get("loser_is_white") else 1.0
    # Standalone Lc0's centipawn scale is compressed vs Stockfish 19: prefer its true neural WDL!
    eff_bias: BiasMode = "engine" if (raw.get("source") == "lc0" and raw.get("wdl_w") is not None and bias_mode == "chesscom") else bias_mode
    return cp_or_mate_to_ep_white(
        cp=raw.get("cp"),
        mate=raw.get("mate"),
        wdl_w=raw.get("wdl_w"),
        wdl_d=raw.get("wdl_d"),
        wdl_l=raw.get("wdl_l"),
        bias_mode=eff_bias,
        avg_rating=avg_rating,
    )


def _raw_to_snapshot(raw: dict[str, Any], bias_mode: BiasMode, avg_rating: int) -> EvalSnapshot:
    ep_w = round(_raw_to_ep_white(raw, bias_mode, avg_rating), 4)
    is_term = bool(raw.get("is_checkmate_terminal"))
    mate_val = None if is_term else raw.get("mate")
    cp_val = (-10000 if raw.get("loser_is_white") else 10000) if is_term else raw.get("cp")
    is_tb = is_tb_sentinel_cp(cp_val, mate_val, is_terminal=is_term)
    tb_lbl = format_tb_label(cp_val) if (is_tb and cp_val is not None) else None
    return EvalSnapshot(
        cp=cp_val,
        mate=mate_val,
        wdl_w=raw.get("wdl_w"),
        wdl_d=raw.get("wdl_d"),
        wdl_l=raw.get("wdl_l"),
        ep_white=ep_w,
        depth=int(raw.get("depth", 0)),
        seldepth=int(raw.get("seldepth", 0)),
        nodes=int(raw.get("nodes", 0)),
        nps=int(raw.get("nps", 0)),
        is_tb_sentinel=is_tb,
        tb_label=tb_lbl,
        source=raw.get("source", "stockfish"),
    )


def _build_player_summary(
    moves: list[MoveReview],
    color_str: str,
    name: str,
    known_r: Optional[int],
    opp_r: Optional[int],
    result: str,
    initial_ep_white: float,
) -> PlayerSummary:
    caps, li, acpl, active_acpl, garbage_pct, p_ca, p_li = compute_player_accuracies(moves, color_str, initial_ep_white)
    counts = {c: 0 for c in ALL_CLASSES}
    non_book = 0
    for m in moves:
        if m.color == color_str:
            counts[m.classification] = counts.get(m.classification, 0) + 1
            if not m.is_book and not m.is_forced:
                non_book += 1
    gr, pure_r, ci = estimate_game_rating_v2(
        moves, color_str, caps, active_acpl, known_rating=known_r, opp_rating=opp_r, result=result
    )
    skills = compute_skill_badges(moves, color_str)
    clk_stats = compute_clock_stats(moves, color_str)
    btax: dict[str, int] = {}
    ents: list[float] = []
    sharps: list[float] = []
    surprises = 0
    for m in moves:
        if m.color != color_str or m.is_book:
            continue
        if m.blunder_type:
            btax[m.blunder_type] = btax.get(m.blunder_type, 0) + 1
        if m.policy_entropy is not None and not m.is_garbage_time:
            ents.append(m.policy_entropy)
        if m.sharpness is not None and not m.is_garbage_time:
            sharps.append(m.sharpness)
        if "surprise_find" in m.secondary_flags:
            surprises += 1
    return PlayerSummary(
        name=name,
        rating=known_r,
        caps_accuracy=caps,
        lichess_accuracy=li,
        acpl=acpl,
        active_acpl=active_acpl,
        garbage_pct=garbage_pct,
        game_rating=gr,
        pure_perf_rating=pure_r,
        perf_ci=ci,
        phase_caps_accuracy=p_ca,
        phase_lichess_accuracy=p_li,
        skills=skills,
        clock_stats=clk_stats,
        blunder_taxonomy=btax,
        avg_complexity=round(sum(ents) / len(ents), 1) if ents else 0.0,
        avg_sharpness=round(sum(sharps) / len(sharps), 1) if sharps else 0.0,
        avg_surprise_hits=surprises,
        counts=counts,
        non_book_moves=non_book,
    )


def _time_tag(clk: Optional[float], spent: Optional[float]) -> Optional[str]:
    if clk is not None and clk <= 15.0:
        return "flag"
    if clk is not None and clk <= 30.0:
        return "pressure"
    if spent is not None and spent <= 2.0:
        return "rushed"
    if spent is not None and spent >= 15.0:
        return "deep"
    return None


def _assemble_review(
    *,
    review_id: str,
    pgn: str,
    meta: GameMeta,
    settings: ReviewSettings,
    engine_name: str,
    syzygy_files: int,
    book_entries: int,
    boards: list[chess.Board],
    moves_uci: list[str],
    clocks: list[Optional[float]],
    time_spent: list[Optional[float]],
    is_book_list: list[bool],
    eco_after: list[Any],
    canonical_opening: Optional[tuple[str, str]],
    phases: list[Any],
    phase_transitions: dict[str, Optional[int]],
    forced_flags: list[bool],
    pos_lines: list[Optional[list[dict[str, Any]]]],
    played_override: list[Optional[dict[str, Any]]],
    sac_candidates: list[Optional[SacrificeInfo]],
    verified_pass: list[int],
    neural_insights: Optional[list[Optional[NeuralPositionInsight]]] = None,
    elapsed_seconds: float,
) -> FullReview:
    w_rating = settings.white_rating_override or meta.white_elo
    b_rating = settings.black_rating_override or meta.black_elo
    avg_rating = _compute_avg_rating(w_rating, b_rating)
    initial_eval = _raw_to_snapshot(pos_lines[0][0], settings.bias_mode, avg_rating)  # type: ignore[index]
    last_book_idx = max((i for i, bk in enumerate(is_book_list) if bk), default=-1)

    reviews: list[MoveReview] = []
    prev_move_obj: Optional[chess.Move] = None
    prev_ep_loss = 0.0
    prev_was_opp_error = False
    ep_before_prev_for_next_mover: Optional[float] = None

    for i, uci in enumerate(moves_uci):
        board_before = boards[i]
        board_after = boards[i + 1]
        move = chess.Move.from_uci(uci)
        color: str = "white" if board_before.turn == chess.WHITE else "black"
        opp_color: str = "black" if color == "white" else "white"
        mover_rating = (w_rating if color == "white" else b_rating) or avg_rating

        before_list = pos_lines[i] or []
        after_list = pos_lines[i + 1] or []
        before_raw = before_list[0]
        after_raw_final = after_list[0]
        played_raw = played_override[i] if played_override[i] is not None else after_raw_final

        eval_before = _raw_to_snapshot(before_raw, settings.bias_mode, avg_rating)
        eval_after = _raw_to_snapshot(played_raw, settings.bias_mode, avg_rating)

        best_uci = before_raw["pv_uci"][0] if before_raw.get("pv_uci") else None
        best_san = None
        if best_uci:
            try:
                best_san = board_before.san(chess.Move.from_uci(best_uci))
            except Exception:
                pass

        # Opponent threat & narrow-refutation gap (for red threat arrow + Tricky !?)
        threat_uci = after_raw_final["pv_uci"][0] if after_raw_final.get("pv_uci") else None
        threat_san = None
        if threat_uci and not board_after.is_game_over(claim_draw=True):
            try:
                t_mv = chess.Move.from_uci(threat_uci)
                if t_mv in board_after.legal_moves:
                    threat_san = board_after.san(t_mv)
                else:
                    threat_uci = None
            except Exception:
                threat_uci = None
        opp_gap_after: Optional[float] = None
        if len(after_list) >= 2:
            ep1 = ep_for_mover(_raw_to_ep_white(after_list[0], settings.bias_mode, avg_rating), opp_color)
            ep2 = ep_for_mover(_raw_to_ep_white(after_list[1], settings.bias_mode, avg_rating), opp_color)
            opp_gap_after = round(max(0.0, ep1 - ep2), 4)

        top_pvs: list[PVLine] = []
        for rank, ln in enumerate(before_list, start=1):
            pv_u = ln.get("pv_uci", [])
            if not pv_u:
                continue
            pv_s = _pv_uci_to_san(board_before, pv_u, max_len=8)
            ep_w = _raw_to_ep_white(ln, settings.bias_mode, avg_rating)
            top_pvs.append(
                PVLine(
                    rank=rank,
                    uci=pv_u[0],
                    san=pv_s[0] if pv_s else pv_u[0],
                    cp=ln.get("cp"),
                    mate=ln.get("mate"),
                    wdl_w=ln.get("wdl_w"),
                    wdl_d=ln.get("wdl_d"),
                    wdl_l=ln.get("wdl_l"),
                    ep_mover=round(ep_for_mover(ep_w, color), 4),
                    pv_uci=pv_u[:8],
                    pv_san=pv_s,
                    depth=int(ln.get("depth", 0)),
                    nodes=int(ln.get("nodes", 0)),
                )
            )

        best_ep_mover = ep_for_mover(eval_before.ep_white, color)
        if best_uci == uci or is_book_list[i] or forced_flags[i]:
            played_ep_mover = best_ep_mover
            ep_loss = 0.0
            cp_loss = 0
        else:
            played_ep_mover = ep_for_mover(eval_after.ep_white, color)
            ep_loss = max(0.0, best_ep_mover - played_ep_mover)
            cp_b = score_to_display_cp(eval_before.cp, eval_before.mate)
            cp_a = score_to_display_cp(eval_after.cp, eval_after.mate)
            cp_loss = max(0, (cp_b if color == "white" else -cp_b) - (cp_a if color == "white" else -cp_a))

        mate_b_m = (eval_before.mate if color == "white" else -eval_before.mate) if eval_before.mate is not None else None
        mate_a_m = None
        if played_raw.get("is_checkmate_terminal"):
            mate_a_m = -1 if (played_raw.get("loser_is_white") == (color == "white")) else 1
        elif eval_after.mate is not None:
            mate_a_m = eval_after.mate if color == "white" else -eval_after.mate

        # Hybrid Lc0 neural signals for this move
        n_before = neural_insights[i] if neural_insights and i < len(neural_insights) else None
        n_after = neural_insights[i + 1] if neural_insights and (i + 1) < len(neural_insights) else None
        pol_played = round(n_before.policies[uci], 4) if (n_before and uci in n_before.policies) else (0.005 if n_before and n_before.policies else None)
        pol_best = round(n_before.policies[best_uci], 4) if (n_before and best_uci and best_uci in n_before.policies) else (n_before.top_policy_prob if n_before else None)
        pol_opp_best = round(n_after.policies[threat_uci], 4) if (n_after and threat_uci and threat_uci in n_after.policies) else (n_after.top_policy_prob if n_after else None)
        pol_entropy = n_before.policy_entropy if n_before else None
        sharpness = n_before.sharpness if n_before else None
        lc0_wdl_w = n_after.wdl_w if n_after else None
        lc0_wdl_d = n_after.wdl_d if n_after else None
        lc0_wdl_l = n_after.wdl_l if n_after else None
        lc0_ep_w = n_after.ep_white if n_after else None
        eng_disagree = round(abs(eval_after.ep_white - lc0_ep_w), 4) if lc0_ep_w is not None else None
        is_fortress = bool(
            eng_disagree is not None
            and eng_disagree >= 0.18
            and n_after is not None
            and n_after.wdl_d >= 350
        )

        cp_before_m = (eval_before.cp if color == "white" else -eval_before.cp) if eval_before.cp is not None else None
        mat_lost = (
            estimate_material_lost_vs_best(
                board_before,
                move,
                list(before_raw.get("pv_uci") or []),
                list(played_raw.get("pv_uci") or []),
            )
            if (best_uci != move.uci() and not is_book_list[i] and not forced_flags[i])
            else 0.0
        )
        cls, secondary, reason = classify_move(
            board_before=board_before,
            move=move,
            prev_move=prev_move_obj,
            prev_ep_loss=prev_ep_loss,
            prev_was_opp_error=prev_was_opp_error,
            ep_before_opp_mover_pov=ep_before_prev_for_next_mover,
            is_book=is_book_list[i],
            is_forced=forced_flags[i],
            best_move_uci=best_uci,
            top_pvs=top_pvs,
            best_ep_mover=best_ep_mover,
            played_ep_mover=played_ep_mover,
            ep_loss=ep_loss,
            mate_before_mover=mate_b_m,
            mate_after_mover=mate_a_m,
            sacrifice=sac_candidates[i],
            opp_gap_after=opp_gap_after,
            policy_prior=pol_played,
            opp_best_policy=pol_opp_best,
            strictness=settings.strictness,
            mover_rating=mover_rating,
            phase=phases[i],
            material_lost=mat_lost,
            cp_before_mover=cp_before_m,
        )

        motifs = extract_tactical_motifs(board_before, move)
        b_type = classify_blunder_type(
            cls=cls,
            phase=phases[i],
            motifs=motifs,
            secondary=secondary,
            policy_prior=pol_played,
            sharpness=sharpness,
            time_spent=time_spent[i],
            clock_seconds=clocks[i],
            is_fortress_suspect=is_fortress,
        )
        mat_diff, cap_w, cap_b = compute_material_and_captures(board_after)
        eco_obj = eco_after[i]
        is_garbage = is_garbage_time_eval(eval_before.cp, eval_before.mate)
        caps_acc = None if (is_book_list[i] or forced_flags[i]) else round(caps2_move_accuracy(best_ep_mover, played_ep_mover), 1)
        li_acc = None if (is_book_list[i] or forced_flags[i]) else round(lichess_move_accuracy(best_ep_mover, played_ep_mover), 1)

        mr = MoveReview(
            ply=i + 1,
            move_number=i // 2 + 1,
            color=color,  # type: ignore[arg-type]
            san=board_before.san(move),
            uci=uci,
            from_sq=chess.square_name(move.from_square),
            to_sq=chess.square_name(move.to_square),
            fen_before=board_before.fen(),
            fen_after=board_after.fen(),
            phase=phases[i],
            is_book=is_book_list[i],
            is_forced=forced_flags[i],
            is_garbage_time=is_garbage,
            opening_eco=eco_obj.eco if eco_obj else None,
            opening_name=eco_obj.name if eco_obj else None,
            eval_before=eval_before,
            eval_after=eval_after,
            best_move_uci=best_uci,
            best_move_san=best_san,
            threat_uci=threat_uci,
            threat_san=threat_san,
            opp_gap_after=opp_gap_after,
            policy_prior=pol_played,
            best_policy_prior=pol_best,
            opp_best_policy=pol_opp_best,
            policy_entropy=pol_entropy,
            sharpness=sharpness,
            lc0_wdl_w=lc0_wdl_w,
            lc0_wdl_d=lc0_wdl_d,
            lc0_wdl_l=lc0_wdl_l,
            lc0_ep_white=lc0_ep_w,
            engine_disagreement=eng_disagree,
            is_fortress_suspect=is_fortress,
            blunder_type=b_type,
            top_pvs=top_pvs,
            played_ep_mover=round(played_ep_mover, 4),
            best_ep_mover=round(best_ep_mover, 4),
            ep_loss=round(ep_loss, 4),
            cp_loss=cp_loss,
            classification=cls,
            secondary_flags=secondary,
            classification_reason=reason,
            sacrifice=sac_candidates[i],
            motifs=motifs,
            material_diff_white=mat_diff,
            captured_by_white=cap_w,
            captured_by_black=cap_b,
            clock_seconds=clocks[i],
            time_spent_seconds=time_spent[i],
            time_tag=_time_tag(clocks[i], time_spent[i]),
            caps_move_accuracy=caps_acc,
            lichess_move_accuracy=li_acc,
            verified_pass=4 if n_before is not None else verified_pass[i],
        )
        mr.coach_comment = generate_move_comment(mr, is_last_book=(i == last_book_idx))
        reviews.append(mr)

        ep_before_prev_for_next_mover = ep_for_mover(eval_before.ep_white, opp_color)
        prev_ep_loss = ep_loss
        prev_was_opp_error = cls in ("mistake", "blunder", "miss") or ep_loss >= EP_THRESHOLDS["inaccuracy_max"]
        prev_move_obj = move

    ws = _build_player_summary(reviews, "white", meta.white, w_rating, b_rating, meta.result, initial_eval.ep_white)
    bs = _build_player_summary(reviews, "black", meta.black, b_rating, w_rating, meta.result, initial_eval.ep_white)
    key_moments = select_key_moments(reviews, max_moments=8)
    coach_summary = generate_game_summary(
        ws, bs, meta.result,
        canonical_opening[1] if canonical_opening else meta.opening_name,
        canonical_opening[0] if canonical_opening else meta.eco,
    )

    return FullReview(
        id=review_id,
        created_at=datetime.now(timezone.utc).isoformat(),
        pgn=pgn,
        meta=meta,
        settings=settings,
        engine_name=engine_name,
        syzygy_files=syzygy_files,
        book_entries=book_entries,
        opening_eco=canonical_opening[0] if canonical_opening else meta.eco,
        opening_name=canonical_opening[1] if canonical_opening else meta.opening_name,
        phase_transitions=phase_transitions,
        initial_eval=initial_eval,
        moves=reviews,
        white_summary=ws,
        black_summary=bs,
        key_moments=key_moments,
        coach_summary=coach_summary,
        elapsed_seconds=elapsed_seconds,
    )


def reclassify_review(
    review: FullReview,
    bias_mode: BiasMode,
    strictness: Strictness,
    white_rating_override: Optional[int],
    black_rating_override: Optional[int],
) -> FullReview:
    new_settings = review.settings.model_copy(
        update={
            "bias_mode": bias_mode,
            "strictness": strictness,
            "white_rating_override": white_rating_override,
            "black_rating_override": black_rating_override,
        }
    )
    w_r = white_rating_override or review.meta.white_elo
    b_r = black_rating_override or review.meta.black_elo
    avg_r = _compute_avg_rating(w_r, b_r)

    def _re_snap(snap: EvalSnapshot) -> EvalSnapshot:
        is_cm_term = snap.source == "terminal" and snap.cp in (-10000, 10000)
        is_tb = is_tb_sentinel_cp(snap.cp, snap.mate, is_terminal=is_cm_term)
        if is_cm_term:
            ep_w = 0.0 if snap.cp == -10000 else 1.0
        elif snap.source == "lc0" and bias_mode == "chesscom" and snap.wdl_w is not None and snap.wdl_d is not None and snap.wdl_l is not None:
            tot = snap.wdl_w + snap.wdl_d + snap.wdl_l
            ep_w = round((snap.wdl_w + 0.5 * snap.wdl_d) / tot, 4) if tot > 0 else round(
                cp_or_mate_to_ep_white(snap.cp, snap.mate, snap.wdl_w, snap.wdl_d, snap.wdl_l, bias_mode, avg_r), 4
            )
        else:
            ep_w = round(
                cp_or_mate_to_ep_white(snap.cp, snap.mate, snap.wdl_w, snap.wdl_d, snap.wdl_l, bias_mode, avg_r), 4
            )
        return snap.model_copy(
            update={
                "ep_white": ep_w,
                "is_tb_sentinel": is_tb,
                "tb_label": format_tb_label(snap.cp) if (is_tb and snap.cp is not None) else None,
            }
        )

    init_eval = _re_snap(review.initial_eval)
    moves: list[MoveReview] = []
    last_book_idx = max((i for i, m in enumerate(review.moves) if m.is_book), default=-1)
    prev_move: Optional[chess.Move] = None
    prev_ep_loss = 0.0
    prev_was_opp_error = False
    ep_before_prev_for_next: Optional[float] = None

    for i, m in enumerate(review.moves):
        b_before = chess.Board(m.fen_before)
        mv = chess.Move.from_uci(m.uci)
        ev_b = _re_snap(m.eval_before)
        ev_a = _re_snap(m.eval_after)
        mover_r = (w_r if m.color == "white" else b_r) or avg_r

        re_pvs = [
            pv.model_copy(update={"ep_mover": round(ep_for_mover(
                cp_or_mate_to_ep_white(pv.cp, pv.mate, pv.wdl_w, pv.wdl_d, pv.wdl_l, bias_mode, avg_r), m.color
            ), 4)})
            for pv in m.top_pvs
        ]
        best_ep_m = ep_for_mover(ev_b.ep_white, m.color)
        if m.best_move_uci == m.uci or m.is_book or m.is_forced:
            played_ep_m = best_ep_m
            ep_loss = 0.0
        else:
            played_ep_m = ep_for_mover(ev_a.ep_white, m.color)
            ep_loss = max(0.0, best_ep_m - played_ep_m)

        mate_b_m = (ev_b.mate if m.color == "white" else -ev_b.mate) if ev_b.mate is not None else None
        mate_a_m = (ev_a.mate if m.color == "white" else -ev_a.mate) if ev_a.mate is not None else None

        cp_before_m = (ev_b.cp if m.color == "white" else -ev_b.cp) if ev_b.cp is not None else None
        mat_lost = (
            estimate_material_lost_vs_best(b_before, mv, m.top_pvs[0].pv_uci if m.top_pvs else [], [])
            if (m.best_move_uci != m.uci and not m.is_book and not m.is_forced)
            else 0.0
        )
        cls, secondary, reason = classify_move(
            board_before=b_before,
            move=mv,
            prev_move=prev_move,
            prev_ep_loss=prev_ep_loss,
            prev_was_opp_error=prev_was_opp_error,
            ep_before_opp_mover_pov=ep_before_prev_for_next,
            is_book=m.is_book,
            is_forced=m.is_forced,
            best_move_uci=m.best_move_uci,
            top_pvs=re_pvs,
            best_ep_mover=best_ep_m,
            played_ep_mover=played_ep_m,
            ep_loss=ep_loss,
            mate_before_mover=mate_b_m,
            mate_after_mover=mate_a_m,
            sacrifice=m.sacrifice,
            opp_gap_after=m.opp_gap_after,
            policy_prior=m.policy_prior,
            opp_best_policy=m.opp_best_policy,
            strictness=strictness,
            mover_rating=mover_r,
            phase=m.phase,
            material_lost=mat_lost,
            cp_before_mover=cp_before_m,
        )
        b_type = classify_blunder_type(
            cls=cls,
            phase=m.phase,
            motifs=m.motifs,
            secondary=secondary,
            policy_prior=m.policy_prior,
            sharpness=m.sharpness,
            time_spent=m.time_spent_seconds,
            clock_seconds=m.clock_seconds,
            is_fortress_suspect=m.is_fortress_suspect,
        )

        caps_acc = None if (m.is_book or m.is_forced) else round(caps2_move_accuracy(best_ep_m, played_ep_m), 1)
        li_acc = None if (m.is_book or m.is_forced) else round(lichess_move_accuracy(best_ep_m, played_ep_m), 1)

        updated = m.model_copy(
            update={
                "eval_before": ev_b,
                "eval_after": ev_a,
                "top_pvs": re_pvs,
                "best_ep_mover": round(best_ep_m, 4),
                "played_ep_mover": round(played_ep_m, 4),
                "ep_loss": round(ep_loss, 4),
                "classification": cls,
                "secondary_flags": secondary,
                "classification_reason": reason,
                "blunder_type": b_type,
                "is_garbage_time": is_garbage_time_eval(ev_b.cp, ev_b.mate),
                "caps_move_accuracy": caps_acc,
                "lichess_move_accuracy": li_acc,
            }
        )
        updated.coach_comment = generate_move_comment(updated, is_last_book=(i == last_book_idx))
        moves.append(updated)

        next_color = "black" if m.color == "white" else "white"
        ep_before_prev_for_next = ep_for_mover(ev_b.ep_white, next_color)
        prev_ep_loss = ep_loss
        prev_was_opp_error = cls in ("mistake", "blunder", "miss") or ep_loss >= EP_THRESHOLDS["inaccuracy_max"]
        prev_move = mv

    ws = _build_player_summary(moves, "white", review.meta.white, w_r, b_r, review.meta.result, init_eval.ep_white)
    bs = _build_player_summary(moves, "black", review.meta.black, b_r, w_r, review.meta.result, init_eval.ep_white)
    kms = select_key_moments(moves, max_moments=8)
    summary = generate_game_summary(ws, bs, review.meta.result, review.opening_name, review.opening_eco)

    return review.model_copy(
        update={
            "settings": new_settings,
            "initial_eval": init_eval,
            "moves": moves,
            "white_summary": ws,
            "black_summary": bs,
            "key_moments": kms,
            "coach_summary": summary,
        }
    )


def export_annotated_pgn(review: FullReview) -> str:
    game = chess.pgn.Game()
    game.headers["Event"] = review.meta.event
    if review.meta.site:
        game.headers["Site"] = review.meta.site
    if review.meta.date:
        game.headers["Date"] = review.meta.date
    game.headers["White"] = review.meta.white
    game.headers["Black"] = review.meta.black
    if review.meta.white_elo:
        game.headers["WhiteElo"] = str(review.meta.white_elo)
    if review.meta.black_elo:
        game.headers["BlackElo"] = str(review.meta.black_elo)
    game.headers["Result"] = review.meta.result
    if review.opening_eco:
        game.headers["ECO"] = review.opening_eco
    if review.opening_name:
        game.headers["Opening"] = review.opening_name
    game.headers["Annotator"] = f"Local Stockfish Review V2 ({review.engine_name}, {review.settings.bias_mode})"

    node = game
    for m in review.moves:
        nxt = node.add_variation(chess.Move.from_uci(m.uci))
        if m.classification in NAG_MAP:
            nxt.nags.add(NAG_MAP[m.classification])
        ev = m.eval_after
        if ev.is_tb_sentinel and ev.tb_label:
            ev_tag = ev.tb_label
        elif ev.mate is not None:
            ev_tag = f"#{'+' if ev.mate > 0 else '-'}{abs(ev.mate)}"
        elif ev.cp is not None:
            ev_tag = f"{ev.cp / 100.0:.2f}"
        else:
            ev_tag = "0.00"
        parts = [f"[%eval {ev_tag}]", f"[{m.classification.upper()}] {m.coach_comment}"]
        if m.best_move_san and m.best_move_uci != m.uci and m.classification in ("inaccuracy", "mistake", "miss", "blunder"):
            parts.append(f"Best: {m.best_move_san}")
        if hasattr(nxt, "comments"):
            nxt.comments.append(" ".join(parts))
        else:
            nxt.comment = " ".join(parts)
        node = nxt

    return str(game)
