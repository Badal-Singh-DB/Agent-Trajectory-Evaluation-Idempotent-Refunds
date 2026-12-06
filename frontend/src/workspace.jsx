import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity, ArrowDownToLine, Check, ChevronLeft, ChevronRight, Clock3,
  FlaskConical, GitBranch, LayoutDashboard, ListFilter, MessageSquare, Play,
  ReceiptText, Search, Terminal, X,
} from "lucide-react";
import "./workspace.css";

const NAV = [
  ["overview", "Overview", LayoutDashboard], ["trajectories", "Trajectories", GitBranch],
  ["playground", "Playground", Terminal], ["ledger", "Refund ledger", ReceiptText],
];
const EMPTY = { baseline: {}, protected: {} };
const VARIANTS = [["baseline", "Baseline"], ["protected", "Idempotent"]];
const percent = (value) => value == null ? "–" : value + "%";
const date = (value) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "–";
const money = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const engineName = (engine) => engine === "nvidia" ? "NVIDIA Nemotron" : "Deterministic";

async function api(path, options) {
  if (import.meta.env.MODE === "streamlit") {
    const { requestFromStreamlit } = await import("./streamlit.js");
    return requestFromStreamlit(path, options);
  }
  const response = await fetch("/api" + path, { ...options, headers: { "Content-Type": "application/json" } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(typeof body.detail === "string" ? body.detail : "Request failed (" + response.status + ").");
  }
  return response.json();
}

function exportRun(run) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(run, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "trajectory-" + run.id.slice(0, 8) + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function currentPage() {
  const id = window.location.hash.slice(1);
  return NAV.some(([page]) => page === id) ? id : "overview";
}

function App() {
  const [page, setPage] = useState(currentPage);
  const [runs, setRuns] = useState([]);
  const [selected, setSelected] = useState("");
  const [run, setRun] = useState(null);
  const [health, setHealth] = useState();
  const [error, setError] = useState("");
  const [runDialog, setRunDialog] = useState(false);
  const [inspecting, setInspecting] = useState(null);
  const [engine, setEngine] = useState("offline");
  const [starting, setStarting] = useState(false);
  const activeRun = run?.id === selected ? run : null;

  useEffect(() => {
    function onHash() { setPage(currentPage()); window.scrollTo(0, 0); }
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    let canceled = false;
    async function refresh() {
      try {
        const [nextRuns, status] = await Promise.all([api("/evaluations"), api("/health")]);
        if (canceled) return;
        setRuns(nextRuns);
        setHealth(status);
        setSelected((id) => id || nextRuns[0]?.id || "");
      } catch (err) {
        if (!canceled) { setHealth(null); setError(err.message); }
      }
    }
    refresh();
    const timer = setInterval(refresh, 6000);
    return () => { canceled = true; clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (!selected) return;
    let canceled = false;
    let timer;
    async function load() {
      try {
        const detail = await api("/evaluations/" + selected);
        if (canceled) return;
        setRun(detail);
        if (detail.status === "running") timer = setTimeout(load, 1200);
        else setRuns((items) => items.map((item) => item.id === detail.id ? detail : item));
      } catch (err) {
        if (!canceled) { setError(err.message); timer = setTimeout(load, 3000); }
      }
    }
    load();
    return () => { canceled = true; clearTimeout(timer); };
  }, [selected]);

  async function start() {
    setStarting(true);
    setError("");
    try {
      const next = await api("/evaluations", { method: "POST", body: JSON.stringify({ engine }) });
      setRuns((items) => [{ ...next, engine }, ...items]);
      setSelected(next.id);
      setRunDialog(false);
    } catch (err) { setError(err.message); setRunDialog(false); }
    finally { setStarting(false); }
  }

  const running = runs.some((item) => item.status === "running");
  function inspect(item, variant = "baseline") {
    setInspecting({ item, variant });
  }

  return <div className="shell">
    <a className="skip-link" href="#main-content" onClick={(event) => {
      event.preventDefault(); document.getElementById("main-content").focus();
    }}>Skip to content</a>
    <aside className="sidebar">
      <a className="brand" href="#overview"><span className="brand-icon"><Activity size={21} strokeWidth={2.4} /></span>
        <span>Trajectory<small>Support agent lab</small></span></a>
      <nav aria-label="Workspace">
        {NAV.map(([id, label, Icon]) => <a href={"#" + id} key={id} aria-current={page === id ? "page" : undefined}
          className={page === id ? "nav-link active" : "nav-link"}><Icon size={16} strokeWidth={1.5} /><span>{label}</span></a>)}
      </nav>
      <div className="sidebar-foot"><span className="sandbox-icon"><FlaskConical size={16} /></span>
        <span>Sandbox<small>Synthetic orders · USD</small></span></div>
    </aside>
    <main id="main-content" tabIndex={-1}>
      <header className="topbar">
        <div className="breadcrumb"><span>Workspace</span><ChevronRight size={14} /><strong>{NAV.find(([id]) => id === page)[1]}</strong></div>
        <span className="service-state"><i className={health ? "status-dot online" : health === null ? "status-dot offline" : "status-dot"} />{health ? "API connected" : health === null ? "API unavailable" : "Checking API"}</span>
      </header>
      <div className="content">
        {error && <div className="notice error" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}
        {page === "overview" && <>
          <PageHeading title="Support agent evaluation" description="Compare tool calls, replies, and duplicate refunds after a timeout">
            <button className="button primary" disabled={running || !health} onClick={() => setRunDialog(true)}><Play size={15} />{running ? "Evaluation running" : "Run evaluation"}</button>
          </PageHeading>
          <RunBar runs={runs} selected={selected} setSelected={setSelected} run={activeRun} />
          <Metrics summary={activeRun?.summary || EMPTY} completed={activeRun?.completed} total={activeRun?.total} />
          <div className="comparison">
            <Accuracy summary={activeRun?.summary || EMPTY} />
            <Recovery cases={activeRun?.cases} onInspect={inspect} />
          </div>
          <CaseTable cases={activeRun?.cases || []} onInspect={inspect} compact />
        </>}
        {page === "trajectories" && <>
          <PageHeading title="Trajectories" description="Compare expected tool calls with the recorded trace">
            <button className="button secondary" disabled={!activeRun?.completed} onClick={() => exportRun(activeRun)}><ArrowDownToLine size={17} /> Export JSON</button>
          </PageHeading>
          <RunBar runs={runs} selected={selected} setSelected={setSelected} run={activeRun} />
          <CaseTable key={selected} cases={activeRun?.cases || []} onInspect={inspect} />
        </>}
        {page === "playground" && <>
          <PageHeading title="Playground" description="Send a sandbox request and inspect the agent’s tool calls" />
          <Playground configured={Boolean(health?.nvidia_configured)} />
        </>}
        {page === "ledger" && <>
          <PageHeading title="Refund ledger" description="Look up sandbox orders and refund receipts" /><Ledger />
        </>}
      </div>
    </main>
    {runDialog && <Dialog title="Run evaluation" onClose={() => setRunDialog(false)}>
      <p>Run all 50 cases with a timeout injected after the first successful refund commit. Each case starts with a fresh database in both variants.</p>
      <label className="field">Agent engine<select value={engine} onChange={(event) => setEngine(event.target.value)}>
        <option value="offline">Deterministic · local benchmark</option>
        <option value="nvidia" disabled={!health?.nvidia_configured}>NVIDIA Nemotron · live model</option>
      </select></label>
      <div className="dialog-actions"><button className="button secondary" onClick={() => setRunDialog(false)}>Cancel</button>
        <button className="button primary" disabled={starting} onClick={start}><Play size={15} />{starting ? "Starting…" : "Start 50 cases"}</button></div>
    </Dialog>}
    {inspecting && <CaseDetail item={inspecting.item} initialVariant={inspecting.variant} onClose={() => setInspecting(null)} />}
  </div>;
}

function PageHeading({ title, description, children }) {
  return <section className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{children}</section>;
}

function RunBar({ runs, selected, setSelected, run }) {
  const status = run?.status;
  const errors = (run?.summary.baseline.errors ?? 0) + (run?.summary.protected.errors ?? 0);
  return <section className="run-bar" aria-label="Evaluation run">
    <div className="run-selection"><label htmlFor="selected-run">Evaluation run</label>
      <select id="selected-run" value={selected} onChange={(event) => setSelected(event.target.value)}>
        {!runs.length && <option value="">No runs yet</option>}
        {runs.map((item) => <option key={item.id} value={item.id}>{engineName(item.engine)} · {item.id.slice(0, 8)}</option>)}
      </select>
    </div>
    <div className="run-state" aria-live="polite">
      {run?.error && <span className="run-error">{run.error}</span>}
      {errors > 0 && <span className="run-error">{errors} execution {errors === 1 ? "error" : "errors"}</span>}
      {status && <><span className="run-date">{date(run.created_at)}</span>
        <span className={status === "failed" || errors ? "pill warn" : status === "complete" ? "pill good" : "pill"}>
          {status === "complete" && errors === 0 && <Check size={13} />}{status === "complete" ? "Complete" : status === "failed" ? "Failed" : run.completed + "/" + run.total + " running"}
        </span></>}
    </div>
  </section>;
}

function Metrics({ summary, completed, total }) {
  const { baseline, protected: fixed } = summary;
  const gap = fixed.tool_accuracy == null || baseline.tool_accuracy == null ? null : Math.round((fixed.tool_accuracy - baseline.tool_accuracy) * 10) / 10;
  return <section className="metrics" aria-label="Evaluation metrics">
    <Metric label="Trajectory accuracy" value={percent(fixed.tool_accuracy)} meta={gap === null ? "Exact tool sequence" : (gap > 0 ? "+" : "") + gap + " pts vs baseline"} accent={gap > 0} />
    <Metric label="Answer accuracy" value={percent(fixed.answer_accuracy)} meta={baseline.answer_accuracy == null ? "Reply rubric" : percent(baseline.answer_accuracy) + " baseline"} />
    <Metric label="Duplicate refunds" value={fixed.duplicate_refunds ?? "–"} meta={baseline.duplicate_refunds == null ? "Extra rows per order and case" : baseline.duplicate_refunds + " in baseline"} />
    <Metric label="Cases evaluated" value={completed ?? "–"} meta={total ? "of " + total + " test cases" : "Customer support suite"} />
  </section>;
}

function Metric({ label, value, meta, accent }) {
  return <div className="metric"><div className="metric-label">{label}</div><strong>{value}</strong>
    <div className={accent ? "metric-meta positive" : "metric-meta"}>{meta}</div></div>;
}

function Accuracy({ summary }) {
  return <section className="panel accuracy">
    <div className="panel-heading"><div><h2>Accuracy by variant</h2><p>Exact tool sequence and reply rubric</p></div></div>
    <div className="chart">
      <div className="legend">{VARIANTS.map(([variant, label]) => <span key={variant}><i className={"swatch " + variant} />{label}</span>)}</div>
      {[["Tool trajectory", "tool_accuracy"], ["Final answer", "answer_accuracy"]].map(([label, key]) =>
        <div className="bar-group" key={key}><h3>{label}</h3>
          {VARIANTS.map(([variant, name]) => {
            const value = summary[variant][key];
            return <div className="bar-row" key={variant}>
              <div className="bar-track" aria-hidden="true">
                <div className={"bar " + variant} style={{ width: (value ?? 0) + "%" }} />
              </div>
              <span className="bar-value" role="img" aria-label={name + " " + label + ": " + (value == null ? "No results" : percent(value))}>{percent(value)}</span>
            </div>;
          })}
        </div>)}
      <div className="chart-scale" aria-hidden="true">{[0, 25, 50, 75, 100].map((tick) => <span key={tick}>{tick}%</span>)}</div>
    </div>
  </section>;
}

function findRecovery(cases) {
  for (const item of cases) {
    for (const { attempts } of item.protected.trace) {
      const timeout = attempts.find((attempt) => attempt.status === "timeout_after_commit");
      if (!timeout?.receipt) continue;
      const replay = attempts.find((attempt) => attempt.status === "replayed" && attempt.receipt?.id === timeout.receipt.id);
      if (replay) return { item, receipt: replay.receipt };
    }
  }
  return {};
}

function Recovery({ cases = [], onInspect }) {
  const { item, receipt } = findRecovery(cases);
  return <section className="panel recovery">
    <div className="panel-heading"><div><h2>Refund recovery</h2><p>{receipt ? item.id + " · Order #" + receipt.order_id : "Idempotent run"}</p></div></div>
    {receipt ? <>
      <ol className="recovery-steps">
        <li><span className="step-dot"><Check size={14} strokeWidth={1.5} /></span><div><strong>Refund committed</strong><small>Receipt #{receipt.id} · {money(receipt.amount_cents)}</small></div></li>
        <li><span className="step-dot timeout"><Clock3 size={14} strokeWidth={1.5} /></span><div><strong>Response timed out</strong><small>The tool retried with the same request key</small></div></li>
        <li><span className="step-dot"><Check size={14} strokeWidth={1.5} /></span><div><strong>Existing receipt returned</strong><small>Receipt #{receipt.id} · {item.protected.refunds.length} refund {item.protected.refunds.length === 1 ? "row" : "rows"}</small></div></li>
      </ol>
      <button className="text-button" onClick={() => onInspect(item, "protected")}>Inspect recovery trace</button>
    </> : <p className="empty">No refund retry recorded</p>}
  </section>;
}

function CaseTable({ cases, onInspect, compact = false }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const perPage = compact ? 5 : 10;
  const term = query.trim().toLowerCase();
  const filtered = cases.filter((item) => {
    const matches = [item.id, item.input, item.category].some((value) => value.toLowerCase().includes(term));
    return matches && (filter === "all" || (filter === "mismatch" ? !item.baseline.tool_pass : item.baseline.duplicate_refunds > 0));
  });
  const last = Math.max(0, Math.ceil(filtered.length / perPage) - 1);
  const offset = Math.min(page, last) * perPage;
  return <section className="panel cases">
    <div className="panel-heading"><div><h2>{compact ? "Test cases" : "Recorded cases"}</h2>
      <p>{compact ? "Open a request to compare its tool calls and receipts." : "Strict matching checks tool names, order, and number of calls."}</p></div>
      {compact && <a className="text-button" href="#trajectories">View all cases</a>}
    </div>
    {!compact && <div className="filters">
      <label className="search-field"><Search size={16} /><input aria-label="Search test cases" placeholder="Search by request or case ID" value={query}
        onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
      <label className="filter-field"><ListFilter size={16} /><select aria-label="Filter cases" value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }}>
        <option value="all">All cases</option><option value="mismatch">Baseline mismatches</option><option value="duplicates">Duplicate refunds</option>
      </select></label>
    </div>}
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Test case results"><table><thead><tr><th scope="col">Case</th><th scope="col">Customer request</th><th scope="col">Baseline</th><th scope="col">Idempotent</th><th scope="col">Duplicates</th></tr></thead>
      <tbody>{filtered.slice(offset, offset + perPage).map((item) => <tr key={item.id}>
        <td className="mono">{item.id}</td><td><button className="case-link" onClick={() => onInspect(item)}>{item.input}</button><small>{item.category}</small></td>
        <td><Verdict pass={item.baseline.tool_pass} /></td><td><Verdict pass={item.protected.tool_pass} /></td>
        <td className={item.baseline.duplicate_refunds ? "duplicate-count mono" : "mono"}>{item.baseline.duplicate_refunds} → {item.protected.duplicate_refunds}</td>
      </tr>)}</tbody>
    </table></div>
    {!filtered.length && <p className="empty">{cases.length ? "No cases match those filters." : "No cases have been recorded for this run."}</p>}
    {!compact && <Pagination page={Math.min(page, last)} pageSize={perPage} total={filtered.length} onPage={setPage} />}
  </section>;
}

function Pagination({ page, pageSize, total, onPage }) {
  if (total === 0) return null;
  const start = page * pageSize;
  const end = Math.min(start + pageSize, total);
  return <div className="pagination">
    <span aria-live="polite">{start + 1}–{end} of {total}</span>
    <div>
      <button className="icon-button" aria-label="Previous page" disabled={page === 0} onClick={() => onPage(page - 1)}><ChevronLeft size={17} /></button>
      <button className="icon-button" aria-label="Next page" disabled={end === total} onClick={() => onPage(page + 1)}><ChevronRight size={17} /></button>
    </div>
  </div>;
}

function Verdict({ pass }) {
  return <span className={pass ? "pill good" : "pill warn"}>{pass ? <Check size={13} /> : <X size={13} />}{pass ? "Match" : "Mismatch"}</span>;
}

function Dialog({ title, onClose, children, wide = false }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className={wide ? "dialog wide" : "dialog"} aria-labelledby="dialog-title" onCancel={onClose}
    onClick={(event) => { if (event.target === ref.current) onClose(); }}>
    <div className="dialog-inner">
      <div className="dialog-header"><h2 id="dialog-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={20} /></button></div>
      {children}
    </div>
  </dialog>;
}

function Trace({ trace }) {
  if (!trace?.length) return <p className="empty">No tools called.</p>;
  return <ol className="trace">{trace.map((event, index) => <li key={index}><details open={event.attempts.length > 0}>
    <summary><code>{event.name}()</code><span>{event.result.error || event.duration_ms + " ms"}</span></summary>
    <div className="trace-fields"><div><h4>Arguments</h4><pre>{JSON.stringify(event.arguments, null, 2)}</pre></div>
      <div><h4>Result</h4><pre>{JSON.stringify(event.result, null, 2)}</pre></div></div>
    {event.attempts.length > 0 && <ul className="attempts">{event.attempts.map((attempt, attemptNo) =>
      <li key={attemptNo}>{attempt.status.replaceAll("_", " ")}{attempt.receipt ? " · receipt #" + attempt.receipt.id : ""}</li>)}</ul>}
  </details></li>)}</ol>;
}

function CaseDetail({ item, initialVariant, onClose }) {
  const [variant, setVariant] = useState(initialVariant);
  const result = item[variant];
  return <Dialog title={item.id + " · " + item.category} onClose={onClose} wide>
    <p className="request-quote">{item.input}</p>
    <h3 className="mini-title">Expected tools</h3>
    <div className="sequence">{item.expected_tools.length ? item.expected_tools.map((tool, index) => <code key={index}>{tool}()</code>) : "None"}</div>
    <div className="segmented" aria-label="Evaluation variant">
      <button aria-pressed={variant === "baseline"} onClick={() => setVariant("baseline")}>Baseline</button>
      <button aria-pressed={variant === "protected"} onClick={() => setVariant("protected")}>Idempotent</button>
    </div>
    <div className="detail-score"><Verdict pass={result.tool_pass} /><span>Reply {result.answer_pass ? "passed" : "failed"}</span>
      <span>{result.refunds.length} refund {result.refunds.length === 1 ? "row" : "rows"}</span></div>
    <div className="reply">{result.answer || result.error || "No reply recorded."}</div>
    {result.missing_terms.length > 0 && <p className="helper">Missing reply terms: {result.missing_terms.join(", ")}</p>}
    <h3 className="mini-title">Recorded tool calls</h3><Trace trace={result.trace} />
    {result.refunds.length > 0 && <details className="record-details"><summary>Refund rows</summary><pre>{JSON.stringify(result.refunds, null, 2)}</pre></details>}
  </Dialog>;
}

function Playground({ configured }) {
  const [message, setMessage] = useState("");
  const [engine, setEngine] = useState("");
  const [timeout, setTimeoutEnabled] = useState(true);
  const [records, setRecords] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(null);
  const effectiveEngine = engine || (configured ? "nvidia" : "offline");
  useEffect(() => {
    let active = true;
    api("/requests").then((items) => { if (active) setRecords(items); }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);
  async function send(event, previous) {
    event?.preventDefault();
    const payload = previous || { request_id: crypto.randomUUID(), message, engine: effectiveEngine, inject_timeout: timeout };
    setError("");
    setBusy(true);
    setRetry(null);
    try {
      const next = await api("/requests", { method: "POST", body: JSON.stringify(payload) });
      setResult(next);
      setRecords((items) => [next, ...items.filter((item) => item.id !== next.id)].slice(0, 20));
      if (next.error) setRetry(payload);
    } catch (err) {
      setError(err.message);
      setRetry(payload);
    } finally { setBusy(false); }
  }
  const samples = [
    ["Refund", "Refund order 4521."], ["Find orders", "Find orders for Ananya Iyer."],
    ["Change address", "Change the address for order 4522 to 87 Fox Road, Austin."],
  ];
  return <div className="workbench">
    <section className="panel form-panel"><h2>Customer request</h2>
      <form className="support-form" onSubmit={send}>
        <textarea aria-label="Customer request" required minLength={3} maxLength={1500} value={message}
          placeholder="E.g. Refund order 4521." onChange={(event) => setMessage(event.target.value)} />
        <div className="sample-buttons">{samples.map(([label, sample]) =>
          <button type="button" className="sample" key={label} disabled={busy} onClick={() => setMessage(sample)}>{label}</button>)}</div>
        <label className="field">Agent engine<select value={effectiveEngine} onChange={(event) => setEngine(event.target.value)}>
          <option value="nvidia" disabled={!configured}>NVIDIA Nemotron</option><option value="offline">Deterministic</option></select></label>
        <label className="checkbox"><input type="checkbox" checked={timeout} onChange={(event) => setTimeoutEnabled(event.target.checked)} /> Inject a post-commit timeout</label>
        <button className="button primary" disabled={busy || message.trim().length < 3}><Play size={15} />{busy ? "Running agent…" : "Send request"}</button>
      </form>
      {error && <p className="notice error" role="alert">{error}</p>}
      {retry && <button className="button secondary retry" disabled={busy} onClick={() => send(null, retry)}>Retry same request</button>}
    </section>
    <section className="panel form-panel"><h2>Agent response</h2>
      <div aria-live="polite">{result ? <>
        <p className={result.error ? "notice error" : "reply"}>{result.answer || result.error || "Processing request."}</p>
        <p className="helper">Request <code>{result.id}</code></p><Trace trace={result.trace} />
      </> : <p className="empty"><MessageSquare size={18} />{busy ? "Waiting for the agent…" : "Responses and tool calls appear here."}</p>}</div>
      {records.length > 0 && <div className="history"><h3 className="mini-title">Recent requests</h3>
        {records.slice(0, 6).map((item) => <button key={item.id} className="history-item" onClick={() => {
          setResult(item);
          setRetry(item.status === "failed" ? { request_id: item.id, message: item.input, engine: item.engine, inject_timeout: item.inject_timeout } : null);
        }}><span>{item.input}</span><small>{item.status}</small></button>)}</div>}
    </section>
  </div>;
}

function Ledger() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("refunds");
  useEffect(() => {
    let active = true;
    api("/orders").then((payload) => { if (active) setData(payload); }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);
  return <section className="panel ledger">
    <div className="panel-heading"><h2>Sandbox transactions</h2><div className="segmented" aria-label="Ledger view">
      <button aria-pressed={tab === "refunds"} onClick={() => setTab("refunds")}>Refunds</button>
      <button aria-pressed={tab === "orders"} onClick={() => setTab("orders")}>Orders</button></div></div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {!data && !error && <p className="empty">Loading transactions…</p>}
    {data && tab === "refunds" && (data.refunds.length ? <div className="table-scroll"><table>
      <thead><tr><th scope="col">Receipt</th><th scope="col">Order</th><th scope="col">Amount</th><th scope="col">Request key</th><th scope="col">Created</th></tr></thead>
      <tbody>{data.refunds.map((item) => <tr key={item.id}><td className="mono">#{item.id}</td><td className="mono">#{item.order_id}</td>
        <td>{money(item.amount_cents)}</td><td><code>{item.idempotency_key}</code></td><td>{date(item.created_at)}</td></tr>)}</tbody>
    </table></div> : <p className="empty">No refund receipts yet. <a href="#playground">Open the playground</a> to create one.</p>)}
    {data && tab === "orders" && <OrdersTable orders={data.orders} />}
  </section>;
}

function OrdersTable({ orders }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const pageSize = 20;
  const term = query.trim().toLowerCase();
  const matching = orders.filter(({ customer, id }) => customer.toLowerCase().includes(term) || ("#" + id).includes(term));
  const visible = matching.slice(page * pageSize, (page + 1) * pageSize);
  return <>
    <div className="filters">
      <label className="search-field"><Search size={16} /><input aria-label="Search orders" type="search" placeholder="Search by customer or order number" value={query}
        onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
    </div>
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Sandbox orders">
      <table><thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Status</th><th scope="col">Total</th><th scope="col">Refunded</th><th scope="col">Address</th></tr></thead>
        <tbody>{visible.map((item) => <tr key={item.id}><td className="mono">#{item.id}</td><td>{item.customer}</td>
          <td>{item.status}</td><td>{money(item.amount_cents)}</td><td>{money(item.refunded_cents)}</td><td>{item.address}</td></tr>)}</tbody>
      </table>
    </div>
    {matching.length === 0 && <p className="empty">No orders match your search.</p>}
    <Pagination page={page} pageSize={pageSize} total={matching.length} onPage={setPage} />
  </>;
}

createRoot(document.getElementById("root")).render(<App />);
