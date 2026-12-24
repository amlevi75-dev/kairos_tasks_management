import { tr } from "../i18n";
import { useState, useEffect } from "react";
import { apiFetch } from "../App";
import Icon from "../components/Icon";

// Which projects one executive sees. Restricted projects can't be picked: only
// their owner can lift that.
function PortfolioPicker({ person, projects, onSaved, onCancel }) {
  const [picked, setPicked] = useState(() => new Set(person.project_ids));
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toggle = id => setPicked(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const list = projects.filter(p => `${p.name} ${p.owner}`.toLowerCase().includes(q.trim().toLowerCase()));
  const save = async () => {
    setBusy(true);
    try {
      await apiFetch(`/admin/campaigns/executives/${person.id}/projects`, { method: "PUT", body: JSON.stringify({ project_ids: [...picked] }) });
      onSaved();
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return <div className="exec-picker">
    <input className="input" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={tr("Search projects…")} aria-label={tr("Search projects…")} />
    <ul>{list.map(p => <li key={p.id}><label className="check"><input type="checkbox" checked={picked.has(p.id)} disabled={p.restricted && !picked.has(p.id)} onChange={() => toggle(p.id)} />
      <span><bdi>{p.name}</bdi> <span className="camp-quiet">{[p.owner, p.type === "campaign" && tr("Campaign"), p.archived && tr("Closed"), p.restricted && tr("Restricted by its owner")].filter(Boolean).join(" · ")}</span></span></label></li>)}</ul>
    {list.length === 0 && <p className="camp-quiet">{tr("No projects here.")}</p>}
    {error && <p className="xd-error" role="alert">{error}</p>}
    <div className="exec-picker-foot"><button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={save}>{tr("Save")}</button><button type="button" className="link-btn" onClick={onCancel}>{tr("Cancel")}</button><span className="camp-quiet num">{tr("{n} chosen", { n: picked.size })}</span></div>
  </div>;
}

// System admins only: where project files are kept, which shares stages may
// link to, and who sees the management portfolio.
export default function CampaignSettings() {
  const [form, setForm] = useState(null);
  const [people, setPeople] = useState([]);
  const [projects, setProjects] = useState([]);
  const [picking, setPicking] = useState(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const load = () => apiFetch("/admin/campaigns/settings").then(s => { setForm(f => f || { ...s, link_roots: s.link_roots.join("\n") }); setPeople(s.executives); }).catch(e => setMessage({ bad: true, text: e.message }));
  useEffect(() => { load(); apiFetch("/admin/campaigns/projects").then(setProjects).catch(() => {}); }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    let stale = false;
    const t = setTimeout(() => apiFetch(`/admin/campaigns/users?q=${encodeURIComponent(q)}`).then(r => { if (!stale) setFound(r); }).catch(() => {}), 250);
    return () => { stale = true; clearTimeout(t); };
  }, [q, people]);
  const set = p => setForm(f => ({ ...f, ...p }));
  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const s = await apiFetch("/admin/campaigns/settings", { method: "PUT", body: JSON.stringify({ storage_root: form.storage_root, share_path: form.share_path, max_file_mb: Number(form.max_file_mb), link_roots: form.link_roots.split("\n") }) });
      set({ ...s, link_roots: s.link_roots.join("\n") });
      setMessage({ text: tr("Saved") });
    } catch (e) { setMessage({ bad: true, text: e.message }); }
    setBusy(false);
  };
  const change = async (id, method) => {
    try { await apiFetch(`/admin/campaigns/executives/${id}`, { method }); setQ(""); setPicking(method === "PUT" ? id : null); load(); } catch (e) { setMessage({ bad: true, text: e.message }); }
  };
  if (!form) return <div className="dash">{message ? <p className="xd-error" role="alert">{message.text}</p> : <span className="skeleton skeleton-card" />}</div>;
  return <div className="dash camp-settings">
    <header><h1 className="dash-title">{tr("Campaign settings")}</h1></header>
    <section className="side-card"><h2>{tr("Project files")}</h2>
      <div className="form-group"><label className="form-label" htmlFor="cs-root">{tr("Storage folder, as the Kairos server sees it")}</label>
        <input id="cs-root" className="input" dir="ltr" placeholder={form.default_root} value={form.storage_root} onChange={e => set({ storage_root: e.target.value })} />
        <p className="field-note">{tr("The account that runs Kairos needs write access. Existing files are not moved when you change this.")}</p></div>
      <div className="form-group"><label className="form-label" htmlFor="cs-share">{tr("The same folder, as people open it in Explorer")}</label>
        <input id="cs-share" className="input" dir="ltr" placeholder="\\server\share\Kairos" value={form.share_path} onChange={e => set({ share_path: e.target.value })} />
        <p className="field-note">{tr("Leave empty if the storage folder is already a network path, or if people shouldn't open it directly.")}</p></div>
      <div className="form-group"><label className="form-label" htmlFor="cs-max">{tr("Largest file (MB)")}</label>
        <input id="cs-max" className="input" type="number" min={1} max={10240} style={{ maxWidth: 140 }} value={form.max_file_mb} onChange={e => set({ max_file_mb: e.target.value })} /></div>
      <h2>{tr("Approved network shares")}</h2>
      <div className="form-group"><label className="form-label" htmlFor="cs-links">{tr("Stages may link only to folders under these paths, one per line")}</label>
        <textarea id="cs-links" className="input" dir="ltr" rows={4} placeholder={"\\\\fs01\\Marketing\n\\\\fs01\\Media"} value={form.link_roots} onChange={e => set({ link_roots: e.target.value })} /></div>
      <div className="side-line"><button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? tr("Saving…") : tr("Save")}</button>{message && <span className={message.bad ? "xd-error" : "is-good"} role="status">{message.text}</span>}</div>
    </section>
    <section className="side-card"><h2>{tr("Executives")}</h2>
      <p className="camp-quiet">{tr("Choose which projects each person sees in the portfolio. They see stages, status and updates, but no tasks or files.")}</p>
      <ul>{people.map(p => <li key={p.id}><div className="side-line"><span><b>{p.display_name}</b> <span className="camp-quiet">{p.username}</span></span><span className="exec-actions"><button type="button" className="link-btn" aria-expanded={picking === p.id} onClick={() => setPicking(picking === p.id ? null : p.id)}>{p.project_ids.length === 0 ? tr("Choose projects") : tr(p.project_ids.length === 1 ? "1 project" : "{n} projects", { n: p.project_ids.length })}</button><button type="button" className="icon-btn" onClick={() => change(p.id, "DELETE")} aria-label={tr("Remove {name}", { name: p.display_name })}><Icon name="x" size={13} /></button></span></div>
        {picking === p.id && <PortfolioPicker person={p} projects={projects} onCancel={() => setPicking(null)} onSaved={() => { setPicking(null); load(); }} />}</li>)}</ul>
      <input className="input" value={q} onChange={e => setQ(e.target.value)} placeholder={tr("Add a person by name…")} aria-label={tr("Add a person by name…")} />
      <ul>{found.map(u => <li key={u.id} className="side-line"><span>{u.display_name} <span className="camp-quiet">{u.username}</span></span><button type="button" className="btn btn-ghost btn-sm" onClick={() => change(u.id, "PUT")}>{tr("Add")}</button></li>)}</ul>
      {q.trim().length >= 2 && found.length === 0 && <p className="camp-quiet">{tr("No match. People appear here after they first sign in to Kairos.")}</p>}
    </section>
  </div>;
}
