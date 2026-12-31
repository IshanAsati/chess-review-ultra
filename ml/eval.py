"""Validation benchmarks for the Chessformer.

Reports:
  * Human move-matching Top-1 / Top-3 accuracy across Elo bands (800, 1200, 1600, 2000)
  * WDL calibration (Brier score, Win-class ECE)
  * Blunder prediction AUROC
  * Concept head correlation + sanity-case directional checks
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from .data import ShardDataset, make_loader, multi_task_loss
from .encoding import (
    CONCEPT_NAMES,
    EVAL_BANDS,
    bucket_to_elo,
    compute_concepts,
    encode_fen_numpy,
)
from .model import Chessformer, build_model_from_config


# ---------------------------------------------------------------------------
# Metric helpers (pure numpy)
# ---------------------------------------------------------------------------

def _average_ranks(values: np.ndarray) -> np.ndarray:
    order = np.argsort(values, kind="mergesort")
    sorted_vals = values[order]
    ranks = np.empty(len(values), dtype=np.float64)
    i = 0
    n = len(values)
    while i < n:
        j = i
        while j + 1 < n and sorted_vals[j + 1] == sorted_vals[i]:
            j += 1
        avg_rank = 0.5 * (i + j) + 1.0
        ranks[order[i : j + 1]] = avg_rank
        i = j + 1
    return ranks


def roc_auc(y_true: np.ndarray, y_score: np.ndarray) -> float | None:
    y = np.asarray(y_true).astype(np.int64)
    s = np.asarray(y_score, dtype=np.float64)
    n_pos = int((y == 1).sum())
    n_neg = int((y == 0).sum())
    if n_pos == 0 or n_neg == 0:
        return None
    ranks = _average_ranks(s)
    auc = (ranks[y == 1].sum() - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)
    return float(auc)


def binary_prf_at_threshold(
    y_true: np.ndarray, y_score: np.ndarray, threshold: float
) -> dict:
    """Review-operating metrics for a blunder-risk threshold (which positions get flagged)."""
    y = np.asarray(y_true).astype(np.int64)
    pred = (np.asarray(y_score) >= threshold).astype(np.int64)
    tp = int(((pred == 1) & (y == 1)).sum())
    fp = int(((pred == 1) & (y == 0)).sum())
    fn = int(((pred == 0) & (y == 1)).sum())
    precision = tp / (tp + fp) if (tp + fp) > 0 else None
    recall = tp / (tp + fn) if (tp + fn) > 0 else None
    f1 = (
        2 * precision * recall / (precision + recall)
        if precision is not None and recall is not None and (precision + recall) > 0
        else None
    )
    return {
        "threshold": threshold,
        "precision": None if precision is None else round(float(precision), 4),
        "recall": None if recall is None else round(float(recall), 4),
        "f1": None if f1 is None else round(float(f1), 4),
        "flagged_rate": round(float(pred.mean()), 4),
        "tp": tp,
        "fp": fp,
        "fn": fn,
    }


def expected_calibration_error(prob: np.ndarray, target: np.ndarray, n_bins: int = 10) -> float:
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    total = len(prob)
    ece = 0.0
    for i in range(n_bins):
        if i == n_bins - 1:
            mask = (prob >= edges[i]) & (prob <= edges[i + 1])
        else:
            mask = (prob >= edges[i]) & (prob < edges[i + 1])
        cnt = int(mask.sum())
        if cnt == 0:
            continue
        ece += abs(float(prob[mask].mean()) - float(target[mask].mean())) * cnt / total
    return float(ece)


def pearson(a: np.ndarray, b: np.ndarray) -> float | None:
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    if len(a) < 2:
        return None
    ac = a - a.mean()
    bc = b - b.mean()
    denom = float(np.sqrt((ac * ac).sum() * (bc * bc).sum()))
    if denom < 1e-12:
        return None
    return float((ac * bc).sum() / denom)


# ---------------------------------------------------------------------------
# Model evaluation over a dataset split
# ---------------------------------------------------------------------------

@torch.no_grad()
def compute_eval_metrics(
    model: Chessformer,
    loader,
    device: torch.device,
    loss_weights: dict[str, float] | None = None,
    max_batches: int | None = None,
) -> dict:
    model.eval()
    weights = loss_weights or {"policy": 1.0, "wdl": 1.0, "blunder": 0.5, "concepts": 0.5}
    ranks: list[np.ndarray] = []
    elos: list[np.ndarray] = []
    brier: list[np.ndarray] = []
    win_p: list[np.ndarray] = []
    win_t: list[np.ndarray] = []
    blunder_p: list[np.ndarray] = []
    blunder_t: list[np.ndarray] = []
    concepts_p: list[np.ndarray] = []
    concepts_t: list[np.ndarray] = []
    loss_sums = {"loss": 0.0, "policy": 0.0, "wdl": 0.0, "blunder": 0.0, "concepts": 0.0}
    n_seen = 0

    for bi, batch in enumerate(loader):
        if max_batches is not None and bi >= max_batches:
            break
        batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
        out = model(batch["board_feat"], batch["self_elo"], batch["oppo_elo"])
        losses = multi_task_loss(out, batch, weights)
        bs = batch["board_feat"].shape[0]
        n_seen += bs
        for k in loss_sums:
            loss_sums[k] += float(losses[k]) * bs

        policy_logits = out["policy_fromto_logits"].float().masked_fill(
            ~batch["legal_mask"], -1.0e9
        )
        played_logit = policy_logits.gather(1, batch["played_fromto"].unsqueeze(1)).squeeze(1)
        rank = 1 + ((policy_logits > played_logit.unsqueeze(1)) & batch["legal_mask"]).sum(
            dim=1
        )
        ranks.append(rank.cpu().numpy())
        elos.append(batch["self_elo"].cpu().numpy())

        wdl_p = torch.softmax(out["wdl_logits"].float(), dim=-1)
        brier.append(((wdl_p - batch["wdl_target"]) ** 2).sum(dim=-1).cpu().numpy())
        win_p.append(wdl_p[:, 0].cpu().numpy())
        win_t.append(batch["wdl_target"][:, 0].cpu().numpy())
        blunder_p.append(torch.sigmoid(out["blunder_logit"].float()).cpu().numpy())
        blunder_t.append(batch["blunder_target"].cpu().numpy())
        concepts_p.append(out["concepts"].float().cpu().numpy())
        concepts_t.append(batch["concepts_target"].cpu().numpy())

    model.train()
    if n_seen == 0:
        return {"n": 0}

    ranks = np.concatenate(ranks)
    elos = np.concatenate(elos)
    brier_arr = np.concatenate(brier)
    win_p = np.concatenate(win_p)
    win_t = np.concatenate(win_t)
    blunder_p = np.concatenate(blunder_p)
    blunder_t = np.concatenate(blunder_t)
    concepts_p = np.concatenate(concepts_p)
    concepts_t = np.concatenate(concepts_t)

    move_acc = {}
    wdl_by_band = {}
    blunder_by_band = {}
    for band in EVAL_BANDS:
        # band window +/- 100 Elo (e.g. 800 -> buckets 700/800/900)
        mask = np.abs((600 + 100 * elos) - band) <= 100
        if mask.sum() == 0:
            move_acc[str(band)] = {"n": 0, "top1": None, "top3": None}
            wdl_by_band[str(band)] = {"n": 0, "brier": None}
            blunder_by_band[str(band)] = {"n": 0, "auroc": None, "positive_rate": None}
            continue
        r = ranks[mask]
        move_acc[str(band)] = {
            "n": int(mask.sum()),
            "top1": float((r == 1).mean()),
            "top3": float((r <= 3).mean()),
        }
        wdl_by_band[str(band)] = {
            "n": int(mask.sum()),
            "brier": round(float(brier_arr[mask].mean()), 4),
        }
        blunder_by_band[str(band)] = {
            "n": int(mask.sum()),
            "auroc": roc_auc(blunder_t[mask], blunder_p[mask]),
            "positive_rate": round(float(blunder_t[mask].mean()), 4),
        }

    concept_corr = {
        name: pearson(concepts_p[:, i], concepts_t[:, i])
        for i, name in enumerate(CONCEPT_NAMES)
    }
    concept_mae = {
        name: float(np.abs(concepts_p[:, i] - concepts_t[:, i]).mean())
        for i, name in enumerate(CONCEPT_NAMES)
    }
    valid_corrs = [v for v in concept_corr.values() if v is not None]
    blunder_thresholds = {
        str(thr): binary_prf_at_threshold(blunder_t, blunder_p, thr)
        for thr in (0.1, 0.2, 0.3, 0.5)
    }

    return {
        "n": n_seen,
        "loss": {k: v / n_seen for k, v in loss_sums.items()},
        "policy": {
            "overall_top1": float((ranks == 1).mean()),
            "overall_top3": float((ranks <= 3).mean()),
            "by_elo_band": move_acc,
        },
        "wdl": {
            "brier": float(brier_arr.mean()),
            "ece_win": expected_calibration_error(win_p, win_t),
            "by_elo_band": wdl_by_band,
        },
        "blunder": {
            "auroc": roc_auc(blunder_t, blunder_p),
            "positive_rate": float(blunder_t.mean()),
            "pred_mean": float(blunder_p.mean()),
            "at_thresholds": blunder_thresholds,
            "by_elo_band": blunder_by_band,
        },
        "concepts": {
            "correlation": concept_corr,
            "mean_correlation": float(np.mean(valid_corrs)) if valid_corrs else None,
            "mae": concept_mae,
        },
        "elo_histogram": {
            str(bucket_to_elo(b)): int((elos == b).sum()) for b in range(19)
        },
    }


# ---------------------------------------------------------------------------
# Concept sanity check: curated FEN pairs (before -> after should drop concept)
# ---------------------------------------------------------------------------

SANITY_CASES = [
    {
        "name": "hanging_queen_drops_material",
        "concept": "material",
        "safe": "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
        "bad": "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNB1K2R w KQkq - 4 4",
    },
    {
        "name": "exposed_king_drops_king_safety",
        "concept": "king_safety",
        "safe": "r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 6 7",
        "bad": "r1b1r1k1/pppp1ppp/2n2n2/2b1p3/2B1P2q/2NP1N2/PPP2PP1/R1BQ1R1K w - - 0 1",
    },
    {
        "name": "lost_rook_drops_piece_activity",
        "concept": "piece_activity",
        "safe": "4k3/8/8/8/8/8/8/4K2R w - - 0 1",
        "bad": "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
    },
    {
        "name": "doubled_isolated_drops_pawn_structure",
        "concept": "pawn_structure",
        "safe": "4k3/ppp5/8/8/8/8/PPP5/4K3 w - - 0 1",
        "bad": "4k3/1pp5/8/8/8/P7/P7/4K3 w - - 0 1",
    },
    {
        "name": "backward_pawns_drop_space",
        "concept": "space",
        "safe": "4k3/8/8/8/3PP3/8/8/4K3 w - - 0 1",
        "bad": "4k3/8/8/8/8/8/3PP3/4K3 w - - 0 1",
    },
    {
        "name": "quiet_position_drops_initiative",
        "concept": "initiative",
        "safe": "4k3/8/8/8/8/8/8/R3K3 w - - 0 1",
        "bad": "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
    },
]


@torch.no_grad()
def concept_sanity_check(model: Chessformer, device: torch.device, elo_bucket: int = 6) -> list[dict]:
    import chess

    model.eval()
    results = []
    feat_safe = torch.from_numpy(
        np.stack([encode_fen_numpy(c["safe"]) for c in SANITY_CASES])
    ).to(device)
    feat_bad = torch.from_numpy(
        np.stack([encode_fen_numpy(c["bad"]) for c in SANITY_CASES])
    ).to(device)
    elo = torch.full((len(SANITY_CASES),), elo_bucket, dtype=torch.long, device=device)
    pred_safe = model(feat_safe, elo, elo)["concepts"].cpu().numpy()
    pred_bad = model(feat_bad, elo, elo)["concepts"].cpu().numpy()

    for i, case in enumerate(SANITY_CASES):
        ci = CONCEPT_NAMES.index(case["concept"])
        # heuristic target verification (the data ground truth itself must show the drop)
        t_safe = compute_concepts(chess.Board(case["safe"]))[ci]
        t_bad = compute_concepts(chess.Board(case["bad"]))[ci]
        results.append(
            {
                "name": case["name"],
                "concept": case["concept"],
                "fen_safe": case["safe"],
                "fen_bad": case["bad"],
                "pred_safe": round(float(pred_safe[i, ci]), 4),
                "pred_bad": round(float(pred_bad[i, ci]), 4),
                "pred_dropped": bool(pred_safe[i, ci] > pred_bad[i, ci]),
                "target_safe": round(float(t_safe), 4),
                "target_bad": round(float(t_bad), 4),
                "target_dropped": bool(t_safe > t_bad),
            }
        )
    model.train()
    return results


def load_checkpoint(ckpt_path: str | Path, device: torch.device) -> tuple[Chessformer, dict]:
    ckpt = torch.load(str(ckpt_path), map_location=device, weights_only=False)
    model = build_model_from_config(ckpt.get("model_config"))
    state = ckpt.get("model_state", ckpt.get("state_dict", ckpt))
    model.load_state_dict(state)
    model.to(device)
    model.eval()
    return model, ckpt


def parse_args(argv: list[str] | None = None):
    p = argparse.ArgumentParser(description="Evaluate a Chessformer checkpoint")
    p.add_argument("--ckpt", default="ml/checkpoints/best.pt")
    p.add_argument("--data", default="ml/data/smoke")
    p.add_argument("--split", default="val", choices=["train", "val", "all"])
    p.add_argument("--val-fraction", type=float, default=0.1)
    p.add_argument("--batch-size", type=int, default=128)
    p.add_argument("--max-samples", type=int, default=None)
    p.add_argument("--sanity", action="store_true", help="Run concept sanity-check FEN pairs")
    p.add_argument("--out", default=None, help="Optional JSON output path")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, ckpt = load_checkpoint(args.ckpt, device)
    print(f"Loaded checkpoint: {args.ckpt} | params={model.count_parameters():,} | device={device}")

    ds = ShardDataset(
        args.data, split=args.split, val_fraction=args.val_fraction, max_samples=args.max_samples
    )
    if len(ds) == 0:
        raise SystemExit(f"Split '{args.split}' is empty in {args.data}")
    loader = make_loader(ds, batch_size=args.batch_size, shuffle=False)
    cfg = ckpt.get("config", {})
    metrics = compute_eval_metrics(model, loader, device, cfg.get("loss_weights"))

    report = {"checkpoint": str(args.ckpt), "step": ckpt.get("step"), "split": args.split, **metrics}
    if args.sanity:
        report["concept_sanity"] = concept_sanity_check(model, device)

    print(json.dumps(report, indent=2))
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Wrote {args.out}")


if __name__ == "__main__":
    main()
