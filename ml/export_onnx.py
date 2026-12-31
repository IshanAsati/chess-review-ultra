"""Export a trained Chessformer checkpoint to ONNX and verify parity with PyTorch.

ONNX interface
--------------
inputs:
    board_feat  float32 [batch, 64, 28]
    self_elo    int32   [batch]        (Elo bucket index 0..18 -> 600..2400)
    oppo_elo    int32   [batch]
    legal_mask  float32 [batch, 4096]  (1.0 for legal from*64+to, 0.0 otherwise)
outputs:
    wdl_probs     float32 [batch, 3]        [Win, Draw, Loss] (STM POV, softmax)
    policy_probs  float32 [batch, 4096]     human policy softmax over legal from->to
    promo_probs   float32 [batch, 64, 4]    promotion class softmax at destination square (q,r,b,n)
    blunder_prob  float32 [batch]           sigmoid
    concepts      float32 [batch, 6]        sigmoid concept scores (STM POV)

P(move) = policy_probs[from*64+to] * (promo_probs[to, promo_idx] if promotion else 1).
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np
import torch

from .encoding import (
    CONCEPT_NAMES,
    ELO_MAX,
    ELO_MIN,
    ELO_STEP,
    N_FEATURE_CHANNELS,
    PROMO_ORDER,
)
from .eval import load_checkpoint
from .model import OnnxChessformer

INPUT_NAMES = ["board_feat", "self_elo", "oppo_elo", "legal_mask"]
OUTPUT_NAMES = ["wdl_probs", "policy_probs", "promo_probs", "blunder_prob", "concepts"]


def export_onnx(
    ckpt_path: str | Path,
    out_path: str | Path,
    opset: int = 17,
    verify: bool = True,
    batch: int = 2,
) -> dict:
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    model, ckpt = load_checkpoint(ckpt_path, torch.device("cpu"))
    wrapper = OnnxChessformer(model).eval()

    g = torch.Generator().manual_seed(0)
    board_feat = torch.randn(batch, 64, N_FEATURE_CHANNELS, generator=g)
    self_elo = torch.tensor([6, 10][:batch], dtype=torch.int32)
    oppo_elo = torch.tensor([8, 12][:batch], dtype=torch.int32)
    legal_mask = torch.zeros(batch, 4096)
    for b in range(batch):
        idx = torch.randperm(4096, generator=g)[:24]
        legal_mask[b, idx] = 1.0
    args = (board_feat, self_elo, oppo_elo, legal_mask)

    dynamic_axes = {name: {0: "batch"} for name in INPUT_NAMES + OUTPUT_NAMES}
    try:
        torch.onnx.export(
            wrapper,
            args,
            str(out_path),
            input_names=INPUT_NAMES,
            output_names=OUTPUT_NAMES,
            dynamic_axes=dynamic_axes,
            opset_version=opset,
            dynamo=False,
        )
    except TypeError:
        # Older/newer torch may not accept `dynamo`
        torch.onnx.export(
            wrapper,
            args,
            str(out_path),
            input_names=INPUT_NAMES,
            output_names=OUTPUT_NAMES,
            dynamic_axes=dynamic_axes,
            opset_version=opset,
        )

    meta = {
        "file": out_path.name,
        "size_bytes": out_path.stat().st_size,
        "opset": opset,
        "inputs": INPUT_NAMES,
        "outputs": OUTPUT_NAMES,
        "feature_channels": N_FEATURE_CHANNELS,
        "elo_min": ELO_MIN,
        "elo_max": ELO_MAX,
        "elo_step": ELO_STEP,
        "promo_order": PROMO_ORDER,
        "concepts": CONCEPT_NAMES,
        "model_config": ckpt.get("model_config"),
        "step": ckpt.get("step"),
    }

    if verify:
        import onnxruntime as ort

        sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
        feeds = {
            "board_feat": board_feat.numpy().astype(np.float32),
            "self_elo": self_elo.numpy().astype(np.int32),
            "oppo_elo": oppo_elo.numpy().astype(np.int32),
            "legal_mask": legal_mask.numpy().astype(np.float32),
        }
        onnx_outs = sess.run(OUTPUT_NAMES, feeds)
        with torch.no_grad():
            torch_outs = [t.numpy() for t in wrapper(*args)]
        max_diffs = {}
        for name, a, b in zip(OUTPUT_NAMES, onnx_outs, torch_outs):
            diff = float(np.abs(a - b).max())
            max_diffs[name] = diff
            ok = np.allclose(a, b, atol=1e-4, rtol=1e-3)
            print(f"[export] verify {name:14s} shape={a.shape} max_abs_diff={diff:.2e} {'OK' if ok else 'MISMATCH'}")
            if not ok:
                raise AssertionError(f"ONNX parity mismatch for {name}: max_diff={diff}")
        # Also verify a different batch size (dynamic axis) works
        feeds_b3 = {k: np.concatenate([v, v[:1]], axis=0) for k, v in feeds.items()}
        out_b3 = sess.run(OUTPUT_NAMES, feeds_b3)
        assert out_b3[1].shape == (3, 4096), out_b3[1].shape
        print(f"[export] dynamic batch=3 verified: policy_probs {out_b3[1].shape}")
        meta["verified"] = True
        meta["max_abs_diff"] = max_diffs
        meta["opset_actual"] = int(sess.get_modelmeta().version if hasattr(sess.get_modelmeta(), "version") else opset)
    return meta


def parse_args(argv: list[str] | None = None):
    p = argparse.ArgumentParser(description="Export Chessformer to ONNX")
    p.add_argument("--ckpt", default="ml/checkpoints/best.pt")
    p.add_argument("--out", default="ml/export/chessformer-analysis.onnx")
    p.add_argument("--meta-out", default="ml/export/chessformer_meta.json")
    p.add_argument(
        "--frontend-model",
        default="frontend/public/models/chessformer-analysis.onnx",
        help="Copy exported ONNX here for the browser UI (empty string disables)",
    )
    p.add_argument("--opset", type=int, default=17)
    p.add_argument("--no-verify", action="store_true")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    meta = export_onnx(args.ckpt, args.out, opset=args.opset, verify=not args.no_verify)
    meta_path = Path(args.meta_out)
    meta_path.parent.mkdir(parents=True, exist_ok=True)
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[export] wrote {args.out} ({meta['size_bytes'] / 1e6:.2f} MB) and {meta_path}")
    if args.frontend_model:
        dest = Path(args.frontend_model)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(args.out, dest)
        print(f"[export] copied -> {dest} ({dest.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
