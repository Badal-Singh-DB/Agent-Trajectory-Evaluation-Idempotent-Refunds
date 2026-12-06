# Trajectory

Trajectory is a sandbox for evaluating a customer support agent and verifying what happens when a refund commits but its response is lost. It includes a React dashboard, a FastAPI service, a SQLite ledger with 202 orders for 200 fictional customers with Indian names, and 50 benchmark requests.

## Start the workspace

Use Python 3.12 or later and Node.js 22 or later. From the project root:

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r backend\requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
.\.venv\Scripts\python -m uvicorn backend.trajectory.api:app --host 127.0.0.1 --port 8010
```

Open [the Trajectory workspace](http://127.0.0.1:8010). FastAPI serves the compiled UI from `frontend/dist` and the API from the same origin. The first startup runs the deterministic suite and stores its results alongside later runs. For frontend development, keep the API running and use `npm --prefix frontend run dev`. Vite proxies `/api` to port 8010 by default. If you change that port, set `TRAJECTORY_API_PORT` in the shell that starts Vite.

## Deploy on Streamlit Community Cloud

In [Streamlit Community Cloud](https://share.streamlit.io/), create an app with these settings.

| Setting | Value |
| --- | --- |
| Repository | `Badal-Singh-DB/Agent-Trajectory-Evaluation-Idempotent-Refunds` |
| Branch | `main` |
| Main file path | `streamlit_app.py` |
| Python version | `3.12` |

Streamlit serves the existing React dashboard as a custom component and runs FastAPI on an internal port. The deterministic engine works immediately. To enable the NVIDIA engine, add `NVIDIA_API_KEY = "your-key"` to the app's **Advanced settings → Secrets**. Keep the deployment private when using a paid credential or when you want to restrict access to the shared sandbox ledger. Community Cloud's local SQLite storage can reset on redeploy.

To launch the Streamlit entry point locally, run `python -m pip install -r requirements.txt` and then `python -m streamlit run streamlit_app.py`. After editing the React frontend, run `npm --prefix frontend ci` and `npm --prefix frontend run build:streamlit`, then commit the refreshed `frontend/streamlit_dist` bundle with your source changes. Community Cloud uses the checked-in bundle at startup.

### NVIDIA Nemotron

Set `NVIDIA_API_KEY` in your shell or in a local `.env` file using [.env.example](.env.example) as a reference. Restart the API after changing it. The playground and evaluation dialog then offer streaming inference with `nvidia/nemotron-3.5-lightning-30b-a3b` through NVIDIA's OpenAI-compatible endpoint. The agent reconstructs streamed tool calls and stores the final reply and tool data. The deterministic engine is available without a credential and supports the benchmark's request patterns.

## Workflows

- **Overview** shows trajectory accuracy, answer accuracy, duplicate refunds, and a recovery trace. Run the entire suite against either engine.
- **Trajectories** lets you filter cases, compare ordered calls and arguments, expand tool results and attempts, and export a complete run as JSON.
- **Playground** lets you look up or search orders, issue sandbox refunds, and change addresses on processing orders. Use the timeout toggle to exercise refund replay. Retrying a failed request preserves its original ID.
- **Refund ledger** shows sandbox receipts and order balances. The Orders tab supports search by customer name or order number. Evaluations use isolated databases for every case and variant.

To run the suite without the dashboard:

```powershell
python -m backend.trajectory.evaluate --engine offline
python -m backend.trajectory.evaluate --engine nvidia
```

## How the comparison works

Both variants inject a lost response after the first successful refund commit for each order in each case. In the baseline, the agent sees the timeout and retries the logical tool call. The isolated baseline has no uniqueness guard and can create a second refund row. In the protected variant, the refund tool retries internally with the original `refund:{order_id}:{request_id}` key. SQLite serializes the balance check and insert in a write transaction. A unique key makes a successful replay return the stored receipt. The ledger counts monetary values in integer USD cents and caps distinct refunds at the order's refundable balance.

- **Trajectory accuracy** requires the logical tool names, order, and count to match the fixture exactly. The trace separately retains physical attempts, so the protected variant's recovery remains visible.
- **Answer accuracy** measures the final reply against case-specific text requirements. It is a repeatable content check with a limited rubric, and a pass can coexist with a duplicate refund.
- **Duplicate refunds** counts persisted rows beyond the first refund for the same order in a case. JSON exports include the ledger rows, tool arguments and results, missing reply terms, refund amount checks, and execution errors.

The deterministic reference run evaluates 50 cases per variant.

| Metric | Baseline | Idempotent |
| --- | ---: | ---: |
| Trajectory accuracy | 62% | 100% |
| Answer accuracy | 100% | 100% |
| Duplicate refunds | 19 | 0 |
| Total refund rows | 38 | 19 |

The live engine can produce different sequences or phrasing. The engine label and provider errors are available in each run report. The service spaces provider requests using `NVIDIA_REQUESTS_PER_MINUTE` (36 by default) and backs off on rate limits and transient provider errors. A full live benchmark can take several minutes because the cases need multiple model requests.

## Operation and verification

The app defaults to `data/trajectory.db`. Set `TRAJECTORY_DB` to a durable path for a persistent installation. Run one API worker per database. On a restart, incomplete evaluations are marked failed, recorded cases stay available, and interrupted support requests can be retried with the same UUID. Use SQLite's online backup mechanism for a running deployment. Use this sandbox on localhost or behind authenticated access and HTTPS, with only synthetic data. There is no payment processor attached.

Run the Trajectory tests and build the UI:

```powershell
python -m pytest backend/tests/test_trajectory.py -q --basetemp=data/pytest-trajectory
npm --prefix frontend run build
```

The pre-existing LumaPress service remains available separately as `backend.app.main:app`. Its tests expect a fresh database and no NVIDIA credential. To run both suites in an isolated configuration:

```powershell
python -c "import os, uuid, pytest; os.environ['DATABASE_URL'] = 'sqlite:///./data/legacy-test-' + uuid.uuid4().hex + '.db'; os.environ['NVIDIA_API_KEY'] = ''; os.makedirs('data', exist_ok=True); raise SystemExit(pytest.main(['-q', '--basetemp=data/pytest-' + uuid.uuid4().hex]))"
```

[Verification harness](SKILL.md) · [Sandbox orders](backend/trajectory/orders.csv) · [Benchmark dataset](backend/trajectory/tasks.jsonl) · [NVIDIA model reference](https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b/apireference)
