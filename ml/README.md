# Chessformer — Analysis-First Neural Chess Engine

A compact (~5.3M parameter) encoder-only Chessformer built for **beginner/club game review**, not raw
tournament Elo. It emits four analysis signals in one forward pass, runs lightweight PUCT search,
and ships to the browser via ONNX Runtime Web.

```
board_feat [B,64,28] ──► 6× Transformer blocks (relative 2D geometry bias + Elo AdaLN) ──►
   wdl_logits [B,3]             objective WDL (Stockfish-distilled)
   policy_fromto [B,4096] + policy_promo [B,64,4]   human move policy (source→dest + promotion)
   blunder_logit [B]            P(STM loses ≥ 0.15 EP at this position, Elo-conditioned)
   concepts [B,6]               [Material, King Safety, Piece Activity, Pawn Structure, Space, Initiative]
```

## Layout

| File | Purpose |
|---|---|
| `ml/encoding.py` | 28-channel per-square features, Elo buckets (600–2400/100), relative geometry table, WDL helpers, deterministic 6-concept heuristic targets |
| `ml/model.py` | `Chessformer` (AdaIN/AdaLN Elo conditioning, 15×15 relative displacement attention bias, 4 heads) + `OnnxChessformer` wrapper |
| `ml/prepare_dataset.py` | Streams `.pgn.zst` / PGNs, filters `ply > 10`, balances Elo buckets (real PGNs + Stockfish self-play), distills Stockfish WDL, labels blunder `ΔEP ≥ 0.15`, writes `.npy` shards |
| `ml/data.py` | Memory-mapped `ShardDataset`, collate (encodes features on-the-fly), combined multi-task loss |
| `ml/train.py` | bf16/fp16 mixed precision, AdamW + cosine LR, grad clipping, validation, JSONL/W&B/TensorBoard logging |
| `ml/eval.py` | Top-1/Top-3 move accuracy by Elo band, WDL Brier/ECE, blunder AUROC, concept correlation + sanity pairs |
| `ml/search.py` | PUCT MCTS with objective WDL + human policy, top-k Multi-PV, root blunder_prob, 6 concept deltas, practical best-move selection |
| `ml/export_onnx.py` | ONNX export + PyTorch↔ORT parity check; copies to `frontend/public/models/chessformer-analysis.onnx` |
| `ml/bench_elo.py` | Elo match harness: Stockfish `UCI_Elo` anchors + weak/mixed baselines + hybrid engine, Bradley-Terry rating fit (`ml/export/elo_report.json`, `ml/export/elo_3000_report.json`) |
| `ml/hybrid_engine.py` | **≥3000 Elo hybrid analysis engine**: Stockfish 19 objective MultiPV/WDL oracle + Chessformer human policy/blunder/6-concept heads + practical best-move selection; `choose_move()` plays at oracle strength |
| `ml/config.yaml` | Single config with `smoke` / `cloud` / `debug` profiles |
| `ml/modal_app.py` | Modal (L4/A100) cloud pipeline reusing the same YAML |
| `frontend/src/engine/chessformerOracle.ts` | Browser ONNX Runtime Web oracle (WebGPU→WASM), mirrors `encoding.py` exactly |

## Quickstart (local RTX 4050 / CPU)

```powershell
cd C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local
pip install -r ml/requirements.txt

# 1. Build ~10k-position smoke shards (real local PGNs + balanced self-play, Stockfish-distilled)
python -m ml.prepare_dataset --out ml/data/smoke --target 10000 --max-elo-bucket 16 `
  --pgn-dir C:\Users\Ishan\chesscom-games --sf-nodes 2500 --sf-workers 5 --persist-eval-cache

# 2. Train (uses ml/config.yaml -> smoke profile)
python -m ml.train --config ml/config.yaml --profile smoke --run-name smoke_v2

# 3. Benchmarks + concept sanity pairs
python -m ml.eval --ckpt ml/checkpoints/smoke_v2/best.pt --data ml/data/smoke --split val --sanity

# 4. Search demo (Multi-PV + concepts + practical move)
python -m ml.search --ckpt ml/checkpoints/smoke_v2/best.pt --fen "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" --self-elo 1200 --oppo-elo 1200 --sims 128

# 5. Export ONNX + verify parity + copy into frontend/public/models
python -m ml.export_onnx --ckpt ml/checkpoints/smoke_v2/best.pt

# 6. Hybrid analysis-first engine (>=3000 Elo objective oracle + neural heads) on any FEN
python -m ml.hybrid_engine --fen "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4" `
  --self-elo 1200 --oppo-elo 1400 --nodes 8000 --multipv 5 --json ml/export/hybrid_analysis_demo.json
```

## 3000+ Elo hybrid engine (analysis-first)

A pure 5.3M net distilled from Stockfish tops out far below 3000 Elo at this scale (public
distillation studies with ~24M nets / millions of positions report ~2,300 Elo). The shipping
**hybrid** architecture keeps the Chessformer as the analysis layer and pairs it with a deep
objective search oracle (Stockfish 19, 1 thread, fixed node budget):

* **Objective** (`choose_move(mode="objective")`): Stockfish 19 nodes budget → ≥3000 Elo; also
  supplies root MultiPV top-K, best move, score/mate, objective WDL.
* **Neural analysis heads** (Chessformer ONNX): `P_human(m | s, E_self, E_oppo)`, Elo-conditioned
  blunder probability, 6 concept scores and `concepts_after - concepts_before` for every top line,
  plus practical vs objective best-move selection.
* **Live endpoint:** `POST /api/chessformer/analyze` on the local FastAPI backend
  (`{"fen", "self_elo", "oppo_elo", "nodes", "multipv"}`) returns the full analysis JSON.

Measured Elo (Stockfish `UCI_Elo` anchors fixed at 3000 and 3190, matched node budgets, 1 thread):

| Report | Budget | Games | Hybrid W/D/L | Fitted Elo |
|---|---|---|---|---|
| `ml/export/elo_3000_report.json` | 5,000 nodes/move, 16 openings | 64 | **57W / 7D / 0L** | **3612 ± 96** |
| `ml/export/elo_3000_nodes20k_report.json` | 20,000 nodes/move, 6 openings | 24 | **23W / 1D / 0L** | **3788 ± 249** |

Reproduce:

```powershell
python -m ml.bench_elo --hybrid --hybrid-nodes 5000 --elo-anchors 3000 3190 --anchor-nodes 5000 `
  --weak-nodes --mixed-probs --no-random --skip-chessformer --openings 16 --out ml/export/elo_3000_report.json
```

## Cloud (Modal, L4 / A100)

```powershell
modal run ml/modal_app.py --mode prepare --target 500000 --lichess-month 2025-11
modal run ml/modal_app.py --mode train --profile cloud --gpu A100 --run-name cf_a100_v1
modal run ml/modal_app.py --mode export --run-name cf_a100_v1
```

Mount `lichess_db_standard_rated_YYYY-MM.pgn.zst` files or point `--pgn-zst` at them. The
`prepare_shards` function downloads them from `database.lichess.org` automatically.

## Evaluation protocol

* **Move matching**: Top-1 / Top-3 human move accuracy per Elo band (±100 Elo around 800/1200/1600/2000).
  Legal moves are masked with `-inf`; accuracy is the rank of the played from→to move.
* **WDL**: multiclass Brier score + 10-bin calibration error on P(win).
* **Blunder**: ROC-AUC for `ΔEP ≥ 0.15`.
* **Concepts**: Pearson correlation per concept vs heuristic targets + 6 curated FEN pairs
  (hanging queen → Material drop, exposed king → King Safety drop, etc.).

## Notes / assumptions

* **Review scorecard (smoke_v2, 1,000 held-out positions)** — `ml/export/eval_report_remeasure.json`:
  * Human move match overall Top-1 **22.5%**, Top-3 **38.7%**; by Elo band (Top-1 / Top-3):
    800 → 31.6 / 54.4, 1200 → 25.0 / 42.6, 1600 → 18.1 / 28.2, 2000 → 17.4 / 30.4.
  * WDL Brier **0.1688**, Win-ECE **0.0181** (by band: 0.161 / 0.182 / 0.177 / 0.171).
  * Blunder AUROC **0.761** (by band: 0.71 / 0.84 / 0.79 / 0.61). Operating points:
    `p ≥ 0.10` → precision 0.207 / recall 0.527 (flags 23.7% of positions); `p ≥ 0.20` →
    precision 0.236 / recall 0.226; max predicted risk < 0.5 (scores are conservative at this
    checkpoint, a temperature/calibration pass is the next review-UI step).
  * Concept correlations: material 0.57, king safety 0.46, activity 0.62, initiative 0.35,
    pawn structure 0.085, space 0.090 (mean 0.36); sanity-pair directions pass 3/6 with tiny
    deltas — honest numbers for a 10k-position smoke model.
* **Pure-neural playing strength (remeasured, 96 games per engine):**
  `ml/export/elo_report_remeasure.json` gives **731.5 ± 87.7 Elo** for both the 12-sim PUCT and
  raw policy on the `UCI_Elo 1320/1600` anchors (policy 0W/61D/35L; search 5W/51D/40L — draw-heavy).
  The earlier 80-game run gave 964 ± 69 / 887 ± 72; pooling both runs (176 games) —
  `ml/export/elo_report_pooled.json` — gives **search 864 ± 52**, **policy 830 ± 53**. The rating
  moves ±150 with the opponent pool, another reason raw Elo is not the metric for a review model;
  human move-matching, calibration and blunder/concept quality above are.
* **Pure-neural strength (smoke checkpoint, 10k positions / 10 epochs):** 80-game match benchmark
  (`python -m ml.bench_elo --openings 4 --sims 12 --weak-nodes 1 15 50 --mixed-probs 0.25 0.5 0.75`)
  rates **Chessformer PUCT (12 sims, 2200/2200 conditioning) at ~964 Elo ±69** and the raw policy at
  ~887 Elo ±72 on the Stockfish `UCI_Elo` anchor scale (anchors: `UCI_Elo 1320/1600`; 3W/47D/30L for
  search). The smoke model is drawish and rarely converts won positions — it is an analysis-first
  checkpoint, not a strength-trained one. `ml/export/elo_report.json` holds every game result.
  The ≥3000 Elo number is the **hybrid engine** (objective oracle + neural heads) above, not the
  pure 5.3M net.
* The ONNX interface is: inputs `board_feat`, `self_elo`, `oppo_elo`, `legal_mask`; outputs
  `wdl_probs`, `policy_probs`, `promo_probs`, `blunder_prob`, `concepts`.
  `P(move) = policy_probs[from*64+to] * (promo_probs[to, promo] if promotion else 1)`.
* Search practical-move rule (the spec sentence was truncated at "if the top searched move has"):
  switch from the objective-best move to a near-best (within `practical_margin` EP) move maximising
  `Q + w_human * P_human + w_opp_blunder * opponent_blunder_prob` when the objective best has low
  human findability (`P_human < min_human_prob` or `< human_peak_ratio × peak candidate P_human`).
  Both `objective_best` and `practical_best` are always reported.
* `bulletchess` was not available on Python 3.14, so the pipeline uses `python-chess` with a
  streaming `zstandard` reader (same semantics).
