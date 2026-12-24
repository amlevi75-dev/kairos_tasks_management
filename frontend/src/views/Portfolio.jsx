import { tr } from "../i18n";
import { useState, useEffect } from "react";
import { apiFetch, fmtDate } from "../App";
import { SIG } from "../signals";
import Icon from "../components/Icon";
import { HealthChip, healthReasons, StatusModal, STAGE_COLOR, stageStatus, dateRange, StageTimeline, runningText } from "../components/campaignShared";

// Projects on one screen for management. The server decides which ones appear
// and sends no task titles or files. Completed and closed projects are kept out
// of the way under their own filter.

const FILTERS = [["all", "All"], ["attention", "Needs attention"], ["campaign", "Campaigns"], ["standard", "Projects"], ["completed", "Completed"]];
const needsAttention = p => p.health.status === "late" || p.health.status === "at_risk";

export default function Portfolio({ navigate }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState({});
  const [editing, setEditing] = useState(null);
  const load = () => apiFetch("/portfolio").then(d => { setData(d); setError(""); }).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);
  if (!data) return <div className="dash">{error ? <p className="xd-empty">{error}</p> : <span className="skeleton skeleton-card" />}</div>;

  const current = data.projects.filter(p => !p.completed);
  const list = filter === "completed" ? data.projects.filter(p => p.completed) : current.filter(p => filter === "all" || (filter === "attention" ? needsAttention(p) : p.type === filter));
  const attention = current.filter(needsAttention);
  const go = p => navigate({ name: "project", params: { projectId: p.id } });

  return <div className="dash xd">
    <header className="xd-head">
      <div><h1 className="dash-title">{tr("Portfolio")}</h1>
        <p className="dash-sub">{data.executive ? tr("Projects chosen for you") : tr("Projects you own")}{". "}{attention.length ? tr(attention.length === 1 ? "1 needs attention" : "{n} need attention", { n: attention.length }) : tr("None need attention")}</p></div>
      <div className="seg" role="group" aria-label={tr("Filters")}>{FILTERS.map(([v, l]) => <button key={v} type="button" aria-pressed={filter === v} onClick={() => setFilter(v)}>{tr(l)}</button>)}</div>
    </header>
    {error && <p className="xd-error" role="alert">{error}</p>}
    {list.length === 0 && <p className="xd-empty">{data.projects.length === 0 ? tr("No projects have been chosen for you yet. Ask your Kairos administrator.") : tr("No projects here.")}</p>}
    {list.length > 0 && <ul className="pf-list">{list.map(p => {
      const isOpen = open[p.id], pct = p.total ? Math.round(p.done / p.total * 100) : p.completed ? 100 : 0;
      const reasons = healthReasons(p.health);
      return <li key={p.id} className="pf-item">
        <div className="pf-row">
          <div className="pf-name"><span className="nav-dot" style={{ background: p.color }} aria-hidden="true" /><div>
            {p.can_open ? <button type="button" onClick={() => go(p)} dir="auto">{p.name}</button> : <strong dir="auto">{p.name}</strong>}
            <div className="camp-quiet">{p.owner}{p.restricted && <> · <Icon name="lock" size={11} /> {tr("Restricted")}</>}</div></div></div>
          <div>{p.closed ? <span className="chip" style={{ "--c": SIG.slate }}>{tr("Closed")}</span> : <HealthChip health={p.health} />}</div>
          <div className="pf-progress">
            {p.stages.length > 0 ? <StageTimeline compact stages={p.stages} start={p.start_date} end={p.end_date} />
              : <span className="stage-progress" role="img" aria-label={`${pct}%`} style={{ "--c": SIG.green }}><span style={{ width: `${pct}%` }} /></span>}
            <span className="camp-quiet">{p.stages.length === 0 ? tr("{done} of {total} tasks done", { done: p.done, total: p.total }) : runningText(p.stages) || tr("No active stage")}</span>
          </div>
          <div className="num"><b>{pct}%</b> <span className="camp-quiet">{tr("done")}</span>{p.overdue > 0 && <div className="is-late">{tr("{n} overdue", { n: p.overdue })}</div>}</div>
          <div className="camp-quiet">{tr("Ends")}<div className="num">{fmtDate(p.end_date) || "–"}</div></div>
          <button type="button" className="icon-btn" aria-expanded={!!isOpen} aria-label={tr("Details of {name}", { name: p.name })} onClick={() => setOpen(o => ({ ...o, [p.id]: !isOpen }))}><Icon name={isOpen ? "chevron-down" : "chevron-right"} /></button>
        </div>
        <div className="pf-note">
          {p.update ? <p><span dir="auto">{p.update.body}</span> <span className="camp-quiet">{p.update.author}, <span className="num">{fmtDate(p.update.created_at)}</span></span></p> : <p className="camp-quiet">{tr("No update yet.")}</p>}
          {p.can_edit && <button type="button" className="link-btn" onClick={() => setEditing(p)}>{tr("Write an update")}</button>}
        </div>
        {isOpen && <div className="pf-detail">
          {reasons.length > 0 && <p>{reasons.join(". ")}</p>}
          {p.stages.length > 0 ? <div className="table-card"><table className="xd-table"><thead><tr><th scope="col">{tr("Stage")}</th><th scope="col">{tr("Status")}</th><th scope="col">{tr("Dates")}</th><th scope="col">{tr("Tasks done")}</th><th scope="col">{tr("Overdue")}</th></tr></thead>
            <tbody>{p.stages.map(s => <tr key={s.id}><td dir="auto"><b>{s.name}</b></td><td><span className="chip" style={{ "--c": STAGE_COLOR[s.status] }}>{stageStatus(s.status)}</span></td><td className="num">{dateRange(s.start_date, s.due_date) || "–"}</td><td className="num">{s.done}/{s.total}</td><td className={`num${s.overdue ? " is-late" : ""}`}>{s.overdue}</td></tr>)}</tbody></table></div>
            : <p className="camp-quiet">{tr("This project has no stages.")}</p>}
        </div>}
      </li>;
    })}</ul>}
    {editing && <StatusModal projectId={editing.id} projectName={editing.name} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
  </div>;
}
