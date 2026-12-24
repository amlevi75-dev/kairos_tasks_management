import { tr, trVal } from "../i18n";
import { useState, useEffect, useRef } from "react";
import { apiFetch, fmtDate } from "../App";
import { SIG, STATUS_COLORS } from "../signals";
import Icon from "../components/Icon";
import TaskCard from "../components/TaskCard";
import { STAGE_STATUS, stageStatus, STAGE_COLOR, HealthChip, healthReasons, PathActions, dateRange, fileBase, fmtSize, StageTimeline, runningText } from "../components/campaignShared";

// The campaign-only parts of a project: its tabs, overview, stage details,
// files and analysis. Tasks themselves are drawn by ProjectView as always.

const STATUSES = ["new", "open", "in_progress", "done"];
const STATUS_LABEL = { new: "New", open: "Open", in_progress: "In Progress", done: "Done" };
const statusLabel = s => trVal("status", s, STATUS_LABEL[s]);
const LANE_LIMIT = 6;

export function CampaignTabs({ campaign, tab, onTab }) {
  const light = campaign.role === "light_member";
  const tabs = [["overview", tr("Overview")], ...campaign.stages.map(s => [`s${s.id}`, s.name, s.total]), ["all", tr("All tasks"), campaign.total],
    ...(light ? [] : [["files", tr("Files")], ["analysis", tr("Analysis")]])];
  return <nav className="ctabs" aria-label={tr("Campaign")}>
    {tabs.map(([key, label, n]) => <button key={key} type="button" className="ctab" aria-current={tab === key ? "page" : undefined} onClick={() => onTab(key)}>
      <bdi>{label}</bdi>{n != null && <span className="num ctab-count">{n}</span>}
    </button>)}
  </nav>;
}

// ── Overview: where it stands, then every stage with its tasks ───────────────
export function CampaignOverview({ campaign, tasks, isOwner, canEdit, onTab, onEdit, onMoveTask, onEditStages, onEditStatus }) {
  const [hideDone, setHideDone] = useState(true);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const { stages, health, update, total, done, overdue } = campaign;
  const running = runningText(stages);
  const undated = stages.every(s => !s.start_date && !s.due_date);
  const reasons = healthReasons(health);

  return <div className="camp">
    <section className="camp-top">
      <div className="camp-stand">
        <div className="camp-stand-line"><HealthChip health={health} />{running && <span>{running}</span>}</div>
        <p className="camp-headline">{tr("{done} of {total} tasks done", { done, total })}{overdue > 0 && <>, <span className="is-late">{tr("{n} overdue", { n: overdue })}</span></>}</p>
        {reasons.length > 0 && <p className="camp-quiet">{reasons.join(". ")}</p>}
        <p className="camp-quiet num">{dateRange(campaign.start_date, campaign.end_date)}</p>
      </div>
      {health && <div className="camp-note">
        <div className="camp-note-head"><h2>{update ? tr("Latest update from {name}", { name: update.author || "–" }) : tr("Status update")}</h2>{update && <span className="num">{fmtDate(update.created_at)}</span>}</div>
        <p dir="auto">{update ? update.body : tr("No update yet.")}</p>
        {isOwner && canEdit && <button type="button" className="link-btn" onClick={onEditStatus}>{tr("Write an update")}</button>}
      </div>}
    </section>

    {stages.length > 0 && <section aria-labelledby="camp-timeline">
      <div className="dash-panel-head"><h2 id="camp-timeline">{tr("Stage timeline")}</h2></div>
      <StageTimeline stages={stages} start={campaign.start_date} end={campaign.end_date} onOpen={id => onTab(`s${id}`)} />
      {undated && isOwner && canEdit && <p className="camp-quiet">{tr("Add dates to the stages to see which ones overlap.")} <button type="button" className="link-btn" onClick={onEditStages}>{tr("Edit stages")}</button></p>}
    </section>}

    <section aria-labelledby="camp-stages">
      <div className="dash-panel-head"><h2 id="camp-stages">{tr("Stages and their tasks")}</h2>
        <div className="dash-panel-actions">
          <label className="check"><input type="checkbox" checked={hideDone} onChange={e => setHideDone(e.target.checked)} /> {tr("Hide Done")}</label>
          {isOwner && canEdit && <button type="button" className="btn btn-ghost btn-sm" onClick={onEditStages}><Icon name="edit" size={14} /> {tr("Edit stages")}</button>}
        </div></div>
      {stages.length === 0 && <p className="xd-empty">{tr("No tasks assigned to you")}</p>}
      <div className="stage-lanes">
        {stages.map(s => {
          const all = tasks.filter(t => t.stage_id === s.id);
          const list = hideDone ? all.filter(t => t.status !== "done") : all;
          return <article key={s.id} className={`stage-lane${s.status === "active" ? " is-active" : ""}${over === s.id ? " is-over" : ""}`} style={{ "--c": STAGE_COLOR[s.status] }}
            onDragOver={e => { if (drag) { e.preventDefault(); setOver(s.id); } }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }}
            onDrop={e => { e.preventDefault(); if (drag && drag.stage_id !== s.id) onMoveTask(drag, s.id); setDrag(null); setOver(null); }}>
            <button type="button" className="stage-lane-head" onClick={() => onTab(`s${s.id}`)}>
              <span className="stage-lane-line"><strong dir="auto">{s.name}</strong><span className="stage-lane-state">{stageStatus(s.status)}</span></span>
              <Progress done={s.done} total={s.total} />
              <span className="stage-lane-line num"><span>{dateRange(s.start_date, s.due_date)}</span><span>{s.done}/{s.total}</span></span>
              {s.overdue > 0 && <span className="is-late">{tr("{n} overdue", { n: s.overdue })}</span>}
            </button>
            {list.slice(0, LANE_LIMIT).map(t => <div key={t.id} draggable={canEdit} onDragStart={e => { setDrag(t); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDrag(null); setOver(null); }}>
              <TaskCard task={t} onEdit={onEdit} /></div>)}
            {list.length === 0 && <p className="stage-lane-empty">{all.length ? tr("All tasks done") : tr("No tasks yet")}</p>}
            <button type="button" className="link-btn stage-lane-open" onClick={() => onTab(`s${s.id}`)}>{list.length > LANE_LIMIT ? tr("{n} more tasks", { n: list.length - LANE_LIMIT }) : tr("Open stage")}</button>
          </article>;
        })}
      </div>
    </section>
  </div>;
}

function Progress({ done, total }) {
  return <span className="stage-progress" role="img" aria-label={tr("{done} of {total} tasks done", { done, total })}><span style={{ width: `${total ? done / total * 100 : 0}%` }} /></span>;
}

// ── One stage ────────────────────────────────────────────────────────────────
export function StageHeader({ stage, isOwner, canEdit, onChanged, onEditStages }) {
  const [notice, setNotice] = useState("");
  const setStatus = async status => {
    setNotice("");
    try {
      const r = await apiFetch(`/campaigns/stages/${stage.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      if (status === "done" && r.open_tasks) setNotice(tr(r.open_tasks === 1 ? "The stage is done, but 1 task in it is still open." : "The stage is done, but {n} tasks in it are still open.", { n: r.open_tasks }));
      onChanged();
    } catch (e) { setNotice(e.message); }
  };
  const facts = [dateRange(stage.start_date, stage.due_date), stage.lead_name && tr("Led by {name}", { name: stage.lead_name }), tr("{done} of {total} tasks done", { done: stage.done, total: stage.total })].filter(Boolean);
  return <div className="stage-head">
    <div><h2 dir="auto">{stage.name}</h2><p className="camp-quiet num">{facts.join(" · ")}{stage.overdue > 0 && <> · <span className="is-late">{tr("{n} overdue", { n: stage.overdue })}</span></>}</p>
      {notice && <p className="xd-error" role="status">{notice}</p>}</div>
    <div className="dash-panel-actions">
      {isOwner && canEdit ? <label className="xd-field"><span>{tr("Stage status")}</span>
        <select className="select" value={stage.status} onChange={e => setStatus(e.target.value)}>{Object.keys(STAGE_STATUS).map(v => <option key={v} value={v}>{stageStatus(v)}</option>)}</select></label>
        : <span className="chip" style={{ "--c": STAGE_COLOR[stage.status] }}>{stageStatus(stage.status)}</span>}
      {isOwner && canEdit && <button type="button" className="btn btn-ghost btn-sm" onClick={onEditStages}><Icon name="edit" size={14} /> {tr("Edit stages")}</button>}
    </div>
  </div>;
}

export function StageSide({ projectId, stage, isOwner, canEdit, showFiles, onChanged, onTab }) {
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ label: "", path: "" });
  const [error, setError] = useState("");
  const add = async e => {
    e.preventDefault();
    setError("");
    try {
      await apiFetch(`/campaigns/stages/${stage.id}/links`, { method: "POST", body: JSON.stringify(form) });
      setForm({ label: "", path: "" });
      setAdding(false);
      onChanged();
    } catch (err) { setError(err.message); }
  };
  const remove = async l => {
    if (!confirm(tr("Remove the link \"{name}\"? The folder itself is not touched.", { name: l.label }))) return;
    try { await apiFetch(`/campaigns/links/${l.id}`, { method: "DELETE" }); onChanged(); } catch (e) { setError(e.message); }
  };
  return <aside className="stage-side">
    <section className="side-card"><h3>{tr("Network folders")}</h3>
      {stage.links.length === 0 && !adding && <p className="camp-quiet">{tr("No folders linked yet.")}</p>}
      <ul>{stage.links.map(l => <li key={l.id}>
        <div className="side-line"><strong dir="auto">{l.label}</strong>{isOwner && canEdit && <button type="button" className="icon-btn" onClick={() => remove(l)} aria-label={tr("Remove {name}", { name: l.label })}><Icon name="x" size={12} /></button>}</div>
        <div className="side-path" dir="ltr">{l.path}</div>
        <PathActions path={l.path} />
      </li>)}</ul>
      {adding && <form className="side-form" onSubmit={add}>
        <input className="input" autoFocus maxLength={120} placeholder={tr("Name, for example Agency deliveries")} aria-label={tr("Name")} value={form.label} onChange={e => setForm(f => ({ ...f, label: e.target.value }))} />
        <input className="input" dir="ltr" maxLength={500} placeholder="\\server\share\folder" aria-label={tr("Network path")} value={form.path} onChange={e => setForm(f => ({ ...f, path: e.target.value }))} />
        <div className="side-line"><button className="btn btn-primary btn-sm" disabled={!form.label.trim() || !form.path.trim()}>{tr("Add")}</button><button type="button" className="link-btn" onClick={() => { setAdding(false); setError(""); }}>{tr("Cancel")}</button></div>
      </form>}
      {error && <p className="xd-error" role="alert">{error}</p>}
      {isOwner && canEdit && !adding && <button type="button" className="link-btn" onClick={() => setAdding(true)}><Icon name="link" size={12} /> {tr("Link a folder")}</button>}
    </section>
    {showFiles && <StageFiles projectId={projectId} stageId={stage.id} onAll={() => onTab("files")} />}
  </aside>;
}

// ── Files ────────────────────────────────────────────────────────────────────
function useFiles(projectId) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const reload = () => apiFetch(`/campaigns/${projectId}/files`).then(d => { setData(d); setError(""); }).catch(e => setError(e.message));
  useEffect(() => { reload(); }, [projectId]);
  return { data, error, setError, reload };
}
const fileHref = (projectId, folder, name) => `${fileBase()}/api/campaigns/${projectId}/files/download?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`;

// XMLHttpRequest rather than fetch: it reports progress, which a large video
// upload needs.
function sendFile(projectId, folder, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", `${fileBase()}/api/campaigns/${projectId}/files?folder=${encodeURIComponent(folder)}`);
    x.withCredentials = true;
    x.upload.onprogress = e => e.lengthComputable && onProgress(Math.round(e.loaded / e.total * 100));
    x.onload = () => {
      if (x.status < 300) return resolve();
      let detail;
      try { detail = JSON.parse(x.responseText).detail; } catch { /* not JSON */ }
      reject(new Error(typeof detail === "string" ? tr(detail) : tr("Upload failed")));
    };
    x.onerror = () => reject(new Error(tr("Upload failed")));
    const fd = new FormData();
    fd.append("file", file);
    x.send(fd);
  });
}

function DropZone({ projectId, folder, maxMb, onDone }) {
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState([]);
  const [over, setOver] = useState(false);
  const input = useRef(null);
  const upload = async list => {
    const files = [...list];
    if (!files.length || busy) return;
    const failed = [];
    setErrors([]);
    for (const f of files) {
      setBusy({ name: f.name, pct: 0 });
      try {
        if (f.size > maxMb * 1024 * 1024) throw new Error(tr("File too large (max {n} MB)", { n: maxMb }));
        await sendFile(projectId, folder, f, pct => setBusy({ name: f.name, pct }));
      } catch (e) { failed.push(`${f.name}: ${e.message}`); }
    }
    setBusy(null);
    setErrors(failed);
    onDone();
  };
  return <div className={`dropzone${over ? " is-over" : ""}`} onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}>
    <input ref={input} type="file" multiple hidden onChange={e => { upload(e.target.files); e.target.value = ""; }} />
    {busy ? <span role="status"><bdi>{busy.name}</bdi> <span className="num">{busy.pct}%</span></span>
      : <span>{tr("Drop files here, or")} <button type="button" className="link-btn" onClick={() => input.current.click()}>{tr("choose files")}</button></span>}
    {errors.length > 0 && <div className="xd-error" role="alert">{errors.join("\n")}</div>}
  </div>;
}

function StageFiles({ projectId, stageId, onAll }) {
  const { data, error, reload } = useFiles(projectId);
  const f = data?.folders.find(x => x.stage_id === stageId);
  const recent = f ? [...f.files].sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, 5) : [];
  return <section className="side-card"><h3>{tr("Stage files")}</h3>
    {error && <p className="xd-error" role="alert">{error}</p>}
    {f && f.files.length === 0 && <p className="camp-quiet">{tr("No files yet.")}</p>}
    <ul>{recent.map(x => <li key={x.name}><a href={fileHref(projectId, f.folder, x.name)} download dir="auto">{x.name}</a>
      <div className="side-meta num"><bdi dir="ltr">{fmtSize(x.size)}</bdi> · {fmtDate(x.modified)}</div></li>)}</ul>
    {f && <button type="button" className="link-btn" onClick={onAll}>{tr("All project files")}</button>}
    {f && data.can_upload && <DropZone projectId={projectId} folder={f.folder} maxMb={data.max_file_mb} onDone={reload} />}
  </section>;
}

export function CampaignFiles({ projectId }) {
  const { data, error, setError, reload } = useFiles(projectId);
  const [folder, setFolder] = useState(null);
  if (!data) return <div className="camp">{error ? <p className="xd-error" role="alert">{error}</p> : <span className="skeleton skeleton-card" />}</div>;
  const cur = data.folders.find(f => f.folder === folder) || data.folders[0];
  const title = f => f.removed ? tr("{name} (no stage)", { name: f.name }) : f.name ?? tr("General");
  const remove = async f => {
    if (!confirm(tr("Delete \"{name}\" from the file server? This can't be undone.", { name: f.name }))) return;
    try {
      await apiFetch(`/campaigns/${projectId}/files?folder=${encodeURIComponent(cur.folder)}&name=${encodeURIComponent(f.name)}`, { method: "DELETE" });
      reload();
    } catch (e) { setError(e.message); }
  };
  return <div className="camp camp-files">
    <nav className="folder-list" aria-label={tr("Folders")}>{data.folders.map(f => <button key={f.folder} type="button" aria-current={f === cur ? "true" : undefined} onClick={() => setFolder(f.folder)}><bdi>{title(f)}</bdi><span className="num">{f.files.length}</span></button>)}</nav>
    <section>
      <div className="dash-panel-head"><div><h2 dir="auto">{title(cur)}</h2>{cur.explorer_path && <div className="side-path" dir="ltr">{cur.explorer_path}</div>}</div>{cur.explorer_path && <PathActions path={cur.explorer_path} />}</div>
      {error && <p className="xd-error" role="alert">{error}</p>}
      {cur.files.length > 0 ? <div className="table-card"><table className="xd-table">
        <thead><tr><th scope="col">{tr("File")}</th><th scope="col">{tr("Size")}</th><th scope="col">{tr("Added by")}</th><th scope="col">{tr("Changed")}</th><th scope="col"><span className="sr-only">{tr("Delete")}</span></th></tr></thead>
        <tbody>{cur.files.map(f => <tr key={f.name}>
          <td className="xd-title"><a href={fileHref(projectId, cur.folder, f.name)} download dir="auto">{f.name}</a></td>
          <td className="num"><bdi dir="ltr">{fmtSize(f.size)}</bdi></td>
          <td>{f.uploader || <span className="cell-quiet">{tr("Added in Explorer")}</span>}</td>
          <td className="num">{fmtDate(f.modified)}</td>
          <td>{f.can_delete && <button type="button" className="icon-btn" onClick={() => remove(f)} aria-label={tr("Delete {name}", { name: f.name })}><Icon name="trash" size={13} /></button>}</td>
        </tr>)}</tbody></table></div> : <p className="xd-empty">{tr("No files yet.")}</p>}
      {data.can_upload && !cur.removed && <DropZone key={cur.folder} projectId={projectId} folder={cur.folder} maxMb={data.max_file_mb} onDone={reload} />}
    </section>
  </div>;
}

// ── Analysis by stage ────────────────────────────────────────────────────────
export function CampaignAnalysis({ projectId, stages, onFull }) {
  const [stageId, setStageId] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    apiFetch(`/campaigns/${projectId}/analysis${stageId ? `?stage_id=${stageId}` : ""}`).then(d => { if (!stale) { setData(d); setError(""); } }).catch(e => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [projectId, stageId]);
  if (!data) return <div className="camp">{error ? <p className="xd-error" role="alert">{error}</p> : <span className="skeleton skeleton-card" />}</div>;
  const max = Math.max(...data.stages.map(s => s.total), 1), maxOpen = Math.max(...data.people.map(p => p.open), 1);
  const gap = s => {
    if (s.days_over == null) return <span className="cell-quiet">–</span>;
    const n = Math.abs(s.days_over), d = tr(n === 1 ? "1 day" : "{n} days", { n });
    if (s.status === "done") return s.days_over > 0 ? <span className="is-late">{tr("{d} late", { d })}</span> : n ? <span className="is-good">{tr("{d} early", { d })}</span> : tr("On time");
    return s.days_over > 0 ? <span className="is-late">{tr("{d} over", { d })}</span> : tr("{d} left", { d });
  };
  return <div className="camp">
    <div className="dash-panel-head"><h2>{tr("Analysis by stage")}</h2><div className="dash-panel-actions">
      <select className="select" aria-label={tr("Stage")} value={stageId} onChange={e => setStageId(e.target.value)}><option value="">{tr("All stages")}</option>{stages.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onFull}><Icon name="chart" size={14} /> {tr("Full analytics")}</button></div></div>
    {error && <p className="xd-error" role="alert">{error}</p>}
    <section className="xd-chart"><h2>{tr("Tasks by stage and status")}</h2>
      <ul>{data.stages.map(s => <li key={s.id}><span className="xd-bar-label" title={s.name}><bdi>{s.name}</bdi></span>
        <span className="xd-bar" role="img" aria-label={STATUSES.filter(x => s[x]).map(x => `${statusLabel(x)}: ${s[x]}`).join(", ") || tr("No tasks yet")}>{STATUSES.filter(x => s[x]).map(x => <span key={x} title={`${statusLabel(x)}: ${s[x]}`} style={{ width: `${s[x] / max * 100}%`, background: STATUS_COLORS[x] }} />)}</span>
        <span className="xd-bar-total num">{s.total}</span></li>)}</ul>
      <ul className="xd-legend camp-legend">{STATUSES.map(s => <li key={s} style={{ "--c": STATUS_COLORS[s] }}>{statusLabel(s)}</li>)}</ul></section>
    <div className="camp-split">
      <section><h2 className="camp-h">{tr("Plan against actual")}</h2><div className="table-card"><table className="xd-table"><thead><tr>
        <th scope="col">{tr("Stage")}</th><th scope="col">{tr("Status")}</th><th scope="col">{tr("Planned end")}</th><th scope="col">{tr("Actual end")}</th><th scope="col">{tr("Difference")}</th><th scope="col">{tr("Overdue")}</th></tr></thead>
        <tbody>{data.stages.map(s => <tr key={s.id}><td dir="auto"><b>{s.name}</b></td><td><span className="chip" style={{ "--c": STAGE_COLOR[s.status] }}>{stageStatus(s.status)}</span></td>
          <td className="num">{fmtDate(s.due_date) || "–"}</td><td className="num">{fmtDate(s.completed_at) || "–"}</td><td>{gap(s)}</td><td className={`num${s.overdue ? " is-late" : ""}`}>{s.overdue}</td></tr>)}</tbody></table></div></section>
      <section><h2 className="camp-h">{tr("Open work by person")}</h2><div className="xd-chart">
        {data.people.length === 0 && <p className="camp-quiet">{tr("All tasks done")}</p>}
        <ul>{data.people.map(p => <li key={p.assignee_id || 0}><span className="xd-bar-label"><bdi>{p.name || tr("Unassigned")}</bdi></span>
          <span className="xd-bar"><span style={{ width: `${p.open / maxOpen * 100}%`, background: SIG.blue }} title={p.overdue ? tr("{n} overdue", { n: p.overdue }) : undefined} /></span><span className="xd-bar-total num">{p.open}</span></li>)}</ul></div></section>
    </div>
  </div>;
}
