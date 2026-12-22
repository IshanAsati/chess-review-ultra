"""Opening book & ECO classification (Lichess A-E TSVs + Polyglot .bin + Chess.com ECOUrl parser)."""

from __future__ import annotations

import csv
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import chess
import chess.polyglot

from .config import OPENINGS_DIR, POLYGLOT_BOOK_PATH


@dataclass(frozen=True)
class OpeningInfo:
    eco: str
    name: str


def _epd_key(board: chess.Board) -> str:
    parts = board.fen().split(" ")
    return " ".join(parts[:4])


def parse_eco_url_name(eco_url: Optional[str]) -> Optional[str]:
    """Turn Chess.com ECOUrl like '.../English-Opening-Two-Knights-Variation-3.e4-Bc5' into clean name."""
    if not eco_url:
        return None
    if not eco_url.startswith("http"):
        return eco_url.strip() or None
    slug = eco_url.rstrip("/").split("/")[-1]
    # Restore clean spacing while preserving dots in move notation like 3.e4
    text = slug.replace("-", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return text or None


class OpeningBook:
    def __init__(self, openings_dir: Path = OPENINGS_DIR, bin_path: Path = POLYGLOT_BOOK_PATH):
        self.eco_by_epd: dict[str, OpeningInfo] = {}
        self.bin_path: Optional[Path] = bin_path if bin_path.is_file() and bin_path.stat().st_size > 0 else None
        self._load_eco_tsvs(openings_dir)

    def _load_eco_tsvs(self, openings_dir: Path) -> None:
        if not openings_dir.is_dir():
            return
        for ch in ["a", "b", "c", "d", "e"]:
            tsv_path = openings_dir / f"{ch}.tsv"
            if not tsv_path.is_file():
                continue
            with open(tsv_path, "r", encoding="utf-8", newline="") as f:
                reader = csv.DictReader(f, delimiter="\t")
                for row in reader:
                    eco = (row.get("eco") or "").strip()
                    name = (row.get("name") or "").strip()
                    pgn_moves = (row.get("pgn") or "").strip()
                    if not eco or not name or not pgn_moves:
                        continue
                    board = chess.Board()
                    valid = True
                    for token in pgn_moves.split():
                        if token.endswith(".") or token in {"*", "1-0", "0-1", "1/2-1/2"}:
                            continue
                        if "." in token:
                            token = token.split(".")[-1]
                        if not token:
                            continue
                        try:
                            board.push_san(token)
                        except ValueError:
                            valid = False
                            break
                    if valid:
                        self.eco_by_epd[_epd_key(board)] = OpeningInfo(eco=eco, name=name)

    @property
    def entry_count(self) -> int:
        return len(self.eco_by_epd)

    def lookup_eco(self, board: chess.Board) -> Optional[OpeningInfo]:
        return self.eco_by_epd.get(_epd_key(board))

    def is_polyglot_book_move(self, board_before: chess.Board, move: chess.Move, min_weight: int = 1) -> bool:
        if not self.bin_path:
            return False
        try:
            with chess.polyglot.open_reader(str(self.bin_path)) as reader:
                for entry in reader.find_all(board_before):
                    if entry.move == move and entry.weight >= min_weight:
                        return True
        except Exception:
            return False
        return False

    def classify_game_book(
        self,
        moves_uci: list[str],
        header_eco: Optional[str] = None,
        header_opening_url: Optional[str] = None,
    ) -> tuple[list[bool], list[Optional[OpeningInfo]], Optional[OpeningInfo]]:
        """Return (is_book_per_ply, eco_after_ply, canonical_opening).

        Preserves Chess.com's PGN ECO / Opening URL when present (fixes transpositions like
        A22 English Two Knights vs Lichess's C20 English Opening: The Whale).
        """
        board = chess.Board()
        is_book: list[bool] = []
        eco_after: list[Optional[OpeningInfo]] = []
        deepest: Optional[OpeningInfo] = None
        still_in_book = True

        for ply_idx, uci in enumerate(moves_uci):
            move = chess.Move.from_uci(uci)
            in_polyglot = False
            if still_in_book and ply_idx < 30:
                in_polyglot = self.is_polyglot_book_move(board, move, min_weight=1)
            board.push(move)
            eco = self.lookup_eco(board)
            if eco is not None:
                deepest = eco
            if still_in_book and (eco is not None or in_polyglot):
                is_book.append(True)
            else:
                still_in_book = False
                is_book.append(False)
            eco_after.append(deepest)

        parsed_header = parse_eco_url_name(header_opening_url)
        if parsed_header and header_eco:
            canonical: Optional[OpeningInfo] = OpeningInfo(eco=header_eco, name=parsed_header)
        elif parsed_header:
            canonical = OpeningInfo(eco=(deepest.eco if deepest else (header_eco or "")), name=parsed_header)
        else:
            canonical = deepest

        return is_book, eco_after, canonical
