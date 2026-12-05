import json
import logging
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import BackgroundTasks, FastAPI, HTTPException, Query
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import store
from .agent import MODEL, ToolRunner
from .evaluate import TASKS, Settings, create_run, execute_agent, get_run, run_evaluation


DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
LOGGER = logging.getLogger(__name__)


class EvaluationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: Literal["offline", "nvidia"] = "offline"


class RequestInput(EvaluationInput):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    request_id: UUID
    message: str = Field(min_length=3, max_length=1500)
    inject_timeout: bool = False


def request_result(row):
    return {
        "id": row["id"], "input": row["message"], "engine": row["engine"],
        "status": row["status"], "created_at": row["created_at"], "inject_timeout": bool(row["timeout"]),
        **(store.load_result(row["result"]) or {}),
    }


def create_app(settings=None, *, serve_frontend=True, seed_evaluation=True):
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(_app):
        with store.connect(settings.trajectory_db) as db:
            db.execute("PRAGMA journal_mode = WAL")
            store.initialize(db)
            with db:
                db.execute(
                    "UPDATE evaluations SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'",
                    ("Service restarted before the evaluation completed.", store.now()),
                )
                db.execute(
                    "UPDATE requests SET status = 'failed', result = ? WHERE status = 'running'",
                    (json.dumps({"error": "Service restarted. Retry using the same request ID."}),),
                )
            first_run = seed_evaluation and not db.execute("SELECT 1 FROM evaluations LIMIT 1").fetchone()
            run_id = create_run(db, "offline") if first_run else None
        if run_id:
            run_evaluation(settings, run_id, "offline")
        yield

    app = FastAPI(title="Trajectory API", version="1.0.0", lifespan=lifespan)

    @app.get("/api/health")
    def health():
        with store.connect(settings.trajectory_db) as db:
            db.execute("SELECT id FROM orders LIMIT 1")
        return {"status": "ok", "service": "trajectory", "model": MODEL, "nvidia_configured": bool(settings.nvidia_api_key)}

    @app.get("/api/dataset")
    def dataset():
        return TASKS

    @app.get("/api/evaluations")
    def evaluations(limit: int = Query(20, ge=1, le=100)):
        with store.connect(settings.trajectory_db) as db:
            ids = db.execute("SELECT id FROM evaluations ORDER BY rowid DESC LIMIT ?", (limit,)).fetchall()
            return [get_run(db, item["id"]) for item in ids]

    @app.get("/api/evaluations/{run_id}")
    def evaluation(run_id: str):
        with store.connect(settings.trajectory_db) as db:
            run = get_run(db, run_id, include_cases=True)
        if run is None:
            raise HTTPException(404, "Evaluation not found.")
        return run

    @app.post("/api/evaluations", status_code=202)
    def start_evaluation(payload: EvaluationInput, background: BackgroundTasks):
        if payload.engine == "nvidia" and not settings.nvidia_api_key:
            raise HTTPException(503, "Set NVIDIA_API_KEY before running a live evaluation.")
        with store.connect(settings.trajectory_db) as db:
            try:
                run_id = create_run(db, payload.engine)
            except sqlite3.IntegrityError as exc:
                raise HTTPException(409, "An evaluation is already running.") from exc
        background.add_task(run_evaluation, settings, run_id, payload.engine)
        return {"id": run_id, "status": "running"}

    @app.get("/api/orders")
    def orders():
        with store.connect(settings.trajectory_db) as db:
            return {
                "orders": [
                    dict(row) for row in db.execute("""
                        SELECT orders.*, COALESCE(SUM(refunds.amount_cents), 0) AS refunded_cents
                        FROM orders LEFT JOIN refunds ON refunds.order_id = orders.id
                        GROUP BY orders.id ORDER BY orders.id
                    """)
                ],
                "refunds": [dict(row) for row in db.execute("SELECT * FROM refunds ORDER BY id DESC LIMIT 100")],
            }

    @app.get("/api/requests")
    def requests(limit: int = Query(20, ge=1, le=100)):
        with store.connect(settings.trajectory_db) as db:
            rows = db.execute("SELECT * FROM requests ORDER BY rowid DESC LIMIT ?", (limit,))
            return [request_result(row) for row in rows]

    @app.post("/api/requests")
    def run_request(payload: RequestInput):
        if payload.engine == "nvidia" and not settings.nvidia_api_key:
            raise HTTPException(503, "Set NVIDIA_API_KEY before using the model.")
        request_id = str(payload.request_id)
        with store.connect(settings.trajectory_db) as db:
            with db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT * FROM requests WHERE id = ?", (request_id,)).fetchone()
                if row:
                    if (row["message"], row["engine"], bool(row["timeout"])) != (payload.message, payload.engine, payload.inject_timeout):
                        raise HTTPException(409, "This request ID is already bound to another input or configuration.")
                    if row["status"] == "complete":
                        return request_result(row)
                    if row["status"] == "running":
                        raise HTTPException(409, "This request is still running.")
                    db.execute("UPDATE requests SET status = 'running' WHERE id = ?", (request_id,))
                else:
                    db.execute(
                        "INSERT INTO requests VALUES (?, ?, ?, ?, 'running', ?, NULL)",
                        (request_id, payload.message, payload.engine, int(payload.inject_timeout), store.now()),
                    )
            runner = ToolRunner(db, request_id, inject_timeout=payload.inject_timeout)
            try:
                result = execute_agent(payload.message, runner, payload.engine, settings)
            except Exception:
                LOGGER.exception("Request %s stopped", request_id)
                result = {"error": "The agent stopped. Retry using the same request ID.", "trace": runner.trace}
            with db:
                db.execute(
                    "UPDATE requests SET status = ?, result = ? WHERE id = ?",
                    ("failed" if result["error"] else "complete", json.dumps(result), request_id),
                )
            return request_result(db.execute("SELECT * FROM requests WHERE id = ?", (request_id,)).fetchone())

    if serve_frontend and (DIST / "index.html").is_file():
        app.mount("/", StaticFiles(directory=DIST, html=True), name="frontend")
    return app


app = create_app()
