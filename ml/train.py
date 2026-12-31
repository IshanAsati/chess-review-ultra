"""Train the Chessformer with the combined multi-task loss.

    L = w_policy * CE(policy) + w_wdl * KL(wdl) + w_blunder * BCE(blunder) + w_concepts * MSE(concepts)

Supports bf16/fp16 autocast mixed precision, AdamW + cosine LR with warmup, gradient clipping,
and W&B / TensorBoard / JSONL logging (all optional).
"""

from __future__ import annotations

import argparse
import contextlib
import json
import math
import time
from collections import defaultdict
from dataclasses import asdict
from pathlib import Path

import numpy as np
import torch
import yaml

from .data import ShardDataset, make_loader, multi_task_loss, read_manifest
from .eval import compute_eval_metrics
from .model import ChessformerConfig, build_model_from_config


# ---------------------------------------------------------------------------
# Config helpers
# ---------------------------------------------------------------------------

def deep_update(base: dict, override: dict | None) -> dict:
    if not override:
        return base
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            deep_update(base[k], v)
        else:
            base[k] = v
    return base


def load_config(path: str | Path, profile: str | None = None) -> dict:
    cfg = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    if profile:
        profiles = cfg.get("profiles", {})
        if profile not in profiles:
            raise SystemExit(f"Unknown profile '{profile}'. Available: {list(profiles)}")
        deep_update(cfg, profiles[profile])
    return cfg


def set_seed(seed: int) -> None:
    import random

    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

class RunLogger:
    def __init__(self, cfg: dict, run_dir: Path, run_name: str):
        run_dir.mkdir(parents=True, exist_ok=True)
        self.run_dir = run_dir
        self.jsonl_path = run_dir / "metrics.jsonl"
        self.fh = self.jsonl_path.open("a", encoding="utf-8")
        self.wandb_run = None
        self.tb = None
        logcfg = cfg.get("logging", {})

        wb = logcfg.get("wandb", {}) or {}
        if wb.get("enabled"):
            try:
                import wandb

                self.wandb_run = wandb.init(
                    project=wb.get("project", "chessformer-review"),
                    entity=wb.get("entity"),
                    name=run_name,
                    config=cfg,
                    resume="allow",
                )
                print(f"[logger] W&B run: {self.wandb_run.get_url() if self.wandb_run else '?'}")
            except Exception as exc:  # optional dependency
                print(f"[logger] W&B disabled ({type(exc).__name__}: {exc})")

        tb = logcfg.get("tensorboard", {}) or {}
        if tb.get("enabled"):
            try:
                from torch.utils.tensorboard import SummaryWriter

                self.tb = SummaryWriter(log_dir=str(run_dir / "tensorboard"))
            except Exception as exc:
                print(f"[logger] TensorBoard disabled ({type(exc).__name__}: {exc})")

    def log(self, metrics: dict, step: int) -> None:
        record = {"step": step, **{k: (float(v) if isinstance(v, (int, float, np.floating)) else v) for k, v in metrics.items()}}
        self.fh.write(json.dumps(record) + "\n")
        self.fh.flush()
        if self.wandb_run is not None:
            try:
                self.wandb_run.log(record, step=step)
            except Exception:
                pass
        if self.tb is not None:
            for k, v in record.items():
                if k != "step" and isinstance(v, (int, float)):
                    try:
                        self.tb.add_scalar(k, float(v), step)
                    except Exception:
                        pass

    def close(self) -> None:
        try:
            self.fh.close()
        except Exception:
            pass
        if self.wandb_run is not None:
            try:
                self.wandb_run.finish()
            except Exception:
                pass
        if self.tb is not None:
            try:
                self.tb.close()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Training
# ---------------------------------------------------------------------------

def autocast_context(cfg: dict, device: torch.device):
    precision = str(cfg["optim"].get("precision", "bf16")).lower()
    if device.type != "cuda" or precision == "fp32":
        return contextlib.nullcontext()
    if precision == "bf16":
        return torch.autocast(device_type="cuda", dtype=torch.bfloat16)
    if precision == "fp16":
        return torch.autocast(device_type="cuda", dtype=torch.float16)
    raise ValueError(f"Unknown precision: {precision}")


def make_scheduler(optimizer, total_steps: int, warmup_frac: float, min_lr_ratio: float):
    warmup_steps = max(1, int(total_steps * warmup_frac))

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return step / warmup_steps
        progress = min(1.0, (step - warmup_steps) / max(1, total_steps - warmup_steps))
        return min_lr_ratio + (1.0 - min_lr_ratio) * 0.5 * (1.0 + math.cos(math.pi * progress))

    return torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)


def save_checkpoint(
    path: Path,
    model: torch.nn.Module,
    cfg: dict,
    epoch: int,
    step: int,
    val_metrics: dict | None,
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    state = {k.replace("_orig_mod.", ""): v for k, v in model.state_dict().items()}
    payload = {
        "model_state": state,
        "model_config": asdict(ChessformerConfig(**cfg["model"])),
        "config": cfg,
        "epoch": epoch,
        "step": step,
        "val_metrics": val_metrics,
    }
    torch.save(payload, str(path))


def train(cfg: dict, args: argparse.Namespace) -> dict:
    set_seed(int(cfg.get("seed", 42)))
    torch.set_float32_matmul_precision("high")
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    precision = str(cfg["optim"].get("precision", "bf16")).lower()
    run_name = args.run_name or f"chessformer_{time.strftime('%Y%m%d_%H%M%S')}"
    log_dir = Path(cfg["logging"].get("log_dir", "ml/runs")) / run_name
    ckpt_dir = Path(args.checkpoint_dir or "ml/checkpoints") / run_name
    logger = RunLogger(cfg, log_dir, run_name)

    data_cfg = cfg["data"]
    train_ds = ShardDataset(
        data_cfg["processed_dir"],
        split="train",
        val_fraction=float(data_cfg.get("val_fraction", 0.1)),
        seed=int(cfg.get("seed", 42)),
        max_samples=data_cfg.get("max_train_samples"),
    )
    val_ds = ShardDataset(
        data_cfg["processed_dir"],
        split="val",
        val_fraction=float(data_cfg.get("val_fraction", 0.1)),
        seed=int(cfg.get("seed", 42)),
        max_samples=data_cfg.get("max_val_samples"),
    )
    batch_size = int(data_cfg["batch_size"])
    num_workers = int(data_cfg.get("num_workers", 0))
    pin = device.type == "cuda"
    train_loader = make_loader(train_ds, batch_size, shuffle=True, num_workers=num_workers, pin_memory=pin)
    val_loader = make_loader(val_ds, batch_size, shuffle=False, num_workers=num_workers, pin_memory=pin)

    model = build_model_from_config(cfg["model"]).to(device)
    n_params = model.count_parameters()
    print(f"[train] run={run_name} | device={device} | params={n_params:,} ({n_params / 1e6:.2f}M)")
    print(
        f"[train] train={len(train_ds)} val={len(val_ds)} batch={batch_size} "
        f"precision={precision} manifest_total={read_manifest(data_cfg['processed_dir']).get('total')}"
    )

    if bool(cfg["optim"].get("compile", False)):
        try:
            model = torch.compile(model)
            print("[train] torch.compile enabled")
        except Exception as exc:
            print(f"[train] torch.compile unavailable: {exc}")

    optim_cfg = cfg["optim"]
    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=float(optim_cfg["lr"]),
        betas=tuple(optim_cfg.get("betas", [0.9, 0.95])),
        weight_decay=float(optim_cfg.get("weight_decay", 0.01)),
    )
    use_scaler = precision == "fp16" and device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_scaler)

    steps_per_epoch = max(1, math.ceil(len(train_ds) / batch_size))
    epochs = int(args.epochs if args.epochs is not None else optim_cfg.get("epochs", 1))
    total_steps = epochs * steps_per_epoch
    if args.max_steps is not None:
        total_steps = min(total_steps, int(args.max_steps))
    scheduler = make_scheduler(
        optimizer,
        total_steps,
        float(optim_cfg.get("warmup_frac", 0.05)),
        float(optim_cfg.get("min_lr_ratio", 0.05)),
    )
    loss_weights = cfg.get("loss_weights", {})
    grad_clip = float(optim_cfg.get("grad_clip", 1.0))
    log_every = int(cfg["logging"].get("log_every", 20))

    start_epoch = 0
    global_step = 0
    best_val_loss = float("inf")
    if args.resume:
        ckpt = torch.load(args.resume, map_location=device, weights_only=False)
        state = {k.replace("_orig_mod.", ""): v for k, v in ckpt["model_state"].items()}
        model.load_state_dict(state)
        global_step = int(ckpt.get("step", 0))
        start_epoch = int(ckpt.get("epoch", 0))
        print(f"[train] resumed from {args.resume} @ step {global_step}")

    running = defaultdict(float)
    running_steps = 0
    t0 = time.time()
    logger_meta = {
        "train/params": n_params,
        "train/train_samples": len(train_ds),
        "train/val_samples": len(val_ds),
        "train/steps_per_epoch": steps_per_epoch,
    }
    logger.log(logger_meta, global_step)

    stop = False
    for epoch in range(start_epoch, epochs):
        model.train()
        epoch_t0 = time.time()
        for batch in train_loader:
            if global_step >= total_steps:
                stop = True
                break
            batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
            optimizer.zero_grad(set_to_none=True)
            with autocast_context(cfg, device):
                out = model(batch["board_feat"], batch["self_elo"], batch["oppo_elo"])
                losses = multi_task_loss(out, batch, loss_weights)
                loss = losses["loss"]
            if use_scaler:
                scaler.scale(loss).backward()
                scaler.unscale_(optimizer)
                torch.nn.utils.clip_grad_norm_(model.parameters(), grad_clip)
                scaler.step(optimizer)
                scaler.update()
            else:
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), grad_clip)
                optimizer.step()
            scheduler.step()

            global_step += 1
            running_steps += 1
            for k in ("loss", "policy", "wdl", "blunder", "concepts"):
                running[k] += float(losses[k].detach())
            running["lr"] = float(scheduler.get_last_lr()[0])

            if global_step % log_every == 0:
                metrics = {f"train/{k}": v / running_steps for k, v in running.items()}
                metrics["train/step"] = global_step
                metrics["train/wall_sec"] = time.time() - t0
                logger.log(metrics, global_step)
                print(
                    f"[train] ep{epoch} step {global_step}/{total_steps} "
                    f"loss={metrics['train/loss']:.4f} pol={metrics['train/policy']:.4f} "
                    f"wdl={metrics['train/wdl']:.4f} blu={metrics['train/blunder']:.4f} "
                    f"con={metrics['train/concepts']:.4f} lr={running['lr']:.2e} "
                    f"({time.time() - epoch_t0:.1f}s)",
                    flush=True,
                )
                running = defaultdict(float)
                running_steps = 0

        # ---- End-of-epoch validation ----
        val_metrics = compute_eval_metrics(model, val_loader, device, loss_weights)
        val_loss = val_metrics.get("loss", {}).get("loss", float("inf")) if val_metrics.get("n") else float("inf")
        if val_metrics.get("n"):
            flat = {
                "val/loss": val_loss,
                "val/policy_top1": val_metrics["policy"]["overall_top1"],
                "val/policy_top3": val_metrics["policy"]["overall_top3"],
                "val/wdl_brier": val_metrics["wdl"]["brier"],
                "val/wdl_ece": val_metrics["wdl"]["ece_win"],
                "val/blunder_auroc": val_metrics["blunder"]["auroc"]
                if val_metrics["blunder"]["auroc"] is not None
                else float("nan"),
                "val/concepts_mae": float(np.mean(list(val_metrics["concepts"]["mae"].values()))),
            }
            logger.log(flat, global_step)
            print(
                f"[val] ep{epoch} loss={val_loss:.4f} top1={val_metrics['policy']['overall_top1']:.3f} "
                f"top3={val_metrics['policy']['overall_top3']:.3f} brier={val_metrics['wdl']['brier']:.4f} "
                f"blunder_auroc={val_metrics['blunder']['auroc']}",
                flush=True,
            )

        save_ckpt = cfg.get("checkpoint", {})
        if cfg.get("checkpoint", {}).get("keep_last", True):
            save_checkpoint(ckpt_dir / "last.pt", model, cfg, epoch + 1, global_step, val_metrics)
        if val_metrics.get("n") and val_loss < best_val_loss:
            best_val_loss = val_loss
            save_checkpoint(ckpt_dir / "best.pt", model, cfg, epoch + 1, global_step, val_metrics)
            print(f"[train] new best checkpoint (val_loss={val_loss:.4f}) -> {ckpt_dir / 'best.pt'}")

        if stop:
            break

    # Always leave a best.pt (even if val was empty)
    if not (ckpt_dir / "best.pt").exists():
        save_checkpoint(ckpt_dir / "best.pt", model, cfg, epochs, global_step, None)

    summary = {
        "run_name": run_name,
        "checkpoint_dir": str(ckpt_dir),
        "log_dir": str(log_dir),
        "steps": global_step,
        "epochs": epochs,
        "elapsed_sec": round(time.time() - t0, 1),
        "best_val_loss": best_val_loss if math.isfinite(best_val_loss) else None,
        "params": n_params,
    }
    logger.log({"summary/best_val_loss": summary["best_val_loss"] or 0.0}, global_step)
    (log_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    logger.close()
    print("[train] summary:", json.dumps(summary), flush=True)
    return summary


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Train the Chessformer")
    p.add_argument("--config", default="ml/config.yaml")
    p.add_argument("--profile", default=None, help="Config profile (smoke/cloud/debug)")
    p.add_argument("--epochs", type=int, default=None)
    p.add_argument("--max-steps", type=int, default=None)
    p.add_argument("--run-name", default=None)
    p.add_argument("--checkpoint-dir", default=None, help="Override checkpoint root dir")
    p.add_argument("--resume", default=None, help="Checkpoint to resume from")
    p.add_argument("--processed-dir", default=None)
    p.add_argument("--log-dir", default=None)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    cfg = load_config(args.config, args.profile)
    if args.processed_dir:
        cfg["data"]["processed_dir"] = args.processed_dir
    if args.log_dir:
        cfg["logging"]["log_dir"] = args.log_dir
    train(cfg, args)


if __name__ == "__main__":
    main()
