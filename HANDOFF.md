# Chess Ultra — Agent Handoff

**Last updated:** 2026-12-22  
**Project root:** `C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local`  
**Deploy root:** `frontend/` (Vercel project `chess-review-ultra`, scope `ishanasatis-projects`)  
**Live URLs:** `https://chessfor.smartfools.in` (custom alias) · `https://chess-review-ultra.vercel.app`  
**Latest production deploy:** `dpl_BVbP3oSF9goeHsh6KDzSdnHXshtS` (`index-D6Sn1kUE.js`, `index-tSoNNdYm.css`)  
**Version control:** Not yet initialized as a Git repo (`git init` recommended if desired).

---

## 1. Architecture Overview

Dual-mode app:
1. **Static Vercel / Browser-Only Mode** (no Python backend on Vercel; `GET /api/health` intentionally returns `404` and frontend automatically falls back to browser engines):
   - **Stockfish 19 Lite Single-Threaded WASM** (`frontend/public/stockfish/stockfish-19-lite-single.{js,wasm}`, 1.85 MB, no `COOP/COEP` headers required).
   - **Lc0 791556 FP16 ONNX** (`frontend/public/models/lc0-791556-f16.onnx`, 21.8 MB + `lc0_policy_map.json`), powered by `onnxruntime-web@1.31.1` (WebGPU FP16 with CPU WASM fallback).
   - **3 Serverless CORS Proxies** in `frontend/api/`: `puzzle-daily.ts`, `lichess-study.ts`, `player-stats.ts`.
   - **Client Persistence**: IndexedDB (`chess_ultra_reps_v1` for custom repertoires, puzzle vault for 20k Lichess puzzles, saved reviews) + `localStorage` (`chess_ultra_srs_v1`, `crl_custom_bots_v1`, `crl_bot_records`, `crl_prefs_v1`, `crl_user`, `chess_ultra_endgame_progress_v1`, `chess_ultra_practice_progress_v1`, `chess_ultra_coord_best_v1`).
2. **Local Hybrid Backend Mode** (`http://127.0.0.1:8000`, FastAPI `backend/main.py`):
   - **Currently running** (`Uvicorn` on `127.0.0.1:8000`, verified healthy 2026-12-22):
     - Hybrid: `Stockfish 19 CPU (12T)` (`C:\Users\Ishan\Desktop\stockfish\stockfish-windows-x86-64-universal.exe`) + `Lc0 v0.32.1 (791556.pb.gz)` CUDA FP16 RTX 4050 (`engines\lc0\lc0.exe`).
     - `290` local Syzygy TB files (`data\syzygy`), `3,865` ECO openings (`data\openings\master_book.bin` + `a.tsv–e.tsv`), SQLite caches (`data\cache.sqlite3`, `data\reviews.sqlite3`).
   - Primary review endpoint is `POST /api/review` (NOT `/api/analyze`).

---

## 2. Commands (Windows PowerShell 5.1)

> Always use `;` instead of `&&`/`||` in PowerShell 5.1. Write `.py` files instead of complex inline `python -c` quotes.

- **Build frontend:**
  ```powershell
  Set-Location "C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local\frontend"; npm run build
  ```
- **Deploy frontend to Vercel production (always deploy from `frontend/`):**
  ```powershell
  Set-Location "C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local\frontend"; npm run build; if ($LASTEXITCODE -eq 0) { vercel deploy --prod --yes --scope ishanasatis-projects } else { exit $LASTEXITCODE }
  ```
- **Run local FastAPI backend:**
  ```powershell
  Set-Location "C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local"; python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
  ```
- **Backend health check:** `http://127.0.0.1:8000/api/health`
- **Backend tests:** `tests\test_review_engine.py`

> [!IMPORTANT]
> Any new static JSON file placed in `frontend/public/` **MUST** be added to both `headers` and the negative-lookahead `rewrites` regex in **both** `vercel.json` and `frontend/vercel.json`, otherwise Vercel rewrites it to `/index.html`.

---

## 3. File Map & Bundled Data

### `frontend/public/` (Exact Sizes)
| File | Size | Contents |
|---|---:|---|
| `repertoires.json` | 2,181,112 B | **20 built-in opening repertoires** (fetched via `?v=3`): 8 full untruncated Lichess/Listudy studies (`London System`, `Study the Caro-Kann`, `Vienna (Gotham)`, `Queen's Gambit`, `Ruy Lopez`, `French Defense`, `Vienna Repertoire`, `Pirc Defense`) + 12 curated CC0 ECO repertoires (`Italian Game`, `Scotch`, `English`, `Catalan`, `King's Gambit`, `Sicilian Dragon & Accel.`, `KID`, `Scandinavian`, `Slav`, `Petrov & Stafford`, `Grünfeld`, `Dutch`). |
| `practice_lessons.json` | 59,517 B | **154 official `lichess.org/practice` lessons** (fetched via `?v=1`): `Checkmate Patterns I–IV` (74), `Basic Tactics` (63), `Intermediate Tactics` (17). |
| `endgames.json` | 56,668 B | **103 official `lichess.org/practice` endgames** (fetched via `?v=2`): `Rook Endgames` (43), `Pawn Endgames` (36), `Basic Checkmates` (24). Audited vs Lichess TB7 (16 goals corrected). |
| `puzzles.json` | 228,970 B | **1,565** starter CC0 Lichess rated puzzles (`400–2799`). |
| `puzzles_pack.json` | 2,782,395 B | **20,000** CC0 Lichess rated puzzles (1-click download into IndexedDB). |
| `openings.json` | 464,201 B | **3,865** Lichess ECO openings (`epd -> [eco, name]`, deduplicated to `3,332` in `ECO Book`). |
| `eco_lines.json` | 670,340 B | **3,865** CC0 Lichess `chess-openings` move sequences (`epd -> [eco, name, pgn]`). |
| `lc0_policy_map.json` | 13,073 B | Official 1,858-move Lc0 policy index mapping. |
| `models/lc0-791556-f16.onnx` | 21,821,700 B | Real Lc0 791556 FP16 ONNX neural weights. |
| `stockfish/stockfish-19-lite-single.{js,wasm}` | 28 KB + 1.85 MB | Stockfish 19 WASM single-threaded worker. |

### Key Frontend Modules (`frontend/src/`)
- **Shell & Review UI:** `App.tsx` (top nav `Home | Bots | Review | Train`, variation tree, retry queue with `retryKeyRef`, `EngineLinesDrawer`, `ImportModal`, `SettingsModal`, `TrendsModal`, `CommandPalette`), `styles.css`, `sound.ts`, `types.ts`.
- **Browser Engines (`src/engine/`):**
  - `stockfishWorker.ts` — strict FIFO mutex + `waitBestmove()` / `isready` barriers; supports `limitStrength`, `uciElo` (`1320–3190`), `skillLevel` (`0–20`), `movetime`, `depth`, `nodes`, `multipv`, `rootMoves`, `fen`.
  - `browserReview.ts` — uses a **dedicated ephemeral `StockfishWasmWorker`** (terminated in `finally`) so live `EngineLinesDrawer` never collides with review passes. Monotonic progress (`0.06→0.54→0.72→0.84→0.99`). Default browser engine in `App.tsx` is `'wasm'` (`~4s` fast); `'hybrid-wasm'` (Lc0 + SF19) is selectable in `ImportModal`.
  - `evalMath.ts` — smooth `wdlEp → sigmoid(k * cp)` blend across `|wdlEp - 0.5| ∈ [0.40, 0.48]` (fixes SF19 WDL saturation) + Elo-scaled `estimateGameRatingV2`.
  - `classifier.ts` — `isTopMove` guarded by `cpLoss <= 15`.
  - `lc0BrowserOracle.ts` — ONNX Runtime WebGPU FP16 → CPU WASM fallback.
  - `openings.ts` — singleton-cached `loadOpeningsBook()` and `loadEcoLines()`.
- **Training Suite (`src/training/` & `src/components/`):**
  - `srs.ts` — **FSRS DSR scheduler** (`stability`, `difficulty`, `retrievability`, `desiredRetention` 75–97%, `dailyCap`, 4-grade `Again/Hard/Good/Easy`, 7-day forecast, leech tracking), round-robin `collectChapterLines(..., 600)`, cross-chapter transposition map (`buildRepertoireTranspositionMap`, `hasSiblingMoveInChapter`).
  - `explorerAndGaps.ts` — `fetchLichessExplorer` (defaults to free `masters`; **automatic `401` fallback** from `/lichess` to `/masters`) and `scanGamesForRepertoireGaps` (Chess.com / Lichess game scanner).
  - `RepertoiresView.tsx` — `Review | Learn | Drill All | Tree | Gaps`, FSRS settings & forecast, Blindfold (`Normal`/`Fade`/`Blind`), `Focus` & `Max Depth`, `ECO Book` multi-branch builder + `Fill ECO Lines` for legacy empty ECO studies, Live Explorer + `Check SF19` in `Tree`, singleton `/repertoires.json?v=3` cache.
  - `PracticeLessonsPanel.tsx` — 154 Lichess Practice lessons (SF19-graded, snapback, `Show Arrow`, opponent defense, `localStorage` mastery).
  - `CoordinatesPanel.tsx` — 30s Lichess-style square drill (`White`/`Random`/`Black`, blindfold labels toggle, high score).
  - `EndgamesPanel.tsx` — 103 TB7/SF19 endgames, singleton `/endgames.json?v=2` cache, cleared timer refs, `solutionSan` fallback, hooks placed cleanly above early return.
  - `TrainView.tsx` — sub-nav: `Repertoires | Practice | Puzzles | Tactics | Coordinates | Rush | Streak | Endgames | My Mistakes`; cleared timer refs, `mistakesLoaded` guard.
  - `ChessBoardView.tsx` — Chessground 9.1.1 wrapper; calls `api.setAutoShapes(shapes)` explicitly so arrows always repaint; supports `snapKey`, premoves, `.hint-square-ring`.
- **Bots & Engine Arena (`src/bots/` & `src/components/`):**
  - `botsData.ts` — **36 bots** (`150`–`3400`, including Hikaru, Valerie Venom on direct Lc0, MAX OMEGA-SF19) + `loadCustomBots()` / `saveCustomBots()`.
  - `BotAvatar.tsx` — 36 distinct SVG character archetypes with expressions (`neutral`, `happy`, `smug`, `shocked`, `tilted`).
  - `botEngine.ts` — supports `'sf-skill'`, `'sf-elo'`, `'sf-custom'`, `'lc0'` (policy temp sampling), `'hybrid'` (Lc0 top-4 + SF19 verification), forced `openingMoves`, custom `startFen`/odds, returns `depth`/`nodes`/`nps`/`source`.
  - `BotsView.tsx` — `Characters (36) | My Bots | Engine Arena` + `+ Custom Bot` + starting positions & handicap odds (`Drop Q/R/N/B/2P`) + custom FEN + live engine stats.
  - `CustomBotModal.tsx` — full SVG avatar/color customizer, engine DNA sliders, opening line input, custom dialogue editor.

### Backend (`backend/`)
`main.py`, `engine.py`, `lc0_oracle.py`, `classifier.py`, `eval_math.py`, `coach.py`, `tactics.py`, `openings.py`, `chesscom_api.py`, `cache.py`, `config.py`, `models.py`.

---

## 4. Known Caveats & Gotchas

1. **Lichess Explorer `/lichess` returns `HTTP 401`** from unauthenticated browser origins; `/masters` is open (`HTTP 200`). `explorerAndGaps.ts` defaults to `masters` and silently falls back on `401`. If the user provides a Lichess OAuth/API token later, proxy `/lichess` through a Vercel serverless function.
2. **Expected `404` on Vercel:** `GET /api/health` returns `404` on static hosting by design (signals frontend to use browser engines).
3. **4 flipped-orientation chapters in `repertoires.json`:** In `Study the Caro-Kann`, chapters `18, 20, 23, 25` (`Caveman`, `Spielmann`, `von Henning`, `Euwe`) carry `orientation: "white"` from the original Lichess study author's headers (users can flip per chapter via `Side: White/Black` in `Tree`). `Anti-Londons Part 1–5` and `Exchange Variation Mistake` are intentionally Black chapters.
4. **2 Lichess study IDs skipped:** `nHsHvquq` (Najdorf, `HTTP 401`) and `szY0XvIb` (Nimzo-Indian, `HTTP 404`) were private/missing; not bundled.
5. **ONNX WebGPU warnings:** Lc0 emits 2 benign `VerifyEachNodeIsAssignedToAnEp` console warnings when running WebGPU FP16; harmless.
6. **Review calibration vs Chess.com:** Game `190304258720` (`IshanBlunders 543` vs `jamanji1984 540`, `1-0`) shows smooth eval graph and realistic move buckets (`Chess.com V2`: `51.9% / 57.3%`, `Engine WDL`: `50.7% / 54.0%`, local SF19: `54.6% / 61.2%`; Game Rating updated to `~750 / 550`), whereas Chess.com reported `69.9% / 60.7%` and `2` Brilliants due to Chess.com's proprietary forgiving low-Elo curve. Do not fudge formulas for a single game unless explicitly requested.
7. **Bundle size warning:** Vite warns `index-*.js` is `~1.03 MB` (`310 KB` gzip) — code-splitting via `React.lazy` / `manualChunks` is a clean optional perf win.
8. **User's `localStorage` data:** Earlier versions created empty 0-move ECO studies (e.g. `B00: Pirc Defense`); the `Fill ECO Lines` button in `My Studies` populates them in 1 click.

---

## 5. Good Next Opportunities

- **Code-splitting** (`React.lazy` for `BotsView`, `TrainView`, `RepertoiresView`, `PracticeLessonsPanel`, `EndgamesPanel`, and dynamic import for `onnxruntime-web` so initial load drops dramatically).
- **Lichess Explorer auth proxy** (if user supplies a Lichess token via env var) + **add `Add to Study` 1-click button** directly on each `Gaps` item (right now `Gaps` has `Show Pos` and `Drill Ch`).
- **Custom Bot Export / Import JSON** (requested idea during design; `CustomBotModal` currently saves to `localStorage` only).
- **Verify `PromotionModal` capture-phase `Escape` + `Bots` premove + `Review` `1-0` / `First Key ↺` / `progress-bar` overlay** on a live browser pass (those specific patches built/deployed cleanly in `dpl_CjnVwTSHwoPY86GLhYwpG2qbFKv6` before a brief flash-model 429; later features were verified live).
- **Unit/E2E tests:** add Vitest checks for `evalMath.ts`, `srs.ts` FSRS math, and `pgnTree.ts` parser.
- **Initialize Git** + clean commit history.

---

## 6. User Preferences & Working Style

- Prefers autonomous execution ("make the best choice", avoid asking unnecessary confirmation questions).
- Never invent fake chess positions, studies, or accuracy numbers — always source from genuine open-licensed data (Lichess CC0 puzzles, `chess-openings`, `lichess.org/practice`, real public Lichess/Listudy studies with attribution, Lichess TB7, real Chess.com/Lichess APIs).
- Open licenses to attribute clearly: Lichess (`CC0` datasets, Practice/public studies with links), Listudy (`AGPL-3.0` inspiration/concepts), Stockfish (`GPL-3.0`), Lc0 (`GPL-3.0`).
- Always verify live on `https://chessfor.smartfools.in` / `https://chess-review-ultra.vercel.app` after deploying and report exact JS console/network errors honestly.
