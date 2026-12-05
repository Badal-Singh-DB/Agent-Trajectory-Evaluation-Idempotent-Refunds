import csv
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path


with Path(__file__).with_name("orders.csv").open(encoding="utf-8", newline="") as source:
    ORDERS = tuple(
        (int(row["id"]), row["customer"], int(row["amount_cents"]), row["status"], row["address"])
        for row in csv.DictReader(source)
    )

# Match both the order ID and the previous seed name on existing sandbox databases.
LEGACY_CUSTOMERS = {
    4521: "Maya Chen", 4522: "Noah Williams", 4524: "Liam Brooks", 4525: "Sofia Garcia",
    4526: "Ethan Wright", 4527: "Amara Okafor", 4528: "Lucas Romero", 4529: "Maya Chen",
    4530: "Nora Kim", 4531: "Zoe Martin", 4532: "Leo Nguyen", 4533: "Ivy Baker",
    4534: "Milo Scott", 4535: "Eva Rossi", 4536: "Omar Ali", 4538: "Theo Clark",
    4539: "Jade Wilson", 4540: "Noah Williams",
}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def connect(path):
    if path != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    try:
        yield db
    finally:
        db.close()


def initialize(db, *, baseline=False):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY,
            customer TEXT NOT NULL,
            amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
            status TEXT NOT NULL,
            address TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS refunds (
            id INTEGER PRIMARY KEY,
            order_id INTEGER NOT NULL REFERENCES orders(id),
            amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
            idempotency_key TEXT UNIQUE,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS refunds_order ON refunds(order_id);
        CREATE TABLE IF NOT EXISTS evaluations (
            id TEXT PRIMARY KEY,
            engine TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            finished_at TEXT,
            total INTEGER NOT NULL,
            error TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS one_eval ON evaluations(status) WHERE status = 'running';
        CREATE TABLE IF NOT EXISTS evaluation_cases (
            run_id TEXT NOT NULL REFERENCES evaluations(id),
            case_id TEXT NOT NULL,
            result TEXT NOT NULL,
            PRIMARY KEY (run_id, case_id)
        );
        CREATE TABLE IF NOT EXISTS requests (
            id TEXT PRIMARY KEY,
            message TEXT NOT NULL,
            engine TEXT NOT NULL,
            timeout INTEGER NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            result TEXT
        );
    """)
    if not baseline:
        db.executescript("""
            CREATE TRIGGER IF NOT EXISTS refunds_require_key
            BEFORE INSERT ON refunds
            WHEN NEW.idempotency_key IS NULL OR NEW.idempotency_key = ''
            BEGIN
                SELECT RAISE(ABORT, 'Refund request key required');
            END;
        """)
    with db:
        db.executemany("INSERT OR IGNORE INTO orders VALUES (?, ?, ?, ?, ?)", ORDERS)
        db.executemany(
            "UPDATE orders SET customer = ? WHERE id = ? AND customer = ?",
            ((customer, order_id, LEGACY_CUSTOMERS[order_id])
             for order_id, customer, *_ in ORDERS if order_id in LEGACY_CUSTOMERS),
        )


def order(db, order_id):
    row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    return dict(row) if row else {"error": "order_not_found", "order_id": order_id}


def search(db, customer):
    rows = db.execute("SELECT * FROM orders ORDER BY id").fetchall()
    return {"orders": [dict(row) for row in rows if row["customer"].casefold() == customer.casefold()]}


def update_address(db, order_id, address):
    with db:
        db.execute("BEGIN IMMEDIATE")
        current = order(db, order_id)
        if "error" in current:
            return current
        if current["status"] != "processing":
            return {"error": "address_locked", "order_id": order_id}
        db.execute("UPDATE orders SET address = ? WHERE id = ?", (address, order_id))
        return {"order_id": order_id, "address": address}


def refund(db, order_id, amount_cents, request_id):
    key = f"refund:{order_id}:{request_id}"
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM refunds WHERE idempotency_key = ?", (key,)).fetchone()
        if row:
            if amount_cents is not None and row["amount_cents"] != amount_cents:
                return {"error": "idempotency_conflict", "order_id": order_id}, False
            return dict(row), True
        current = order(db, order_id)
        if "error" in current:
            return current, False
        if current["status"] == "cancelled":
            return {"error": "refund_ineligible", "order_id": order_id}, False
        paid = db.execute(
            "SELECT COALESCE(SUM(amount_cents), 0) FROM refunds WHERE order_id = ?", (order_id,)
        ).fetchone()[0]
        remaining = current["amount_cents"] - paid
        amount = remaining if amount_cents is None else amount_cents
        if not 0 < amount <= remaining:
            return {"error": "refund_amount_unavailable", "order_id": order_id, "remaining_cents": remaining}, False
        return insert_refund(db, order_id, amount, key), False


def insert_refund(db, order_id, amount, key):
    created_at = now()
    cursor = db.execute(
        "INSERT INTO refunds(order_id, amount_cents, idempotency_key, created_at) VALUES (?, ?, ?, ?)",
        (order_id, amount, key, created_at),
    )
    return {
        "id": cursor.lastrowid, "order_id": order_id, "amount_cents": amount,
        "idempotency_key": key, "created_at": created_at,
    }


def load_result(value):
    return json.loads(value) if value else None
