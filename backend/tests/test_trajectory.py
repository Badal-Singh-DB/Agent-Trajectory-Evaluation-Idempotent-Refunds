import json
import random
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APIStatusError, OpenAI

from backend.trajectory import store
from backend.trajectory.agent import NvidiaPacer, ToolRunner
from backend.trajectory.api import create_app
from backend.trajectory.evaluate import TASKS, Settings, score_case


@pytest.fixture
def settings(tmp_path):
    return Settings(trajectory_db=str(tmp_path / "trajectory.db"), nvidia_api_key="")


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings, serve_frontend=False, seed_evaluation=False)) as test_client:
        yield test_client


def pay(client, **overrides):
    payload = {
        "request_id": str(uuid4()), "message": "Refund order 4521.",
        "engine": "offline", "inject_timeout": True, **overrides,
    }
    return payload, client.post("/api/requests", json=payload)


def test_timeout_reproduction_compares_two_real_ledgers(settings):
    case = score_case(TASKS[0], "offline", settings)
    baseline, protected = case["baseline"], case["protected"]
    assert baseline["answer"] == protected["answer"]
    assert baseline["answer_pass"] and protected["answer_pass"]
    assert baseline["actual_tools"] == ["get_order", "refund", "refund"]
    assert protected["actual_tools"] == ["get_order", "refund"]
    assert [row["amount_cents"] for row in baseline["refunds"]] == [8400, 8400]
    assert [row["amount_cents"] for row in protected["refunds"]] == [8400]
    first, replay = protected["trace"][1]["attempts"]
    assert first["status"] == "timeout_after_commit"
    assert replay["status"] == "replayed"
    assert first["receipt"] == replay["receipt"]


def test_full_evaluation_isolated_from_the_playground(client):
    started = client.post("/api/evaluations", json={"engine": "offline"})
    assert started.status_code == 202
    report = client.get("/api/evaluations/" + started.json()["id"]).json()
    assert report["status"] == "complete"
    assert report["completed"] == report["total"] == len(report["cases"]) == 50
    assert report["summary"]["baseline"]["tool_accuracy"] == 62
    assert report["summary"]["baseline"]["answer_accuracy"] == 100
    assert report["summary"]["baseline"]["duplicate_refunds"] == 19
    assert report["summary"]["protected"]["tool_accuracy"] == 100
    assert report["summary"]["protected"]["duplicate_refunds"] == 0
    assert client.get("/api/orders").json()["refunds"] == []


def test_request_replay_and_payload_conflict(client):
    payload, first = pay(client)
    assert first.status_code == 200
    assert first.json()["status"] == "complete"
    assert client.post("/api/requests", json=payload).json() == first.json()
    assert client.post("/api/requests", json={**payload, "message": "Refund order 4522."}).status_code == 409
    ledger = client.get("/api/orders").json()["refunds"]
    assert len(ledger) == 1
    assert ledger[0]["idempotency_key"] == "refund:4521:" + payload["request_id"]
    assert client.get("/api/requests").json()[0]["trace"] == first.json()["trace"]


def test_concurrent_retries_share_a_receipt(settings):
    with store.connect(settings.trajectory_db) as db:
        store.initialize(db)
    start = Barrier(8)

    def refund_once(_):
        with store.connect(settings.trajectory_db) as db:
            start.wait(timeout=10)
            return store.refund(db, 4521, 3900, "same-request")

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(refund_once, range(8)))
    assert {result["id"] for result, _ in results} == {1}
    assert sum(not replay for _, replay in results) == 1
    with store.connect(settings.trajectory_db) as db:
        assert db.execute("SELECT COUNT(*) FROM refunds").fetchone()[0] == 1


def test_distinct_keys_cannot_over_refund_concurrently(settings):
    with store.connect(settings.trajectory_db) as db:
        store.initialize(db)
    start = Barrier(2)

    def refund_once(index):
        with store.connect(settings.trajectory_db) as db:
            start.wait(timeout=10)
            return store.refund(db, 4521, 6000, f"request-{index}")[0]

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(refund_once, range(2)))
    assert sum("error" not in result for result in results) == 1
    assert sum(result.get("error") == "refund_amount_unavailable" for result in results) == 1


def test_refund_replay_property_and_changed_amount():
    generator = random.Random(1701)
    for _ in range(25):
        amount = generator.randint(1, 8400)
        with store.connect(":memory:") as db:
            store.initialize(db)
            first, first_replay = store.refund(db, 4521, amount, "request")
            again, replay = store.refund(db, 4521, amount, "request")
            conflict, _ = store.refund(db, 4521, amount + 1, "request")
            assert not first_replay and replay and first == again
            assert conflict["error"] == "idempotency_conflict"
            assert db.execute("SELECT COUNT(*), SUM(amount_cents) FROM refunds").fetchone()[:] == (1, amount)


def test_protected_schema_rejects_keyless_refunds():
    with store.connect(":memory:") as db:
        store.initialize(db)
        with pytest.raises(sqlite3.IntegrityError, match="Refund request key required"), db:
            store.insert_refund(db, 4521, 8400, None)
        assert db.execute("SELECT COUNT(*) FROM refunds").fetchone()[0] == 0


def test_invalid_tools_do_not_write():
    with store.connect(":memory:") as db:
        store.initialize(db)
        runner = ToolRunner(db, "key")
        assert runner.run("refund", {"order_id": 4521})["error"] == "lookup_required"
        assert runner.run("get_order", {"order_id": 4521})["status"] == "delivered"
        for amount in (True, 0, -1, "900"):
            assert runner.run("refund", {"order_id": 4521, "amount_cents": amount})["error"] == "invalid_arguments"
        assert runner.run("refund", {"order_id": 4521, "amount_cents": 8401})["error"] == "refund_amount_unavailable"
        assert db.execute("SELECT COUNT(*) FROM refunds").fetchone()[0] == 0


def test_request_validation_and_unavailable_model(client):
    assert client.get("/api/evaluations/unknown").status_code == 404
    assert client.get("/api/requests?limit=101").status_code == 422
    assert pay(client, request_id="not-a-uuid")[1].status_code == 422
    assert pay(client, message="   ")[1].status_code == 422
    assert pay(client, engine="nvidia")[1].status_code == 503
    assert client.post("/api/evaluations", json={"engine": "nvidia"}).status_code == 503


def test_combined_action_and_nonprocessing_address(client):
    _, response = pay(client, message="Change the address for order 4522 to 87 Fox Road, Austin and refund $20.50.")
    assert response.status_code == 200
    assert [step["name"] for step in response.json()["trace"]] == ["get_order", "update_address", "refund"]
    _, refused = pay(client, message="Change the address for order 4521 to 70 Hill Road, Boston.")
    assert refused.json()["trace"][-1]["result"]["error"] == "address_locked"
    ledger = client.get("/api/orders").json()
    target = next(order for order in ledger["orders"] if order["id"] == 4522)
    assert target["address"] == "87 Fox Road, Austin"
    assert target["refunded_cents"] == 2050


def test_second_evaluation_is_excluded_while_one_is_running(client, settings):
    with store.connect(settings.trajectory_db) as db, db:
        db.execute(
            "INSERT INTO evaluations(id, engine, status, created_at, total) VALUES ('in-progress', 'offline', 'running', ?, 50)",
            (store.now(),),
        )
    assert client.post("/api/evaluations", json={"engine": "offline"}).status_code == 409


@pytest.mark.parametrize("message", [
    "When will my refund for order 4521 arrive?",
    "Refund $1,000 for order 4521.",
    "Refund $8.001 for order 4521.",
    "Refund $10 or $20 for order 4521.",
    "Refund order 4521 and order 4522.",
])
def test_ambiguous_offline_request_never_writes(client, message):
    _, response = pay(client, message=message)
    assert response.status_code == 200
    assert all(step["name"] != "refund" for step in response.json()["trace"])
    assert client.get("/api/orders").json()["refunds"] == []


def test_nvidia_turn_retries_transient_provider_responses():
    received = []
    responses = iter((429, 502, 200))

    def provider(request):
        received.append(json.loads(request.content))
        status = next(responses)
        if status != 200:
            return httpx.Response(status, headers={"Retry-After": "1"}, json={"error": "temporary"})
        chunk = {
            "id": "turn-1", "object": "chat.completion.chunk", "created": 1,
            "model": "nemotron",
            "choices": [{"index": 0, "delta": {"content": "Order 4521 was delivered."}, "finish_reason": "stop"}],
        }
        return httpx.Response(200, text="data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n")

    transport = httpx.MockTransport(provider)
    with OpenAI(api_key="test", base_url="http://provider.test/v1", http_client=httpx.Client(transport=transport), max_retries=0) as sdk:
        answer, calls = NvidiaPacer(600).turn(sdk, [{"role": "user", "content": "Check order 4521."}])
    assert len(received) == 3
    assert all(request == received[0] for request in received)
    assert received[0]["stream"] is True
    assert answer == "Order 4521 was delivered."
    assert calls == []


def test_nvidia_turn_surfaces_permanent_errors_without_retry():
    calls = []

    def provider(request):
        calls.append(request)
        return httpx.Response(401, json={"error": "unauthorized"})

    transport = httpx.MockTransport(provider)
    with OpenAI(api_key="test", base_url="http://provider.test/v1", http_client=httpx.Client(transport=transport), max_retries=0) as sdk:
        with pytest.raises(APIStatusError) as exc:
            NvidiaPacer(600).turn(sdk, [{"role": "user", "content": "Check order 4521."}])
    assert exc.value.status_code == 401
    assert len(calls) == 1
