import { tr, trVal } from "../i18n";
import { useState, useEffect } from "react";
import { apiFetch, useAuth, notifyProjectsChanged } from "../App";
import TaskModal from "../components/TaskModal";
import FieldBuilder from "../components/FieldBuilder";
import { SIG, tint, STATUS_COLORS, PRIO_COLORS } from "../signals";
import Icon from "../components/Icon";
import DateInput from "../components/DateInput";
import { StageEditor, newStage, stagePayload } from "../components/campaignShared";
const STATUS_LABEL = { new: "New", open: "Open", in_progress: "In Progress", done: "Done" };
const PRIO_LABEL = { low: "Low", medium: "Medium", high: "High", critical: "Critical" };
const ROLE_LABEL = { owner: "Owner", member: "Member", viewer: "Viewer", light_member: "Light member" };
export default function Dashboard({
  navigate
}) {
  const {
    user
  } = useAuth();
  const [projects, setProjects] = useState([]);
  const [archived, setArchived] = useState([]);
  const [showArchived, setShowArchived] = useState(false);
  const [myTasks, setMyTasks] = useState([]);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProj, setNewProj] = useState({
    name: "",
    description: "",
    color: "#3b82f6"
  });
  const [newProjFields, setNewProjFields] = useState([]);
  const [projType, setProjType] = useState("standard");
  const [camp, setCamp] = useState({ start_date: "", end_date: "", create_folder: true });
  const [stages, setStages] = useState(() => [newStage()]);
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    apiFetch("/projects").then(setProjects).catch(() => {});
    apiFetch("/projects/archived-list").then(setArchived).catch(() => {});
    apiFetch("/tasks/my/assigned").then(setMyTasks).catch(() => {});
  }, []);
  const createProject = async () => {
    if (!newProj.name.trim() || creating) return;
    const campaign = projType === "campaign";
    if (campaign && stages.some(s => !s.name.trim())) {
      setCreateError(tr("Every stage needs a name"));
      return;
    }
    setCreateError("");
    setCreating(true);
    let p;
    try {
      p = await apiFetch(campaign ? "/campaigns" : "/projects", {
        method: "POST",
        body: JSON.stringify(campaign ? { ...newProj, start_date: camp.start_date || null, end_date: camp.end_date || null, create_folder: camp.create_folder, stages: stagePayload(stages) } : newProj)
      });
    } catch (e) {
      setCreateError(e.message);
      return;
    } finally {
      setCreating(false);
    }
    // Save any custom field definitions
    for (const [i, f] of newProjFields.entries()) {
      if (!f.label.trim()) continue;
      await apiFetch(`/projects/${p.id}/fields`, {
        method: "POST",
        body: JSON.stringify({
          ...f,
          position: i
        })
      }).catch(() => {});
    }
    setProjects(ps => [p, ...ps]);
    notifyProjectsChanged();
    setShowNewProject(false);
    setNewProj({
      name: "",
      description: "",
      color: "#3b82f6"
    });
    setNewProjFields([]);
    if (campaign) {
      if (p.warning) alert(tr(p.warning));
      navigate({ name: "project", params: { projectId: p.id } });
    }
  };
  const statCounts = myTasks.reduce((acc, t) => {
    acc[t.status] = (acc[t.status] || 0) + 1;
    return acc;
  }, {});
  const firstName = user?.display_name?.split(" ")[0];
  const stats = [{
    label: "My Open Tasks",
    value: (statCounts.open || 0) + (statCounts.new || 0),
    color: SIG.blue
  }, {
    label: "In Progress",
    value: statCounts.in_progress || 0,
    color: SIG.amber
  }, {
    label: "Completed",
    value: statCounts.done || 0,
    color: SIG.green
  }, {
    label: "Projects",
    value: projects.length,
    color: SIG.violet
  }];
  return <div className="dash">
      {/* Welcome */}
      <header className="dash-head">
        <h1 className="dash-title">{tr("Good day,")} {firstName}</h1>
        <p className="dash-sub">{tr("Here's what's on your plate")}</p>
      </header>

      {/* Stats: one strip of figures, not four cards */}
      <dl className="ledger">
        {stats.map(s => <div key={s.label} className="ledger-cell" style={{
        "--c": s.color
      }}>
            <dt>{tr(s.label)}</dt>
            <dd className="num">{s.value}</dd>
          </div>)}
      </dl>

      <div className="dash-grid">
        {/* My Tasks */}
        <section className="dash-panel" aria-labelledby="dash-mine">
          <div className="dash-panel-head">
            <h2 id="dash-mine">{tr("My Assigned Tasks")}</h2>
            <button className="btn btn-ghost btn-sm" onClick={() => navigate({
            name: "mytasks",
            params: {}
          })}>{tr("View all")}</button>
          </div>
          <ul className="dash-list">
            {myTasks.slice(0, 6).map(t => <li key={t.id} className="dash-task">
                <span className="chip" style={{
              "--c": STATUS_COLORS[t.status]
            }}>{trVal("status", t.status, STATUS_LABEL[t.status] || t.status)}</span>
                <div className="dash-task-text">
                  <div className="dash-task-title" dir="auto">{t.title}</div>
                  <div className="dash-task-project">{t.project_name}</div>
                </div>
                <span className="chip chip-line" style={{
              "--c": PRIO_COLORS[t.priority]
            }}>
                  {trVal("prio", t.priority, PRIO_LABEL[t.priority] || t.priority)}
                </span>
              </li>)}
          </ul>
          {myTasks.length === 0 && <div className="empty">
              <Icon name="check-circle" size={22} />
              <p>{tr("No tasks assigned to you")}</p>
            </div>}
        </section>

        {/* Projects: active or archived, one switch */}
        <section className="dash-panel" aria-labelledby="dash-projects">
          <div className="dash-panel-head">
            <h2 id="dash-projects">{tr("Projects")}</h2>
            <div className="dash-panel-actions">
              <div className="seg" role="group" aria-label={tr("Projects")}>
                <button type="button" aria-pressed={!showArchived} onClick={() => setShowArchived(false)}>
                  {tr("Active")} <span className="num seg-count">{projects.length}</span>
                </button>
                <button type="button" aria-pressed={showArchived} onClick={() => setShowArchived(true)}>
                  <Icon name="archive" size={13} /> {tr("Archived")} <span className="num seg-count">{archived.length}</span>
                </button>
              </div>
              {!showArchived && <button className="btn btn-primary btn-sm" onClick={() => setShowNewProject(true)}>{tr("+ New")}</button>}
            </div>
          </div>

          {!showArchived && <>
              <div className="tiles">
                {projects.map(p => <button key={p.id} onClick={() => navigate({
              name: "project",
              params: {
                projectId: p.id
              }
            })} className="project-tile" style={{
              "--c": p.color
            }}>
                    <span className="project-mark" aria-hidden="true" style={{
                "--c": p.color
              }}>
                      {p.name[0].toUpperCase()}
                    </span>
                    <span className="project-tile-text">
                      <span className="project-tile-name" dir="auto">{p.name}</span>
                      <span className="project-tile-meta">{trVal("role", p.role, ROLE_LABEL[p.role] || p.role)}, {p.owner_name}</span>
                    </span>
                  </button>)}
              </div>
              {projects.length === 0 && <div className="empty">
                  <Icon name="board" size={22} />
                  <p>{tr("No projects yet")}</p>
                  <button className="btn btn-primary btn-sm" onClick={() => setShowNewProject(true)}>{tr("+ New")}</button>
                </div>}
            </>}

          {showArchived && <>
              <div className="tiles">
                {archived.map(p => <button key={p.id} onClick={() => navigate({
              name: "project",
              params: {
                projectId: p.id
              }
            })} className="project-tile is-archived">
                    <span className="project-mark" aria-hidden="true" style={{
                "--c": p.color
              }}>{p.name[0].toUpperCase()}</span>
                    <span className="project-tile-text">
                      <span className="project-tile-name" dir="auto">{p.name}</span>
                      <span className="project-tile-meta"><Icon name="lock" size={11} /> {tr("Read only")}</span>
                    </span>
                  </button>)}
              </div>
              {archived.length === 0 && <div className="empty">
                  <Icon name="archive" size={22} />
                  <p>{tr("No archived projects")}</p>
                </div>}
            </>}
        </section>
      </div>

      {/* New Project Modal */}
      {showNewProject && <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setShowNewProject(false)}>
          <div className="modal" style={{
        maxWidth: projType === "campaign" ? 820 : 600
      }}>
            <div className="modal-header">
              <h2 className="modal-title">{tr("New Project")}</h2>
              <button className="icon-btn" onClick={() => setShowNewProject(false)} aria-label={tr("Close")}><Icon name="x" size={16} /></button>
            </div>
            <div className="modal-body">
              <div className="type-pick" role="radiogroup" aria-label={tr("Project type")}>
                {[["standard", "Standard", "One task list."], ["campaign", "Campaign", "Stages, one after another or in parallel, each with its own tasks, folders and files."]].map(([v, l, d]) => <label key={v}>
                    <input type="radio" name="project-type" checked={projType === v} onChange={() => setProjType(v)} />
                    <span><strong>{tr(l)}</strong><small>{tr(d)}</small></span>
                  </label>)}
              </div>
              <div className="form-group">
                <label className="form-label">{tr("Project Name")}</label>
                <input className="input" placeholder={tr("e.g. IT Infrastructure 2025")} value={newProj.name} onChange={e => setNewProj(f => ({
              ...f,
              name: e.target.value
            }))} />
              </div>
              <div className="form-group">
                <label className="form-label">{tr("Description")}</label>
                <textarea className="input" rows={3} placeholder={tr("Optional description")} value={newProj.description} onChange={e => setNewProj(f => ({
              ...f,
              description: e.target.value
            }))} />
              </div>
              <div className="form-group">
                <label className="form-label">{tr("Color")}</label>
                <div style={{
              display: "flex",
              gap: 8
            }}>
                  {["#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#f97316"].map(c => <button key={c} onClick={() => setNewProj(f => ({
                ...f,
                color: c
              }))} style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                background: c,
                border: newProj.color === c ? "3px solid var(--color-ink)" : "2px solid transparent",
                cursor: "pointer"
              }} />)}
                </div>
              </div>
              {projType === "campaign" && <>
                  <div className="form-pair">
                    <div className="form-group"><label className="form-label">{tr("Start Date")}</label><DateInput value={camp.start_date} onChange={e => setCamp(c => ({ ...c, start_date: e.target.value }))} /></div>
                    <div className="form-group"><label className="form-label">{tr("End date")}</label><DateInput value={camp.end_date} onChange={e => setCamp(c => ({ ...c, end_date: e.target.value }))} /></div>
                  </div>
                  <StageEditor rows={stages} onChange={setStages} />
                  <label className="check"><input type="checkbox" checked={camp.create_folder} onChange={e => setCamp(c => ({ ...c, create_folder: e.target.checked }))} /> {tr("Create the project folder now, with a subfolder for each stage")}</label>
                </>}
              <div style={{
            borderTop: "1px solid var(--border)",
            paddingTop: 14
          }}>
                <div className="form-label" style={{
              marginBottom: 8
            }}>{tr("Custom Fields")} <span style={{
                fontSize: 10,
                color: "var(--text-muted)",
                fontWeight: 400,
                textTransform: "none",
                letterSpacing: 0
              }}>{tr("(optional \u2014 you can add more later)")}</span></div>
                <FieldBuilder fields={newProjFields} onChange={setNewProjFields} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowNewProject(false)}>{tr("Cancel")}</button>
              {createError && <span className="xd-error" role="alert">{createError}</span>}
              <button className="btn btn-primary" onClick={createProject} disabled={creating || !newProj.name.trim()}>{creating ? tr("Saving…") : tr("Create Project")}</button>
            </div>
          </div>
        </div>}
    </div>;
}