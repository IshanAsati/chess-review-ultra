"""Build memory-mapped training shards for the Chessformer.

Sources
-------
* Lichess / local PGNs (optionally `.pgn.zst` via streaming zstd) -> real human moves.
* Stockfish self-play at fixed strengths -> fills Elo buckets 600..2200 that real
  local PGNs do not cover.

Per position (ply > 10) we store:
    fen before/after, Elo buckets, compact board arrays, packed legal from->to mask,
    played from->to + promotion class, concepts (heuristic), and after evaluation:
    WDL target (distilled from Stockfish or `[%eval]` tags), blunder label
    (deltaEP >= 0.15 on the played move).

Outputs (per shard directory `shard_XXXXX/`): .npy arrays + manifest.json.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import multiprocessing as mp
import random
import re
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

import chess
import chess.pgn

from .encoding import (
    CONCEPT_NAMES,
    ELO_MAX,
    ELO_MIN,
    NUM_ELO_BUCKETS,
    PROMO_TO_IDX,
    board_arrays,
    bucket_to_elo,
    compute_concepts,
    elo_to_bucket,
    ep_from_wdl,
    legal_fromto_mask_bool,
    pack_mask,
    wdl_from_cp,
)

MIN_PLY = 10  # keep positions with ply > 10
FEN_DTYPE = "<U120"
EVAL_RE = re.compile(r"\[%eval\s+([^\s\]]+)\s*\]")

PROMO_PIECE_TO_IDX = {
    chess.QUEEN: PROMO_TO_IDX["q"],
    chess.ROOK: PROMO_TO_IDX["r"],
    chess.BISHOP: PROMO_TO_IDX["b"],
    chess.KNIGHT: PROMO_TO_IDX["n"],
}

# elo value -> (skill level, nodes, random move probability) for synthetic self-play.
SELFPLAY_TABLE = {
    600: (0, 80, 0.45),
    700: (0, 110, 0.37),
    800: (1, 150, 0.30),
    900: (2, 200, 0.26),
    1000: (2, 250, 0.22),
    1100: (3, 320, 0.18),
    1200: (4, 400, 0.15),
    1300: (5, 520, 0.12),
    1400: (6, 650, 0.10),
    1500: (7, 820, 0.08),
    1600: (8, 1000, 0.06),
    1700: (9, 1250, 0.045),
    1800: (10, 1500, 0.03),
    1900: (11, 1800, 0.02),
    2000: (12, 2200, 0.01),
    2100: (14, 2700, 0.005),
    2200: (16, 3200, 0.0),
}


# ---------------------------------------------------------------------------
# Stockfish helpers
# ---------------------------------------------------------------------------

def _open_sf(path: str) -> subprocess.Popen:
    proc = subprocess.Popen(
        [path],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        bufsize=1,
    )
    assert proc.stdin is not None and proc.stdout is not None
    proc.stdin.write("uci\n")
    proc.stdin.flush()
    for line in proc.stdout:
        if line.strip() == "uciok":
            break
    return proc


def _sf_setoption(proc: subprocess.Popen, name: str, value) -> None:
    assert proc.stdin is not None and proc.stdout is not None
    proc.stdin.write(f"setoption name {name} value {value}\nisready\n")
    proc.stdin.flush()
    for line in proc.stdout:
        if line.strip() == "readyok":
            break


def _sf_close(proc: subprocess.Popen) -> None:
    try:
        assert proc.stdin is not None
        proc.stdin.write("quit\n")
        proc.stdin.flush()
        proc.wait(timeout=5)
    except Exception:
        proc.kill()


def _parse_score_line(line: str) -> int | None:
    i = line.find(" score ")
    if i < 0:
        return None
    parts = line[i + 7 :].split()
    if len(parts) < 2:
        return None
    kind, val = parts[0], parts[1]
    if kind == "cp":
        try:
            return int(val)
        except ValueError:
            return None
    if kind == "mate":
        try:
            m = int(val)
        except ValueError:
            return None
        return 3000 if m > 0 else -3000
    return None


def _sf_go(proc: subprocess.Popen, position_cmd: str, nodes: int) -> int:
    assert proc.stdin is not None and proc.stdout is not None
    proc.stdin.write(f"{position_cmd}\ngo nodes {nodes}\n")
    proc.stdin.flush()
    last = 0
    for line in proc.stdout:
        if line.startswith("info"):
            cp = _parse_score_line(line)
            if cp is not None:
                last = cp
        if line.startswith("bestmove"):
            break
    return last


_WORKER_SF: subprocess.Popen | None = None
_WORKER_NODES: int = 0


def _eval_worker_init(sf_path: str, nodes: int) -> None:
    global _WORKER_SF, _WORKER_NODES
    _WORKER_SF = _open_sf(sf_path)
    _WORKER_NODES = nodes
    _sf_setoption(_WORKER_SF, "Threads", 1)
    _sf_setoption(_WORKER_SF, "Hash", 32)


def _eval_worker_chunk(fens: list[str]) -> list[int]:
    assert _WORKER_SF is not None
    out: list[int] = []
    for fen in fens:
        cp = _sf_go(_WORKER_SF, f"position fen {fen}", _WORKER_NODES)
        out.append(max(-2000, min(2000, cp)))
    return out


def eval_fens_parallel(
    fens: list[str], sf_path: str, nodes: int, workers: int
) -> list[int]:
    if not fens:
        return []
    if workers <= 1 or len(fens) < 8:
        proc = _open_sf(sf_path)
        _sf_setoption(proc, "Threads", 2)
        _sf_setoption(proc, "Hash", 64)
        try:
            return [
                max(-2000, min(2000, _sf_go(proc, f"position fen {f}", nodes)))
                for f in fens
            ]
        finally:
            _sf_close(proc)

    n_chunks = min(workers, len(fens))
    chunks = [fens[i::n_chunks] for i in range(n_chunks)]
    results: list[int] = [0] * len(fens)
    with mp.Pool(
        processes=n_chunks,
        initializer=_eval_worker_init,
        initargs=(sf_path, nodes),
    ) as pool:
        chunk_results = pool.map(_eval_worker_chunk, chunks)
    for c_idx, vals in enumerate(chunk_results):
        for j, v in enumerate(vals):
            results[c_idx + j * n_chunks] = v
    return results


class SFPlayer:
    """Persistent Stockfish used to generate self-play games at a chosen strength."""

    def __init__(self, sf_path: str, skill: int, nodes: int):
        self.proc = _open_sf(sf_path)
        self.nodes = nodes
        _sf_setoption(self.proc, "Threads", 1)
        _sf_setoption(self.proc, "Hash", 32)
        _sf_setoption(self.proc, "Skill Level", skill)

    def best_move(self, moves_uci: list[str]) -> str | None:
        pos = "position startpos"
        if moves_uci:
            pos += " moves " + " ".join(moves_uci)
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(f"{pos}\ngo nodes {self.nodes}\n")
        self.proc.stdin.flush()
        for line in self.proc.stdout:
            if line.startswith("bestmove"):
                tok = line.split()[1]
                return None if tok == "(none)" else tok
        return None

    def close(self) -> None:
        _sf_close(self.proc)


# ---------------------------------------------------------------------------
# PGN parsing helpers
# ---------------------------------------------------------------------------

def parse_eval_comment_white(comment: str) -> float | None:
    """Parse Lichess `[%eval 0.25]` / `[%eval #3]` -> white-POV centipawns."""
    if not comment:
        return None
    m = EVAL_RE.search(comment)
    if not m:
        return None
    tok = m.group(1)
    try:
        if tok.startswith("#"):
            mate = int(tok[1:])
            return 3000.0 if mate > 0 else -3000.0
        return float(tok) * 100.0
    except ValueError:
        return None


def _parse_int(v: str, default: int = 1200) -> int:
    try:
        return int(str(v).split("?")[0].strip())
    except (ValueError, TypeError):
        return default


def iter_pgn_games(path: str | None, file_handle=None, is_zst: bool = False):
    if path is not None and is_zst:
        import zstandard

        fh = open(path, "rb")
        reader = zstandard.ZstdDecompressor().stream_reader(fh)
        text = io.TextIOWrapper(reader, encoding="utf-8", errors="ignore")
        try:
            while True:
                game = chess.pgn.read_game(text)
                if game is None:
                    break
                yield game
        finally:
            text.close()
            fh.close()
    else:
        handle = file_handle if file_handle is not None else open(path, "r", encoding="utf-8", errors="ignore")
        try:
            while True:
                game = chess.pgn.read_game(handle)
                if game is None:
                    break
                yield game
        finally:
            if file_handle is None:
                handle.close()


def game_moves_and_comments(game) -> tuple[list[chess.Move], list[str]]:
    moves: list[chess.Move] = []
    comments: list[str] = []
    node = game
    while node.variations:
        nxt = node.variation(0)
        moves.append(nxt.move)
        # python-chess 1.x exposes `.comment` (str); 2.0 exposes `.comments` (list[str])
        comment = getattr(nxt, "comment", None)
        if comment is None:
            cs = getattr(nxt, "comments", None)
            comment = " ".join(cs) if cs else ""
        comments.append(comment or "")
        node = nxt
    return moves, comments


# ---------------------------------------------------------------------------
# Dataset context / shard writing
# ---------------------------------------------------------------------------

class DatasetContext:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.out_dir = Path(args.out)
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.cap = max(1, args.target // (args.max_elo_bucket + 1))
        self.bucket_counts: dict[int, int] = {b: 0 for b in range(args.max_elo_bucket + 1)}
        self.records: list[dict] = []
        self.shard_idx = 0
        self.total_written = 0
        self.rng = np.random.default_rng(args.seed)
        self.started = time.time()
        self.eval_mem: dict[str, int] = {}
        self.eval_cache_path = self.out_dir / "eval_cache.jsonl"
        if args.persist_eval_cache and self.eval_cache_path.exists():
            for line in self.eval_cache_path.read_text(encoding="utf-8").splitlines():
                try:
                    obj = json.loads(line)
                    self.eval_mem[obj["f"]] = int(obj["cp"])
                except Exception:
                    pass
        self._cache_fh = (
            self.eval_cache_path.open("a", encoding="utf-8")
            if args.persist_eval_cache
            else None
        )

    def try_accept(self, bucket: int) -> bool:
        if bucket < 0 or bucket > self.args.max_elo_bucket:
            return False
        if self.bucket_counts[bucket] >= self.cap:
            return False
        self.bucket_counts[bucket] += 1
        return True

    def all_full(self) -> bool:
        return all(c >= self.cap for c in self.bucket_counts.values())

    def push_record(self, rec: dict) -> None:
        self.records.append(rec)
        if len(self.records) >= self.args.shard_size:
            self.flush()

    # -- evaluation ---------------------------------------------------------
    def _get_cp_map(self, fens: list[str]) -> dict[str, int]:
        unique = list(dict.fromkeys(fens))
        result: dict[str, int] = {}
        missing: list[str] = []
        for fen in unique:
            if fen in self.eval_mem:
                result[fen] = self.eval_mem[fen]
                continue
            b = chess.Board(fen)
            if b.is_checkmate():
                cp = -2000  # side to move is checkmated -> losing for STM
            elif b.is_stalemate() or b.is_insufficient_material() or b.can_claim_fifty_moves():
                cp = 0
            else:
                missing.append(fen)
                continue
            self.eval_mem[fen] = cp
            result[fen] = cp
        if missing:
            cps = eval_fens_parallel(
                missing, self.args.stockfish, self.args.sf_nodes, self.args.sf_workers
            )
            for fen, cp in zip(missing, cps):
                cp = int(max(-2000, min(2000, cp)))
                self.eval_mem[fen] = cp
                result[fen] = cp
                if self._cache_fh is not None:
                    self._cache_fh.write(json.dumps({"f": fen, "cp": cp}) + "\n")
        if self._cache_fh is not None:
            self._cache_fh.flush()
        return result

    def flush(self) -> None:
        if not self.records:
            return
        records = self.records
        self.records = []

        need_fens: list[str] = []
        for r in records:
            if r.get("cp_before") is None:
                need_fens.append(r["fen_before"])
            if r.get("cp_after") is None:
                need_fens.append(r["fen_after"])
        cp_map = self._get_cp_map(need_fens) if need_fens else {}

        n = len(records)
        pieces = np.empty((n, 64), dtype=np.uint8)
        turn = np.empty(n, dtype=np.uint8)
        castling = np.empty(n, dtype=np.uint8)
        ep = np.empty(n, dtype=np.int16)
        rule50 = np.empty(n, dtype=np.uint8)
        rep = np.empty(n, dtype=np.uint8)
        self_elo = np.empty(n, dtype=np.uint8)
        oppo_elo = np.empty(n, dtype=np.uint8)
        wdl = np.empty((n, 3), dtype=np.float16)
        blunder = np.empty(n, dtype=np.uint8)
        concepts = np.empty((n, 6), dtype=np.float16)
        played_fromto = np.empty(n, dtype=np.int16)
        played_promo = np.empty(n, dtype=np.int8)
        legal_mask = np.empty((n, 512), dtype=np.uint8)
        fens = np.empty(n, dtype=FEN_DTYPE)

        for i, r in enumerate(records):
            cp_before = r.get("cp_before")
            if cp_before is None:
                cp_before = cp_map[r["fen_before"]]
            cp_after = r.get("cp_after")
            if cp_after is None:
                cp_after = cp_map[r["fen_after"]]

            wdl_before = wdl_from_cp(cp_before)  # mover POV
            wdl_after_stm = wdl_from_cp(cp_after)  # opponent POV
            ep_before = ep_from_wdl(wdl_before)
            ep_after_mover = float(wdl_after_stm[2] + 0.5 * wdl_after_stm[1])
            delta_ep = ep_before - ep_after_mover

            pieces[i] = r["pieces"]
            turn[i] = r["turn"]
            castling[i] = r["castling"]
            ep[i] = r["ep"]
            rule50[i] = r["rule50"]
            rep[i] = min(255, int(r["rep"]))
            self_elo[i] = r["self_elo"]
            oppo_elo[i] = r["oppo_elo"]
            wdl[i] = wdl_before.astype(np.float16)
            blunder[i] = 1 if delta_ep >= 0.15 else 0
            concepts[i] = r["concepts"].astype(np.float16)
            played_fromto[i] = r["played_fromto"]
            played_promo[i] = r["played_promo"]
            legal_mask[i] = r["legal_mask"]
            fens[i] = r["fen_before"]

        d = self.out_dir / f"shard_{self.shard_idx:05d}"
        d.mkdir(parents=True, exist_ok=True)
        np.save(d / "pieces.npy", pieces)
        np.save(d / "turn.npy", turn)
        np.save(d / "castling.npy", castling)
        np.save(d / "ep.npy", ep)
        np.save(d / "rule50.npy", rule50)
        np.save(d / "rep.npy", rep)
        np.save(d / "self_elo.npy", self_elo)
        np.save(d / "oppo_elo.npy", oppo_elo)
        np.save(d / "wdl.npy", wdl)
        np.save(d / "blunder.npy", blunder)
        np.save(d / "concepts.npy", concepts)
        np.save(d / "played_fromto.npy", played_fromto)
        np.save(d / "played_promo.npy", played_promo)
        np.save(d / "legal_mask.npy", legal_mask)
        np.save(d / "fens.npy", fens)
        manifest = {
            "shard": self.shard_idx,
            "n": n,
            "blunder_rate": float(blunder.mean()),
            "buckets": {
                str(bucket_to_elo(b)): int((self_elo == b).sum()) for b in range(NUM_ELO_BUCKETS)
            },
        }
        (d / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

        self.total_written += n
        self.shard_idx += 1
        print(
            f"[prepare] wrote shard_{self.shard_idx - 1:05d}: n={n} "
            f"(total={self.total_written}, blunder_rate={blunder.mean():.3f})",
            flush=True,
        )

    def close(self) -> None:
        self.flush()
        if self._cache_fh is not None:
            self._cache_fh.close()


# ---------------------------------------------------------------------------
# Position extraction
# ---------------------------------------------------------------------------

def extract_game_positions(
    ctx: DatasetContext,
    start_board: chess.Board,
    moves: list[chess.Move],
    comments: list[str],
    white_elo: int,
    black_elo: int,
    source: str,
) -> int:
    """Walk a game, pushing accepted ply>10 records into the context. Returns #accepted."""
    args = ctx.args
    board = start_board.copy()
    pos_counts: dict[str, int] = {}

    def pos_key(b: chess.Board) -> str:
        return " ".join(b.fen().split(" ")[:4])

    if board.is_game_over():
        return 0
    pos_counts[pos_key(board)] = 1
    prev_eval_white: float | None = None
    accepted = 0
    use_tags = args.eval_mode in ("auto", "tags")

    for i, move in enumerate(moves):
        if board.is_game_over():
            break
        if move not in board.legal_moves:
            break
        ply = i + 1
        mover_white = board.turn == chess.WHITE
        mover_elo = white_elo if mover_white else black_elo
        oppo_elo = black_elo if mover_white else white_elo
        bucket = elo_to_bucket(mover_elo)
        oppo_bucket = elo_to_bucket(oppo_elo)

        eval_after_white = (
            parse_eval_comment_white(comments[i]) if (use_tags and i < len(comments)) else None
        )

        cand = ply > MIN_PLY and ctx.try_accept(bucket)
        if cand:
            arr = board_arrays(board)
            rep_count = pos_counts.get(pos_key(board), 1)
            cp_before = None
            if use_tags and prev_eval_white is not None:
                cp_before = prev_eval_white if mover_white else -prev_eval_white

            promo = PROMO_PIECE_TO_IDX.get(move.promotion, -1) if move.promotion else -1
            rec = {
                "pieces": arr["pieces"],
                "turn": arr["turn"],
                "castling": arr["castling"],
                "ep": arr["ep"],
                "rule50": arr["rule50"],
                "rep": min(3, rep_count),
                "self_elo": bucket,
                "oppo_elo": oppo_bucket,
                "played_fromto": move.from_square * 64 + move.to_square,
                "played_promo": promo,
                "legal_mask": pack_mask(legal_fromto_mask_bool(board)),
                "concepts": compute_concepts(board),
                "fen_before": board.fen(),
                "fen_after": None,
                "cp_before": cp_before,
                "cp_after": None,
                "source": source,
            }

        board.push(move)
        k = pos_key(board)
        pos_counts[k] = pos_counts.get(k, 0) + 1

        if cand:
            cp_after = None
            if use_tags and eval_after_white is not None:
                after_white_to_move = board.turn == chess.WHITE
                cp_after = eval_after_white if after_white_to_move else -eval_after_white
            rec["fen_after"] = board.fen()
            rec["cp_after"] = cp_after
            ctx.push_record(rec)
            accepted += 1

        if use_tags:
            prev_eval_white = eval_after_white

    return accepted


def process_pgn_game(ctx: DatasetContext, game, source: str) -> int:
    headers = game.headers
    white_elo = _parse_int(headers.get("WhiteElo", "1200"))
    black_elo = _parse_int(headers.get("BlackElo", "1200"))
    moves, comments = game_moves_and_comments(game)
    if len(moves) <= MIN_PLY:
        return 0
    try:
        start_board = game.board()
    except Exception:
        return 0
    return extract_game_positions(
        ctx, start_board, moves, comments, white_elo, black_elo, source
    )


# ---------------------------------------------------------------------------
# Self-play generation for balanced Elo buckets
# ---------------------------------------------------------------------------

def generate_selfplay_games(ctx: DatasetContext, elo_values: list[int]) -> None:
    args = ctx.args
    rng = random.Random(args.seed + 17)
    for elo in elo_values:
        if elo not in SELFPLAY_TABLE:
            continue
        b_idx = elo_to_bucket(elo)
        if ctx.bucket_counts.get(b_idx, 0) >= ctx.cap:
            continue
        skill, nodes, random_prob = SELFPLAY_TABLE[elo]
        player = SFPlayer(args.stockfish, skill, nodes)
        games_done = 0
        try:
            while games_done < args.selfplay_max_games_per_bucket:
                if ctx.bucket_counts.get(b_idx, 0) >= ctx.cap or ctx.all_full():
                    break
                board = chess.Board()
                moves: list[chess.Move] = []
                uci_hist: list[str] = []
                # Diverse random opening (0..5 plies)
                for _ in range(rng.randint(0, 5)):
                    legal = list(board.legal_moves)
                    if not legal or board.is_game_over():
                        break
                    mv = rng.choice(legal)
                    moves.append(mv)
                    uci_hist.append(mv.uci())
                    board.push(mv)
                while not board.is_game_over() and len(moves) < args.selfplay_max_plies:
                    legal = list(board.legal_moves)
                    if not legal:
                        break
                    if rng.random() < random_prob:
                        mv = rng.choice(legal)
                    else:
                        uci = player.best_move(uci_hist)
                        if uci is None:
                            break
                        try:
                            mv = board.parse_uci(uci)
                        except Exception:
                            mv = rng.choice(legal)
                    if mv not in board.legal_moves:
                        break
                    moves.append(mv)
                    uci_hist.append(mv.uci())
                    board.push(mv)
                if len(moves) > MIN_PLY:
                    extract_game_positions(
                        ctx,
                        chess.Board(),
                        moves,
                        [""] * len(moves),
                        elo,
                        elo,
                        f"selfplay_{elo}",
                    )
                games_done += 1
        finally:
            player.close()
        print(
            f"[prepare] selfplay bucket {elo}: games={games_done}, "
            f"bucket_count={ctx.bucket_counts.get(b_idx, 0)}/{ctx.cap}",
            flush=True,
        )


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Prepare Chessformer training shards")
    p.add_argument("--out", default="ml/data/smoke", help="Output directory for shard_*")
    p.add_argument("--target", type=int, default=10000, help="Target number of positions")
    p.add_argument("--shard-size", type=int, default=5000)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--pgn-dir", action="append", default=[], help="Directory with .pgn files")
    p.add_argument("--pgn-file", action="append", default=[], help="Specific PGN files")
    p.add_argument("--pgn-zst", action="append", default=[], help="Lichess .pgn.zst archives")
    p.add_argument("--max-games", type=int, default=0, help="0 = unlimited (per source)")
    p.add_argument("--max-elo-bucket", type=int, default=16, help="2200 -> bucket 16")
    p.add_argument("--eval-mode", choices=["auto", "tags", "stockfish"], default="auto")
    p.add_argument(
        "--stockfish",
        default=r"C:\Users\Ishan\stockfish\stockfish\stockfish-windows-x86-64-universal.exe",
    )
    p.add_argument("--sf-nodes", type=int, default=2500, help="Stockfish nodes per eval")
    p.add_argument("--sf-workers", type=int, default=max(1, min(6, (mp.cpu_count() or 4) // 2)))
    p.add_argument("--persist-eval-cache", action="store_true")
    p.add_argument("--skip-pgn", action="store_true")
    p.add_argument("--skip-selfplay", action="store_true")
    p.add_argument(
        "--selfplay-buckets",
        default="600,700,800,900,1000,1100,1200,1300,1400,1500,1600,1700,1800,1900,2000,2100,2200",
    )
    p.add_argument("--selfplay-max-games-per-bucket", type=int, default=40)
    p.add_argument("--selfplay-max-plies", type=int, default=70)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    random.seed(args.seed)
    np.random.seed(args.seed)
    ctx = DatasetContext(args)

    t0 = time.time()
    pgn_files: list[str] = []
    for d in args.pgn_dir:
        pgn_files.extend(str(p) for p in sorted(Path(d).glob("*.pgn")))
    pgn_files.extend(args.pgn_file)
    rng = random.Random(args.seed)
    rng.shuffle(pgn_files)

    try:
        if not args.skip_pgn:
            for fpath in pgn_files:
                if ctx.all_full():
                    break
                is_zst = fpath.lower().endswith(".zst")
                source = "pgn_zst" if is_zst else "pgn"
                n_games = 0
                try:
                    for game in iter_pgn_games(fpath, is_zst=is_zst):
                        if args.max_games and n_games >= args.max_games:
                            break
                        if ctx.all_full():
                            break
                        process_pgn_game(ctx, game, source)
                        n_games += 1
                        if n_games % 200 == 0:
                            print(
                                f"[prepare] {Path(fpath).name}: games={n_games} "
                                f"total={ctx.total_written + len(ctx.records)} "
                                f"({time.time() - t0:.1f}s)",
                                flush=True,
                            )
                except Exception as exc:  # keep streaming even if one file is corrupt
                    print(f"[prepare] skip {fpath}: {type(exc).__name__}: {exc}", flush=True)
            for zpath in args.pgn_zst:
                if ctx.all_full():
                    break
                try:
                    for game in iter_pgn_games(zpath, is_zst=True):
                        if ctx.all_full():
                            break
                        process_pgn_game(ctx, game, "pgn_zst")
                except Exception as exc:
                    print(f"[prepare] skip {zpath}: {type(exc).__name__}: {exc}", flush=True)

        if not args.skip_selfplay and not ctx.all_full():
            elo_values = [int(b.strip()) for b in args.selfplay_buckets.split(",") if b.strip()]
            generate_selfplay_games(ctx, elo_values)

        ctx.flush()

        manifest = {
            "shards": ctx.shard_idx,
            "total": ctx.total_written,
            "target": args.target,
            "cap_per_bucket": ctx.cap,
            "bucket_counts": {
                str(bucket_to_elo(b)): int(c) for b, c in ctx.bucket_counts.items()
            },
            "concepts": CONCEPT_NAMES,
            "min_ply": MIN_PLY,
            "elo_range": [ELO_MIN, ELO_MAX],
            "eval_mode": args.eval_mode,
            "sf_nodes": args.sf_nodes,
            "seed": args.seed,
            "elapsed_sec": round(time.time() - t0, 1),
        }
        (ctx.out_dir / "manifest.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf-8"
        )
        print(f"[prepare] done: {ctx.total_written} positions in {ctx.shard_idx} shards, "
              f"{time.time() - t0:.1f}s", flush=True)
        print("[prepare] buckets:", manifest["bucket_counts"], flush=True)
    finally:
        ctx.close()


if __name__ == "__main__":
    main()
