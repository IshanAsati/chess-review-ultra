"""Central configuration, auto-discovery, and presets."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
SYZYGY_DIR = DATA_DIR / "syzygy"
OPENINGS_DIR = DATA_DIR / "openings"
CACHE_DB_PATH = DATA_DIR / "cache.sqlite3"
REVIEWS_DB_PATH = DATA_DIR / "reviews.sqlite3"
POLYGLOT_BOOK_PATH = OPENINGS_DIR / "master_book.bin"
FRONTEND_DIST_DIR = ROOT_DIR / "frontend" / "dist"


ENGINES_DIR = ROOT_DIR / "engines"
LC0_DIR = ENGINES_DIR / "lc0"
Optional_Path = Path | None


def discover_stockfish() -> Optional_Path:
    env_path = os.environ.get("STOCKFISH_PATH")
    if env_path and Path(env_path).is_file():
        return Path(env_path)

    desktop = Path.home() / "Desktop"
    candidates = [
        desktop / "stockfish" / "stockfish-windows-x86-64-universal.exe",
        desktop / "stockfish" / "stockfish.exe",
    ]
    if (desktop / "stockfish").is_dir():
        candidates.extend(sorted((desktop / "stockfish").glob("stockfish*.exe")))
    candidates.extend(sorted(desktop.glob("stockfish*.exe")))
    for path in candidates:
        if path.is_file():
            return path
    return None


def discover_lc0() -> Optional_Path:
    env_path = os.environ.get("LC0_PATH")
    if env_path and Path(env_path).is_file():
        return Path(env_path)

    candidates = [
        LC0_DIR / "lc0.exe",
        Path.home() / "Downloads" / "lc0" / "lc0.exe",
        Path.home() / "Desktop" / "lc0" / "lc0.exe",
    ]
    for path in candidates:
        if path.is_file():
            return path
    return None


def discover_lc0_weights(lc0_path: Optional_Path) -> Optional_Path:
    if not lc0_path:
        return None
    weights = sorted(lc0_path.parent.glob("*.pb.gz")) + sorted(lc0_path.parent.glob("*.onnx"))
    return weights[0] if weights else None


CPU_COUNT = os.cpu_count() or 4
# Reserve 4 logical threads on high-core CPUs so OS + UI stay snappy
DEFAULT_THREADS = max(1, min(12, CPU_COUNT - 4 if CPU_COUNT >= 8 else CPU_COUNT - 1))
DEFAULT_HASH_MB = 1024  # 23.7 GB RAM detected -> 1 GB Hash is fast & safe


@dataclass(frozen=True)
class AnalysisPreset:
    key: str
    label: str
    description: str
    pass1_nodes: int
    pass1_depth: int
    pass2_nodes: int
    pass2_depth: int
    pass3_nodes: int
    pass3_depth: int
    multipv: int


PRESETS: dict[str, AnalysisPreset] = {
    "fast": AnalysisPreset(
        key="fast",
        label="Fast",
        description="~10-15s per game (500k nodes, depth 18 cap)",
        pass1_nodes=500_000,
        pass1_depth=18,
        pass2_nodes=450_000,
        pass2_depth=18,
        pass3_nodes=1_200_000,
        pass3_depth=22,
        multipv=3,
    ),
    "balanced": AnalysisPreset(
        key="balanced",
        label="Balanced (Chess.com+)",
        description="Stronger than web Game Review (2M nodes, depth 22 cap)",
        pass1_nodes=2_000_000,
        pass1_depth=22,
        pass2_nodes=1_500_000,
        pass2_depth=22,
        pass3_nodes=5_000_000,
        pass3_depth=26,
        multipv=3,
    ),
    "deep": AnalysisPreset(
        key="deep",
        label="Deep (Forensic)",
        description="Tournament-grade analysis (6M nodes, depth 26 cap)",
        pass1_nodes=6_000_000,
        pass1_depth=26,
        pass2_nodes=4_000_000,
        pass2_depth=25,
        pass3_nodes=12_000_000,
        pass3_depth=30,
        multipv=4,
    ),
    "ultra": AnalysisPreset(
        key="ultra",
        label="Ultra",
        description="Extreme depth verification (15M nodes, depth 30 cap)",
        pass1_nodes=15_000_000,
        pass1_depth=30,
        pass2_nodes=8_000_000,
        pass2_depth=28,
        pass3_nodes=25_000_000,
        pass3_depth=34,
        multipv=4,
    ),
}

# Lc0 MCTS presets tuned for RTX 4050 Laptop GPU (~21,500 NPS with cuda-fp16!)
# 1 Lc0 node evaluates an entire neural net policy+value pass (100x+ stronger per node than SF).
LC0_PRESETS: dict[str, AnalysisPreset] = {
    "fast": AnalysisPreset(
        key="fast",
        label="Fast",
        description="~4-6s per game (800 -> 2.5k Lc0 GPU nodes)",
        pass1_nodes=800,
        pass1_depth=0,
        pass2_nodes=1_000,
        pass2_depth=0,
        pass3_nodes=2_500,
        pass3_depth=0,
        multipv=3,
    ),
    "balanced": AnalysisPreset(
        key="balanced",
        label="Balanced (Chess.com+)",
        description="~12-18s per game (3k -> 8k Lc0 GPU nodes)",
        pass1_nodes=3_000,
        pass1_depth=0,
        pass2_nodes=3_500,
        pass2_depth=0,
        pass3_nodes=8_000,
        pass3_depth=0,
        multipv=3,
    ),
    "deep": AnalysisPreset(
        key="deep",
        label="Deep (Forensic)",
        description="~35-55s per game (10k -> 25k Lc0 GPU nodes)",
        pass1_nodes=10_000,
        pass1_depth=0,
        pass2_nodes=10_000,
        pass2_depth=0,
        pass3_nodes=25_000,
        pass3_depth=0,
        multipv=4,
    ),
    "ultra": AnalysisPreset(
        key="ultra",
        label="Ultra",
        description="Maximum neural precision (25k -> 60k Lc0 GPU nodes)",
        pass1_nodes=25_000,
        pass1_depth=0,
        pass2_nodes=25_000,
        pass2_depth=0,
        pass3_nodes=60_000,
        pass3_depth=0,
        multipv=4,
    ),
}

# Classification V2 official Expected Points thresholds (Chess.com)
EP_THRESHOLDS = {
    "excellent_max": 0.02,
    "good_max": 0.05,
    "inaccuracy_max": 0.10,
    "mistake_max": 0.20,
}

# Borderline band around any EP cutoff that triggers Pass 3 deep verification
BOUNDARY_HYSTERESIS = 0.012
