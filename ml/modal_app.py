"""Modal.com cloud GPU pipeline for the Chessformer (single YAML config: ml/config.yaml).

Usage (after `pip install modal && modal token new`):
    modal run ml/modal_app.py --mode prepare --target 1000000
    modal run ml/modal_app.py --mode train --profile cloud --gpu L4
    modal run ml/modal_app.py --mode train --profile cloud --gpu A100 --run-name cf_a100_v1
    modal run ml/modal_app.py --mode export --run-name cf_a100_v1
    modal volume get chessformer-vol export/chessformer-analysis.onnx ml/export/chessformer-analysis.onnx
"""

from __future__ import annotations

import os
from pathlib import Path

import modal

APP_NAME = "chessformer-review"
VOLUME_NAME = "chessformer-vol"
VOL = "/vol"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("stockfish", "zstd", "git")
    .pip_install(
        "torch>=2.5",
        "numpy>=2.0",
        "pyarrow>=15",
        "python-chess>=1.10",
        "zstandard>=0.22",
        "pyyaml>=6",
        "onnx>=1.16",
        "onnxruntime-gpu>=1.18",
        "wandb>=0.17",
        "tensorboard>=2.16",
        "tqdm",
    )
    .add_local_dir(Path(__file__).resolve().parent, remote_path="/root/ml_pkg")
    .workdir("/root")
    .env({"PYTHONPATH": "/root/ml_pkg/.."})
)

volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)
app = modal.App(APP_NAME, image=image)


def _ensure_config() -> str:
    """Copy ml/config.yaml into the volume so cloud runs use a single config."""
    cfg_path = Path("/vol/config.yaml")
    if not cfg_path.exists():
        src = Path("/root/ml_pkg/config.yaml")
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
        volume.commit()
    return str(cfg_path)


@app.function(volumes={VOL: volume}, timeout=7200, cpu=8, memory=16384)
def prepare_shards(
    target: int = 500_000,
    lichess_month: str = "2025-11",
    eval_mode: str = "auto",
    sf_nodes: int = 3000,
    skip_selfplay: bool = False,
) -> dict:
    """Stream a Lichess rated PGN.zst archive and write shards to /vol/data/processed."""
    import urllib.request

    from ml_pkg.prepare_dataset import main as prepare_main

    raw_dir = Path(VOL) / "data" / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    zst_path = raw_dir / f"lichess_db_{lichess_month}.pgn.zst"
    if not zst_path.exists():
        url = f"https://database.lichess.org/standard/lichess_db_standard_rated_{lichess_month}.pgn.zst"
        print(f"[cloud] downloading {url}", flush=True)
        urllib.request.urlretrieve(url, str(zst_path))
        volume.commit()

    sf_bin = os.environ.get("STOCKFISH_BIN") or "stockfish"
    argv = [
        "--out", f"{VOL}/data/processed",
        "--target", str(target),
        "--pgn-zst", str(zst_path),
        "--eval-mode", eval_mode,
        "--stockfish", sf_bin,
        "--sf-nodes", str(sf_nodes),
        "--sf-workers", "6",
    ]
    if skip_selfplay:
        argv.append("--skip-selfplay")
    prepare_main(argv)
    volume.commit()
    return {"zst": str(zst_path), "out": f"{VOL}/data/processed"}


@app.function(gpu="L4", volumes={VOL: volume}, timeout=6 * 3600, cpu=8, memory=32768)
def train_gpu(profile: str = "cloud", run_name: str = "cloud_v1", epochs: int | None = None) -> dict:
    import argparse

    from ml_pkg.train import load_config, train

    cfg_path = _ensure_config()
    cfg = load_config(cfg_path, profile)
    cfg["data"]["processed_dir"] = f"{VOL}/data/processed"
    cfg["logging"]["log_dir"] = f"{VOL}/runs"
    args = argparse.Namespace(
        epochs=epochs,
        max_steps=None,
        run_name=run_name,
        checkpoint_dir=f"{VOL}/checkpoints",
        resume=None,
        processed_dir=None,
        log_dir=None,
    )
    summary = train(cfg, args)
    volume.commit()
    return summary


@app.function(volumes={VOL: volume}, timeout=1800, cpu=4, memory=8192)
def export_model(run_name: str = "cloud_v1") -> dict:
    import json

    from ml_pkg.export_onnx import export_onnx

    ckpt = f"{VOL}/checkpoints/{run_name}/best.pt"
    out = f"{VOL}/export/{run_name}.onnx"
    meta = export_onnx(ckpt, out, opset=17, verify=True)
    meta_path = Path(f"{VOL}/export/{run_name}.meta.json")
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    volume.commit()
    return meta


@app.local_entrypoint()
def main(
    mode: str = "train",
    profile: str = "cloud",
    run_name: str = "cloud_v1",
    gpu: str = "L4",
    target: int = 500_000,
    lichess_month: str = "2025-11",
    epochs: int = 0,
    sf_nodes: int = 3000,
    skip_selfplay: bool = False,
):
    if mode == "prepare":
        res = prepare_shards.remote(
            target=target,
            lichess_month=lichess_month,
            sf_nodes=sf_nodes,
            skip_selfplay=skip_selfplay,
        )
    elif mode == "train":
        fn = train_gpu if gpu == "L4" else train_gpu.with_options(gpu=gpu)
        res = fn.remote(profile=profile, run_name=run_name, epochs=epochs or None)
    elif mode == "export":
        res = export_model.remote(run_name=run_name)
    else:
        raise ValueError(f"Unknown mode: {mode}")
    print("RESULT:", res)
