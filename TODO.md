# Chess Ultra — Full Chess.com Train Ecosystem Audit & `TODO.md`

> **Audited:** 2026-12-22  
> **Scope:** Every nook and cranny of Chess.com's **Train / Learn / Puzzles / Practice / Drills / Endgames / Vision / Solo Chess / Openings / Play Coach / Insights / Review→Train / Gamification** ecosystem, audited line-by-line against the current Chess Ultra codebase (`C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local`).  
> **Repository:** <https://github.com/IshanAsati/chess-review-ultra>  
> **Licensing rule:** All future content must come from open-licensed / user-supplied / engine-generated sources (Lichess CC0 puzzles & openings, `lichess.org/practice`, Listudy studies, Syzygy TB7 API, Stockfish 19, Lc0 791556, or original authored guides) — never proprietary Chess.com lessons/videos.

---

## 1. Current Inventory & Gap Matrix

Current training assets verified on disk (`frontend/public/` & `frontend/src/`):

| Asset / Module | Current State | Scale |
| :--- | :--- | :--- |
| `TrainView.tsx` (1,272 lines) | Sub-tabs: `Repertoires`, `Practice`, `Puzzles`, `Tactics`, `Coordinates`, `Rush`, `Streak`, `Endgames`, `My Mistakes` | 9 tabs |
| `puzzles.json` / `puzzles_pack.json` | Lichess CC0 rated puzzles (IndexedDB vault + CSV/JSON import) | **1,565 starter / 20,000 full pack** (`400–2841`, **73 themes** on disk — only **23** shown in UI!) |
| `RepertoiresView.tsx` (1,951 lines) + `srs.ts` + `explorerAndGaps.ts` | FSRS DSR scheduler, Blindfold (`Normal`/`Fade`/`Blind`), `Focus`/`Max Depth`, Lichess Explorer (`masters` fallback), Game Gap Finder, ECO Book auto-fill, PGN/Lichess import/export | **20 built-in repertoires** (`4` Listudy, `4` Lichess, `12` ECO, **210 chapters**) + **3,865 ECO lines** |
| `PracticeLessonsPanel.tsx` (355 lines) | Official `lichess.org/practice` studies graded live by SF19 WASM | **154 lessons** across **14 studies** (`Checkmate Patterns`: 74, `Basic Tactics`: 63, `Intermediate Tactics`: 17) |
| `EndgamesPanel.tsx` (498 lines) + `endgameRunner.ts` | Lichess Syzygy TB7 (`≤ 7` pieces) + SF19 WASM fallback, snap-back, stars, hints | **103 items** across **3 categories** (`Basic Checkmates`: 24, `Pawn`: 36, `Rook`: 43) |
| `CoordinatesPanel.tsx` (189 lines) | 30s square-coordinate drill (White / Black / Random, optional labels) | 1 mode |
| `TrendsModal.tsx` (146 lines) | Basic multi-game review count, move class totals, recent list, opening avg accuracy | Modal only |
| `botsData.ts` / `botEngine.ts` / `CustomBotModal.tsx` | 36 SVG bots (150–3400) + Custom Bot Creator + Direct SF19/Lc0 Engine Arena + odds + custom FEN | Play only (no live **Play Coach** yet) |

### High-Level Parity Scorecard vs. Chess.com

| Chess.com Feature Area | Chess Ultra Status | Parity |
| :--- | :--- | :---: |
| Rated Puzzles + Daily Puzzle | Working (Glicko-style Elo + Lichess link + Daily API/fallback) | 🟡 ~60% |
| Puzzle Themes / Custom Puzzles | Only 23/73 themes visible; no multi-theme, rating slider, or Learning Mode | 🟡 ~35% |
| Puzzle Rush (3m / 5m / Survival) | Only 3-min (3 strikes) implemented | 🟡 ~35% |
| Puzzle Battle (1v1 speed race) | Missing (can run solo vs simulated bot race!) | 🔴 0% |
| Puzzle Stats, History, Bookmarks, Archive | Stored in `localStorage` but **no UI** to view/retry/filter | 🔴 ~10% |
| Puzzle Difficulty (`Standard` / `Hard` / `Extra Hard`) | Only `auto` band (`±130`) on Rated Puzzles | 🔴 ~15% |
| Puzzle Points / Worlds / Ladder | Missing (no XP/tiers/daily quests) | 🔴 0% |
| Openings Explorer & Repertoire Trainer | Strong! FSRS + Transpositions + Explorer + Gap Finder (ahead of Chess.com here) | 🟢 ~85% |
| Lessons / Guided Path / Courses | 154 Lichess Practice puzzles, no structured lessons/concept guide/courses | 🟡 ~30% |
| Drills (Attacking / Defending / Imbalances / Winning / Endgames) | Only tactical/checkmate Practice + 3 endgame categories | 🟡 ~35% |
| Endgame Hub & Challenge Mode | 103 TB7/SF19 items in 3 cats; missing Minor Piece, Queen, Challenge Mode, 50-move | 🟡 ~50% |
| Vision Trainer (`Coordinates` / `Moves` / `Both` / Color) | Only `Coordinates` (30s) | 🟡 ~30% |
| Solo Chess (capture-twice solitaire) | Missing | 🔴 0% |
| Play Coach (live AI Coach during bot games) | Missing (bots have banter, not coaching/hints/takebacks/explanations) | 🔴 0% |
| Study Plan & Daily Training Checklist | Missing | 🔴 0% |
| Insights / Advanced Analytics | Basic `TrendsModal` only | 🟡 ~20% |
| Library / Collections / Board Editor | Missing | 🔴 0% |
| Game Review → Train Loop | `My Mistakes` exists (bugs below), no 1-click drill hooks from Review | 🟡 ~40% |
| Woodpecker Method & Custom Cycles | Missing | 🔴 0% |

---

## 2. Deep-Dive Breakdown — Every Nook & Cranny

### A. Puzzles Hub (`Train → Puzzles / Tactics / Rush / Streak / Battle / Stats`)

What Chess.com offers (including 2025/2026 updates):
- Rated Puzzles with difficulty selector (**Standard**, **Hard**, **Extra Hard**), re-rated Elo alignment, **Puzzle Points** & tier ladder (*Wood → Stone → Bronze → Silver → Crystal → Elite → Champion → Legend*), **Puzzle Worlds/Paths**, streak multipliers, redo bonuses.
- **Learning / Unrated Mode** (no Elo pressure, step-by-step coach hints, Retry).
- **Custom Puzzles**: multi-select themes, rating min/max range, **Failed/Missed puzzles retry pool**, **Healthy Mix**, phase filters (`Opening`, `Middlegame`, `Endgame`), `Master` games filter, mate-in-N filter.
- **Puzzle Rush**: `3-Minute` (3 strikes), `5-Minute` (3 strikes), **`Survival`** (untimed, 3 strikes), past runs log, solve-by-rating chart, retry missed Rush puzzles.
- **Puzzle Battle**: head-to-head real-time race (same puzzle stream, first to finish or beat opponent before 3 strikes/timeout).
- **Daily Puzzle + Calendar Archive**: browse/solve past daily puzzles chronologically, difficulty escalates Mon → Sun.
- **In-Puzzle Tools**: Hint (piece highlight → arrow → text explanation), **Show Threat**, **Why didn't X work?** (interactive line exploration after fail/solve), **Solution step-through** (play/prev/next through full line), solve timer & speed bonus, **Retry failed puzzle**.
- **Puzzle Stats & History**: rating curve, **Peak / Avg Solve Time / Pass Rate**, **Theme Breakdown table** (weakest → strongest themes with 1-click "Drill weak themes"), **Bookmarks browser**, **History log** (with filters: Solved / Failed / Bookmarked / Theme / Date).

#### Tasks — Puzzles Hub
- [ ] **Unlock all 73 themes already inside `puzzles_pack.json`** in `frontend/src/training/types.ts` (`PUZZLE_THEME_LABELS`, `TACTIC_MOTIFS`), grouped cleanly into:
  - *Tactical Motifs*: `fork`, `pin`, `skewer`, `discoveredAttack`, `discoveredCheck`, `doubleCheck`, `deflection`, `attraction`, `interference`, `clearance`, `intermezzo`, `xRayAttack`, `capturingDefender`, `sacrifice`, `quietMove`, `trappedPiece`, `hangingPiece`, `zugzwang`, `enPassant`, `castling`, `promotion`, `advancedPawn`, `defensiveMove`, `attackingF2F7`, `kingsideAttack`, `exposedKing`.
  - *Checkmate Patterns*: `mateIn1`–`mateIn5`, `backRankMate`, `smotheredMate`, `anastasiaMate`, `arabianMate`, `bodenMate`, `dovetailMate`, `hookMate`, `epauletteMate`, `doubleBishopMate`, `blindSwineMate`, `killBoxMate`, `morphysMate`, `balestraMate`, `cornerMate`.
  - *Phase / Length / Source*: `opening`, `middlegame`, `endgame`, `bishopEndgame`, `knightEndgame`, `rookEndgame`, `queenEndgame`, `pawnEndgame`, `master`, `masterVsMaster`, `oneMove`, `short`, `long`, `veryLong`, `crushing`, `advantage`, `equality`.
- [ ] **Add Puzzle Difficulty Selector** on Rated Puzzles (`Standard`: `-180..+40`, `Hard`: `-40..+180`, `Extra Hard`: `+120..+380`, `Adaptive`: `±130`) + **Unrated / Learning Mode** toggle.
- [ ] **Build Custom Puzzles Filter Builder**:
  - Multi-theme checkboxes (AND / OR matching) + `Healthy Mix` preset + `Failed Only` + `Bookmarked Only`.
  - Custom min/max rating slider (`400–2850`), game phase filter, move-length filter (`oneMove`/`short`/`long`/`veryLong`).
- [ ] **Expand Puzzle Rush** in `TrainView.tsx`:
  - Add **`5-Minute (3 strikes)`** and **`Survival (untimed, 3 strikes)`** modes alongside `3-Minute`.
  - Persist per-mode best scores (`rush3Best`, `rush5Best`, `survivalBest`) + run history (top 20 runs with score, accuracy, avg time, date, missed puzzle links).
  - Add **"Retry Missed from Run"** button on Rush/Streak recap screens.
- [ ] **Add Puzzle Battle (Simulated Bot Race)**:
  - Race head-to-head against any selectable rating tier (`600` to `2600` simulated solver speed & strike curve) on the exact same escalating puzzle sequence; live dual progress bars, strikes, and rematch button.
- [ ] **Add Puzzle Timer + Speed Bonus + Interactive Post-Puzzle Step-Through**:
  - Show live elapsed clock per puzzle (optional hide toggle), record `solveMs` in `profile.history`.
  - Add `Prev / Play / Next` solution scrubber + **"Explore Wrong Move" / "Show Threat"** (run SF19 WASM on opponent's threat and on player's failed move!).
- [ ] **Add Puzzle History, Failed Pool & Bookmarks Sub-View**:
  - Finally surface the already-saved `profile.bookmarks` and `profile.history` arrays with search/filter/replay/delete, plus a dedicated **`Retry Failed Puzzles`** queue.
- [ ] **Add Puzzle Stats Dashboard**:
  - Rating chart (selectable 7d / 30d / All), Peak, Avg Time, Pass Rate, Streak, **Theme Strengths & Weaknesses Radar/Bar list** (with 1-click **"Drill Weakest 3 Themes"**).
- [ ] **Add Daily Puzzle Calendar Archive**:
  - Show cached/local deterministic daily puzzles for past dates (plus live Lichess Daily API for today) in a monthly calendar grid with green checkmarks for completed days.
- [ ] **Add Woodpecker Method Mode**:
  - Generate a fixed set of `N` puzzles (e.g. `25 / 50 / 100 / 200` at chosen rating/theme), persist the set, track Cycles 1–7 (target: halve total solve time each cycle), accuracy & time delta graph.
- [ ] **Add Optional Puzzle Points & Tier Ladder (Local Gamification)**:
  - Earn Puzzle Points for solves, streak multipliers, Hard/Extra Hard bonuses, and clean redos; progress through tiers (*Wood → Legend*) with toggleable visibility for minimalists.

---

### B. Vision / Coordinates Trainer (`Train → Coordinates`)

What Chess.com Vision offers:
- Modes: **`Coordinates`** (`e4`), **`Moves`** (`Qd3`, `Nf3` on a real/populated board), **`Coordinates & Moves`** (mixed).
- Optional **Square Color Drill** (click `Light` or `Dark` when prompted with `f6`).
- Perspective: `White`, `Black`, `Random`.
- Board helpers: `Show Coordinates` toggle, `Pieces` on/off (empty board vs starting/random midgame position), `Dark`/`Light` theme match.
- Timer: `30s` sprint (plus optional `60s` / `Endless`).
- Post-round stats: **Score, Accuracy, Avg Response Time (ms), Personal Best per mode/side**, **8×8 Accuracy/Speed Heatmap** showing which squares you confuse (e.g., flipped ranks on Black side!).

#### Tasks — Vision Trainer
- [ ] **Add `Moves` mode** (show SAN move e.g. `Nf3`, `Bxc6`, `Qh5` on a real board position — user plays or clicks destination square!).
- [ ] **Add `Coordinates & Moves` mixed mode** and **`Light / Dark Square Color` mode** (prompt square name, press `L`/`D` or click button — huge for bishop color awareness).
- [ ] **Add Piece Overlay toggle** (`Empty` / `Starting Position` / `Random Middlegame`).
- [ ] **Add `60s` & `Untimed` options** alongside `30s`.
- [ ] **Add per-mode / per-side High Scores**, **Avg Response Time (ms)**, **64-square Error & Speed Heatmap** rendered right over a mini board, and **"Drill Slowest Squares"** mode.
- [ ] **Fix cleanup bug** in `CoordinatesPanel.tsx`: store the `220ms` flash `window.setTimeout` in a ref and clear it on unmount.
- [ ] **Add keyboard shortcuts** (`R` restart, `L`/`D` for square color mode, `Esc` stop).

---

### C. Solo Chess (Chess.com Unique Solitaire Mode)

Exact Chess.com rules:
- All pieces on the board belong to the player (same color, White).
- **Every move MUST be a capture** of another piece.
- **No piece may capture more than twice**:
  - After 1st capture: visual pip/badge (`1/2` remaining).
  - After 2nd capture: piece locks/darkens (`0/2`, cannot move again, can still be captured!).
- **King rule**: if a King is present, **it must be the final surviving piece** (and make the last capture).
- Modes: **Classic progressive levels** (increasing piece count: 3 → 10+ pieces, hints & undo allowed) + **Challenge Mode** (perfect run / streak / timer, limited assists).

#### Tasks — Solo Chess
- [ ] **Build pure backtracking Solo Chess level generator & solver** (`frontend/src/training/soloChess.ts`):
  - Generates guaranteed-solvable puzzles with exact difficulty tiers (Easy 3–4 pieces, Medium 5–6, Hard 7–8, Crazy 9–12), optional King-last rule, optional "no pawns" or "all piece types".
  - Validates uniqueness/solvability in <10ms using exact 2-capture state tracking.
- [ ] **Build `SoloChessPanel.tsx` under `Train → Solo Chess`**:
  - Custom board overlays for capture-count pips (`1` remaining ring, `0` locked dark tint).
  - Live `Undo`, `Hint` (next legal capturing move on verified winning path), `Reset`, `Classic` stage ladder with star ratings, and `Challenge` timed/streak mode.
  - Persist highest level cleared, stars, and Challenge best in `localStorage`.

---

### D. Endgame Hub & Challenge Mode (`Train → Endgames`)

What Chess.com Endgames offers:
- Categories: **Mates**, **Pawn**, **Minor Piece**, **Rook**, **Queen** (plus mixed/practical).
- Modes: **Learn** (annotated rule/idea), **Practice** (open-ended conversion vs TB7/engine), **Challenge Mode** (progressive streak/timer with personal endgame rating up to 3200!).
- Rules enforced: **50-move rule counter**, tablebase WDL/DTZ feedback, move efficiency (optimal vs winning).

#### Tasks — Endgames
- [ ] **Expand `endgames.json` beyond 3 categories (103 items → 200+ items)** using open-licensed Lichess studies & verified Syzygy TB7 FENs:
  - Add **Minor Piece Endgames** (`B+N vs K`, `2B vs K`, opposite-color bishops, same-color bishop breakthrough, knight vs pawns, `B vs N` fortress).
  - Add **Queen Endgames** (`Q vs P` on 7th rank — bishop/rook/center pawn rules!, `Q vs R`, `Q+P vs Q`, Philidor Queen position).
  - Add **Theoretical Draws & Fortresses** (clearly badged `Hold Draw`).
- [ ] **Add Endgame Challenge Mode**:
  - Timed / 3-life progressive endgame gauntlet with its own local **Endgame Elo / Best Streak** (just like Chess.com Endgames Challenge).
- [ ] **Show live 50-move halfmove clock** (`Halfmoves: 18/100`) and **TB7 DTZ/WDL multi-move evaluation strip** (show top 3 TB7 moves on hint/post-mortem, color-coded Win / Draw / Loss + Distance to Zero).
- [ ] **Add "Filter: Unmastered / <3 Stars"** and **Search** on Endgame browse page.
- [ ] **Fix 2 bugs in `EndgamesPanel.tsx`**:
  - Line 361: `nextItem` cycles across ALL `items` instead of the currently filtered `visible` category!
  - Line 222: untracked `await new Promise((r) => setTimeout(r, 260))` can fire after navigating away — replace with tracked `scheduleTimer` + abort token.

---

### E. Drills & Practice Positions (`Train → Drills / Practice`)

What Chess.com Drills (`chess.com/practice`) offers:
- **Checkmates** / Basic Mates
- **Fundamental Endgames**
- **Endgame Practice**
- **Attacking** (king hunts, Greek Gift, pawn storms, `f7`/`f2` breakthroughs, opposite-side castling attacks)
- **Defending** (prophylaxis, perpetual check, fortress building, saving lost positions)
- **Imbalances** (Q vs R+R, R vs 2 minors, exchange sac, B pair vs N+N, pawn majority)
- **Winning Positions** (converting +3 / +5 technical advantages vs 3200 SF without blundering)
- **Custom Positions** (paste FEN or Board Editor → Practice vs Engine!)

#### Tasks — Drills & Practice
- [ ] **Expand `PracticeLessonsPanel.tsx` into a full Drills Hub** with Chess.com categories:
  - Keep existing **154 `lichess.org/practice` lessons** (`Checkmate Patterns`, `Basic Tactics`, `Intermediate Tactics`).
  - Add **Attacking Drills** (source: Lichess CC0 puzzles tagged `kingsideAttack`/`attackingF2F7`/`exposedKing` + open Lichess studies, played out to decisive win vs SF19!).
  - Add **Defending Drills** (source: Lichess CC0 puzzles tagged `defensiveMove`/`equality` + studies — hold the draw or neutralize the attack vs SF19!).
  - Add **Imbalances Drills** (material-asymmetry positions derived from Lichess CC0 dataset / open master games: `Q vs 2R`, `R vs B+N`, `exchange sac`, `B vs N`).
  - Add **Conversion / "Win from +3" Drills** (take real middlegame/endgame +2.5 to +5.0 positions and convert against full-strength SF19 — stops the classic "up a rook and threw it" problem!).
- [ ] **Add "Play Out Against Engine" continuation** after solving any Practice Lesson or Puzzle (seamlessly hand the FEN into `BotsView` / Engine Arena).
- [ ] **Add short human "Why this move wins/fails" explanations** using our existing `frontend/src/engine/coach.ts` + `tactics.ts` motif detector on wrong/best moves!
- [ ] **Add Category Completion Bars** + **"Next Unsolved"** button + **Search** inside Practice.

---

### F. Learn: Guided Path, Concept Lessons & Courses

What Chess.com Learn offers:
- **Guided Path**: linear curriculum (*New to Chess → Beginner → Intermediate → Advanced → Mastery*).
- **Lesson Library**: structured topic lessons (*Rules, Opening Principles, Tactics, Strategy, Endgames, Master Games*).
- **Courses** (Chessable-style interactive books with text annotations + variations + spaced repetition!).
- **Study Plan**: rating-tiered routines (*Sub-600*, *600–1000*, *1000–1400*, *1400–1800*, *1800+*, *1-1-1 Plan*).

#### Tasks — Learn, Courses & Study Plan
- [ ] **Build Guided Curriculum (`Train → Path` or inside `Practice`)**:
  - Organize existing **154 Practice Lessons + 103 Endgames + 20 Repertoires + Vision + Tactics Motifs** into a linear **5-Stage Roadmap**:
    1. *Foundations* (Coordinates, Mate in 1, Basic Checkmates, Hanging Pieces)
    2. *Beginner* (Forks/Pins/Skewers, Back-Rank, Opening Principles, Pawn Endgames)
    3. *Intermediate* (Discovered Attacks, Deflection, Rook Endgames, Key Checkmates I–III, First Repertoire)
    4. *Advanced* (Zwischenzug, Interference, Zugzwang, Minor Piece/Queen Endgames, Gap Finder)
    5. *Mastery* (Mate in 4–5, Woodpecker Cycles, Blindfold Repertoire, SF19 Conversion Drills)
  - Auto-compute stage progress % from existing `localStorage` mastery flags!
- [ ] **Add Interactive "Concept Lessons" JSON** (original authored concise cards + interactive FEN challenges using Lichess CC0 positions: *Piece Values, Center Control, Development & Castling, Weak Squares, Outposts, Good vs Bad Bishop, Open Files, Rook on 7th, Passed Pawns, Prophylaxis, Pawn Structures — IQP/Carlsbad/Hedgehog/French Chain*).
- [ ] **Add Courses Mode (Chessable-style wrapper over Repertoires + Practice)**:
  - Unified **"Quick Study / Review Due"** queue across *all* enrolled repertoires/courses (not just one repertoire at a time).
  - Support rich chapter notes + inline clickable variations + FSRS scheduling already built in `srs.ts`.
- [ ] **Add Personalized Study Plan Generator** (`Train → Study Plan`):
  - Reads user's linked Chess.com/Lichess rating + `My Mistakes` + `themeStats` + `GapScanReport`.
  - Outputs a concrete daily checklist (e.g., `15m Puzzles [weakest motif]`, `10 Due FSRS Opening Cards`, `1 Endgame Drill`, `3m Vision`, `1 Play Coach / Review Game`).
  - Persists daily check-offs + **Daily Training Streak heatmap** (GitHub-style 12-week grid).

---

### G. Play Coach (Live Interactive AI Coaching)

What Chess.com's mid-2025 **Play Coach** offers:
- Choose Coach personality & strength (David, Mae, Dante, Nadia, Hikaru, Levy, etc.).
- Toggleable live aids: **Show Eval Bar**, **Move Suggestions / Threat Arrows**, **Allow Takebacks**, **Live Feedback Mode** (*Silent / Errors Only / Every Move*).
- Real-time coaching bubble: *"That hangs your knight on f3! Want to take it back?"*, *"Strong move — develops with tempo."*
- **Retry Before Continuing**: pause after blunder so user finds a better move before bot moves.
- **Hint / Explain Plan** button anytime.
- **1-click "Review Game"** at end of match → jumps directly into **Game Review ULTRA**.

#### Tasks — Play Coach
- [ ] **Add `Coach Mode` toggle to `BotsView.tsx`** (reuses our 36 SVG bots & `botEngine.ts` + `coach.ts` + `tactics.ts`!):
  - Per-session toggles: `Eval Bar`, `Threat Arrow`, `Move Hints`, `Auto-Warn on Blunder/Mistake` (before bot replies!), `Takeback`, `Feedback Level` (`Every Move` / `Mistakes Only` / `Silent`).
  - Use background SF19 WASM (already loaded in browser!) to grade each player move in ~150ms, generate natural-language coaching text via `coach.ts` + `tactics.ts` + bot voice persona!
  - Support **"Retry Move"** (snap back + green hint arrow option) vs **"Keep Move"** vs **"Show Explanation"**.
  - Support **"Hint / Explain Best Plan"** button highlighting candidate piece + idea.
  - Add **1-click "Review Game ULTRA"** button at game-over passing the PGN directly into `App.tsx` Review mode!

---

### H. Openings Hub Polish (`Train → Repertoires`)

Where Chess Ultra is **already ahead** of Chess.com: FSRS DSR scheduling, Desired Retention, Daily Cap, 7-day forecast, Leeches, Cross-chapter transposition map, Blindfold (`Normal`/`Fade`/`Blind`), Live Lichess Explorer, Gap Finder, 3,865 CC0 ECO lines, PGN/Lichess Study import/export.

What's still missing vs. Chess.com Openings + Chessable + Listudy polish:
- [ ] **Opening Traps & Gambits Pack**: curated CC0/Lichess studies (*Scholar's Mate Defense, Legal's Mate, Fried Liver, Stafford/Englund refutations, Noah's Ark, Elephant Trap, Lasker Trap*).
- [ ] **Interactive Opening Tree Editor (GUI)**: add/delete/reorder variations, promote main line, edit comments & colored arrows, add new chapter directly from board position (no manual PGN edit required).
- [ ] **Explorer Top Master Games List**: add `topGames=5` to `fetchLichessExplorer` so users can click & inspect real grandmaster games from the exact opening position!
- [ ] **Opening Repertoire Win-Rate Overlay**: when linked to Chess.com/Lichess, show user's real win/draw/loss stats per opening card inside `RepertoiresView` browse grid!
- [ ] **"Drill My Repertoire Deviations" button** in `Gaps` tab → 1-click turn every found `RepertoireGap` into an instant flashcard drill / add opponent surprise to your repertoire!
- [ ] **Refactor `RepertoiresView.tsx` (1,951 lines)** into clean modular files:
  - `repertoires/RepCardGrid.tsx`, `repertoires/ExplorerPanel.tsx`, `repertoires/GapsPanel.tsx`, `repertoires/FsrsSettingsModal.tsx`, `repertoires/RepTrainerBoard.tsx`.

---

### I. Insights / Advanced Analytics (Chess.com Insights Equivalent)

What Chess.com Insights offers (far beyond our current `TrendsModal.tsx`):
- Accuracy & W/D/L by **Time Control** (`Bullet`, `Blitz`, `Rapid`, `Daily`, `Bots`).
- Accuracy by **Game Phase** (`Opening`, `Middlegame`, `Endgame`) & by **Color** (`White` vs `Black`).
- **Move Times & Time Trouble**: average think time per phase, % of blunders committed in `<2.5s` ("rushed errors") or `<15s` on clock.
- **Opening Performance Table**: ECO name, games, W/D/L %, avg accuracy, avg eval at move 10.
- **Castling & King Safety**: win rate when castling kingside vs queenside vs uncastled, average move castled.
- **Tactics & Blunder Taxonomy**: counts of Hanging Piece, Fork/Pin missed, Missed Mate, Endgame Technique, Opening Trap, Time Scramble.
- **Temporal Patterns**: **Day of Week** & **Time of Day** accuracy/win-rate bar charts (identify tilt hours!).
- **Actionable Training Links**: *"Your worst phase is Endgame (64%) → Practice Rook Endgames"*, *"Most common blunder: Back-Rank → Drill 10 Back-Rank Puzzles"*.

#### Tasks — Insights Dashboard
- [ ] **Upgrade `TrendsModal.tsx` into a full `InsightsView` tab/page** (or expandable full-screen dashboard) computing metrics over BOTH IndexedDB reviewed games AND fetched Chess.com/Lichess archives (`GET /games/archives`):
  - Accuracy by Phase, Color, Time Control, Game Rating trendline.
  - Opening W/D/L + Avg Accuracy + Eval-after-move-10 table (sortable).
  - Rushed-error rate (`≤ 2.5s` vs `> 2.5s`) and clock-pressure stats (when PGN `%clk` tags exist!).
  - Castling habit breakdown (O-O / O-O-O / none + avg move).
  - Blunder taxonomy breakdown chart (linking directly to `Train → Tactics` motif!).
  - Day-of-week & Hour-of-day heatmap (from game timestamps).
  - One-click **"Generate Study Plan from Insights"** button.

---

### J. Library, Board Editor & Custom Positions

What Chess.com Library & Analysis/Board Editor offer:
- **Board Editor**: drag/place pieces, clear board, starting position, toggle side-to-move, castling rights (`KQkq`), en passant, paste/copy FEN & PGN.
- **Quick Handoff Actions** from any edited/reviewed position: `Analyze (SF19/Lc0)`, `Practice vs Engine`, `Check Syzygy TB7`, `Save to Library`, `Challenge Bot`.
- **Unified Library**: folders/tags for saved games, custom positions, annotated variations, bookmarked puzzles, and custom repertoire chapters, plus full JSON backup export/import (so users never lose local browser progress!).

#### Tasks — Library & Board Editor
- [ ] **Build `BoardEditorModal.tsx` / tab** (palette drag/click placement, trash, clear, startpos, flip, turn, castling checkboxes, live legality check, FEN copy/paste) with 1-click **"Analyze"**, **"Practice vs Bot/SF19"**, **"Endgame TB7"**, and **"Save to Library"**.
- [ ] **Build `Library` view** unifying IndexedDB reviews, bookmarked puzzles, saved positions, and custom repertoires with tags, search, and **Full Backup Export / Import (`.json`)** (SRS + Puzzle Profile + Endgame Progress + Practice Progress + Custom Bots + Custom Repertoires + Library).

---

### K. Review → Train Closed Loop

Matching Chess.com's Game Review → Improvement flow (and the user's screenshots!):
- [ ] **Fix `My Mistakes` color filtering bug** in `TrainView.tsx` (lines 189–208): currently pulls BOTH White and Black blunders; default to filtering to the linked user's color (with toggle: `My Moves` / `Both Sides` / `Opponent's Missed Wins`).
- [ ] **Remove the `summaries.slice(0, 20)` cap** in `My Mistakes` and add filters: `Blunders only` / `Misses` / `Mistakes`, by `Phase` (`Opening` / `Middlegame` / `Endgame`), and **"Only Unsolved"**.
- [ ] **Persist `My Mistakes` mastery status** (`solved` / `attempts` / `lastSeen`) so conquered game blunders graduate out instead of repeating forever.
- [ ] **Add 1-click Review → Train buttons inside Game Review (`ReviewSummaryPanel.tsx` / `App.tsx`)**:
  - `"Practice this Opening in Repertoires"` (loads detected ECO into a new or matching repertoire).
  - `"Practice this Endgame (TB7)"` (for endgame phase critical positions).
  - `"Retry Mistakes"` card matching Chess.com's UX (also re-verify `First Key ↺` button!).
  - `"Drill Similar Tactics"` (maps `blunder_type` directly to `Train → Tactics` motif!).
- [ ] **Add Chess.com-style Phase Skill Badges** (`Opening / Tactics / Strategy / Endgame` icon pills + `Skills +N ★`) on Game Review summary card (shown in user's Chess.com reference screenshots).

---

### L. Quality, Bug Fixes & Verification Backlog

Bugs/gaps identified directly in current code & `HANDOFF.md`:
- [ ] `CoordinatesPanel.tsx`: clear `window.setTimeout(() => setFlash(null), 220)` on unmount.
- [ ] `EndgamesPanel.tsx`: fix `nextItem` cycling over ALL `items` instead of filtered `visible` array (line 361).
- [ ] `EndgamesPanel.tsx`: replace untracked `await new Promise((r) => setTimeout(r, 260))` (line 222) with tracked `scheduleTimer` / generation counter.
- [ ] `TrainView.tsx`: allow picking promotion piece when executing a **premove** promotion (currently hardcodes `'q'`).
- [ ] `TrainView.tsx`: guard `loadRatedOrTacticPuzzle` so `recentIds` reset gracefully if all puzzles in a small theme are exhausted.
- [ ] `RepertoiresView.tsx`: split 1,951-line monolith into focused subcomponents.
- [ ] Re-verify prior `dpl_CjnVwTSHwoPY86GLhYwpG2qbFKv6` fixes live in browser (from `HANDOFF.md`):
  - `PromotionModal` capture-phase `Escape` closes cleanly without leaving frozen piece.
  - `.progress-bar-wrap` fixed overlay does not clip board during Game Review.
  - `EngineLinesDrawer` cleanly handles terminal positions (`1-0` / `0-1` / `½-½`).
  - `First Key ↺` resets Key Moments loop cleanly.
- [ ] Add automated Playwright / Vitest unit tests for:
  - `srs.ts` FSRS DSR transition math & transposition lookup.
  - `soloChess.ts` generator/solver correctness.
  - `rating.ts` Elo bounds & RD decay.
  - `puzzlesDb.ts` multi-theme filtering & CSV parsing.
- [ ] Update `README.md` with open-source attributions (Lichess CC0, Lichess Practice, Listudy, Syzygy TB7, Stockfish 19, Lc0 791556), local setup, and live links.

---

## 3. Recommended Execution Roadmap (Highest Impact First)

| Phase | Goal | Key Deliverables |
| :--- | :--- | :--- |
| **P0 — Quick High-Impact Wins** | Fix bugs & unlock existing hidden data | Unlock all **73 puzzle themes**, fix `EndgamesPanel` (`nextItem` + timer), fix `CoordinatesPanel` timer leak, fix `My Mistakes` color filter + mastery tracking, surface **Bookmarks / History / Failed Retry** UI, add **5-min & Survival Rush** |
| **P1 — Core Missing Train Modes** | Close biggest Chess.com parity gaps | **Puzzle Stats & Difficulty (`Standard`/`Hard`/`Extra Hard`)**, **Custom Puzzles builder**, **Daily Calendar Archive**, **Vision (`Moves`, `Both`, `Color`, heatmap)**, **Solo Chess**, **Endgames Minor Piece + Queen + Challenge Mode** |
| **P2 — Coaching & Curriculum** | Beat Chess.com's learning loop | **Play Coach** (live feedback/takeback/hints/eval inside `BotsView`), **Drills Hub** (`Attacking`/`Defending`/`Imbalances`/`Win from +3`), **5-Stage Guided Path**, **Concept Lessons**, **Woodpecker Cycles**, **Puzzle Battle (bot race)** |
| **P3 — Analytics, Ecosystem & Refactor** | Complete Chess.com parity + polish | **Insights Dashboard** (phase/time/castling/day/hour/taxonomy), **Board Editor**, **Unified Library + JSON Backup/Restore**, **Study Plan + 12-week Streak Heatmap**, **Puzzle Points/Ladder**, **Review → Train 1-click links**, refactor `RepertoiresView.tsx` |

---

## 4. Open-Licensed Data Sources to Power Everything

| Need | Free / Open Source |
| :--- | :--- |
| 73-theme Puzzles + Attacking/Defending/Imbalances/Mate-in-N | Lichess Puzzle Database (CC0 CSV) — already powering `puzzles_pack.json` (20k) + optional larger streamable pack / user CSV import |
| Checkmate & Tactical Practice + Extra Endgames (Minor/Queen) | Official `lichess.org/practice` & public Lichess Studies (CC0/CC-BY-SA) + Syzygy TB7 (`tablebase.lichess.ovh`) |
| Opening Trees, Traps & Master Games | Lichess `chess-openings` (CC0), Listudy open studies, `explorer.lichess.ovh/masters` (`topGames=5`) |
| Real Player Analytics & Gaps | Chess.com Public PubAPI (`api.chess.com/pub/...`) + Lichess Public API (`lichess.org/api/...`) |
| Live Grading, Threats, Explanations, Play Coach | Browser **Stockfish 19 WASM** + **Lc0 791556 ONNX** + local `coach.ts` & `tactics.ts` |
| Concept Lessons & Solo Chess | Original authored text + procedurally generated/verified puzzles (zero copyrighted material) |
