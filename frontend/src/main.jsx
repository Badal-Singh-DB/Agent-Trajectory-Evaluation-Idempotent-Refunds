import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUpRight, Bell, BookOpen, Check, ChevronDown, CirclePlus, FileText, Grid2X2,
  Image, LayoutDashboard, ListFilter, MoreHorizontal, PenLine, Plus, Search, Send,
  Sparkles, Users, WandSparkles, X
} from "lucide-react";
import "./styles.css";

const API = import.meta.env.VITE_API_URL || "http://localhost:8000/api";
const nav = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "Content", icon: FileText },
  { label: "Media library", icon: Image },
  { label: "Team", icon: Users }
];

function App() {
  const [active, setActive] = useState("Overview");
  const [items, setItems] = useState([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All content");
  const [showComposer, setShowComposer] = useState(false);
  const [toast, setToast] = useState("");

  const loadContent = async () => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (filter !== "All content") params.set("content_status", filter);
    const response = await fetch(`${API}/content?${params}`);
    if (response.ok) setItems(await response.json());
  };
  useEffect(() => { loadContent().catch(() => setToast("The API is offline. Start the backend to load live content.")); }, [search, filter]);
  const stats = useMemo(() => ({
    total: items.length,
    published: items.filter((i) => i.status === "Published").length,
    review: items.filter((i) => i.status === "In review").length
  }), [items]);

  const changeStatus = async (item, status) => {
    const response = await fetch(`${API}/content/${item.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status })
    });
    if (response.ok) { setToast(`${item.title} moved to ${status.toLowerCase()}.`); loadContent(); }
  };

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">L</span><span>LumaPress</span></div>
      <div className="workspace-switch"><span className="avatar avatar-gold">L</span><span><b>Lumina & Co.</b><small>Editorial workspace</small></span><ChevronDown size={15} /></div>
      <nav>{nav.map(({ label, icon: Icon }) => <button key={label} className={active === label ? "nav-item active" : "nav-item"} onClick={() => setActive(label)}><Icon size={18} />{label}{label === "Content" && <span className="nav-count">{items.length}</span>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="upgrade-card"><Sparkles size={17} /><b>Make more room<br />for good ideas.</b><p>Invite your team and keep every story moving.</p><button>Explore plans <ArrowUpRight size={14} /></button></div><button className="nav-item"><BookOpen size={18} />Guidelines</button><div className="profile"><span className="avatar avatar-rose">MC</span><span><b>Maya Chen</b><small>Editor</small></span><MoreHorizontal size={17} /></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="breadcrumbs">Workspace <span>/</span> {active}</div><div className="top-actions"><button className="icon-btn"><Bell size={18} /><i /></button><div className="avatar avatar-rose">MC</div></div></header>
      {active === "Overview" || active === "Content" ? <section className="page">
        <div className="page-heading"><div><p className="eyebrow">Saturday, October 17, 2026</p><h1>{active === "Overview" ? "Good morning, Maya." : "Content library"}</h1><p className="subheading">{active === "Overview" ? "Here’s what’s taking shape across your workspace." : "Everything your team is making, in one considered place."}</p></div><button className="primary-btn" onClick={() => setShowComposer(true)}><Plus size={17} /> New content</button></div>
        {active === "Overview" && <><div className="stat-grid"><Stat label="Pieces in motion" value={stats.total || "—"} change="Across all channels" icon={PenLine} /><Stat label="Published this month" value={stats.published || "—"} change="A steady rhythm" icon={Send} /><Stat label="Awaiting your review" value={stats.review || "—"} change="Worth a closer look" icon={Check} /></div><div className="section-heading"><div><h2>Recent work</h2><p>Your team’s latest stories and ideas.</p></div><button className="text-btn" onClick={() => setActive("Content")}>View all <ArrowUpRight size={15} /></button></div></>}
        <div className="toolbar"><div className="search"><Search size={17} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search content..." /></div><button className="filter-btn"><ListFilter size={16} /> Filter <ChevronDown size={14} /></button><select value={filter} onChange={(e) => setFilter(e.target.value)}><option>All content</option><option>Draft</option><option>In review</option><option>Approved</option><option>Published</option></select><button className="view-toggle"><Grid2X2 size={16} /></button></div>
        <div className="content-table"><div className="table-head"><span>Title</span><span>Channel</span><span>Status</span><span>Last edited</span><span /></div>{items.length ? items.map((item) => <article className="content-row" key={item.id}><div className="title-cell"><span className="content-thumb">{item.channel === "Journal" ? "✦" : item.channel === "Email" ? "✉" : "◒"}</span><div><b>{item.title}</b><small>{item.excerpt}</small></div></div><span className="channel">{item.channel}</span><button className={`status ${item.status.toLowerCase().replace(" ", "-")}`} onClick={() => changeStatus(item, item.status === "Published" ? "Draft" : "Published")}>{item.status}<ChevronDown size={13} /></button><span className="muted">{new Date(item.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span><button className="more"><MoreHorizontal size={18} /></button></article>) : <div className="empty">No content matches your search.</div>}</div>
      </section> : <Placeholder active={active} onCreate={() => setShowComposer(true)} />}
    </main>
    {showComposer && <Composer onClose={() => setShowComposer(false)} onSaved={() => { setShowComposer(false); loadContent(); setToast("Your new piece is ready for review."); }} />}
    {toast && <div className="toast">{toast}<button onClick={() => setToast("")}><X size={15} /></button></div>}
  </div>;
}

function Stat({ label, value, change, icon: Icon }) { return <div className="stat-card"><div className="stat-icon"><Icon size={17} /></div><p>{label}</p><strong>{value}</strong><small>{change}</small></div>; }
function Placeholder({ active, onCreate }) { return <section className="page placeholder"><div className="placeholder-icon"><WandSparkles size={24} /></div><p className="eyebrow">Coming together</p><h1>{active}</h1><p className="subheading">A quiet space for the next chapter of your workspace.</p><button className="primary-btn" onClick={onCreate}><CirclePlus size={17} /> Create something</button></section>; }
function Composer({ onClose, onSaved }) {
  const [brief, setBrief] = useState(""); const [draft, setDraft] = useState(null); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const createDraft = async () => { setBusy(true); setError(""); try { const r = await fetch(`${API}/ai/draft`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brief, channel: "Web" }) }); const data = await r.json(); if (!r.ok) throw new Error(data.detail); setDraft(data); } catch (e) { setError(e.message); } finally { setBusy(false); } };
  const save = async () => { if (!draft) return; const slug = draft.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""); const r = await fetch(`${API}/content`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...draft, slug, channel: "Web", status: "Draft" }) }); if (r.ok) onSaved(); else setError((await r.json()).detail || "Could not save content."); };
  return <div className="modal-backdrop"><div className="composer"><div className="modal-head"><div><p className="eyebrow">New story</p><h2>Start with a spark</h2></div><button className="icon-btn" onClick={onClose}><X size={19} /></button></div>{!draft ? <><label>What are you making?</label><textarea value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="A launch story about our new hand-finished charms, warm and personal..." /><div className="ai-note"><Sparkles size={16} /><span>Our editorial assistant will shape this into a first draft. You stay in control.</span></div><button className="primary-btn full" disabled={busy || brief.length < 8} onClick={createDraft}>{busy ? "Finding the words..." : <><WandSparkles size={17} /> Draft with Luma</>}</button></> : <><label>First draft</label><input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /><textarea className="draft-body" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /><div className="composer-actions"><button className="secondary-btn" onClick={() => setDraft(null)}>Back</button><button className="primary-btn" onClick={save}><Check size={17} /> Save as draft</button></div></>}{error && <p className="error">{error}</p>}</div></div>;
}

createRoot(document.getElementById("root")).render(<App />);
