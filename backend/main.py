"""V2 FastAPI server: SSE review, instant reclassify, Chess.com URL import, multi-game analytics."""

from __future__ import annotations

import asyncio
import json
import queue
import sys
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .cache import ReviewStore
from .chesscom_api import fetch_pgn_by_url, get_archives, get_monthly_games
from .config import FRONTEND_DIST_DIR
from .engine import EngineService, export_annotated_pgn, reclassify_review
from .models import (
    ChessformerAnalyzeRequest,
    FetchUrlRequest,
    FullReview,
    PositionAnalyzeRequest,
    ReclassifyRequest,
    ReviewRequest,
)

engine_service = EngineService()
review_store = ReviewStore()

_hybrid_engine = None
_hybrid_lock = threading.Lock()


def _run_hybrid_analysis(req: ChessformerAnalyzeRequest) -> dict[str, Any]:
    """Lazy-loaded Chessformer hybrid engine (Stockfish 19 oracle + ONNX neural heads)."""
    global _hybrid_engine
    root = Path(__file__).resolve().parent.parent
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    from ml.hybrid_engine import DEFAULT_SF, HybridAnalysisEngine, HybridConfig

    with _hybrid_lock:
        if _hybrid_engine is None:
            onnx = root / "frontend" / "public" / "models" / "chessformer-analysis.onnx"
            ckpt = root / "ml" / "checkpoints" / "smoke_v2" / "best.pt"
            cfg = HybridConfig(
                stockfish_path=DEFAULT_SF,
                objective_nodes=8000,
                multipv=5,
                threads=1,
                hash_mb=256,
                onnx_model=str(onnx) if onnx.exists() else None,
                torch_ckpt=str(ckpt) if ckpt.exists() else None,
            )
            _hybrid_engine = HybridAnalysisEngine(cfg)
            _hybrid_engine.start()
        _hybrid_engine.cfg.objective_nodes = max(2000, min(200_000, int(req.nodes)))
        _hybrid_engine.cfg.multipv = max(1, min(8, int(req.multipv)))
        return _hybrid_engine.analyze(req.fen, self_elo=int(req.self_elo), oppo_elo=int(req.oppo_elo))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    engine_service.close()
    if _hybrid_engine is not None:
        _hybrid_engine.close()


app = FastAPI(title="Local Stockfish Game Review V2", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    return engine_service.get_health()


@app.get("/api/chesscom/{username}/archives")
def chesscom_archives(username: str) -> dict[str, Any]:
    try:
        return {"username": username, "archives": get_archives(username)}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/chesscom/{username}/games/{year}/{month}")
def chesscom_games(username: str, year: str, month: str, limit: int = 50) -> dict[str, Any]:
    try:
        return {"username": username, "year": year, "month": month, "games": get_monthly_games(username, year, month, limit=min(100, max(1, limit)))}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/chesscom/fetch-url")
def chesscom_fetch_url(req: FetchUrlRequest) -> dict[str, Any]:
    try:
        return fetch_pgn_by_url(req.url, req.username)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/review")
async def stream_review(req: ReviewRequest):
    event_q: queue.Queue[dict[str, Any] | None] = queue.Queue()
    cancel_ev = threading.Event()

    def _worker() -> None:
        try:
            review = engine_service.run_review(
                req.pgn,
                req.settings,
                emit=lambda ev: event_q.put(ev),
                cancel_event=cancel_ev,
            )
            payload = review.model_dump()
            review_store.save(payload)
            event_q.put({"type": "result", "review": payload})
        except InterruptedError:
            event_q.put({"type": "error", "message": "Analysis cancelled."})
        except Exception as exc:
            event_q.put({"type": "error", "message": str(exc)})
        finally:
            event_q.put(None)

    threading.Thread(target=_worker, daemon=True).start()

    async def _gen():
        try:
            while True:
                try:
                    item = await asyncio.to_thread(event_q.get, True, 0.5)
                except queue.Empty:
                    yield ": keepalive\n\n"
                    continue
                if item is None:
                    break
                yield f"data: {json.dumps(item)}\n\n"
        except asyncio.CancelledError:
            cancel_ev.set()
            raise

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@app.post("/api/reclassify")
def api_reclassify(req: ReclassifyRequest) -> dict[str, Any]:
    updated = reclassify_review(
        req.review,
        bias_mode=req.bias_mode,
        strictness=req.strictness,
        white_rating_override=req.white_rating_override,
        black_rating_override=req.black_rating_override,
    )
    payload = updated.model_dump()
    review_store.save(payload)
    return payload


@app.post("/api/analyze-position")
async def api_analyze_position(req: PositionAnalyzeRequest) -> dict[str, Any]:
    try:
        max_nodes = 100_000 if req.engine_type == "lc0" else 20_000_000
        min_nodes = 400 if req.engine_type == "lc0" else 100_000
        return await asyncio.to_thread(
            engine_service.analyze_single_position,
            req.moves_uci,
            req.engine_type,
            max(1, min(5, req.multipv)),
            max(min_nodes, min(max_nodes, req.nodes)),
            max(10, min(32, req.depth)),
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/chessformer/analyze")
async def api_chessformer_analyze(req: ChessformerAnalyzeRequest) -> dict[str, Any]:
    """Analysis-first hybrid engine: >=3000 Elo Stockfish oracle + Chessformer neural review heads."""
    try:
        return await asyncio.to_thread(_run_hybrid_analysis, req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/export-pgn")
def api_export_pgn(review: FullReview) -> Response:
    pgn = export_annotated_pgn(review)
    return Response(
        content=pgn,
        media_type="application/x-chess-pgn",
        headers={"Content-Disposition": f'attachment; filename="review-{review.id}.pgn"'},
    )


@app.get("/api/history")
def api_history() -> dict[str, Any]:
    return {"items": review_store.list_recent(40)}


@app.get("/api/history/{review_id}")
def api_history_item(review_id: str) -> dict[str, Any]:
    item = review_store.get(review_id)
    if not item:
        raise HTTPException(status_code=404, detail="Review not found.")
    return item


@app.delete("/api/history/{review_id}")
def api_history_delete(review_id: str) -> dict[str, Any]:
    if not review_store.delete(review_id):
        raise HTTPException(status_code=404, detail="Review not found.")
    return {"deleted": True}


@app.get("/api/analytics")
def api_analytics() -> dict[str, Any]:
    items = review_store.list_recent(100)
    openings: dict[str, dict[str, Any]] = {}
    trend: list[dict[str, Any]] = []
    totals: dict[str, int] = {}
    for row in reversed(items):
        full = review_store.get(row["id"])
        if not full:
            continue
        ws = full.get("white_summary", {})
        bs = full.get("black_summary", {})
        op = full.get("opening_name") or "Unknown"
        op_bucket = openings.setdefault(op, {"name": op, "games": 0, "acc_sum": 0.0})
        op_bucket["games"] += 1
        op_bucket["acc_sum"] += (float(ws.get("caps_accuracy", 0)) + float(bs.get("caps_accuracy", 0))) / 2.0
        for s in (ws, bs):
            for k, v in (s.get("counts") or {}).items():
                totals[k] = totals.get(k, 0) + int(v)
        trend.append({
            "id": row["id"],
            "label": f"{row['white'][:8]} vs {row['black'][:8]}",
            "white_acc": ws.get("caps_accuracy", 0),
            "black_acc": bs.get("caps_accuracy", 0),
            "white_gr": ws.get("game_rating", 0),
            "black_gr": bs.get("game_rating", 0),
        })
    op_list = sorted(
        [{"name": v["name"], "games": v["games"], "avg_acc": round(v["acc_sum"] / v["games"], 1)} for v in openings.values()],
        key=lambda x: x["games"],
        reverse=True,
    )
    return {"games_count": len(trend), "trend": trend, "openings": op_list[:10], "totals": totals}


if FRONTEND_DIST_DIR.is_dir():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        target = FRONTEND_DIST_DIR / full_path
        if full_path and target.is_file():
            return FileResponse(str(target))
        return FileResponse(str(FRONTEND_DIST_DIR / "index.html"))
