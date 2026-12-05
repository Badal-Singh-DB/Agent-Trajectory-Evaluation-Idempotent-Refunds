from collections import Counter
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.trajectory import store
from backend.trajectory.api import create_app
from backend.trajectory.evaluate import Settings


def test_customer_seed_is_available_through_the_api(tmp_path):
    settings = Settings(trajectory_db=str(tmp_path / "customers.db"), nvidia_api_key="")
    with TestClient(create_app(settings, serve_frontend=False, seed_evaluation=False)) as client:
        ledger = client.get("/api/orders").json()
        orders = ledger["orders"]
        customers = Counter(order["customer"] for order in orders)
        assert len(orders) == len({order["id"] for order in orders}) == 202
        assert len(customers) == 200
        assert {name for name, count in customers.items() if count > 1} == {"Ananya Iyer", "Arjun Mehta"}
        assert all(order["amount_cents"] > 0 and len(order["customer"].split()) >= 2 for order in orders)
        assert ledger["refunds"] == []
        for name, expected in [("ananya iyer", [4521, 4529]), ("Natasha D'Souza", [4546]), ("Pallavi Kashyap", [4722]), ("Priya Shah", [])]:
            response = client.post("/api/requests", json={
                "message": f"Find orders for {name}.",
                "engine": "offline",
                "request_id": str(uuid4()),
            })
            assert response.status_code == 200
            event, = response.json()["trace"]
            assert event["name"] == "search_orders"
            assert [order["id"] for order in event["result"]["orders"]] == expected


def test_customer_seed_migrates_legacy_rows_without_erasing_activity():
    with store.connect(":memory:") as db:
        store.initialize(db)
        with db:
            db.execute("DELETE FROM orders WHERE id > 4540")
            db.execute("UPDATE orders SET customer = 'Maya Chen' WHERE id IN (4521, 4529)")
            db.execute("UPDATE orders SET customer = 'Devika Iyer', address = 'Sandbox address' WHERE id = 4522")
        receipt, _ = store.refund(db, 4521, 125, "prior-request")
        store.initialize(db)
        store.initialize(db)

        assert [item["id"] for item in store.search(db, "Ananya Iyer")["orders"]] == [4521, 4529]
        assert store.order(db, 4522)["customer"] == "Devika Iyer"
        assert store.order(db, 4522)["address"] == "Sandbox address"
        assert store.order(db, 4722)["customer"] == "Pallavi Kashyap"
        assert db.execute("SELECT COUNT(*) FROM orders").fetchone()[0] == 202
        assert [dict(row) for row in db.execute("SELECT * FROM refunds")] == [receipt]
