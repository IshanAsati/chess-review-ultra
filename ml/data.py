"""Memory-mapped shard dataset + collation for Chessformer training."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

from .encoding import features_from_arrays_batch, unpack_mask

# Field name -> dtype/shape stored per shard (as .npy files inside shard_XXXXX/). "fens" is optional metadata.
SHARD_FIELDS = {
    "pieces": "<u1",
    "turn": "<u1",
    "castling": "<u1",
    "ep": "<i2",
    "rule50": "<u1",
    "rep": "<u1",
    "self_elo": "<u1",
    "oppo_elo": "<u1",
    "wdl": "<f2",
    "blunder": "<u1",
    "concepts": "<f2",
    "played_fromto": "<i2",
    "played_promo": "<i1",
    "legal_mask": "<u1",
}


class ShardDataset(Dataset):
    """Loads shards written by ml.prepare_dataset (npy memory-mapped per shard)."""

    def __init__(
        self,
        processed_dir: str | Path,
        split: str = "train",
        val_fraction: float = 0.1,
        seed: int = 42,
        max_samples: int | None = None,
    ):
        self.processed_dir = Path(processed_dir)
        self.split = split
        shard_dirs = sorted(
            p for p in self.processed_dir.glob("shard_*") if p.is_dir()
        )
        if not shard_dirs:
            raise FileNotFoundError(f"No shard_* directories found in {self.processed_dir}")
        self.shard_dirs = shard_dirs
        self._arrays: list[dict[str, np.ndarray]] = []
        lengths: list[int] = []
        for sd in shard_dirs:
            arrays: dict[str, np.ndarray] = {}
            n = None
            for name in SHARD_FIELDS:
                p = sd / f"{name}.npy"
                if not p.exists():
                    raise FileNotFoundError(f"Missing shard field {p}")
                arrays[name] = np.load(p, mmap_mode="r")
                if n is None:
                    n = int(arrays[name].shape[0])
                elif int(arrays[name].shape[0]) != n:
                    raise ValueError(f"Inconsistent shard lengths in {sd}")
            if n is None:
                n = 0
            self._arrays.append(arrays)
            lengths.append(n)

        self._offsets = np.cumsum([0] + lengths)
        self.total = int(self._offsets[-1])

        rng = np.random.default_rng(seed)
        perm = rng.permutation(self.total)
        n_val = max(1, int(round(self.total * val_fraction))) if val_fraction > 0 else 0
        if split == "val":
            idx = perm[:n_val]
        elif split == "train":
            idx = perm[n_val:]
        elif split == "all":
            idx = perm
        else:
            raise ValueError(f"Unknown split: {split}")
        if max_samples is not None and len(idx) > max_samples:
            idx = idx[:max_samples]
        self.indices = np.sort(idx.astype(np.int64))

    def __len__(self) -> int:
        return int(len(self.indices))

    def __getitem__(self, i: int) -> dict:
        g = int(self.indices[i])
        shard_idx = int(np.searchsorted(self._offsets, g, side="right") - 1)
        local = g - int(self._offsets[shard_idx])
        a = self._arrays[shard_idx]
        return {
            "pieces": np.asarray(a["pieces"][local]),
            "turn": np.uint8(a["turn"][local]),
            "castling": np.uint8(a["castling"][local]),
            "ep": np.int16(a["ep"][local]),
            "rule50": np.uint8(a["rule50"][local]),
            "rep": np.uint8(a["rep"][local]),
            "self_elo": np.uint8(a["self_elo"][local]),
            "oppo_elo": np.uint8(a["oppo_elo"][local]),
            "wdl": np.asarray(a["wdl"][local], dtype=np.float32),
            "blunder": np.float32(a["blunder"][local]),
            "concepts": np.asarray(a["concepts"][local], dtype=np.float32),
            "played_fromto": np.int64(a["played_fromto"][local]),
            "played_promo": np.int64(a["played_promo"][local]),
            "legal_mask": unpack_mask(np.asarray(a["legal_mask"][local])),
        }

    def fen_at(self, i: int) -> str | None:
        g = int(self.indices[i])
        shard_idx = int(np.searchsorted(self._offsets, g, side="right") - 1)
        local = g - int(self._offsets[shard_idx])
        p = self.shard_dirs[shard_idx] / "fens.npy"
        if not p.exists():
            return None
        fens = np.load(p, mmap_mode="r")
        return str(fens[local])


def collate_fn(samples: list[dict]) -> dict[str, torch.Tensor]:
    b = len(samples)
    pieces = np.stack([s["pieces"] for s in samples]).astype(np.uint8)
    turn = np.array([s["turn"] for s in samples], dtype=np.uint8)
    castling = np.array([s["castling"] for s in samples], dtype=np.uint8)
    ep = np.array([s["ep"] for s in samples], dtype=np.int16)
    rule50 = np.array([s["rule50"] for s in samples], dtype=np.uint8)
    rep = np.array([s["rep"] for s in samples], dtype=np.uint8)
    feat = features_from_arrays_batch(pieces, turn, castling, ep, rule50, rep)

    return {
        "board_feat": torch.from_numpy(feat),
        "self_elo": torch.tensor(np.array([s["self_elo"] for s in samples]), dtype=torch.long),
        "oppo_elo": torch.tensor(np.array([s["oppo_elo"] for s in samples]), dtype=torch.long),
        "wdl_target": torch.tensor(np.stack([s["wdl"] for s in samples]), dtype=torch.float32),
        "blunder_target": torch.tensor(
            np.array([s["blunder"] for s in samples], dtype=np.float32)
        ),
        "concepts_target": torch.tensor(
            np.stack([s["concepts"] for s in samples]), dtype=torch.float32
        ),
        "played_fromto": torch.tensor(
            np.array([s["played_fromto"] for s in samples], dtype=np.int64)
        ),
        "played_promo": torch.tensor(
            np.array([s["played_promo"] for s in samples], dtype=np.int64)
        ),
        "legal_mask": torch.tensor(
            np.stack([s["legal_mask"] for s in samples]), dtype=torch.bool
        ),
    }


def make_loader(
    dataset: ShardDataset,
    batch_size: int,
    shuffle: bool,
    num_workers: int = 0,
    pin_memory: bool = False,
) -> DataLoader:
    return DataLoader(
        dataset,
        batch_size=batch_size,
        shuffle=shuffle,
        num_workers=num_workers,
        collate_fn=collate_fn,
        pin_memory=pin_memory,
        drop_last=False,
        persistent_workers=num_workers > 0,
    )


def read_manifest(processed_dir: str | Path) -> dict:
    p = Path(processed_dir) / "manifest.json"
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    return {}


def multi_task_loss(
    out: dict[str, torch.Tensor],
    batch: dict[str, torch.Tensor],
    weights: dict[str, float],
    eps: float = 1e-8,
) -> dict[str, torch.Tensor]:
    """Combined loss: CE(policy) + KL(wdl) + BCE(blunder) + MSE(concepts)."""
    # ---- Policy: CE over legal from->to (mask illegal to -inf), plus promotion CE ----
    logits = out["policy_fromto_logits"].float()
    masked = logits.masked_fill(~batch["legal_mask"], -1.0e9)
    logp = torch.log_softmax(masked, dim=-1)
    target = batch["played_fromto"]
    ce_fromto = -logp.gather(1, target.unsqueeze(1)).squeeze(1)  # [B]

    policy_loss = ce_fromto.mean()
    promo_mask = batch["played_promo"] >= 0
    if promo_mask.any():
        to_sq = (target % 64)[promo_mask]
        row_idx = torch.arange(to_sq.shape[0], device=to_sq.device)
        promo_logits = out["policy_promo_logits"][promo_mask][row_idx, to_sq].float()  # [n, 4]
        promo_target = batch["played_promo"][promo_mask]
        ce_promo = torch.nn.functional.cross_entropy(promo_logits, promo_target)
        policy_loss = policy_loss + ce_promo

    # ---- WDL: KL(target || softmax(logits)) ----
    wdl_target = batch["wdl_target"].float()
    wdl_logp = torch.log_softmax(out["wdl_logits"].float(), dim=-1)
    wdl_kl = (wdl_target * (torch.log(wdl_target.clamp_min(eps)) - wdl_logp)).sum(dim=-1).mean()

    # ---- Blunder: BCE with logits ----
    blunder_loss = torch.nn.functional.binary_cross_entropy_with_logits(
        out["blunder_logit"].float(), batch["blunder_target"].float()
    )

    # ---- Concepts: MSE ----
    concept_loss = torch.nn.functional.mse_loss(
        out["concepts"].float(), batch["concepts_target"].float()
    )

    total = (
        weights.get("policy", 1.0) * policy_loss
        + weights.get("wdl", 1.0) * wdl_kl
        + weights.get("blunder", 0.5) * blunder_loss
        + weights.get("concepts", 0.5) * concept_loss
    )
    return {
        "loss": total,
        "policy": policy_loss.detach(),
        "wdl": wdl_kl.detach(),
        "blunder": blunder_loss.detach(),
        "concepts": concept_loss.detach(),
    }
