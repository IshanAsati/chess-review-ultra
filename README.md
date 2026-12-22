# Local Game Review ULTRA (`Stockfish 19` + `Lc0 v0.32.1 CUDA FP16`)

A local, high-accuracy Chess.com-biased Game Review web app combining **Stockfish 19** precision with **Lc0 v0.32.1 CUDA FP16** (`VerboseMoveStats` neural policy oracle), **3-4-5 piece Syzygy endgame tablebases**, **Lichess ECO A–E opening database** (+ Polyglot master book), and **Chess.com Classification V2** calibration.

## Quick Start

Double-click `start.bat` (or run `./start.ps1`), then open **http://localhost:8000**.

To import games:
- Paste or upload any `.pgn` file
- Click **Opera Game (!!)**
- Paste any **Chess.com game URL** or search any **Chess.com username** to pull recent public games in 1 click

## Engine Modes

1. **Hybrid ULTRA (Default — SF19 + Lc0 RTX 4050 Oracle)**:
   - **Pass 1 (`MultiPV=1`)**: Full-strength Stockfish 19 ground truth with full move history (`move_stack` preserves threefold repetition & 50-move rule draws) and backward TT hash warming.
   - **Pass 2 (`MultiPV=3–4`)**: Candidate gap verification only on top moves, sacrifices, and errors.
   - **Pass 3 (`MultiPV=1` deep verification)**: Apples-to-apples `searchmoves <played>` re-eval, hysteresis re-searches, and explicit **`searchmoves <capture>`** proofs for `Brilliant (!!)` sacrifices.
   - **Pass 4 (Lc0 Neural Oracle)**: Persistent CUDA FP16 `VerboseMoveStats` queries (`P:` human-like intuition priors, normalized Shannon entropy complexity, neural WDL sharpness `4·W·L`, fortress/disagreement detection, neural `Tricky (!?)` traps, and 10-category **blunder taxonomy**).
2. **Standalone Lc0 v0.32.1 (`RTX 4050 CUDA FP16`)**: Fast GPU-native reviews calibrated on raw neural WDL.
3. **Standalone Stockfish 19 (`CPU 12T NNUE`)**: Pure classical alpha-beta ground truth.

## Features

- **Syzygy Endgame Tablebases**: Local 3-4-5 piece WDL + DTZ tablebases (`data/syzygy/`), plus opt-in online Lichess 7-piece fallback for 6–7 piece endings and TB sentinel normalization.
- **Instant Re-Scoring (Zero Re-Search)**: Toggle between **Chess.com V2**, **Engine-True WDL**, and **Lichess (Fixed 2300)** plus `Strictness` in `<50ms` while preserving neural insights.
- **Full 12-Class Move Taxonomy**: `Brilliant (!!)`, `Great (!)`, `Tricky (!?)`, `Best (★)`, `Excellent`, `Good`, `Book`, `Forced (□)`, `Inaccuracy (?!)`, `Mistake (?)`, `Miss (✕)`, and `Blunder (??)` + **10-category Blunder Taxonomy**.
- **Interactive Exploration & Retry Mistake Mode**: Drag/click pieces to explore live lines, click **Retry** on key mistakes/blunders/misses, or press `Ctrl+K` for the command palette.

## Deploying to Vercel (100% Browser Engines)

The `frontend/` app is completely self-contained and runs **Stockfish 19 WASM (`1.84 MB`)**, **3,865 ECO openings** (`/openings.json`), **Lichess 7-piece Syzygy API**, **direct Chess.com import (CORS)**, and **IndexedDB** saved history/trends directly inside the browser with **zero backend required**.

- Both root `vercel.json` and `frontend/vercel.json` are included (you can deploy with either the repo root or `frontend/` as Vercel's Root Directory).
- No `COOP/COEP` headers are required because it uses the single-threaded lite WASM build (`stockfish-19-lite-single.wasm`), keeping Chess.com API, Lichess TB7, and fonts working seamlessly.
- When running locally alongside the FastAPI server (`http://localhost:8000`), the UI auto-detects `/api/health` and unlocks **Hybrid ULTRA (`SF19 + Lc0 RTX 4050 CUDA`)**, standalone **Lc0**, and **Stockfish 19 CPU** alongside the in-browser WASM engine.

## Assets & Scripts

Re-run or resume asset downloads anytime:
```powershell
python scripts/download_assets.py
```

Run the test suite:
```powershell
python tests/test_review_engine.py
```
