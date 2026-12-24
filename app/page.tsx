"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";

type Section = "overview" | "users" | "sellers" | "listings" | "orders" | "donations" | "donationRequests" | "queries" | "reports" | "reviews" | "faqs";
type Row = Record<string, unknown>;
type Dashboard = {
  stats: { users: number; sellers: number; listings: number; orders: number; donations: number; queries: number; reports: number; openQueries: number; openReports: number };
  containsDemoRecords: boolean;
  charts: { listingTypes: { label: string; value: number }[]; orderStatuses: { label: string; value: number }[] };
  recentActivity: { kind: string; label: string; at: string }[];
  recentOrders: Row[];
  recentReports: Row[];
  recentQueries: Row[];
};
type FaqDraft = { topic: string; question: string; answer: string; keywords: string };
const emptyFaq: FaqDraft = { topic: "", question: "", answer: "", keywords: "" };
const nav: { id: Section; title: string; icon: string }[] = [
  { id: "overview", title: "Overview", icon: "▦" },
  { id: "users", title: "Users", icon: "♙" },
  { id: "sellers", title: "Sellers", icon: "♧" },
  { id: "listings", title: "Book listings", icon: "▤" },
  { id: "orders", title: "Orders", icon: "▣" },
  { id: "donations", title: "Donations", icon: "♡" },
  { id: "donationRequests", title: "Donation requests", icon: "✉" },
  { id: "queries", title: "Queries & support", icon: "◌" },
  { id: "reports", title: "Fraud reports", icon: "⚑" },
  { id: "reviews", title: "Reviews & ratings", icon: "☆" },
  { id: "faqs", title: "Cloura FAQs", icon: "✦" },
];
const str = (value: unknown) => String(value ?? "");
const money = (paise: unknown) => `₹${(Number(paise || 0) / 100).toFixed(2)}`;
const shortDate = (value: unknown) => value ? new Date(str(value)).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
const titleCase = (value: unknown) => str(value).replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

async function api<T>(route: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/${route}`, {
    cache: "no-store", credentials: "same-origin", ...options,
    headers: { ...(options?.body ? { "content-type": "application/json" } : {}), ...(options?.method && options.method !== "GET" ? { "x-bookcycle-admin": "1" } : {}), ...options?.headers },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body as T;
}

export default function AdminPage() {
  const [session, setSession] = useState<{ authenticated: boolean; configured: boolean } | null>(null);
  const [section, setSection] = useState<Section>("overview");
  const [menuOpen, setMenuOpen] = useState(false);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, setSelected] = useState<Row | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [reply, setReply] = useState("");
  const [planTier, setPlanTier] = useState("registered");
  const [planMonths, setPlanMonths] = useState("1");
  const [faqDraft, setFaqDraft] = useState<FaqDraft>(emptyFaq);

  const load = useCallback(async (current: Section) => {
    if (current === "overview") { setDashboard(await api<Dashboard>("admin/dashboard")); return; }
    const result = await api<Record<string, Row[]>>(`admin/${current}`);
    setRows(result[current] ?? []);
  }, []);

  useEffect(() => { api<{ authenticated: boolean; configured: boolean }>("admin/session").then(setSession).catch((cause) => setError(cause.message)); }, []);
  useEffect(() => {
    if (!session?.authenticated) return;
    const request = section === "overview"
      ? api<Dashboard>("admin/dashboard").then(setDashboard)
      : api<Record<string, Row[]>>(`admin/${section}`).then((result) => setRows(result[section] ?? []));
    request.catch((cause) => setError(cause.message));
  }, [section, session?.authenticated]);

  async function login(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try { await api("admin/login", { method: "POST", body: JSON.stringify({ identifier, password }) }); setSession({ authenticated: true, configured: true }); setPassword(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Sign-in failed."); }
    finally { setBusy(false); }
  }
  async function logout() {
    try { await api("admin/logout", { method: "POST" }); setSession({ authenticated: false, configured: true }); setSelected(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Sign-out failed."); }
  }
  async function act(route: string, message: string, method = "POST", body?: unknown) {
    if (!window.confirm(message)) return;
    setBusy(true); setError("");
    try { await api(route, { method, ...(body ? { body: JSON.stringify(body) } : {}) }); setSelected(null); await load(section); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Action failed."); }
    finally { setBusy(false); }
  }
  async function submitReply(event: FormEvent) {
    event.preventDefault(); if (!selected) return;
    setBusy(true); setError("");
    try { await api(`admin/queries/${selected.id}/reply`, { method: "POST", body: JSON.stringify({ response: reply }) }); setSelected(null); await load("queries"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Response could not be saved."); }
    finally { setBusy(false); }
  }
  async function assignPlan(event: FormEvent) {
    event.preventDefault(); if (!selected) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ user: Row }>(`admin/users/${selected.id}/plan`, { method: "POST", body: JSON.stringify({ tier: planTier, months: Number(planMonths) }) });
      setSelected({ ...selected, ...result.user }); await load(section);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update plan."); }
    finally { setBusy(false); }
  }
  async function saveFaq(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    const editing = !!selected?.id;
    try {
      await api(`admin/faqs${editing ? `/${selected?.id}` : ""}`, { method: editing ? "PATCH" : "POST", body: JSON.stringify({ ...faqDraft, keywords: faqDraft.keywords.split(",").map((item) => item.trim()).filter(Boolean) }) });
      setSelected(null); await load("faqs");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "FAQ could not be saved."); }
    finally { setBusy(false); }
  }
  async function moveFaq(direction: "up" | "down") {
    if (!selected?.id) return;
    setBusy(true); setError("");
    try { await api(`admin/faqs/${selected.id}/move`, { method: "POST", body: JSON.stringify({ direction }) }); await load("faqs"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "FAQ could not be moved."); }
    finally { setBusy(false); }
  }
  function selectRow(row: Row) {
    setSelected(row); setReply(str(row.response)); setError("");
    setPlanTier(str(row.plan) || "registered"); setPlanMonths("1");
    if (section === "faqs") setFaqDraft({ topic: str(row.topic), question: str(row.question), answer: str(row.answer), keywords: Array.isArray(row.keywords) ? row.keywords.join(", ") : "" });
  }
  function navigate(next: Section, query = "") { setSection(next); setSelected(null); setSearch(query); setFilter("all"); setMenuOpen(false); }

  const filtered = useMemo(() => rows.filter((row) => {
    const matchesFilter = filter === "all" || str(row.status) === filter || str(row.kind) === filter || str(row.topic) === filter || (filter === "seller" && row.seller === true) || (filter === "buyer" && row.seller === false);
    return matchesFilter && JSON.stringify(row).toLowerCase().includes(search.toLowerCase());
  }), [rows, search, filter]);
  const currentTitle = nav.find((item) => item.id === section)?.title ?? "Overview";

  if (!session) return <div className="loading-page"><div className="spinner" /><p>{error || "Opening BookCycle Control…"}</p></div>;
  if (!session.authenticated) return <main className="login-page"><div className="login-visual"><div className="brand-mark">B<span>↻</span></div><span className="eyebrow">BOOKCYCLE CONTROL</span><h1>A clearer view of your marketplace.</h1><p>Manage the people, books, orders and conversations that keep BookCycle trusted.</p><div className="visual-lines"><i/><i/><i/></div></div><div className="login-side"><div className="login-panel"><div className="small-brand"><span className="small-mark">B</span> BookCycle <b>Control</b></div><h2>Welcome back</h2><p>Sign in with your admin ID and password to continue.</p>{!session.configured && <div className="setup-note">Admin access needs <code>ADMIN_EMAIL</code>, <code>ADMIN_PASSWORD</code> and <code>SESSION_SECRET</code> in <code>.env.local</code>.</div>}<form onSubmit={login}><label>Admin ID or email<input value={identifier} onChange={(event) => setIdentifier(event.target.value)} type="text" autoComplete="username" required /></label><label>Password<input value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete="current-password" required /></label>{error && <div className="error-box">{error}</div>}<button className="primary-button" disabled={busy || !session.configured}>{busy ? "Signing in…" : "Sign in to control"}</button></form><small>Restricted to authorized BookCycle administrators.</small></div></div></main>;

  return <div className="admin-shell">
    <aside className={`sidebar${menuOpen ? " sidebar-open" : ""}`}><div className="sidebar-brand"><div className="small-mark">B</div><div><strong>BookCycle</strong><span>CONTROL CENTER</span></div><button className="mobile-menu-toggle" aria-label={menuOpen ? "Close navigation" : "Open navigation"} aria-expanded={menuOpen} aria-controls="admin-navigation" onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? "×" : "☰"}</button></div><div className="workspace-label">WORKSPACE</div><nav id="admin-navigation" aria-label="Admin navigation">{nav.map((item) => <button key={item.id} className={`nav-item ${section === item.id ? "active" : ""}`} onClick={() => navigate(item.id)}><span className="nav-icon">{item.icon}</span>{item.title}{item.id === "reports" && !!dashboard?.stats.openReports && <span className="nav-count">{dashboard.stats.openReports}</span>}</button>)}</nav><div className="sidebar-footer"><div className="admin-avatar">AD</div><div><strong>Administrator</strong><span>BookCycle team</span></div><button onClick={logout} title="Sign out" aria-label="Sign out">↗</button></div></aside>
    <div className="main-area"><header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>{currentTitle}</strong></div><div className="top-actions"><span className="sample-tag">{dashboard?.containsDemoRecords ? "Includes demo records" : "Live records"}</span><span className="top-avatar">AD</span></div></header><main className="content"><div className="page-heading"><div><div className="eyebrow">MARKETPLACE OPERATIONS</div><h1>{section === "overview" ? "Marketplace overview" : currentTitle}</h1><p>{section === "overview" ? "Counts from the current BookCycle data store." : subtitle(section)}</p></div><div className="heading-actions"><span className="date-pill">◷ {new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })}</span><button className="refresh-button" onClick={() => load(section).catch((cause) => setError(cause.message))}>↻ Refresh</button></div></div>{error && <div className="error-box">{error}</div>}
      {section === "overview" ? <Overview data={dashboard} navigate={navigate} /> : <><div className="table-tools"><div className="table-filters"><div className="search-box"><span>⌕</span><input aria-label={`Search ${currentTitle}`} placeholder={`Search ${currentTitle.toLowerCase()}...`} value={search} onChange={(event) => setSearch(event.target.value)} /></div><select aria-label="Filter results" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">All</option>{filterOptions(section, rows).map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}</select></div><div className="table-count"><span>{filtered.length} records</span>{section === "faqs" && <button className="primary-button" onClick={() => { setFaqDraft(emptyFaq); setSelected({ id: "" }); }}>Add FAQ</button>}</div></div><DataTable section={section} rows={filtered} select={selectRow} /></>}
      <footer className="content-footer">BookCycle Control · BookCycle API <span>Marketplace operations</span></footer>
    </main></div>
    {selected && <div className="drawer-backdrop" onClick={() => setSelected(null)}><aside className="detail-drawer" onClick={(event) => event.stopPropagation()}><div className="drawer-header"><span className="eyebrow">{currentTitle.toUpperCase()} / DETAILS</span><button onClick={() => setSelected(null)} aria-label="Close details">×</button></div><h2>{rowTitle(section, selected)}</h2><p className="drawer-id">{str(selected.id)}</p>{error && <div className="error-box">{error}</div>}
      {section === "faqs" ? <form className="admin-form" onSubmit={saveFaq}><label>Topic<input value={faqDraft.topic} onChange={(event) => setFaqDraft({ ...faqDraft, topic: event.target.value })} required maxLength={80} /></label><label>Question<input value={faqDraft.question} onChange={(event) => setFaqDraft({ ...faqDraft, question: event.target.value })} required maxLength={300} /></label><label>Answer<textarea value={faqDraft.answer} onChange={(event) => setFaqDraft({ ...faqDraft, answer: event.target.value })} required maxLength={2000} rows={6} /></label><label>Keywords, separated by commas<input value={faqDraft.keywords} onChange={(event) => setFaqDraft({ ...faqDraft, keywords: event.target.value })} required /></label><button className="primary-button" disabled={busy}>Save FAQ</button>{!!selected.id && <div className="drawer-actions"><div className="split-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => moveFaq("up")}>Move up</button><button type="button" className="secondary-button" disabled={busy} onClick={() => moveFaq("down")}>Move down</button></div><button type="button" className="danger-button" disabled={busy} onClick={() => act(`admin/faqs/${selected.id}`, "Delete this FAQ from Cloura?", "DELETE")}>Delete FAQ</button></div>}</form> : <>
        <div className="drawer-fields">{Object.entries(selected).filter(([key, value]) => !["id", "googleSub", "avatar", "images", "history", "listing", "listings"].includes(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")).map(([key, value]) => <div key={key}><span>{titleCase(key)}</span><strong>{key.toLowerCase().includes("paise") ? money(value) : key.endsWith("At") ? shortDate(value) : str(value)}</strong></div>)}</div>
        {section === "sellers" && Array.isArray(selected.listings) && <div className="drawer-subsection"><h3>Seller listings</h3>{(selected.listings as Row[]).length ? (selected.listings as Row[]).map((listing) => <button className="related-row" key={str(listing.id)} onClick={() => navigate(listing.kind === "donation" ? "donations" : "listings", str(listing.id))}>{str(listing.title)} <Badge value={listing.status} /></button>) : <p>No listings yet.</p>}</div>}
        {section === "sellers" && Array.isArray(selected.recentActivity) && <div className="drawer-subsection"><h3>Recent activity</h3>{(selected.recentActivity as Row[]).length ? (selected.recentActivity as Row[]).map((event, index) => <div className="related-row" key={index}>{str(event.label)} <small>{shortDate(event.at)}</small></div>) : <p>No activity yet.</p>}</div>}
        {section === "orders" && Array.isArray(selected.history) && <div className="drawer-subsection"><h3>Simulated tracking history</h3>{(selected.history as Row[]).map((event, index) => <div className="related-row" key={index}>{str(event.label)} · {shortDate(event.at)}</div>)}</div>}
        {section === "reports" && selected.target && <div className="drawer-subsection"><h3>Reported {str(selected.targetType)}</h3><div className="drawer-fields">{Object.entries(selected.target as Row).filter(([key, value]) => !["googleSub", "images", "history"].includes(key) && (typeof value === "string" || typeof value === "number")).map(([key, value]) => <div key={key}><span>{titleCase(key)}</span><strong>{str(value)}</strong></div>)}</div></div>}
        {section === "queries" && <form className="admin-form" onSubmit={submitReply}><label>Response to user<textarea value={reply} onChange={(event) => setReply(event.target.value)} required maxLength={2000} rows={5} /></label><p className="form-note">Saved to the query record and available through the user query API. The Flutter app does not yet display replies.</p><button className="primary-button" disabled={busy}>Save response & resolve</button></form>}
        {(section === "users" || section === "sellers") && selected.seller === true && selected.status === "active" && <form className="admin-form" onSubmit={assignPlan}><h3>Seller plan</h3><label>Plan<select value={planTier} onChange={(event) => setPlanTier(event.target.value)}><option value="registered">Registered</option><option value="silver">Silver</option><option value="gold">Gold</option><option value="platinum">Platinum</option></select></label>{planTier !== "registered" && <label>Duration<select value={planMonths} onChange={(event) => setPlanMonths(event.target.value)}><option value="1">1 month</option><option value="6">6 months</option><option value="12">12 months</option></select></label>}<p className="form-note">Assigning a plan replaces the current plan and starts the chosen duration now.</p><button className="primary-button" disabled={busy}>Assign plan</button></form>}
        <div className="drawer-actions">
          {(section === "users" || section === "sellers") && selected.status === "active" && <button className="secondary-button" disabled={busy} onClick={() => act(`admin/users/${selected.id}/suspend`, `Suspend ${selected.name}? Their account and listings will be unavailable while suspended.`)}>Suspend user</button>}
          {(section === "users" || section === "sellers") && selected.status !== "removed" && <button className="danger-button" disabled={busy} onClick={() => act(`admin/users/${selected.id}/remove`, `Remove ${selected.name}'s access and active listings?`)}>Remove user access</button>}
          {(section === "users" || section === "sellers") && selected.status !== "active" && <button className="primary-button" disabled={busy} onClick={() => act(`admin/users/${selected.id}/restore`, `Restore ${selected.name}'s access?`)}>Restore access</button>}
          {(section === "listings" || section === "donations") && selected.status === "active" && <button className="danger-button" disabled={busy} onClick={() => act(`admin/listings/${selected.id}/remove`, `Remove the listing “${selected.title}”?`)}>Remove listing</button>}
          {section === "donations" && <button className="secondary-button" onClick={() => navigate("donationRequests", str(selected.id))}>View donation requests</button>}
          {section === "donationRequests" && selected.status === "pending" && <button className="danger-button" disabled={busy} onClick={() => act(`admin/donationRequests/${selected.id}/decline`, "Decline this request as a moderation action? The donor cannot accept it afterward.")}>Decline request</button>}
          {section === "queries" && selected.status === "open" && <button className="secondary-button" disabled={busy} onClick={() => act(`admin/queries/${selected.id}/resolve`, "Mark this query as resolved without a response?")}>Mark resolved</button>}
          {section === "queries" && selected.status === "resolved" && <button className="secondary-button" disabled={busy} onClick={() => act(`admin/queries/${selected.id}/reopen`, "Reopen this query?")}>Reopen query</button>}
          {section === "reports" && selected.status === "open" && <><button className="primary-button" disabled={busy} onClick={() => act(`admin/reports/${selected.id}/review`, "Mark this report as reviewed?")}>Mark reviewed</button><button className="secondary-button" disabled={busy} onClick={() => act(`admin/reports/${selected.id}/dismiss`, "Dismiss this report?")}>Dismiss report</button></>}
          {section === "reports" && selected.targetType === "user" && <><button className="secondary-button" disabled={busy} onClick={() => act(`admin/users/${selected.targetId}/suspend`, "Suspend the reported user?")}>Suspend reported user</button><button className="danger-button" disabled={busy} onClick={() => act(`admin/users/${selected.targetId}/remove`, "Remove the reported user and their active listings?")}>Remove reported user</button></>}
          {section === "reports" && selected.targetType === "listing" && <button className="danger-button" disabled={busy} onClick={() => act(`admin/listings/${selected.targetId}/remove`, "Remove the reported listing?")}>Remove reported listing</button>}
          {section === "reviews" && selected.status !== "removed" && <button className="danger-button" disabled={busy} onClick={() => act(`admin/reviews/${selected.id}/remove`, "Remove this review from public ratings?")}>Remove review</button>}
        </div>
      </>}
    </aside></div>}
  </div>;
}

function filterOptions(section: Section, rows: Row[]): string[] {
  if (section === "users") return ["active", "suspended", "removed", "seller", "buyer"];
  if (section === "faqs") return [...new Set(rows.map((row) => str(row.topic)))].sort();
  if (section === "listings") return ["active", "sold", "removed", "sale", "donation"];
  if (section === "orders") return ["pending_payment", "placed", "confirmed", "cancelled"];
  if (section === "donationRequests") return ["pending", "accepted", "received", "declined"];
  if (section === "reports") return ["open", "reviewed", "dismissed"];
  if (section === "queries") return ["open", "resolved"];
  if (section === "reviews") return ["active", "removed"];
  if (section === "sellers") return ["active", "suspended", "removed"];
  if (section === "donations") return ["active", "sold", "removed"];
  return [];
}

function subtitle(section: Section) { return ({ overview: "", users: "Search and moderate user accounts.", sellers: "Inspect seller profiles, activity and listings.", listings: "Review sale and donation books.", orders: "Follow purchases, payment and simulated tracking.", donations: "Review donated books and their requests.", donationRequests: "Inspect and moderate donation requests.", queries: "Respond to support questions and update status.", reports: "Investigate reported users, listings and orders.", reviews: "Moderate seller feedback and ratings.", faqs: "Organise the answers Cloura gives to users." })[section]; }
function rowTitle(section: Section, row: Row) { if (section === "faqs") return str(row.question) || "New FAQ"; if (section === "users" || section === "sellers") return str(row.name); if (section === "listings" || section === "donations") return str(row.title); if (section === "orders") return str((row.listing as Row | undefined)?.title || row.trackingNumber); if (section === "queries") return str(row.subject); if (section === "donationRequests") return str(row.listingTitle); if (section === "reviews") return str(row.listingTitle); return str(row.reason || row.id); }
function Badge({ value }: { value: unknown }) { return <span className={`badge badge-${str(value).replaceAll("_", "-")}`}>{titleCase(value)}</span>; }

function Overview({ data, navigate }: { data: Dashboard | null; navigate: (section: Section) => void }) {
  if (!data) return <div className="skeleton-card">Loading overview…</div>;
  const cards: { label: string; value: number; section: Section; icon: string }[] = [
    { label: "Users", value: data.stats.users, section: "users", icon: "♙" }, { label: "Sellers", value: data.stats.sellers, section: "sellers", icon: "♧" },
    { label: "Listings", value: data.stats.listings, section: "listings", icon: "▤" }, { label: "Orders", value: data.stats.orders, section: "orders", icon: "▣" },
    { label: "Donations", value: data.stats.donations, section: "donations", icon: "♡" }, { label: "Queries", value: data.stats.queries, section: "queries", icon: "◌" },
    { label: "Fraud reports", value: data.stats.reports, section: "reports", icon: "⚑" },
  ];
  return <><div className="stats-grid">{cards.map((card) => <button className="stat-card" key={card.label} onClick={() => navigate(card.section)}><div className="stat-top"><span>{card.label}</span><i>{card.icon}</i></div><strong>{card.value}</strong><small>View {card.label.toLowerCase()}</small></button>)}</div>
    <div className="chart-grid"><Chart title="Listing mix" items={data.charts.listingTypes} /><Chart title="Order statuses" items={data.charts.orderStatuses} /></div>
    <div className="overview-grid"><section className="panel"><div className="panel-header"><div><h2>Attention queue</h2><p>Items waiting for review</p></div><span className="panel-count">{data.stats.openReports + data.stats.openQueries} open</span></div><div className="queue-list">{data.recentReports.filter((item) => item.status === "open").map((item) => <button key={str(item.id)} onClick={() => navigate("reports")}><span className="queue-icon report">⚑</span><span><strong>{str(item.reason)}</strong><small>Report · {shortDate(item.createdAt)}</small></span><b>→</b></button>)}{data.recentQueries.filter((item) => item.status === "open").map((item) => <button key={str(item.id)} onClick={() => navigate("queries")}><span className="queue-icon query">◌</span><span><strong>{str(item.subject)}</strong><small>Query · {shortDate(item.createdAt)}</small></span><b>→</b></button>)}{data.stats.openReports + data.stats.openQueries === 0 && <div className="empty-state">No open queries or reports.</div>}</div></section>
      <section className="panel"><div className="panel-header"><div><h2>Recent activity</h2><p>Latest marketplace records</p></div></div><div className="activity-list">{data.recentActivity.map((item, index) => <div key={`${item.kind}-${item.at}-${index}`}><span>{item.kind}</span><strong>{item.label}</strong><small>{shortDate(item.at)}</small></div>)}{!data.recentActivity.length && <div className="empty-state">No activity yet.</div>}</div></section></div>
    <section className="panel recent-panel"><div className="panel-header"><div><h2>Recent orders</h2><p>Newest purchases and handovers</p></div><button className="text-button" onClick={() => navigate("orders")}>View all →</button></div>{data.recentOrders.length ? <div className="recent-orders">{data.recentOrders.map((item) => <div key={str(item.id)}><strong>{str((item.listing as Row | undefined)?.title)}</strong><span>{str(item.buyer)} → {str(item.seller)}</span><Badge value={item.status} /><b>{money(item.totalPaise)}</b></div>)}</div> : <div className="empty-state">No orders yet.</div>}</section>
  </>;
}
function Chart({ title, items }: { title: string; items: { label: string; value: number }[] }) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return <section className="panel chart-panel"><div className="panel-header"><h2>{title}</h2></div><div className="chart-bars">{items.map((item) => <div className="chart-row" key={item.label}><span>{titleCase(item.label)}</span><div className="chart-track"><i style={{ width: `${item.value / max * 100}%` }} /></div><strong>{item.value}</strong></div>)}</div></section>;
}

function DataTable({ section, rows, select }: { section: Section; rows: Row[]; select: (row: Row) => void }) {
  if (section === "overview") return null;
  const person = (row: Row) => <div className="person-cell"><span className="person-avatar">{str(row.name).split(" ").map((part) => part[0]).join("").slice(0, 2)}</span><div><strong>{str(row.name)}</strong><small>{str(row.email)}</small></div></div>;
  const book = (row: Row) => <div className="book-cell"><span className="mini-book">▤</span><div><strong>{str(row.title)}</strong><small>{str(row.author)}</small></div></div>;
  const columns: Record<Exclude<Section, "overview">, { title: string; value: (row: Row) => ReactNode }[]> = {
    users: [{ title: "User", value: person }, { title: "Role", value: (row) => row.seller ? "Seller" : "Buyer" }, { title: "Area", value: (row) => str(row.area) || "—" }, { title: "Listings", value: (row) => str(row.listingCount) }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    sellers: [{ title: "Seller", value: person }, { title: "Active listings", value: (row) => str(row.activeListings) }, { title: "Orders", value: (row) => str(row.orderCount) }, { title: "Rating", value: (row) => row.rating == null ? "—" : `${row.rating} / 5` }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    listings: [{ title: "Book", value: book }, { title: "Seller", value: (row) => str((row.seller as Row | undefined)?.name) }, { title: "Type", value: (row) => titleCase(row.kind) }, { title: "Price", value: (row) => row.kind === "donation" ? "Free" : money(row.pricePaise) }, { title: "Available", value: (row) => str(row.availableQuantity ?? 0) }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    orders: [{ title: "Book / reference", value: (row) => <div className="stacked"><strong>{str((row.listing as Row | undefined)?.title)}</strong><small>{str(row.trackingNumber)}</small></div> }, { title: "Buyer", value: (row) => str(row.buyer) }, { title: "Seller", value: (row) => str(row.seller) }, { title: "Payment", value: (row) => <Badge value={row.paymentStatus} /> }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    donations: [{ title: "Book", value: book }, { title: "Donor", value: (row) => str((row.seller as Row | undefined)?.name) }, { title: "Available", value: (row) => str(row.availableQuantity ?? 0) }, { title: "Requests", value: (row) => str(row.requestCount) }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    donationRequests: [{ title: "Book", value: (row) => str(row.listingTitle) }, { title: "Requester", value: (row) => str(row.requester) }, { title: "Donor", value: (row) => str(row.donor) }, { title: "Date", value: (row) => shortDate(row.createdAt) }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    queries: [{ title: "Subject", value: (row) => <div className="stacked"><strong>{str(row.subject)}</strong><small>{str(row.message).slice(0, 78)}</small></div> }, { title: "From", value: (row) => str(row.user) }, { title: "Received", value: (row) => shortDate(row.createdAt) }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    reports: [{ title: "Reason", value: (row) => <div className="stacked"><strong>{str(row.reason)}</strong><small>{str(row.details).slice(0, 78)}</small></div> }, { title: "Target", value: (row) => titleCase(row.targetType) }, { title: "Reported by", value: (row) => str(row.reporter) }, { title: "Received", value: (row) => shortDate(row.createdAt) }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    reviews: [{ title: "Book", value: (row) => str(row.listingTitle) }, { title: "Reviewer", value: (row) => str(row.reviewer) }, { title: "Seller", value: (row) => str(row.seller) }, { title: "Rating", value: (row) => `${row.rating} / 5` }, { title: "Status", value: (row) => <Badge value={row.status} /> }],
    faqs: [{ title: "Topic", value: (row) => str(row.topic) }, { title: "Question", value: (row) => <div className="stacked"><strong>{str(row.question)}</strong><small>{str(row.answer).slice(0, 90)}</small></div> }, { title: "Keywords", value: (row) => Array.isArray(row.keywords) ? row.keywords.join(", ") : "" }],
  };
  return <div className="table-card"><div className="table-scroll"><table><thead><tr>{columns[section].map((column) => <th key={column.title}>{column.title}</th>)}<th /></tr></thead><tbody>{rows.map((row) => <tr key={str(row.id)} onClick={() => select(row)} tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(row); } }}>{columns[section].map((column) => <td data-label={column.title} key={column.title}>{column.value(row)}</td>)}<td className="row-arrow">→</td></tr>)}</tbody></table></div>{!rows.length && <div className="empty-state">No matching records found.</div>}</div>;
}
