# Chess Ultra — Deep-Research Audit of Chess.com's Entire Train / Learn Ecosystem & `TODO.md`

> **Deep-Research Upgraded:** 2026-12-22 (via **Tavily Deep Research** `pro` + direct extraction of official `support.chess.com` help articles & `chess.com` announcements)  
> **Repository:** <https://github.com/IshanAsati/chess-review-ultra>  
> **Licensing rule:** Mirror **mechanics, pedagogy, and UX** — power all content strictly from open-licensed / engine-generated / user-supplied sources (**Lichess CC0** puzzles & openings, `lichess.org/practice`, **Listudy**, public Lichess Studies, **Syzygy TB7**, **Stockfish 19**, **Lc0 791556**, and original authored text). Never scrape proprietary Chess.com lessons, videos, or voices.

---

## Executive Corrections vs. Draft 1 (Verified Dec 2026 Facts)

Deep research caught **9 important 2025–2026 changes & corrections** relative to Draft 1:

1. **Insights is retired:** `chess.com/insights` now redirects to **Stats**, with Diamond **Advanced Stats** covering **4 peer-relative categories** (`Openings`, `Tactics`, `Strategy`, `Endgames`) plus a **`Brilliant Moves`** gallery (`chess.com/brilliant`) ([Insights](https://support.chess.com/en/articles/8708925-what-is-insights-on-chess-com), [Advanced Stats](https://support.chess.com/en/articles/15451190-how-do-i-use-advanced-stats)).
2. **Game Review `Skills` is a separate 5-category unlock tree** (`Fundamentals`, `Openings`, `Tactics`, `Strategy`, `Endgame`) — distinct from the 4-category `Advanced Stats` ratings — showing **`+N`** available skill points before review and unlocking the next skill on mastery ([Skills](https://support.chess.com/en/articles/16243840-what-are-skills-on-chess-com)).
3. **Practice (`chess.com/practice`) has 4 sub-surfaces** (`Master Games`, `Openings`, `Drills`, `Custom Positions`). Its exact **5 Drills categories** are `Attacking`, `Defending`, `Endgame Fundamentals`, `Endgame Practice`, `Imbalances` — **`Checkmates` lives under Endgames, not Drills** ([Practice](https://support.chess.com/en/articles/8724749-what-is-practice-on-chess-com), [Drills](https://www.chess.com/practice/drills)).
4. **Endgames (`chess.com/endgames`) has 6 themes × 3 tabs:** `Checkmates`, `Pawn`, `Minor Piece`, `Rook`, `Queen`, `Imbalances` × `Challenge` (5 positions on a timer; daily & 90-day leaderboards), `Practice`, `Learn` ([Endgames](https://www.chess.com/endgames), [Help](https://support.chess.com/en/articles/8708978-how-do-i-practice-endgames)).
5. **Learn `Guided Path` has 4 tiers** (`New to Chess` White, `Beginner` Green, `Intermediate` Blue, `Advanced` Purple); **`Mastery`** is a **separate 7-category self-guided library** (`Openings`, `Strategy`, `Tactics`, `Endgames`, `Attacking`, `Master Games`, `Miscellaneous`) ([Lessons](https://support.chess.com/en/articles/8609703-how-do-lessons-work-on-chess-com), [Mastery](https://www.chess.com/article/view/mastery-chess-lessons-are-here)).
6. **Library is transitioning to `Game Collections`** inside Analysis (`Your Collections`, `Shared with You`, `Community Collections`; `Private` / `Public` / `Shared`; `Viewer` / `Editor` roles) ([Game Collections](https://support.chess.com/en/articles/13557248-how-do-i-use-game-collections)).
7. **October 2025 Puzzles Overhaul + September 2026 Taxonomy Shrink:** Chess.com re-rated ~17B attempts with **Glicko**, added **`Standard` / `Hard` / `Extra Hard`** (with `Extreme` planned), made **Hints count as failed attempts for Elo**, rolled out **Puzzle Worlds** (iOS `4.10.39`, replacing Prestige), AND shrank Custom Puzzle themes in Sept 2026 ([New Rating System](https://www.chess.com/news/view/announcing-new-puzzles-rating-system), [How Puzzles Work](https://support.chess.com/en/articles/8608686-how-do-puzzles-work-on-chess-com), [Puzzle Points](https://support.chess.com/en/articles/9681952-what-are-puzzle-points-on-chess-com)). **Opportunity:** unlocking all **73 Lichess CC0 themes already on disk** immediately gives Chess Ultra broader theme filtering than Chess.com right now!
8. **Daily Puzzle uses a 5-Hearts + 48h grace-period system:** 2-step hint costs 2 hearts, `Keep Going` continues at 0 hearts (still counts for streak), `Hard Mode` hides Coach hints, shareable heart-row text ([Daily Puzzle](https://support.chess.com/en/articles/8708990-how-does-the-daily-puzzle-work)).
9. **Play Coach is already mostly spec'd & straightforward to build on top of `BotsView`:** documented tools are `Resign`, `Hint` (2-step), `Undo`, `Suggestion Arrows`, `Threat Arrows`, `Evaluation Bar`, `Move feedback`, and auto-save (`2 ply` Coach / `4 ply` Bot). Exact live roster varies across official pages (4 default coaches vs 7 star coaches + Judit Polgar) ([Play Coach](https://support.chess.com/en/articles/10877257-how-do-i-play-against-the-coach), [Launch](https://www.chess.com/news/view/announcing-play-coach), [Judit](https://www.chess.com/news/view/announcing-new-judit-polgar-coach)).

---

## 1. Chess Ultra Current Inventory & Parity Matrix

Verified directly in codebase (`C:\Users\Ishan\.gemini\antigravity\scratch\chess-review-local`):

| Asset / Module | Current Implementation | Verified Scale |
| :--- | :--- | :--- |
| `TrainView.tsx` (1,272 lines) | 9 sub-tabs: `Repertoires`, `Practice`, `Puzzles`, `Tactics`, `Coordinates`, `Rush`, `Streak`, `Endgames`, `My Mistakes` | 9 tabs |
| `puzzles.json` / `puzzles_pack.json` | Lichess CC0 rated puzzles (IndexedDB vault + CSV/JSON import) | **1,565 starter / 20,000 pack** (`400–2841`, **73 themes** on disk — only **23** exposed in UI!) |
| `RepertoiresView.tsx` (1,951 lines) + `srs.ts` + `explorerAndGaps.ts` | FSRS DSR scheduler, Blindfold (`Normal`/`Fade`/`Blind`), `Focus`/`Max Depth`, Lichess Explorer (`masters` fallback), Gap Finder, ECO auto-fill, PGN/Lichess import/export | **20 built-in repertoires** (`4` Listudy, `4` Lichess, `12` ECO, **210 chapters**) + **3,865 ECO lines** |
| `PracticeLessonsPanel.tsx` (355 lines) | Official `lichess.org/practice` studies graded live by SF19 WASM | **154 lessons / 14 studies** (`Checkmate Patterns`: 74, `Basic Tactics`: 63, `Intermediate Tactics`: 17) |
| `EndgamesPanel.tsx` (498 lines) + `endgameRunner.ts` | Lichess Syzygy TB7 (`≤ 7` pieces) + SF19 WASM fallback, snap-back, stars, hints | **103 items / 3 categories** (`Basic Checkmates`: 24, `Pawn`: 36, `Rook`: 43) |
| `CoordinatesPanel.tsx` (189 lines) | 30s coordinate click drill (`White`/`Black`/`Random`, optional labels) | 1 mode |
| `ReviewSummaryPanel.tsx` (546 lines) | **Already built:** clickable 4-row Skill Verdict Matrix (`Opening`/`Tactics`/`Strategy`/`Endgame`), `clock_stats`, `blunder_taxonomy`, `avg_complexity`, `avg_sharpness`, `surprise_find`, Classification V2 | Strong baseline |
| `TrendsModal.tsx` (146 lines) | Multi-game count, move-class totals, recent games, opening avg accuracy | Basic modal |
| `botsData.ts` / `botEngine.ts` / `CustomBotModal.tsx` | 36 SVG bots (`150–3400`) + Custom Bot Creator + Direct SF19/Lc0 Arena + odds + custom FEN | Play only (no live Coach) |

| Chess.com Surface (2025–2026) | Status in Chess Ultra | Parity |
| :--- | :--- | :---: |
| Rated Puzzles + Difficulty (`Standard`/`Hard`/`Extra Hard`) | Elo works; no difficulty mode, no hint-as-loss Elo rule option | 🟡 ~55% |
| Puzzle Points + 8 Tiers (Wood→Legend) + Worlds | Missing | 🔴 0% |
| Custom Puzzles (unrated, multi-theme, failed-only, rating range) | 23/73 themes only; no multi-theme, slider, failed pool, or unrated Learning toggle | 🟡 ~30% |
| Puzzle Rush (`3m` / `5m` / `Survival`) | Only `3m` (3 strikes); no `5m`, `Survival`, or run archive | 🟡 ~35% |
| Puzzle Battle (`3m`, 3 strikes, tie-break, season streak mult) | Missing (build solo bot-race version) | 🔴 0% |
| Daily Puzzle (5 Hearts, 48h grace, Calendar, Hard Mode, Share) | Today's Daily API/fallback works; no Hearts, Calendar, Share, or Archive | 🟡 ~30% |
| Puzzle Stats (`Target Time`, `Speed Bonus`, `Pass Rate`, History, Bookmarks) | Saved in `localStorage`, **no UI** | 🔴 ~10% |
| Learn: Guided Path (4 tiers) + Mastery (7 cats) + Courses (MoveTrainer) + Study Plans | Repertoire FSRS matches MoveTrainer core! No Guided Path, Concept Lessons, or Study Plans | 🟡 ~35% |
| Practice (`Master Games`, `Openings`, `Drills` 5 cats, `Custom Positions`) | Only tactical/mate Practice + 3 endgame cats | 🟡 ~30% |
| Endgames (6 themes × `Challenge` 5-pos timer / `Practice` / `Learn`) | 3/6 themes; no `Minor Piece`, `Queen`, `Imbalances`, `Challenge` mode, or 50-move clock | 🟡 ~50% |
| Solo Chess (capture-twice, black-lock, King-last, Classic/Challenge) | Missing | 🔴 0% |
| Vision (`Coordinates`, `Moves`, `Coordinates & Moves`, Show Coords) | Only `Coordinates` | 🟡 ~30% |
| Play Coach (Eval Bar, Suggestion/Threat Arrows, 2-step Hint, Undo, Feedback, Auto-save) | Bots exist, no coaching overlay/arrows/takeback/feedback | 🔴 ~15% |
| Openings & Opening Stats (`Games`, `Win %`, `Accuracy`, `Peers`) | **Ahead on SRS/Explorer/Gap Finder**; missing Opening Stats table & Master Games list | 🟢 ~85% |
| Stats & Advanced Stats (4 categories + **Brilliant Moves** gallery) | `TrendsModal` only; no per-time-control / peer / Brilliant gallery | 🟡 ~25% |
| Game Collections (replacing Library) & Board Editor | Missing | 🔴 0% |
| Gamification (Streaks w/ 2-day grace, Players League 8×50, Awards) | Only FSRS daily streak; no unified Streak or Awards | 🟡 ~10% |
| Game Review V2 (`Classification V2`, keyword visual explanations, `Skills` 5-cat tree, Course Deviation Check, per-move Retry) | Classification V2 + 4-row verdict matrix + Retry exist; missing keyword-hover arrows, 5-cat `Skills` tree, Course Deviation Check | 🟡 ~65% |

---

## 2. Complete Feature Spec & Checkboxed `TODO`s

### A. Puzzles Hub (`Train → Puzzles / Tactics / Rush / Streak / Battle / Stats`)

**Verified Chess.com mechanics:**
- **Difficulty cog:** `Standard` (default, smaller gains / larger losses), `Hard` (larger gains / smaller losses), `Extra Hard` (closest to legacy system; `Extreme` planned). **Using a Hint counts as a miss for Elo**, and missing move 2+ counts as a miss ([Ratings](https://support.chess.com/en/articles/8602396-how-do-puzzle-ratings-work), [Launch](https://www.chess.com/news/view/announcing-new-puzzles-rating-system)).
- **Puzzle Points table** (official Help Center; **note discrepancy:** one user blog cites 60/72/84 flat — trust official Help Center table below; exact level thresholds are NOT published officially, community estimates ~5k Wood → ~200k Legend) ([Official](https://support.chess.com/en/articles/9681952-what-are-puzzle-points-on-chess-com), [Community Est.](https://www.chess.com/blog/ANICHESS2026/puzzle-points-tiers-and-prestiges)):
  - **8 tiers × 20 levels:** `Wood` (15/20/25), `Stone` (15/20/28), `Bronze` (15/20/28), `Silver` (15/22/28), `Crystal` (17/22/28), `Elite` (17/22/28), `Champion` (19/24/31), `Legend` (24/30/39) across `Easy / Hard / Extra Hard`.
  - **5 bonuses:** Daily (3 solved), Streak (from 2nd consecutive), Personal Record (hardest solved), Milestone (e.g. 200 solved), Speed.
  - **Puzzle Worlds** replaces Prestige resets (iOS `4.10.39`).
  - **No Puzzle Points** from Rush, Battle, or Daily Puzzle.
- **Custom Puzzles:** unrated, untimed, theme checkboxes, rating range, `All` vs `Previously Failed` toggle, theme % solved from rated history ([How Puzzles Work](https://support.chess.com/en/articles/8608686-how-do-puzzles-work-on-chess-com)).
- **Daily Puzzle:** 5 Hearts, 2-step hint (1 heart each), `Keep Going` at 0 hearts, `Hard Mode` disables hints, **Calendar** with checkmarks + flame icons + green active day, **48h grace period**, shareable heart row ([Daily Puzzle](https://support.chess.com/en/articles/8708990-how-does-the-daily-puzzle-work)).
- **Post-puzzle fields:** `Puzzle Rating`, `Target Time`, `Speed Bonus`, `Pass Rate`, `Attempts`, `Themes` ([How Puzzles Work](https://support.chess.com/en/articles/8608686-how-do-puzzles-work-on-chess-com)).
- **Puzzle Rush:** `3-min`, `5-min`, `Survival` (untimed), **3 strikes**, post-run clickable puzzle list, best score persisted, unrated.
- **Puzzle Battle:** `3-min`, 3 strikes, opponent may finish timer after you strike out, **tie-break = fewer incorrect**, separate Battle rating, **season points multiplier** (`1×` loss/draw/1st win, `2×` 2nd win, `3×` 3rd win...), monthly reset ([Puzzle Battle](https://support.chess.com/en/articles/8708930-what-is-puzzle-battle-on-chess-com)).

**Tasks:**
- [ ] **Unlock all 73 themes in `puzzles_pack.json`** inside `frontend/src/training/types.ts` (`PUZZLE_THEME_LABELS` + grouped `TACTIC_MOTIFS`: *Tactical Motifs*, *Checkmate Patterns*, *Endgames/Phase*, *Source/Length*).
- [ ] **Add Difficulty Cog** (`Standard` / `Hard` / `Extra Hard` / `Adaptive`) with asymmetric rating bands + **"Hint counts as Elo miss"** toggle (matching Chess.com Oct 2025) + **Unrated / Learning Mode** toggle.
- [ ] **Add Custom Puzzles Filter Builder:** multi-theme AND/OR selector, `Healthy Mix` preset, custom min/max rating slider (`400–2850`), `All` vs `Previously Failed` vs `Bookmarked`, theme accuracy bars.
- [ ] **Add Puzzle Points & Worlds Progression (optional/toggleable):** official `15/20/25` → `24/30/39` base table, 8 tiers × 20 levels, Daily 3-puzzle + Streak + PR + Milestone + Speed bonuses, continuous World progression (no forced Prestige reset!).
- [ ] **Expand Daily Puzzle:** 5-Hearts UI, 2-step hint costing 1 heart each, `Keep Going` at 0 hearts, `Hard Mode` toggle, **Monthly Calendar Archive** (deterministic local CC0 daily seeds for past dates + live Lichess API for today), **48h grace-period streak**, and 1-click **Share** (`Chess Ultra Daily · ❤️❤️❤️❤️🤍`).
- [ ] **Expand Puzzle Rush:** add **`5-Minute`** & **`Survival`** (untimed, 3 strikes), per-mode best scores (`rush3Best`, `rush5Best`, `survivalBest`), top-20 run history, and **"Retry Missed from Run"**.
- [ ] **Add Puzzle Battle (vs Simulated Rating-Matched Bot Race):** `3-min`, 3 strikes, live dual progress, tie-break by fewer wrong, local Battle Elo, monthly season streak multiplier (`1×, 2×, 3×...`).
- [ ] **Add Post-Puzzle Panel & Step-Through:** live timer, `Target Time`, `Speed Bonus` indicator, `Prev / Play / Next` solution replay, **"Explore Wrong Move" / "Show Threat"** via SF19 WASM, and **Retry Failed** button.
- [ ] **Build Puzzle History, Bookmarks & Stats Views:** surface already-stored `profile.bookmarks` and `profile.history` (filter by solved/failed/bookmarked/theme/date), **Theme Breakdown** sorted weakest→strongest with **"Drill Weakest 3 Themes"**, and rating curve (`7d`/`30d`/`All`).
- [ ] **Add Woodpecker Method Mode** (beyond Chess.com): generate fixed `25/50/100/200`-puzzle sets, track Cycles 1–7, total solve time, accuracy delta (goal: halve time per cycle).

---

### B. Practice (`Master Games`, `Openings`, `Drills`, `Custom Positions`)

**Verified Chess.com structure** ([Practice](https://support.chess.com/en/articles/8724749-what-is-practice-on-chess-com), [Drills](https://www.chess.com/practice/drills)):
- 4 tabs: **`Master Games`** (Classics/Championships, pick engine strength + color, Learn link), **`Openings`** (pick opening + color, bot cooperates along line), **`Drills`**, **`Custom Positions`** (play engine from any FEN).
- **Exact 5 Drills categories:** `Attacking`, `Defending`, `Endgame Fundamentals` (verified examples: *Attacking King In Front 1 & 2*, *K+2P vs K*, *K vs K+RP*, *K+2P A File Apart*, *Bahr's Rule Win & Draw*, *Zugzwang*, *Triangulation 1*, *Outside Passer*), `Endgame Practice`, `Imbalances`.
- Completion checkmarks on every practiced position + clear-history button.

**Tasks:**
- [ ] **Expand `PracticeLessonsPanel.tsx` into a 4-tab Practice Hub** keeping all **154 `lichess.org/practice` lessons**.
- [ ] **Add `Master Games` Practice tab:** bundle open-licensed classic & World Championship games (`1886–2024`, public PGN collections e.g. `obsidian-caissa` / Lichess annotated studies); pick key critical moment, side, and SF19 strength/UCI Elo (`1320–3190`).
- [ ] **Add `Attacking`, `Defending`, `Imbalances` & `Conversion (+3)` Drills:** source positions from Lichess CC0 themes (`kingsideAttack`, `attackingF2F7`, `exposedKing`, `defensiveMove`, `equality`) + material-asymmetry filters (`Q vs 2R`, `R vs B+N`, exchange sac, `B vs N`) played out live vs SF19 WASM.
- [ ] **Add `Custom Positions` quick launcher:** paste FEN → launch immediately vs SF19/Lc0/bot or check TB7.
- [ ] **Add `Practice → Openings` link** into `RepertoiresView` + **"Play Out vs Engine"** continuation button after solving any Practice lesson.
- [ ] **Add short human motif explanations** on wrong/best moves using existing `coach.ts` + `tactics.ts`.
- [ ] **Add completion checkmarks, category progress bars, Search, "Next Unsolved", and Reset History** toggle.

---

### C. Endgames Hub (`Train → Endgames`)

**Verified Chess.com structure** ([Endgames](https://www.chess.com/endgames), [Help](https://support.chess.com/en/articles/8708978-how-do-i-practice-endgames)):
- **6 themes:** `Checkmates`, `Pawn`, `Minor Piece`, `Rook`, `Queen`, `Imbalances`.
- **3 tabs:** `Challenge` (**5 positions in a row on a timer**, fastest-time daily & 90-day personal leaderboards; note: `"Maximum (3200)"` appears as UI max bot strength, not a documented rating scale), `Practice`, `Learn`.
- **50-move rule:** auto-draw at 100 halfmoves without pawn move or capture ([50-Move Rule](https://www.chess.com/terms/50-move-rule-chess)).

**Tasks:**
- [ ] **Expand `endgames.json` (`103` → `200+` items)** adding the **3 missing themes** via public Lichess studies + Syzygy TB7 verification:
  - **Minor Piece:** `B+N vs K`, `2B vs K`, same/opposite-color bishops, `N vs P`, `B vs N` fortresses.
  - **Queen:** `Q vs P` on 7th (rook/bishop/center rules), `Q vs R`, `Q+P vs Q`, Philidor Queen.
  - **Imbalances / Fortresses:** `R vs B+P`, `R+P vs R` + *10 Elementary Fortresses*, *Saavedra*, *Bahr's Rule*.
- [ ] **Add Endgame `Challenge` Mode:** 5 positions in a row on a timer, best-time daily & 90-day local leaderboard, mistake penalty/reset.
- [ ] **Add live 50-move halfmove counter (`0/100`)** + **TB7 Top-3 WDL/DTZ move strip** on hint/post-mortem.
- [ ] **Add Search + Filter (`All` / `Unmastered` / `<3 Stars` / `Win` / `Hold Draw`)**.
- [ ] **Fix 2 verified bugs in `EndgamesPanel.tsx`:**
  - Line 361: `nextItem` cycles across ALL `items` instead of filtered `visible`.
  - Line 222: untracked `await new Promise((r) => setTimeout(r, 260))` — migrate to tracked `scheduleTimer` + abort token.

---

### D. Vision Trainer (`Train → Coordinates`)

**Verified Chess.com mechanics** ([Vision](https://support.chess.com/en/articles/8615408-what-is-vision)):
- **3 modes:** `Coordinates` (`e4`), `Moves` (`Qd3`), `Coordinates and moves` (mixed).
- **Toggles:** `Show Coordinates` (edge labels on/off), `Color` (`White` / `Black` / `Both`).
- Time-limited speed drill (official docs leave timer duration & scoring formula unstated; `30s` is standard community/Chess.com UX).

**Tasks:**
- [ ] **Add `Moves` mode** (display SAN move e.g. `Nf3`, `Qh5`, `Bxc6` over a live board position; click destination square!) and **`Coordinates & Moves` mixed mode**.
- [ ] **Add `Light / Dark` Square Color drill** (prompt square name, press `L`/`D`).
- [ ] **Add Board Overlay mode** (`Empty` / `Starting Position` / `Random Middlegame`) + `30s` / `60s` / `Untimed`.
- [ ] **Add per-mode / per-side Personal Bests**, **Avg Response Time (ms)**, **64-square Error & Speed Heatmap**, and **"Drill Slowest Squares"**.
- [ ] **Fix timer leak in `CoordinatesPanel.tsx` line 105:** clear the `220ms` flash timeout on unmount.

---

### E. Solo Chess (`Train → Solo Chess`)

**Verified exact Chess.com rules** ([Solo Chess](https://support.chess.com/en/articles/8588122-what-is-solo-chess)):
- Same-color pieces only (White); **every move MUST capture another piece**.
- **2-capture max per piece:** after 2nd capture, piece turns **black/locked** and cannot capture again (still capturable!).
- **King rule:** if a King exists, **it MUST be the final surviving piece**.
- **2 modes:** `Classic` (fixed-difficulty level progression) and `Challenge` (escalating difficulty).

**Tasks:**
- [ ] **Create `frontend/src/training/soloChess.ts`** backtracking generator & solver verifying unique/clean winning paths (Easy 3–4 pcs → Medium 5–6 → Hard 7–8 → Crazy 9–12, King-last rule enforced).
- [ ] **Create `SoloChessPanel.tsx`**: capture-count pips (`1` remaining / `0` black-locked tint), `Undo`, `Hint` (next move on solved path), `Reset`, `Classic` stage grid with stars, and `Challenge` escalating run mode.

---

### F. Learn Hub: Guided Path, Mastery, Courses, Study Plans & Classroom

**Verified Chess.com structure** ([Lessons](https://support.chess.com/en/articles/8609703-how-do-lessons-work-on-chess-com), [Mastery](https://www.chess.com/article/view/mastery-chess-lessons-are-here), [Courses](https://www.chess.com/news/view/announcing-courses), [Study Plans](https://www.chess.com/article/view/study-plan-directory), [Classroom](https://support.chess.com/en/articles/8708915-how-do-i-use-classroom-on-chess-com)):
- **Guided Path (4 tiers):** `New to Chess` (White), `Beginner` (Green), `Intermediate` (Blue), `Advanced` (Purple).
- **Mastery (separate 7 categories):** `Openings`, `Strategy`, `Tactics`, `Endgames`, `Attacking`, `Master Games`, `Miscellaneous`.
- **Courses:** MoveTrainer spaced repetition (Chess.com claims **4.6× faster improvement** over 6 months) + Course Deviation check in Game Review.
- **4 Study Plans:** `600–1000`, `1000–1400`, `1400–1800`, `1800+`.
- **Classroom:** shared room ID, Archive/Study/FEN/PGN import, live analysis.

**Tasks:**
- [ ] **Build 4-Tier Guided Path** (`New to Chess` / `Beginner` / `Intermediate` / `Advanced`) linking existing **154 Practice + 103 Endgames + 20 Repertoires + Vision + Tactics Motifs** with automatic completion % bars.
- [ ] **Build Original Concept Cards (Mastery Library):** concise authored guides + interactive CC0 FEN checkpoints (*Center Control, Development, Outposts, Good vs Bad Bishop, Open Files, Rook on 7th, IQP/Carlsbad/Hedgehog/French Chain, Prophylaxis*).
- [ ] **Add Unified "Review All Due Courses" Queue** across *all* enrolled repertoires in `RepertoiresView` / `srs.ts` (Chessable/MoveTrainer style!).
- [ ] **Add Personalized Study Plan Generator** (`600–1000`, `1000–1400`, `1400–1800`, `1800+`) dynamically tailored to linked Elo, `themeStats`, `My Mistakes`, and `GapScanReport` — with daily check-offs.
- [ ] *(Optional P3)* **Classroom / Shareable Study Link:** encode a FEN + move tree/comment in a shareable URL hash or exportable `.chessultra.json` file (zero server needed!).

---

### G. Play Coach (`BotsView` Coaching Mode)

**Verified Chess.com mechanics** ([Play Coach](https://support.chess.com/en/articles/10877257-how-do-i-play-against-the-coach), [Launch](https://www.chess.com/news/view/announcing-play-coach)):
- Choose color (`White` / `Black` / `Random`), coach persona, and approximate Elo strength.
- Live tools: **`Resign`**, **`Hint` (2-step: nudge → best move)**, **`Undo`**, resume in-progress session.
- Settings cog: **`Suggestion Arrows` (green)**, **`Threat Arrows` (red)**, **`Evaluation Bar`**, **`Move feedback` (classification + eval delta)**.
- Auto-save in progress (`2 ply` Coach / `4 ply` Bot) + manual Save to Archive.

**Tasks:**
- [ ] **Add `Coach Mode` toggle inside `BotsView.tsx`** (reuses all 36 SVG personas, `botEngine.ts`, SF19 WASM, `coach.ts`, and `tactics.ts`):
  - Toggles: `Suggestion Arrows`, `Threat Arrows`, `Evaluation Bar`, `Move Feedback` (`Every Move` / `Mistakes Only` / `Silent`).
  - Tools: 2-step `Hint` (piece highlight → arrow + verbal plan), `Undo / Takeback`, `Pause & Warn on Blunder` before bot replies.
  - Auto-save active game state to `localStorage` (`2 ply` Coach / `4 ply` Bot) so refresh resumes exactly where you left off.
  - 1-click **"Review Game ULTRA"** button at game-over passing PGN straight into Review mode.

---

### H. Openings Hub & Repertoires (`Train → Repertoires`)

**Verified Chess.com Openings surfaces** ([Opening Stats](https://support.chess.com/en/articles/8705347-how-can-i-see-my-opening-stats), [Course Check](https://www.chess.com/news/view/announcing-game-review-course-check)):
- **Opening Stats:** `You Played As` filter, `Games`, `Win %`, `Accuracy` (opening-phase only!), and `Peers` (avg opening accuracy for similarly rated players).
- **Course Deviation Check in Game Review:** flags the exact first move you deviated from your active repertoire/course!

**Tasks:**
- [ ] **Add Course / Repertoire Deviation Check inside Game Review (`App.tsx` / `ReviewSummaryPanel.tsx`):** compare every reviewed game against the user's selected/active repertoire transposition map (`buildRepertoireTranspositionMap` from `srs.ts`!) and show *"Left your Caro-Kann repertoire on move 6 (played 6. Be2 instead of 6. Bg5)"* + 1-click **"Practice Move"**!
- [ ] **Add Opening Stats Table** (`You Played As`, `Games`, `Win %`, `Opening-Phase Accuracy`) computed over local IndexedDB reviews + fetched Chess.com/Lichess archives.
- [ ] **Add `topGames=5` to `fetchLichessExplorer`** (`explorerAndGaps.ts`) so users can click & inspect real grandmaster games from any repertoire position.
- [ ] **Add Opening Traps & Gambits Pack** (CC0/Lichess open studies: *Fried Liver, Stafford, Englund, Legal's Mate, Noah's Ark, Elephant/Lasker Traps*).
- [ ] **Add GUI Variation Tree Editor** (add/delete/promote lines, edit comments & colored arrows directly on board).
- [ ] **Add "Drill Deviations" 1-click button** in `Gaps` tab → converts found `RepertoireGap` entries into active repertoire cards/flashcards.
- [ ] **Refactor `RepertoiresView.tsx` (1,951 lines)** into modular files (`RepCardGrid`, `ExplorerPanel`, `GapsPanel`, `FsrsSettingsModal`, `RepTrainerBoard`).

---

### I. Stats, Advanced Stats & Brilliant Gallery (Replacing Retired Insights)

**Verified Chess.com surfaces** ([Stats](https://support.chess.com/en/articles/8705902-what-does-my-stats-page-show), [Advanced Stats](https://support.chess.com/en/articles/15451190-how-do-i-use-advanced-stats)):
- **Stats page:** per time control (`All Stats` dropdown, default 90-day period picker): current rating, delta, games played, performance graph, peak, **W/D/L by color (`White` / `Black` / `All`)**, avg opponent rating.
- **Advanced Stats:** 4 recency-weighted peer-relative categories (`Openings`, `Tactics`, `Strategy`, `Endgames`) per time control + **`Brilliant Moves` gallery** (`chess.com/brilliant`) filterable by time control & sacrifice type!

**Tasks:**
- [ ] **Upgrade `TrendsModal.tsx` into full `Stats & Advanced Stats` view:**
  - Time-control & date-window filters (`30d` / `90d` / `All`).
  - Per-color (`White` / `Black` / `All`) W/D/L, rating curve, accuracy by phase (`Opening` / `Middlegame` / `Endgame`).
  - **4-Category Recency-Weighted Scorecard** (`Openings`, `Tactics`, `Strategy`, `Endgames`) using our existing `ReviewSummaryPanel` data!
  - **`Brilliant Moves (!!)` Gallery** collecting every `brilliant` / `great` / `tricky` move across all IndexedDB reviews — clickable to jump straight to that ply!
  - **Bonus beyond Chess.com:** rushed-error rate (`≤ 2.5s` from `%clk`), blunder taxonomy bar chart (1-click jump to `Train → Tactics`), castling stats, day-of-week & hour-of-day heatmap.

---

### J. Game Collections (New Library) & Board Editor

**Verified Chess.com structure** ([Game Collections](https://support.chess.com/en/articles/13557248-how-do-i-use-game-collections), [Analysis Board Editor](https://support.chess.com/en/articles/8583825-how-do-i-use-the-analysis-board)):
- **Game Collections:** named folders (`Private`/`Public`/`Shared`), search, sort (alphabetical / newest), add games from History / Study / FEN / PGN / manual entry.
- **Board Editor (`Set Up Position`):** drag/add/trash pieces, clear board, startpos, flip, turn selector, **`O-O` / `O-O-O` castling checkboxes**, FEN/PGN paste & Load.

**Tasks:**
- [ ] **Build `BoardEditorModal.tsx`** with palette placement, erase, clear, startpos, flip, side-to-move, `KQkq` castling checkboxes, en-passant square, legality validator, and 1-click handoff to **`Analyze (SF19/Lc0)`**, **`Play vs Bot/SF19`**, **`Endgame TB7`**, or **`Save to Collection`**.
- [ ] **Build local `Game Collections` view** unifying IndexedDB reviews, bookmarked puzzles, saved FEN positions, and custom studies with folders/tags, sort/search, and **Full Local Backup Export/Import (`.json`)**.

---

### K. Game Review → Train Closed Loop & Gamification

**Verified Chess.com mechanics** ([Game Review](https://support.chess.com/en/articles/8584089-how-does-game-review-work), [Skills](https://support.chess.com/en/articles/16243840-what-are-skills-on-chess-com), [Streaks](https://support.chess.com/en/articles/9714718-what-are-streaks), [Players League](https://support.chess.com/en/articles/8557800-what-is-the-players-league), [Achievements](https://support.chess.com/en/articles/8618496-what-are-achievements)):
- **Visual Explanations:** hover/click highlighted keywords inside Coach text to draw live arrows/squares (`Show Fork`, `Show Lost Piece`, `Show Checkmate`, `Show Idea`, `Best`).
- **Settings:** `Show Arrows`, `Highlight Key Moves For`, `Show Move Classification On Board`, `Autoplay Show Moves`, `Delay Between Moves`, `Show Coach Avatar`, `Show Course Recommendations`, `Skills`, **`Show Time Spent On Move`**.
- **5-Category `Skills` tree:** `Fundamentals`, `Openings`, `Tactics`, `Strategy`, `Endgame` — `+N` badge on Highlights screen, sequential unlock on mastery, clickable Skill info card with example board + description, toggle ON/OFF preserving progress.
- **Unified Daily Streak** with **2-day grace period** (resets end of day 3); qualifying actions = Bot/Coach game, Rated/Daily Puzzle, Practice Lesson, Game Review, Repertoire Review.
- **Awards** (replacing Achievements): colored unlocked badges vs grey locked badges with milestones.

**Tasks:**
- [ ] **Add Clickable/Hoverable Keyword Visual Explanations** in Game Review coach bubble (click `fork`, `hanging piece`, `threat`, `checkmate`, `best` → highlights exact squares/arrows on board!).
- [ ] **Build Local 5-Category `Skills` Progression System** (`Fundamentals`/`Openings`/`Tactics`/`Strategy`/`Endgame`), `+N` pending points chip on Review Highlights, sequential unlock cards with mini-board example, toggleable in Settings.
- [ ] **Add 1-click Review → Train links:** `"Practice this Opening"`, `"Drill Similar Motif"`, `"Practice Endgame (TB7)"`, `"Add to Collection"`.
- [ ] **Fix `My Mistakes` in `TrainView.tsx`:**
  - Filter to the **linked player's color** by default (add toggle: `My Moves` / `Both Sides` / `Opponent Misses`).
  - Remove the `summaries.slice(0, 20)` cap; add filters by `classification`, `phase`, and `Unsolved Only`.
  - Persist solved/mastered status so conquered blunders graduate out.
- [ ] **Add Unified Daily Streak (2-day grace period) + 12-week heatmap + Local Awards tab** (colored vs locked badges).
- [ ] **Add `Show Time Spent On Move`** toggle in Game Review move list/coach panel (when PGN `%clk` is present).

---

### L. Bugs Caught in Code & Verification Backlog

- [ ] `CoordinatesPanel.tsx:105` — clear `220ms` flash `window.setTimeout` on unmount.
- [ ] `EndgamesPanel.tsx:361` — fix `nextItem` cycling over ALL `items` instead of filtered `visible`.
- [ ] `EndgamesPanel.tsx:222` — replace untracked `await new Promise((r) => setTimeout(r, 260))` with tracked `scheduleTimer` + abort token.
- [ ] `TrainView.tsx` — allow choosing promotion piece on **premove promotions** (currently hardcodes `'q'`).
- [ ] `TrainView.tsx` — gracefully reset `recentIds` when small puzzle theme pool is exhausted.
- [ ] `RepertoiresView.tsx` — split 1,951-line monolith into focused subcomponents.
- [ ] Re-verify prior `dpl_CjnVwTSHwoPY86GLhYwpG2qbFKv6` QA items from `HANDOFF.md` (`PromotionModal` Escape, `.progress-bar-wrap` overlay, terminal `EngineLinesDrawer`, `First Key ↺`).
- [ ] Add automated unit tests (Vitest) for `srs.ts`, `rating.ts`, `puzzlesDb.ts`, and `soloChess.ts`.
- [ ] Update `README.md` with open-source attributions & live links.

---

## 3. Recommended Execution Roadmap

| Phase | Goal | Key Deliverables |
| :--- | :--- | :--- |
| **P0 — Bugs + Hidden Assets** | Instant huge value using data already on disk | Unlock **all 73 puzzle themes**, fix `EndgamesPanel` (`nextItem` + timer), fix `CoordinatesPanel` leak, fix `My Mistakes` color filter/cap/mastery, surface **Bookmarks / History / Failed Retry**, add **5-min & Survival Rush** |
| **P1 — Core Missing Modes** | Close biggest Chess.com parity gaps | **Puzzle Difficulty (`Standard`/`Hard`/`Extra Hard`) + Hint-as-miss toggle**, **Custom Puzzles builder**, **Daily Puzzle (5 Hearts + Calendar + 48h grace + Share)**, **Vision (`Moves` / `Mixed` / `Color` + heatmap)**, **Solo Chess**, **Endgames Minor/Queen/Imbalances + 5-pos Challenge timer + 50-move clock** |
| **P2 — Coaching & Curriculum** | Match + beat Chess.com's learning loop | **Play Coach** inside `BotsView` (`Arrows`/`Eval`/`Hint`/`Undo`/`Auto-save`/`Review`), **Practice 4-Tab Hub** (`Master Games`, `Attacking`/`Defending`/`Imbalances`/`+3 Conversion`), **4-Tier Guided Path + Concept Cards**, **Course Deviation Check in Game Review**, **Woodpecker Cycles**, **Puzzle Battle** |
| **P3 — Analytics, Ecosystem & Refactor** | Complete parity + polish | **Stats & Advanced Stats + Brilliant Gallery**, **Board Editor**, **Game Collections + JSON Backup**, **5-cat `Skills` tree**, **Keyword Visual Explanations**, **Unified Streak (2-day grace) + Awards + Puzzle Points/Worlds**, **Study Plan generator**, refactor `RepertoiresView.tsx` |

---

## 4. Open-Licensed Data Sources

| Feature | Free / Open Source |
| :--- | :--- |
| 73-theme Puzzles + Attacking/Defending/Imbalances | Lichess CC0 Puzzle DB (`puzzles_pack.json` 20k on disk + custom CSV import) |
| Practice Lessons + Minor/Queen/Fortress Endgames | `lichess.org/practice` + public Lichess Studies (CC0/CC-BY-SA) + Syzygy TB7 (`tablebase.lichess.ovh`) |
| Opening Trees, Traps & Master Games | Lichess `chess-openings` (CC0), Listudy studies, `explorer.lichess.ovh/masters` (`topGames=5`), open WC PGNs |
| Personal Stats, Opening Stats & Gaps | Chess.com PubAPI (`api.chess.com/pub/...`) + Lichess Public API (`lichess.org/api/...`) |
| Live Play Coach, Visual Explanations & Grading | Browser **Stockfish 19 WASM** + **Lc0 791556 ONNX** + local `coach.ts` & `tactics.ts` |
| Solo Chess & Concept Cards | Original authored text + local backtracking solver (zero copyrighted material) |

---

## 5. Key Unverified / Undocumented Chess.com Details (Flagged Honestly)

- Exact **Puzzle Points** thresholds per level/tier are unpublished officially (community estimate: Wood ~5k → Legend ~200k).
- **Custom Puzzles** theme list is in flux after Chess.com's **Sept 2026** taxonomy reduction.
- **Vision** official help article does not publish exact timer seconds, scoring formula, or tracked metrics list.
- **Solo Chess** total Classic level count & exact Challenge scaling are unpublished.
- **Endgames Challenge** `"Maximum (3200)"` label appears on the page without a published rating formula; hint/undo rules are undocumented.
- **Play Coach** roster count differs across official pages (`4` base coaches vs `7` star coaches + Judit Polgar).
- **Puzzle Rush** pass/skip & matchmaking curves, **Daily Goals**, and **XP** are not documented in current official Help Center results.
