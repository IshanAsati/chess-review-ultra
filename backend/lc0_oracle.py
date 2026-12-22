"""Persistent Lc0 v0.32.1 CUDA12 Neural Oracle (VerboseMoveStats policy priors, entropy, WDL, sharpness)."""

from __future__ import annotations

import math
import os
import re
import subprocess
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from .config import SYZYGY_DIR, discover_lc0, discover_lc0_weights

# Example: info string c3b5  (489 ) N:     185 (+ 0) (P: 23.41%) (WL:  0.82590) (D: 0.079) (M: 90.9) (Q:  0.82590) ...
MOVE_STAT_RE = re.compile(
    r"^info string\s+([a-h][1-8][a-h][1-8][qrbn]?)\s+\(\s*\d+\s*\)\s+N:\s*(\d+).*?\(P:\s*([\d.]+)%\).*?\(Q:\s*([-\d.]+)\)"
)
WDL_RE = re.compile(r"\bwdl\s+(\d+)\s+(\d+)\s+(\d+)")
CP_RE = re.compile(r"\bscore\s+cp\s+(-?\d+)")
NODE_STAT_RE = re.compile(
    r"^info string node.*?WL:\s*([-\d.]+).*?D:\s*([\d.]+)"
)


@dataclass
class NeuralPositionInsight:
    policies: dict[str, float] = field(default_factory=dict)  # uci -> [0..1]
    top_policy_uci: Optional[str] = None
    top_policy_prob: float = 0.0
    policy_entropy: float = 0.0  # 0..100 normalized decision complexity
    wdl_w: int = 333
    wdl_d: int = 334
    wdl_l: int = 333
    ep_white: float = 0.5
    sharpness: float = 0.0  # 0..100 (4 * W * L * 100)
    cp_white: Optional[int] = None
    best_move_uci: Optional[str] = None


def compute_entropy_score(policies: dict[str, float]) -> float:
    """Normalized Shannon entropy [0..100] of legal move priors (decision complexity)."""
    probs = [p for p in policies.values() if p > 1e-6]
    if len(probs) <= 1:
        return 0.0
    total = sum(probs)
    if total <= 0:
        return 0.0
    norm = [p / total for p in probs]
    h = -sum(p * math.log(p) for p in norm)
    # Normalize against log(min(len, 16)) so typical middlegames span 20..95 intuitively
    h_max = math.log(min(len(norm), 16))
    return round(max(0.0, min(100.0, (h / h_max) * 100.0)), 1) if h_max > 0 else 0.0


def compute_sharpness_score(wdl_w: int, wdl_d: int, wdl_l: int) -> float:
    """Exact Lc0-derived sharpness: 4 * W * L (scaled 0..100)."""
    total = wdl_w + wdl_d + wdl_l
    if total <= 0:
        return 0.0
    w = wdl_w / total
    l = wdl_l / total
    return round(max(0.0, min(100.0, 4.0 * w * l * 100.0)), 1)


class Lc0NeuralOracle:
    """Lightweight persistent UCI process dedicated to VerboseMoveStats policy + WDL queries.

    Runs ~0.009s per position at 1 node, ~0.03s at 200 nodes on RTX 4050 cuda-fp16!
    """

    def __init__(self):
        self.lc0_path: Optional[Path] = discover_lc0()
        self.weights_path: Optional[Path] = discover_lc0_weights(self.lc0_path)
        self._proc: Optional[subprocess.Popen[str]] = None
        self._lock = threading.Lock()
        self._cache: dict[str, NeuralPositionInsight] = {}

    @property
    def available(self) -> bool:
        return self.lc0_path is not None and self.lc0_path.is_file()

    def _start_locked(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        assert self.lc0_path is not None
        proc = subprocess.Popen(
            [str(self.lc0_path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            cwd=str(self.lc0_path.parent),
            bufsize=1,
        )
        assert proc.stdin is not None and proc.stdout is not None

        def _send(line: str) -> None:
            proc.stdin.write(line + "\n")  # type: ignore[union-attr]
            proc.stdin.flush()  # type: ignore[union-attr]

        def _wait(prefix: str) -> None:
            for raw in proc.stdout:  # type: ignore[union-attr]
                if raw.strip().startswith(prefix):
                    return

        _send("uci")
        _wait("uciok")
        _send("setoption name Backend value cuda-fp16")
        _send("setoption name UCI_ShowWDL value true")
        _send("setoption name VerboseMoveStats value true")
        _send("setoption name ScoreType value centipawn")
        if SYZYGY_DIR.is_dir() and any(p.suffix == ".rtbw" for p in SYZYGY_DIR.iterdir()):
            _send(f"setoption name SyzygyPath value {SYZYGY_DIR}")
        _send("isready")
        _wait("readyok")
        self._proc = proc
        return proc

    def query(self, moves_uci: list[str], side_is_white: bool, nodes: int = 120) -> Optional[NeuralPositionInsight]:
        if not self.available:
            return None
        key = f"{nodes}|{' '.join(moves_uci)}"
        if key in self._cache:
            return self._cache[key]

        with self._lock:
            try:
                proc = self._start_locked()
                assert proc.stdin is not None and proc.stdout is not None
                pos_cmd = "position startpos" if not moves_uci else f"position startpos moves {' '.join(moves_uci)}"
                proc.stdin.write(pos_cmd + "\n")
                proc.stdin.write(f"go nodes {max(1, nodes)}\n")
                proc.stdin.flush()

                policies: dict[str, float] = {}
                last_wdl_stm: tuple[int, int, int] = (333, 334, 333)
                last_cp_stm: Optional[int] = None
                best_uci: Optional[str] = None

                for raw in proc.stdout:
                    line = raw.strip()
                    if line.startswith("info string"):
                        mm = MOVE_STAT_RE.match(line)
                        if mm:
                            uci = mm.group(1)
                            p_pct = float(mm.group(3)) / 100.0
                            policies[uci] = p_pct
                    elif line.startswith("info depth"):
                        wm = WDL_RE.search(line)
                        if wm:
                            last_wdl_stm = (int(wm.group(1)), int(wm.group(2)), int(wm.group(3)))
                        cm = CP_RE.search(line)
                        if cm:
                            last_cp_stm = int(cm.group(1))
                    elif line.startswith("bestmove"):
                        parts = line.split()
                        if len(parts) >= 2 and parts[1] != "(none)":
                            best_uci = parts[1]
                        break

                w_w, w_d, w_l = last_wdl_stm if side_is_white else (last_wdl_stm[2], last_wdl_stm[1], last_wdl_stm[0])
                tot = w_w + w_d + w_l
                ep_w = (w_w + 0.5 * w_d) / tot if tot > 0 else 0.5
                cp_w = (last_cp_stm if side_is_white else -last_cp_stm) if last_cp_stm is not None else None
                top_uci = max(policies, key=policies.get) if policies else best_uci  # type: ignore[arg-type]
                top_p = policies.get(top_uci, 0.0) if top_uci else 0.0

                insight = NeuralPositionInsight(
                    policies=policies,
                    top_policy_uci=top_uci,
                    top_policy_prob=round(top_p, 4),
                    policy_entropy=compute_entropy_score(policies),
                    wdl_w=w_w,
                    wdl_d=w_d,
                    wdl_l=w_l,
                    ep_white=round(ep_w, 4),
                    sharpness=compute_sharpness_score(w_w, w_d, w_l),
                    cp_white=cp_w,
                    best_move_uci=best_uci,
                )
                # Bound cache softly
                if len(self._cache) > 8000:
                    self._cache.clear()
                self._cache[key] = insight
                return insight
            except Exception:
                self.close()
                return None

    def close(self) -> None:
        if self._proc is None:
            return
        proc = self._proc
        self._proc = None
        try:
            if proc.stdin:
                proc.stdin.write("quit\n")
                proc.stdin.flush()
        except Exception:
            pass
        try:
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
