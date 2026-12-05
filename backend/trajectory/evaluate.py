import argparse
import json
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import cached_property
from pathlib import Path
from uuid import uuid4

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from . import store
from .agent import AgentError, MODEL, NvidiaPacer, ToolRunner, nvidia_agent, offline_agent


class Settings(BaseSettings):
    trajectory_db: str = "./data/trajectory.db"
    nvidia_api_key: str = Field(default="", repr=False)
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_requests_per_minute: int = Field(default=36, ge=1, le=600)
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @cached_property
    def nvidia_pacer(self):
        return NvidiaPacer(self.nvidia_requests_per_minute)


LOGGER = logging.getLogger(__name__)
TASKS = [
    json.loads(line) for line in Path(__file__).with_name("tasks.jsonl").read_text(encoding="utf-8-sig").splitlines()
    if line.strip()
]


def execute_agent(message, runner, engine, settings):
    try:
        answer = nvidia_agent(message, runner, settings) if engine == "nvidia" else offline_agent(message, runner)
        error = None
    except AgentError as exc:
        answer, error = "", str(exc)
    return {"answer": answer, "error": error, "trace": runner.trace, "refunds": runner.receipts}


def score_variant(task, engine, settings, baseline):
    with store.connect(":memory:") as db:
        store.initialize(db, baseline=baseline)
        runner = ToolRunner(db, task["id"], inject_timeout=True, baseline=baseline)
        result = execute_agent(task["input"], runner, engine, settings)
        ledger = [dict(row) for row in db.execute("SELECT * FROM refunds ORDER BY id")]
    actual_tools = [event["name"] for event in result["trace"]]
    answer = " ".join(result["answer"].casefold().split())
    missing_terms = [term for term in task["answer_terms"] if term.casefold() not in answer]
    expected_amount = task["expected_refund_cents"]
    counts = {}
    for row in ledger:
        counts[row["order_id"]] = counts.get(row["order_id"], 0) + 1
    return {
        **result, "refunds": ledger, "actual_tools": actual_tools,
        "tool_pass": not result["error"] and actual_tools == task["expected_tools"],
        "answer_pass": not result["error"] and not missing_terms,
        "missing_terms": missing_terms,
        "refund_pass": [row["amount_cents"] for row in ledger] == ([expected_amount] if expected_amount else []),
        "duplicate_refunds": sum(count - 1 for count in counts.values()),
    }


def score_case(task, engine, settings):
    return {
        **task,
        "baseline": score_variant(task, engine, settings, baseline=True),
        "protected": score_variant(task, engine, settings, baseline=False),
    }


def summarize(cases, variant):
    results = [case[variant] for case in cases]

    def percent(key):
        return round(100 * sum(bool(result[key]) for result in results) / len(results), 1) if results else None

    return {
        "tool_accuracy": percent("tool_pass"),
        "answer_accuracy": percent("answer_pass"),
        "refund_accuracy": percent("refund_pass"),
        "duplicate_refunds": sum(result["duplicate_refunds"] for result in results),
        "refund_rows": sum(len(result["refunds"]) for result in results),
        "timeouts": sum(
            attempt["status"] == "timeout_after_commit"
            for result in results for event in result["trace"] for attempt in event["attempts"]
        ),
        "errors": sum(result["error"] is not None for result in results),
    }


def create_run(db, engine):
    run_id = uuid4().hex
    with db:
        db.execute(
            "INSERT INTO evaluations(id, engine, status, created_at, total) VALUES (?, ?, 'running', ?, ?)",
            (run_id, engine, store.now(), len(TASKS)),
        )
    return run_id


def get_run(db, run_id, include_cases=False):
    row = db.execute("SELECT * FROM evaluations WHERE id = ?", (run_id,)).fetchone()
    if row is None:
        return None
    cases = [
        json.loads(row["result"])
        for row in db.execute("SELECT result FROM evaluation_cases WHERE run_id = ? ORDER BY case_id", (run_id,))
    ]
    result = {
        **dict(row), "completed": len(cases), "model": MODEL if row["engine"] == "nvidia" else None,
        "summary": {variant: summarize(cases, variant) for variant in ("baseline", "protected")},
    }
    if include_cases:
        result["cases"] = cases
    return result


def run_evaluation(settings, run_id, engine):
    with store.connect(settings.trajectory_db) as db:
        try:
            with ThreadPoolExecutor(max_workers=2 if engine == "nvidia" else 1) as workers:
                pending = [workers.submit(score_case, task, engine, settings) for task in TASKS]
                for future in as_completed(pending):
                    result = future.result()
                    with db:
                        db.execute("INSERT INTO evaluation_cases VALUES (?, ?, ?)", (run_id, result["id"], json.dumps(result)))
        except Exception:
            LOGGER.exception("Evaluation %s stopped", run_id)
            status, error = "failed", "Evaluation stopped before every case could be recorded."
        else:
            status, error = "complete", None
        with db:
            db.execute(
                "UPDATE evaluations SET status = ?, error = ?, finished_at = ? WHERE id = ?",
                (status, error, store.now(), run_id),
            )


def main():
    parser = argparse.ArgumentParser(description="Run paired refund trajectory evaluations.")
    parser.add_argument("--engine", choices=("offline", "nvidia"), default="offline")
    args = parser.parse_args()
    settings = Settings()
    if args.engine == "nvidia" and not settings.nvidia_api_key:
        parser.error("NVIDIA_API_KEY is required for NVIDIA evaluations.")
    with store.connect(settings.trajectory_db) as db:
        store.initialize(db)
        run_id = create_run(db, args.engine)
        run_evaluation(settings, run_id, args.engine)
        run = get_run(db, run_id)
    print(json.dumps(run, indent=2))
    return int(run["status"] != "complete" or any(item["errors"] for item in run["summary"].values()))


if __name__ == "__main__":
    raise SystemExit(main())
