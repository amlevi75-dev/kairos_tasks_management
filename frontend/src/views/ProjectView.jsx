import { tr, trVal } from "../i18n";
import { useState, useEffect, useRef, useCallback, memo } from "react";
import GanttView from "../components/GanttView";
import { apiFetch, useAuth, fmtDate, isRTL, notifyProjectsChanged } from "../App";
import TaskCard from "../components/TaskCard";
import TrashPanel from "../components/TrashPanel";
import FieldBuilder from "../components/FieldBuilder";
import ProjectActionsModal from "./ProjectActionsModal";
import InlineEdit from "../components/InlineEdit";
import CommentPopover from "../components/CommentPopover";
import { TasksFromText, useAI } from "../components/ai";
import AttachmentPopover from "../components/AttachmentPopover";
import CollaboratorPopover from "../components/CollaboratorPopover";
import DependencyPopover from "../components/DependencyPopover";
import DescriptionPopover from "../components/DescriptionPopover";
import { SIG, tint, PRIO_COLORS, STATUS_COLORS, prioColor, statusColor } from "../signals";
import DateInput from "../components/DateInput";
import { CampaignTabs, CampaignOverview, StageHeader, StageSide, CampaignFiles, CampaignAnalysis } from "./Campaign";
import { StagesModal, StatusModal, STAGE_COLOR } from "../components/campaignShared";
import Icon from "../components/Icon";
const STATUSES = [{
  key: "new",
  label: "New",
  color: SIG.slate
}, {
  key: "open",
  label: "Open",
  color: SIG.blue
}, {
  key: "in_progress",
  label: "In Progress",
  color: SIG.amber
}, {
  key: "done",
  label: "Done",
  color: SIG.green
}];
// List-type custom fields store plain option text, no colour. Each option takes
// a signal colour from its position in the field's option list, so the same
// option always draws the same chip.
const OPTION_COLORS = [SIG.blue, SIG.green, SIG.amber, SIG.violet, SIG.red, SIG.slate];
const optionColor = (opts, value) => {
  const i = opts.indexOf(value);
  return i < 0 ? SIG.slate : OPTION_COLORS[i % OPTION_COLORS.length];
};
const PRIO_LABELS = { low: "Low", medium: "Medium", high: "High", critical: "Critical" };
const COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#f97316", "#ec4899"];

// Native `title` tooltips can't render HTML, so description (now rich text)
// needs its tags stripped before use as a plain-text preview there.
function stripHtml(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  return div.textContent || div.innerText || "";
}
export default function ProjectView({
  projectId,
  tab: tabParam,
  taskId,
  navigate
}) {
  const {
    user
  } = useAuth();
  const [project, setProject] = useState(null);
  const [tasks, setTasks] = useState([]); // parent tasks only
  const [subtaskMap, setSubtaskMap] = useState({}); // parentId → [subtasks]
  const [view, setView] = useState("list"); // list is the default view
  const [groupBy, setGroupBy] = useState("status"); // list view grouping
  const [composing, setComposing] = useState(false); // "+ Task" asked the list to open its add row
  const [focus, setFocus] = useState(null); // { id } of the task whose row the list should show
  const [filterStatus, setFilterStatus] = useState("");
  const [filterAssignee, setFilterAssignee] = useState("");
  const [members, setMembers] = useState([]);
  const [showSettings, setShowSettings] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const ai = useAI(); // null while the AI server is off or away
  const [showFromText, setShowFromText] = useState(false);
  // A refused move (e.g. dragging a blocked task to Done) is explained here.
  const [notice, setNotice] = useState("");
  const [categories, setCategories] = useState([]);
  const [filterCategory, setFilterCategory] = useState("");
  const [dependencies, setDependencies] = useState([]);
  const [fieldFilters, setFieldFilters] = useState({}); // { field_id: value }
  const [hideDone, setHideDone] = useState(false);
  const [savedViews, setSavedViews] = useState([]);
  const [activeViewId, setActiveViewId] = useState(null);
  // Campaign projects only: stages with their counts, status note, health.
  const [campaign, setCampaign] = useState(null);
  const [campaignModal, setCampaignModal] = useState(null); // "stages" | "status"
  const isCampaign = project?.project_type === "campaign";
  const loadCampaign = () => apiFetch(`/campaigns/${projectId}`).then(c => c.id === Number(projectId) && setCampaign(c)).catch(e => setNotice(e.message));
  const [customFields, setCustomFields] = useState([]);
  const [fieldValues, setFieldValues] = useState({});
  const buildSubtaskMap = allTasks => {
    const map = {};
    allTasks.forEach(t => {
      if (t.parent_task_id) {
        if (!map[t.parent_task_id]) map[t.parent_task_id] = [];
        map[t.parent_task_id].push(t);
      }
    });
    return map;
  };
  // Tracks the last flat (parent+subtask) task list fetched from the
  // server, keyed by id, so the poll can tell "actually changed" from
  // "freshly deserialized but identical" and reuse the old object
  // reference for the latter. Plain overwrite (setTasks(freshArray))
  // gives every task a new object identity on every tick even when
  // nothing changed, which means React.memo on TaskCard/list rows can't
  // skip re-rendering them — identity looks different even though the
  // values aren't. This also needs to survive across renders, hence a ref
  // rather than state.
  const prevAllTasksRef = useRef({});
  const shallowEqualTask = (a, b) => {
    const keys = Object.keys(a).length >= Object.keys(b).length ? Object.keys(a) : Object.keys(b);
    for (const k of keys) {
      if (a[k] === b[k]) continue;
      // Collaborators arrive as a new array every time: compare what's in it.
      if (k !== "collaborators" || JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
    }
    return true;
  };
  // Reuses the previous object for any task whose fields are unchanged
  // since the last fetch, so a memoized row only re-renders when its own
  // data actually changed — not just because the array around it was
  // replaced. Also updates prevAllTasksRef for the next call.
  const reconcileTasks = allTasks => {
    const prevById = prevAllTasksRef.current;
    const nextById = {};
    const merged = allTasks.map(t => {
      const prev = prevById[t.id];
      const kept = prev && shallowEqualTask(prev, t) ? prev : t;
      nextById[t.id] = kept;
      return kept;
    });
    prevAllTasksRef.current = nextById;
    return merged;
  };
  const load = async () => {
    try {
      const [p, parentTasks, allTasks] = await Promise.all([apiFetch(`/projects/${projectId}`), apiFetch(`/tasks?project_id=${projectId}&parent_only=true`), apiFetch(`/tasks?project_id=${projectId}&parent_only=false`)]);
      setProject(p);
      setMembers(p.members || []);
      if (p.project_type === "campaign") loadCampaign();
      const mergedAll = reconcileTasks(allTasks);
      const mergedById = {};
      mergedAll.forEach(t => { mergedById[t.id] = t; });
      setTasks(parentTasks.map(t => mergedById[t.id] || t));
      apiFetch(`/projects/${projectId}/categories`).then(setCategories).catch(() => {});
      apiFetch(`/projects/${projectId}/views`).then(setSavedViews).catch(() => {});
      // Custom field definitions + every value in one bulk call (not per row)
      apiFetch(`/projects/${projectId}/fields`).then(setCustomFields).catch(() => {});
      apiFetch(`/tasks/field-values/bulk?project_id=${projectId}`).then(setFieldValues).catch(() => {});
      // Dependencies for Gantt arrows — one bulk call (backend:
      // GET /tasks/dependencies/bulk) instead of the old per-task
      // GET /tasks/{id}/dependencies fan-out, which was one HTTP round
      // trip and one DB connection checkout per task on every load.
      apiFetch(`/tasks/dependencies/bulk?project_id=${projectId}`).then(setDependencies).catch(() => {});
      setSubtaskMap(buildSubtaskMap(mergedAll));
    } catch {
      navigate({
        name: "dashboard",
        params: {}
      });
    }
  };
  useEffect(() => {
    setCampaign(null);
    load();
  }, [projectId]);
  // Stage counts follow the tasks: any change the list makes or the poll
  // brings in refreshes them, grouped so a burst of edits asks once.
  useEffect(() => {
    if (!isCampaign) return;
    const t = setTimeout(loadCampaign, 400);
    return () => clearTimeout(t);
  }, [tasks, subtaskMap, isCampaign]);

  // Keeps the board/list in sync with changes an automation rule makes
  // elsewhere (set_status/set_priority/create_task/add_comment, ...)
  // without the user refreshing the page. Unlike load(), a failure here
  // never navigates away — it's a background tick, not the initial load.
  //
  // This is safe to just overwrite state with: every row (board card, list
  // row, InlineEdit cell) is keyed by task id, so React reconciles props
  // onto the same DOM/component instances rather than remounting — no
  // scroll jump, no dropped drag state. InlineEdit itself only re-syncs
  // its draft from props while NOT actively being edited (see
  // InlineEdit.jsx), so a cell the user has open for editing is untouched
  // even if its server value changes underneath. reconcileTasks() on top
  // of that means a task with no actual change keeps its old object
  // reference too, so TaskCard/list rows wrapped in React.memo skip
  // re-rendering it entirely instead of redrawing the whole board/list
  // every tick. The interval is jittered (±500ms) rather than a fixed
  // 6000ms so tabs opened around the same time don't poll in lockstep.
  useEffect(() => {
    const intervalId = setInterval(() => {
      Promise.all([apiFetch(`/tasks?project_id=${projectId}&parent_only=true`), apiFetch(`/tasks?project_id=${projectId}&parent_only=false`), apiFetch(`/tasks/field-values/bulk?project_id=${projectId}`), apiFetch(`/tasks/dependencies/bulk?project_id=${projectId}`)]).then(([parentTasks, allTasks, fv, deps]) => {
        const mergedAll = reconcileTasks(allTasks);
        const mergedById = {};
        mergedAll.forEach(t => { mergedById[t.id] = t; });
        setTasks(parentTasks.map(t => mergedById[t.id] || t));
        setSubtaskMap(buildSubtaskMap(mergedAll));
        setFieldValues(fv);
        setDependencies(deps);
      }).catch(() => {});
    }, 6000 + Math.floor(Math.random() * 1000) - 500);
    return () => clearInterval(intervalId);
  }, [projectId]);
  const tab = isCampaign ? tabParam || (taskId ? "all" : "overview") : null;
  const setTab = next => navigate({ name: "project", params: { projectId, tab: next === "overview" ? undefined : next } });
  const activeStage = tab && campaign?.stages.find(s => `s${s.id}` === tab) || null;
  // Tabs that show tasks through the board, list and Gantt.
  const showsTasks = !isCampaign || !!activeStage || tab === "all";
  const filteredTasks = tasks.filter(t => {
    if (activeStage && t.stage_id !== activeStage.id) return false;
    if (hideDone && t.status === "done") return false;
    if (filterStatus && t.status !== filterStatus) return false;
    if (filterAssignee && String(t.assignee_id) !== filterAssignee) return false;
    if (filterCategory && String(t.category_id) !== filterCategory) return false;
    // Custom field filters. fieldValues is already loaded for the whole
    // project, so this needs no extra request.
    for (const [fid, want] of Object.entries(fieldFilters)) {
      if (!want) continue;
      const have = (fieldValues[String(t.id)] || {})[String(fid)];
      if (String(have ?? "") !== String(want)) return false;
    }
    return true;
  });
  const tasksByStatus = STATUSES.reduce((acc, s) => {
    acc[s.key] = filteredTasks.filter(t => t.status === s.key);
    return acc;
  }, {});
  // Tasks are managed in the list. The board, the Gantt and the campaign
  // overview send a click here; so does a link to one task.
  const clearFilters = () => {
    setFilterStatus("");
    setFilterAssignee("");
    setFilterCategory("");
    setFieldFilters({});
    setHideDone(false);
    setActiveViewId(null);
  };
  const showList = () => {
    setView("list");
    // Coming from a tab without tasks, the filters are out of sight.
    if (!showsTasks) {
      clearFilters();
      setTab("all");
    }
  };
  // One function for the life of the page, so the memoized cards that get it
  // don't redraw on every poll; the ref gives it the current state.
  const focusTaskRef = useRef(null);
  focusTaskRef.current = task => {
    showList();
    setFocus({ id: task.id });
  };
  const focusTask = useCallback(task => focusTaskRef.current(task), []);
  useEffect(() => {
    if (!taskId) return;
    clearFilters();
    setView("list");
    setFocus({ id: taskId });
  }, [projectId, taskId]);
  const startNewTask = () => {
    showList();
    setGroupBy("status"); // the first group is then "New", where a task starts
    setComposing(true);
  };
  const reloadDependencies = () => apiFetch(`/tasks/dependencies/bulk?project_id=${projectId}`).then(setDependencies).catch(() => {});
  const onDeleteTask = async task => {
    if (!confirm(`${tr("Delete this task?")}\n${task.title}`)) return;
    setNotice("");
    try {
      await apiFetch(`/tasks/${task.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setNotice(e.message || tr("Request failed"));
    }
  };

  // Inline edits patch local state rather than reloading the whole project,
  // so scroll position and collapsed groups are preserved. A status change
  // moves the row between groups naturally because grouping is derived.
  const onTaskChanged = (taskId, updated) => {
    const merge = arr => arr.map(t => t.id === taskId ? {
      ...t,
      ...updated
    } : t);
    setTasks(merge);
    setSubtaskMap(prev => {
      const next = {};
      for (const [pid, subs] of Object.entries(prev)) next[pid] = merge(subs);
      return next;
    });
  };

  // Create a task straight from the list, without opening the modal.
  // Rethrows so the row can surface the failure rather than silently closing.
  // Accepts whatever the group's preset carries (status, category_id, ...)
  // rather than a fixed shape — grouping by category previously dropped
  // category_id here because the old signature only knew about "status".
  // Saved views — a user's own preset of the filter controls above.
  const applyView = view => {
    const f = view.filters || {};
    setFilterStatus(f.filterStatus || "");
    setFilterAssignee(f.filterAssignee || "");
    setFilterCategory(f.filterCategory || "");
    setFieldFilters(f.fieldFilters || {});
    setHideDone(!!f.hideDone);
    if (f.groupBy) setGroupBy(f.groupBy);
    setActiveViewId(view.id);
  };
  const saveCurrentAsView = async name => {
    const filters = {
      filterStatus,
      filterAssignee,
      filterCategory,
      fieldFilters,
      hideDone,
      groupBy
    };
    const created = await apiFetch(`/projects/${projectId}/views`, {
      method: "POST",
      body: JSON.stringify({
        name,
        filters
      })
    });
    setSavedViews(prev => [...prev, created]);
    setActiveViewId(created.id);
    return created;
  };
  const deleteView = async viewId => {
    await apiFetch(`/projects/${projectId}/views/${viewId}`, {
      method: "DELETE"
    });
    setSavedViews(prev => prev.filter(v => v.id !== viewId));
    if (activeViewId === viewId) setActiveViewId(null);
  };
  const onQuickCreate = async ({
    title,
    ...rest
  }) => {
    const payload = {
      project_id: Number(projectId),
      title,
      ...(activeStage ? { stage_id: activeStage.id } : {}),
      ...rest
    };
    // The API only lets a light member create tasks assigned to themselves,
    // so fill that in rather than letting the request 403.
    if (project?.role === "light_member" && user?.id) payload.assignee_id = user.id;
    const created = await apiFetch("/tasks", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    setTasks(prev => [...prev, created]);
    return created;
  };

  // Create a subtask inline. Lands in subtaskMap so it renders indented under
  // its parent rather than as a top-level row.
  const onAddSubtask = async ({
    title,
    parent_task_id,
    project_id
  }) => {
    const created = await apiFetch("/tasks", {
      method: "POST",
      body: JSON.stringify({
        project_id: Number(project_id || projectId),
        title,
        parent_task_id,
        status: "new"
      })
    });
    setSubtaskMap(prev => ({
      ...prev,
      [parent_task_id]: [...(prev[parent_task_id] || []), created]
    }));
    // Keep the parent's subtask counters honest
    setTasks(prev => prev.map(t => t.id === parent_task_id ? {
      ...t,
      subtask_count: (t.subtask_count || 0) + 1
    } : t));
    return created;
  };

  // Posting a comment updates the badge count in place.
  const onCommentPosted = (taskId, newCount) => {
    const merge = arr => arr.map(t => t.id === taskId ? {
      ...t,
      comment_count: newCount
    } : t);
    setTasks(merge);
    setSubtaskMap(prev => {
      const next = {};
      for (const [pid, subs] of Object.entries(prev)) next[pid] = merge(subs);
      return next;
    });
  };
  const onFieldChanged = (taskId, fieldId, value) => {
    setFieldValues(prev => ({
      ...prev,
      [String(taskId)]: {
        ...(prev[String(taskId)] || {}),
        [String(fieldId)]: value
      }
    }));
  };
  // Dragging a card to another stage on the campaign overview.
  const onMoveToStage = async (task, stageId) => {
    setNotice("");
    onTaskChanged(task.id, { stage_id: stageId });
    try {
      onTaskChanged(task.id, await apiFetch(`/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ stage_id: stageId }) }));
    } catch (e) {
      setNotice(e.message || tr("Request failed"));
      load();
    }
  };
  const onDrop = async (taskId, newStatus, newPosition) => {
    setTasks(prev => prev.map(t => t.id === taskId ? {
      ...t,
      status: newStatus,
      position: newPosition
    } : t));
    setNotice("");
    try {
      await apiFetch(`/tasks/${taskId}/move`, {
        method: "POST",
        body: JSON.stringify({
          status: newStatus,
          position: newPosition
        })
      });
    } catch (e) {
      setNotice(e.message || tr("Request failed"));
      load();
    }
  };
  if (!project) return <div className="screen-loading" role="status" aria-live="polite">
      <span className="skeleton skeleton-title" />
      <span className="skeleton skeleton-bar" />
      <span className="sr-only">{tr("Loading\u2026")}</span>
    </div>;
  const isViewer = project.role === "viewer";
  // An archived project is locked: readable, not editable (the server refuses
  // writes too). Only the owner's unarchive / delete stay available.
  const isArchived = !!project.archived;
  const readOnly = isViewer || isArchived;
  const unarchive = async () => {
    setNotice("");
    try {
      await apiFetch(`/projects/${projectId}/unarchive`, {
        method: "POST"
      });
      setProject(p => ({
        ...p,
        archived: 0
      }));
      notifyProjectsChanged();
    } catch (e) {
      setNotice(e.message || tr("Request failed"));
    }
  };
  const isOwner = project.role === "owner";
  // Light members see only their own tasks — assignee/category filters are
  // meaningless for them, and the members list is not theirs to browse.
  const isLight = project.role === "light_member";
  const groupings = [["status", "Status"], ...(tab === "all" ? [["stage", "Stage"]] : []), ...(categories.length ? [["category", "Category"]] : [])];
  const effectiveGroup = groupings.some(([v]) => v === groupBy) ? groupBy : "status";
  return <div className="pv">

      {/* ── Header ── */}
      <header className="pv-head">
        <div className="pv-title-row">
          <div className="project-mark" aria-hidden="true" style={{
          "--c": project.color
        }}>
            {project.name[0].toUpperCase()}
          </div>
          <div className="pv-title-block">
            <div className="pv-title-line">
              <h1 className="pv-title">{project.name}</h1>
              {isOwner && <button onClick={() => setShowSettings(true)} title={tr("Rename / Settings")} aria-label={tr("Project settings")} className="icon-btn"><Icon name="edit" size={15} /></button>}
            </div>
            {project.description && <p dir="auto" className="pv-desc">{project.description}</p>}
          </div>

          <div className="pv-actions">
            {showsTasks && <div className="seg">
              {[["board", "board", "Board"], ["list", "list", "List"], ["gantt", "gantt", "Gantt"]].map(([v, icon, label]) => <button key={v} onClick={() => setView(v)} aria-pressed={view === v}><Icon name={icon} size={14} />{tr(label)}</button>)}
            </div>}
          {isOwner && <button className="btn btn-ghost btn-sm" onClick={() => setShowActions(true)} title={tr("Scheduled tasks & overdue alerts")}><Icon name="calendar" size={14} /> {tr("Actions")}</button>}
          <button className="btn btn-ghost btn-sm" onClick={() => navigate({
            name: "project-analytics",
            params: {
              projectId
            }
          })} title={tr("Analytics")}><Icon name="chart" size={14} /> {tr("Analytics")}</button>
            {!readOnly && ai && <button className="btn btn-ghost btn-sm" onClick={() => setShowFromText(true)}><Icon name="clipboard" size={14} /> {tr("Tasks from text")}</button>}
            {!readOnly && <button className="btn btn-primary btn-sm" onClick={startNewTask}><Icon name="plus" size={14} /> {tr("Task")}</button>}
            <button className="btn btn-ghost btn-sm" onClick={() => setShowTrash(true)} title={tr("Trash")} aria-label={tr("Trash")}><Icon name="trash" size={14} /></button>
          </div>
        </div>

        {isCampaign && campaign && <CampaignTabs campaign={campaign} tab={tab} onTab={setTab} />}

        {/* Filters */}
        {showsTasks && <div className="pv-filters">
          <select className="select" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
            <option value="">{tr("All Statuses")}</option>
            {STATUSES.map(s => <option key={s.key} value={s.key}>{trVal("status", s.key, s.label)}</option>)}
          </select>
          {!isLight && <select className="select" value={filterAssignee} onChange={e => setFilterAssignee(e.target.value)}>
              <option value="">{tr("All Assignees")}</option>
              {members.map(u => <option key={u.id} value={String(u.id)}>{u.display_name}</option>)}
            </select>}
          {categories.length > 0 && <select className="select" value={filterCategory} onChange={e => setFilterCategory(e.target.value)}>
              <option value="">{tr("All Categories")}</option>
              {categories.map(c => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
            </select>}
          {/* Custom field filters — only fields the owner marked filterable */}
          {customFields.filter(f => f.filterable == null || f.filterable).map(f => {
          const fid = String(f.field_id ?? f.id);
          const val = fieldFilters[fid] || "";
          const set = v => setFieldFilters(prev => {
            const next = {
              ...prev
            };
            if (v) next[fid] = v;else delete next[fid];
            return next;
          });
          let opts = [];
          if (f.field_type === "list") {
            try {
              opts = f.options ? JSON.parse(f.options) : [];
            } catch {
              opts = [];
            }
          }
          return f.field_type === "list" ? <select key={fid} className="select" value={val} onChange={e => set(e.target.value)}>
                <option value="">{tr("All")} {f.label}</option>
                {opts.map(o => <option key={o} value={o}>{o}</option>)}
              </select> : f.field_type === "date" ? <DateInput key={fid} value={val} aria-label={f.label} className="input input-filter" onChange={e => set(e.target.value)} style={{
            width: 150
          }} /> : <input key={fid} value={val} placeholder={f.label} onChange={e => set(e.target.value)} type={f.field_type === "number" ? "number" : "text"} className="input input-filter" style={{
            width: f.field_type === "date" ? 148 : 128
          }} />;
        })}
          {Object.keys(fieldFilters).length > 0 && <button onClick={() => setFieldFilters({})} className="link-btn">
              <Icon name="x" size={12} /> {tr("Clear field filters")}
            </button>}

          <label className="check">
            <input type="checkbox" checked={hideDone} onChange={e => setHideDone(e.target.checked)} />
            {tr("Hide Done")}
          </label>

          {view === "list" && <SavedViewsControl savedViews={savedViews} activeViewId={activeViewId} currentFilters={{
          filterStatus,
          filterAssignee,
          filterCategory,
          fieldFilters,
          hideDone,
          groupBy
        }} onApply={applyView} onSave={saveCurrentAsView} onDelete={deleteView} />}

          {view === "list" && groupings.length > 1 && <div className="pv-groupby">
              <span>{tr("Group by")}</span>
              <div className="seg">
                {groupings.map(([v, label]) => <button key={v} onClick={() => setGroupBy(v)} aria-pressed={effectiveGroup === v}>{tr(label)}</button>)}
              </div>
            </div>}
          <span className="pv-count num" aria-live="polite">
            {tr(filteredTasks.length === 1 ? "1 task" : "{n} tasks", { n: filteredTasks.length })}
          </span>
        </div>}
      </header>

      {isArchived && <div className="notice notice-locked" role="status">
          <Icon name="lock" size={16} />
          <span>{tr("This project is archived and locked. Unarchive it to make changes.")}</span>
          {isOwner && <button className="btn btn-ghost btn-sm" onClick={unarchive}><Icon name="archive" size={14} /> {tr("Unarchive")}</button>}
        </div>}
      {notice && <div className="notice" role="alert">
          <Icon name="blocked" size={16} />
          <span>{notice}</span>
          <button className="icon-btn" onClick={() => setNotice("")} aria-label={tr("Close")}><Icon name="x" size={14} /></button>
        </div>}

      {/* ── Content ── */}
      <div className="pv-body">
        {isCampaign && campaign && tab === "overview" && <CampaignOverview campaign={campaign} tasks={tasks} isOwner={isOwner} canEdit={!readOnly} onTab={setTab} onEdit={focusTask} onMoveTask={onMoveToStage} onEditStages={() => setCampaignModal("stages")} onEditStatus={() => setCampaignModal("status")} />}
        {tab === "files" && !isLight && <CampaignFiles projectId={projectId} />}
        {tab === "analysis" && campaign && !isLight && <CampaignAnalysis projectId={projectId} stages={campaign.stages} onFull={() => navigate({ name: "project-analytics", params: { projectId } })} />}
        {isCampaign && campaign && !showsTasks && !["overview", "files", "analysis"].includes(tab) && <p className="xd-empty">{tr("This stage no longer exists.")}</p>}
        {activeStage && <StageHeader key={activeStage.id} stage={activeStage} isOwner={isOwner} canEdit={!readOnly} onChanged={loadCampaign} onEditStages={() => setCampaignModal("stages")} />}
        {showsTasks && <div className={activeStage ? "stage-body" : undefined}>
        {view === "board" ? <BoardView statuses={STATUSES} tasksByStatus={tasksByStatus} subtaskMap={subtaskMap} onEdit={focusTask} onDrop={onDrop} canDrag={!readOnly} /> : view === "gantt" ? <GanttView tasks={filteredTasks} subtaskMap={subtaskMap} dependencies={dependencies} onEdit={focusTask} /> : <ListView statuses={STATUSES} tasksByStatus={tasksByStatus} subtaskMap={subtaskMap} members={members} categories={categories} customFields={customFields} fieldValues={fieldValues} canEdit={!readOnly} projectId={projectId} onTaskChanged={onTaskChanged} onFieldChanged={onFieldChanged} onCommentPosted={onCommentPosted} onQuickCreate={onQuickCreate} groupBy={effectiveGroup} stages={campaign?.stages} onAddSubtask={onAddSubtask} tasks={tasks} dependencies={dependencies} onDependenciesChanged={reloadDependencies} onDelete={onDeleteTask} focus={focus} onFocused={() => setFocus(null)} composing={composing} onComposed={() => setComposing(false)} />}
        {activeStage && <StageSide key={activeStage.id} projectId={projectId} stage={activeStage} isOwner={isOwner} canEdit={!readOnly} showFiles={!isLight} onChanged={loadCampaign} onTab={setTab} />}
        </div>}
      </div>

      {/* ── Modals ── */}
      {showFromText && <TasksFromText projectId={projectId} members={members} isLight={isLight} maxChars={ai?.max_chars ?? 5000} onCreate={onQuickCreate} onClose={() => setShowFromText(false)} />}
      {campaignModal === "stages" && campaign && <StagesModal projectId={projectId} stages={campaign.stages} members={members} onClose={() => setCampaignModal(null)} onSaved={() => {
      setCampaignModal(null);
      load();
    }} />}
      {campaignModal === "status" && <StatusModal projectId={projectId} projectName={project.name} onClose={() => setCampaignModal(null)} onSaved={() => {
      setCampaignModal(null);
      loadCampaign();
    }} />}
      {showActions && <ProjectActionsModal project={project} members={members} categories={categories} onClose={() => setShowActions(false)} />}

      {showSettings && <ProjectSettingsModal project={project} members={members} onClose={() => setShowSettings(false)} onSaved={u => {
      setProject(p => ({
        ...p,
        ...u
      }));
      setShowSettings(false);
      notifyProjectsChanged();
      load();
    }} onDeleted={() => {
      notifyProjectsChanged();
      navigate({
        name: "dashboard",
        params: {}
      });
    }} />}
      {showTrash && <TrashPanel projectId={projectId} isOwner={isOwner} onClose={() => setShowTrash(false)} onRestored={load} />}
    </div>;
}

// ── Project settings modal ────────────────────────────────────────────────────
function ProjectSettingsModal({
  project,
  members,
  onClose,
  onSaved,
  onDeleted
}) {
  const [form, setForm] = useState({
    name: project.name || "",
    description: project.description || "",
    color: project.color || "#3b82f6"
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [settingsTab, setSettingsTab] = useState("general");
  const [fields, setFields] = useState([]);
  const [fieldsBusy, setFieldsBusy] = useState(false);
  const [cats, setCats] = useState([]);
  const [newCatName, setNewCatName] = useState("");
  const [catBusy, setCatBusy] = useState(false);
  useEffect(() => {
    apiFetch(`/projects/${project.id}/fields`).then(setFields).catch(() => {});
    apiFetch(`/projects/${project.id}/categories`).then(setCats).catch(() => {});
  }, [project.id]);
  const save = async () => {
    if (!form.name.trim()) {
      setError("Name required");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const u = await apiFetch(`/projects/${project.id}`, {
        method: "PATCH",
        body: JSON.stringify(form)
      });
      onSaved(u);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };
  const addCat = async () => {
    if (!newCatName.trim()) return;
    setCatBusy(true);
    try {
      const c = await apiFetch(`/projects/${project.id}/categories`, {
        method: "POST",
        body: JSON.stringify({
          name: newCatName.trim()
        })
      });
      setCats(prev => [...prev, c]);
      setNewCatName("");
    } catch (e) {
      setError(e.message);
    } finally {
      setCatBusy(false);
    }
  };
  const deleteCat = async catId => {
    await apiFetch(`/projects/${project.id}/categories/${catId}`, {
      method: "DELETE"
    });
    setCats(prev => prev.filter(c => c.id !== catId));
  };
  const saveFields = async () => {
    setFieldsBusy(true);
    setError("");
    try {
      const existing = await apiFetch(`/projects/${project.id}/fields`);
      const localIds = new Set(fields.filter(f => f.id).map(f => f.id));
      for (const f of existing) {
        if (!localIds.has(f.id)) await apiFetch(`/projects/${project.id}/fields/${f.id}`, {
          method: "DELETE"
        }).catch(() => {});
      }
      for (const [i, f] of fields.entries()) {
        if (!f.label?.trim()) continue;
        // filterable must be sent explicitly — the checkbox's off state (0)
        // is a real value, not "unset"; omitting the key here is exactly
        // what made unchecking it revert on save.
        const payload = {
          label: f.label,
          field_type: f.field_type,
          options: f.options || null,
          required: f.required || 0,
          position: i,
          filterable: f.filterable == null ? 1 : f.filterable ? 1 : 0
        };
        if (f.id) {
          await apiFetch(`/projects/${project.id}/fields/${f.id}`, {
            method: "PATCH",
            body: JSON.stringify(payload)
          }).catch(() => {});
        } else {
          await apiFetch(`/projects/${project.id}/fields`, {
            method: "POST",
            body: JSON.stringify(payload)
          }).catch(() => {});
        }
      }
      const updated = await apiFetch(`/projects/${project.id}/fields`);
      setFields(updated);
    } catch (e) {
      setError(e.message);
    } finally {
      setFieldsBusy(false);
    }
  };
  const archiveProject = async () => {
    const action = project.archived ? "unarchive" : "archive";
    if (!confirm(tr('{action} "{name}"?', { action: action === "archive" ? tr("Archive") : tr("Unarchive"), name: project.name }))) return;
    await apiFetch(`/projects/${project.id}/${action}`, {
      method: "POST"
    });
    onSaved({
      archived: project.archived ? 0 : 1
    });
  };
  const del = async () => {
    if (!confirm(tr('Delete "{name}" and ALL its tasks?', { name: project.name }))) return;
    await apiFetch(`/projects/${project.id}`, {
      method: "DELETE"
    });
    onDeleted();
  };
  return <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{
      maxWidth: 580
    }}>
        <div className="modal-header">
              <h2 className="modal-title">{tr("Project Settings \u2014")} {project.name}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={tr("Close")}><Icon name="x" size={16} /></button>
        </div>

        <div role="tablist" style={{
        display: "flex",
        borderBottom: "1px solid var(--border)",
        padding: "0 24px"
      }}>
          {[["general", "settings", "General"], ["fields", "edit", "Custom Fields"], ["categories", "circle", "Categories"]].map(([t, icon, label]) => <button key={t} role="tab" aria-selected={settingsTab === t} onClick={() => setSettingsTab(t)} style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "10px 14px",
          border: "none",
          background: "transparent",
          color: settingsTab === t ? "var(--accent-text)" : "var(--text-muted)",
          borderBottom: settingsTab === t ? "2px solid var(--accent-text)" : "2px solid transparent",
          fontSize: 13,
          fontWeight: 500,
          cursor: "pointer",
          whiteSpace: "nowrap"
        }}><Icon name={icon} size={14} />{label}</button>)}
        </div>

        {settingsTab === "general" && <div className="modal-body">
            <div className="form-group"><label className="form-label">{tr("Project Name")}</label>
              <input className="input" value={form.name} onChange={e => setForm(f => ({
            ...f,
            name: e.target.value
          }))} /></div>
            <div className="form-group"><label className="form-label">{tr("Description")}</label>
              <textarea className="input" rows={2} value={form.description} onChange={e => setForm(f => ({
            ...f,
            description: e.target.value
          }))} /></div>
            <div className="form-group"><label className="form-label">{tr("Color")}</label>
              <div style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap"
          }}>
                {COLORS.map(c => <button key={c} type="button" aria-label={`Color ${c}`} aria-pressed={form.color === c} onClick={() => setForm(f => ({
              ...f,
              color: c
            }))} style={{
              width: 28,
              height: 28,
              borderRadius: "50%",
              background: c,
              border: "none",
              outline: form.color === c ? "3px solid var(--text-primary)" : "none",
              outlineOffset: 2,
              cursor: "pointer"
            }} />)}
              </div></div>
            {error && <div style={{
          color: SIG.red,
          fontSize: 13,
          background: "rgba(239,68,68,0.1)",
          padding: "8px 12px",
          borderRadius: 6
        }}>{error}</div>}
            <div style={{
          borderTop: "1px solid var(--border)",
          paddingTop: 14
        }}>
              <p style={{
            fontSize: 12,
            color: "var(--text-muted)",
            fontWeight: 600,
            marginBottom: 8
          }}>{tr("Project Actions")}</p>
              <div style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap"
          }}>
                <button className="btn btn-ghost btn-sm" onClick={archiveProject} style={{
              borderColor: SIG.amber,
              color: SIG.amber
            }}>
                  <Icon name="archive" size={14} /> {project.archived ? tr("Unarchive Project") : tr("Archive Project")}
                </button>
                <button className="btn btn-danger btn-sm" onClick={del}>{tr("Delete Project")}</button>
              </div>
              {project.archived && <p style={{
            fontSize: 11,
            color: "var(--text-muted)",
            marginTop: 8
          }}>{tr("This project is archived. Unarchive to resume work.")}</p>}
            </div>
          </div>}

        {settingsTab === "categories" && <div className="modal-body">
            <p style={{
          fontSize: 12,
          color: "var(--text-muted)",
          marginBottom: 10
        }}>
              {tr("Categories appear as a dropdown on every task in this project.")}
            </p>
            <div style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          marginBottom: 12
        }}>
              {cats.map(c => <div key={c.id} style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 12px",
            background: "var(--bg-elevated)",
            borderRadius: 7,
            border: "1px solid var(--border)"
          }}>
                  <div style={{
              width: 10,
              height: 10,
              borderRadius: "50%",
              background: c.color || SIG.slate,
              flexShrink: 0
            }} />
                  <span style={{
              fontSize: 13,
              flex: 1
            }}>{c.name}</span>
                  <button onClick={() => deleteCat(c.id)} aria-label={`Delete category ${c.name}`} style={{
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              display: "inline-flex"
            }}><Icon name="x" size={14} /></button>
                </div>)}
              {cats.length === 0 && <div style={{
            fontSize: 12,
            color: "var(--text-muted)",
            textAlign: "center",
            padding: "10px 0"
          }}>{tr("No categories yet")}</div>}
            </div>
            <div style={{
          display: "flex",
          gap: 8
        }}>
              <input className="input" placeholder={tr("New category name\u2026")} value={newCatName} onChange={e => setNewCatName(e.target.value)} onKeyDown={e => e.key === "Enter" && addCat()} style={{
            flex: 1,
            fontSize: 13
          }} />
              <button className="btn btn-primary btn-sm" onClick={addCat} disabled={catBusy || !newCatName.trim()}>{tr("Add")}</button>
            </div>
            {error && <div style={{
          color: SIG.red,
          fontSize: 13,
          marginTop: 8
        }}>{error}</div>}
          </div>}

        {settingsTab === "fields" && <div className="modal-body">
            <p style={{
          fontSize: 12,
          color: "var(--text-muted)",
          marginBottom: 10
        }}>
              {tr("These fields appear on every task in this project, below the standard fields.")}
            </p>
            <FieldBuilder fields={fields} onChange={setFields} />
            {error && <div style={{
          color: SIG.red,
          fontSize: 13,
          background: "rgba(239,68,68,0.1)",
          padding: "8px 12px",
          borderRadius: 6
        }}>{error}</div>}
          </div>}

        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          {settingsTab === "general" && <button className="btn btn-primary" onClick={save} disabled={loading}>{loading ? tr("Saving\u2026") : tr("Save Changes")}</button>}
          {settingsTab === "fields" && <button className="btn btn-primary" onClick={saveFields} disabled={fieldsBusy}>{fieldsBusy ? tr("Saving\u2026") : tr("Save Fields")}</button>}
        </div>
      </div>
    </div>;
}

// ── Board view — tasks with subtasks indented below ────────────────────────────
function BoardView({
  statuses,
  tasksByStatus,
  subtaskMap,
  onEdit,
  onDrop,
  canDrag = true
}) {
  const [dragging, setDragging] = useState(null);
  const [overCol, setOverCol] = useState(null);
  return <div className="board">
      {statuses.map(s => {
      const list = tasksByStatus[s.key] || [];
      return <section key={s.key} aria-label={trVal("status", s.key, s.label)} className={`lane${overCol === s.key ? " is-over" : ""}`} style={{
        "--c": s.color
      }} onDragOver={e => {
        e.preventDefault();
        setOverCol(s.key);
      }} onDrop={e => {
        e.preventDefault();
        if (dragging) {
          onDrop(dragging.taskId, s.key, list.length);
        }
        setDragging(null);
        setOverCol(null);
      }} onDragLeave={() => setOverCol(null)}>
          <header className="lane-head">
            <span className="lane-name">{trVal("status", s.key, s.label)}</span>
            <span className="lane-count num">{list.length}</span>
          </header>
          <div className="lane-body">
            {list.map(t => <div key={t.id} className="lane-item">
                {/* Parent task card — draggable */}
                <div draggable={canDrag} onDragStart={e => {
              setDragging({
                taskId: t.id
              });
              e.dataTransfer.effectAllowed = "move";
            }} onDragEnd={() => {
              setDragging(null);
              setOverCol(null);
            }} className={`lane-drag${canDrag ? "" : " is-locked"}${dragging?.taskId === t.id ? " is-dragging" : ""}`}>
                  <TaskCard task={t} onEdit={onEdit} />
                </div>
                {/* Subtasks — indented, not draggable */}
                {(subtaskMap[t.id] || []).map(sub => <div key={sub.id} className="lane-sub">
                    <SubtaskRow task={sub} onEdit={onEdit} />
                  </div>)}
              </div>)}
            {list.length === 0 && <div className="lane-empty">
                {overCol === s.key ? tr("Drop here") : tr("Empty")}
              </div>}
          </div>
        </section>;
    })}
    </div>;
}

// ── Subtask row (compact card) ─────────────────────────────────────────────────
// Memoized for the same reason as TaskCard above: `onEdit` is a stable
// reference, so a subtask whose fields are unchanged (same object
// reference, thanks to reconcileTasks()) skips re-rendering on each poll.
const SubtaskRow = memo(function SubtaskRow({
  task,
  onEdit
}) {
  const pc = prioColor(task.priority);
  const sc = statusColor(task.status);
  const done = task.status === "done";
  return <button type="button" onClick={() => onEdit(task)} className={`subtask-slip${done ? " is-done" : ""}`} style={{
    "--prio": pc
  }}>
      <Icon name="corner-right" size={12} className="subtask-slip-mark" />
      <span className="subtask-slip-title">{task.title}</span>
      <span className="chip" style={{
      "--c": sc
    }}>{trVal("status", task.status, STATUSES.find(x => x.key === task.status)?.label || task.status)}</span>
      {task.assignee_name && <span className="avatar avatar-sm" title={task.assignee_name} style={{
      "--c": `hsl(${task.assignee_id * 67 % 360},50%,38%)`
    }}>{task.assignee_name[0]}</span>}
    </button>;
});

const MAX_COL_WIDTH = 1200;

// ── List view — grouped by status, subtasks indented, cells editable ─────────
//
// Custom fields render as real columns alongside the base fields. Their
// definitions and values arrive from the parent (one bulk call for the whole
// project) rather than each row fetching its own — a 50-task list would
// otherwise fire 50 requests.
function ListView({
  statuses,
  tasksByStatus,
  subtaskMap,
  members = [],
  categories = [],
  customFields = [],
  fieldValues = {},
  canEdit = true,
  onTaskChanged,
  onFieldChanged,
  onCommentPosted,
  onQuickCreate,
  groupBy = "status",
  stages = [],
  onAddSubtask,
  projectId,
  tasks = [],
  dependencies = [],
  onDependenciesChanged,
  onDelete,
  focus,
  onFocused,
  composing,
  onComposed
}) {
  const [collapsed, setCollapsed] = useState({});
  // Every task of the project (not only the filtered ones), for naming and
  // choosing dependencies; and each task's links in both directions.
  const taskById = {};
  [...tasks, ...Object.values(subtaskMap).flat()].forEach(t => { taskById[t.id] = t; });
  const linksOf = {};
  dependencies.forEach(d => {
    (linksOf[d.task_id] ||= { out: [], into: [] }).out.push(d);
    (linksOf[d.depends_on_id] ||= { out: [], into: [] }).into.push(d);
  });
  const rowExtras = { stages, taskById, linksOf, onDependenciesChanged, onDelete, focus, onFocused };
  const toggle = key => setCollapsed(c => ({
    ...c,
    [key]: !c[key]
  }));

  // Groups are derived so the same rendering works for either dimension.
  // Each carries the field a quick-add row should preset, so a task created
  // inside a group lands in that group.
  const groups = groupBy === "stage" ? stages.map(st => ({
    key: `stage-${st.id}`,
    label: st.name,
    color: STAGE_COLOR[st.status],
    tasks: statuses.flatMap(s => tasksByStatus[s.key] || []).filter(t => t.stage_id === st.id),
    preset: {
      stage_id: st.id
    }
  })) : groupBy === "category" ? (() => {
    const all = statuses.flatMap(s => tasksByStatus[s.key] || []);
    const out = categories.map(cat => ({
      key: `cat-${cat.id}`,
      label: cat.name,
      color: cat.color || SIG.slate,
      tasks: all.filter(t => String(t.category_id) === String(cat.id)),
      preset: {
        category_id: cat.id
      }
    }));
    const none = all.filter(t => t.category_id == null);
    // Only show the catch-all when something is actually in it
    if (none.length) out.push({
      key: "cat-none",
      label: tr("Uncategorized"),
      color: SIG.slate,
      tasks: none,
      preset: {}
    });
    return out;
  })() : statuses.map(s => ({
    key: s.key,
    label: trVal("status", s.key, s.label),
    color: s.color,
    tasks: tasksByStatus[s.key] || [],
    preset: {
      status: s.key
    }
  }));

  // The row to show, or the add row, may sit in a collapsed group.
  const composeKey = canEdit ? groups[0]?.key : null;
  const focusTop = focus && (taskById[focus.id]?.parent_task_id || focus.id);
  const openKey = composing ? composeKey : focusTop && groups.find(g => g.tasks.some(t => t.id === focusTop))?.key;
  useEffect(() => {
    if (openKey) setCollapsed(c => c[openKey] ? { ...c, [openKey]: false } : c);
  }, [openKey]);

  // ── Columns ──────────────────────────────────────────────────────────────
  // Task is pinned first; every other column can be dragged to a new place
  // (or moved with Alt + arrow keys). The order is remembered per project in
  // this browser; columns added later (a new custom field) join at the end.
  const allCols = [{
    key: "task",
    label: tr("Task"),
    width: "var(--col-task, minmax(240px,2fr))",
    resize: { min: 160, initial: 240 },
    fixed: true
  }, {
    key: "description",
    label: tr("Description"),
    width: "var(--col-description, 160px)",
    resize: { min: 100, initial: 160 }
  }, {
    key: "status",
    label: tr("Status"),
    width: "112px"
  }, {
    key: "priority",
    label: tr("Priority"),
    width: "104px"
  }, {
    key: "assignee",
    label: tr("Assignee"),
    width: "132px"
  }, {
    key: "collaborators",
    label: tr("Collaborators"),
    width: "152px"
  }, {
    key: "dependencies",
    label: tr("Dependencies"),
    width: "168px"
  }, {
    key: "requester",
    label: tr("Requester"),
    width: "140px"
  }, {
    key: "start",
    label: tr("Start Date"),
    width: "124px"
  }, {
    key: "due",
    label: tr("Due Date"),
    width: "136px"
  }, ...(stages.length ? [{
    key: "stage",
    label: tr("Stage"),
    width: "128px"
  }] : []), ...(categories.length ? [{
    key: "category",
    label: tr("Category"),
    width: "128px"
  }] : []), ...customFields.map(f => ({
    key: `f:${f.field_id ?? f.id}`,
    label: f.label,
    width: "124px"
  })), {
    key: "comments",
    label: tr("Comments"),
    width: "124px"
  }, {
    key: "files",
    label: tr("Files"),
    width: "88px"
  }, {
    key: "created",
    label: tr("Created by"),
    width: "116px"
  }];
  const storageKey = `kairos_cols_${projectId}`;
  const [order, setOrder] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const hiddenKey = `kairos_cols_hidden_${projectId}`;
  const [hidden, setHidden] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(hiddenKey));
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const saveHidden = keys => {
    setHidden(keys);
    try {
      if (keys.length) localStorage.setItem(hiddenKey, JSON.stringify(keys));else localStorage.removeItem(hiddenKey);
    } catch {}
  };
  const toggleColumn = key => saveHidden(hidden.includes(key) ? hidden.filter(k => k !== key) : [...hidden, key]);
  const [colMenu, setColMenu] = useState(false);
  const colMenuRef = useRef(null);
  useEffect(() => {
    if (!colMenu) return;
    const onDown = e => {
      if (colMenuRef.current && !colMenuRef.current.contains(e.target)) setColMenu(false);
    };
    const onKey = e => {
      if (e.key === "Escape") setColMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [colMenu]);
  const byKey = Object.fromEntries(allCols.map(c => [c.key, c]));
  const movable = allCols.filter(c => !c.fixed).map(c => c.key);
  const orderedKeys = [...order.filter(k => movable.includes(k)), ...movable.filter(k => !order.includes(k))];
  // All movable columns in their order (the menu lists them all), then the
  // ones actually drawn: hidden columns drop out, Task always stays.
  const orderedCols = orderedKeys.map(k => byKey[k]);
  const columns = [...allCols.filter(c => c.fixed), ...orderedCols.filter(c => !hidden.includes(c.key))];
  const hiddenCount = orderedCols.filter(c => hidden.includes(c.key)).length;
  const gridCols = columns.map(c => c.width).join(" ");
  const saveOrder = keys => {
    setOrder(keys);
    try {
      if (keys.length) localStorage.setItem(storageKey, JSON.stringify(keys));else localStorage.removeItem(storageKey);
    } catch {}
  };
  const moveTo = (key, targetKey) => {
    if (key === targetKey) return;
    const next = orderedKeys.filter(k => k !== key);
    const at = next.indexOf(targetKey);
    // Dropping on a column after the dragged one lands after it, before → before.
    const after = orderedKeys.indexOf(key) < orderedKeys.indexOf(targetKey);
    next.splice(after ? at + 1 : at, 0, key);
    saveOrder(next);
  };
  const step = (key, delta) => {
    // Swap with the next visible column, so hidden ones never trap a move.
    const visible = orderedKeys.filter(k => !hidden.includes(k));
    const i = visible.indexOf(key);
    const neighbour = visible[i + delta];
    if (!neighbour) return;
    const next = [...orderedKeys];
    const a = next.indexOf(key),
      b = next.indexOf(neighbour);
    [next[a], next[b]] = [next[b], next[a]];
    saveOrder(next);
  };
  const [dragKey, setDragKey] = useState(null);
  const [overKey, setOverKey] = useState(null);
  // ── Column widths ──
  // Task and Description can be resized by dragging the end edge of their head
  // (or arrow keys on it; double-click resets). Widths are CSS variables on the
  // list, so a drag resizes every row without re-rendering them; the final
  // width is remembered per project in this browser.
  const widthKey = `kairos_cols_width_${projectId}`;
  const [widths, setWidths] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(widthKey)) || {};
      return Object.fromEntries(Object.entries(saved).filter(([, w]) => Number.isFinite(w)));
    } catch {
      return {};
    }
  });
  const groupsRef = useRef(null);
  const resizing = useRef(null);
  const saveWidth = (key, width) => {
    const next = { ...widths };
    if (width) next[key] = width;else delete next[key];
    setWidths(next);
    try {
      if (Object.keys(next).length) localStorage.setItem(widthKey, JSON.stringify(next));else localStorage.removeItem(widthKey);
    } catch {}
  };
  const clampWidth = (c, w) => Math.round(Math.min(MAX_COL_WIDTH, Math.max(c.resize.min, w)));
  // Dragging "outwards" widens, which is leftwards in Hebrew.
  const outward = () => document.documentElement.dir === "rtl" ? -1 : 1;
  const headWidth = e => e.currentTarget.parentElement.getBoundingClientRect().width;
  const endResize = () => {
    const r = resizing.current;
    resizing.current = null;
    if (r?.width) saveWidth(r.key, r.width);
  };
  const resizeHandle = c => <span className="col-resize" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={tr("Resize {name} column", { name: c.label })} aria-valuemin={c.resize.min} aria-valuemax={MAX_COL_WIDTH} aria-valuenow={widths[c.key] ?? c.resize.initial} title={tr("Drag to change the width, double-click to reset")} onPointerDown={e => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    resizing.current = { key: c.key, x: e.clientX, from: headWidth(e), width: null };
  }} onPointerMove={e => {
    const r = resizing.current;
    if (!r || e.clientX === r.x && !r.width) return;
    r.width = clampWidth(c, r.from + (e.clientX - r.x) * outward());
    groupsRef.current.style.setProperty(`--col-${c.key}`, `${r.width}px`);
  }} onPointerUp={endResize} onPointerCancel={endResize} onDoubleClick={() => saveWidth(c.key, null)} onKeyDown={e => {
    if (e.altKey || e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    saveWidth(c.key, clampWidth(c, headWidth(e) + (e.key === "ArrowRight" ? 16 : -16) * outward()));
  }} />;
  const reorderHint = tr("Drag to reorder columns, or use Alt and the arrow keys");
  const headerRow = <div className="group-cols" role="row" style={{
    gridTemplateColumns: gridCols
  }}>
      {columns.map(c => <div key={c.key} role="columnheader" className={`col-head${c.fixed ? " is-fixed" : ""}${dragKey === c.key ? " is-dragging" : ""}${overKey === c.key && dragKey !== c.key ? " is-over" : ""}`} draggable={!c.fixed} tabIndex={c.fixed ? undefined : 0} title={c.fixed ? c.label : `${c.label}. ${reorderHint}`} aria-description={c.fixed ? undefined : reorderHint} onDragStart={e => {
      // Pulling the resize edge must not pick the column up.
      if (resizing.current) {
        e.preventDefault();
        return;
      }
      setDragKey(c.key);
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", c.key);
    }} onDragOver={e => {
      if (dragKey && !c.fixed) {
        e.preventDefault();
        setOverKey(c.key);
      }
    }} onDragLeave={() => setOverKey(k => k === c.key ? null : k)} onDrop={e => {
      e.preventDefault();
      if (dragKey && !c.fixed) moveTo(dragKey, c.key);
      setDragKey(null);
      setOverKey(null);
    }} onDragEnd={() => {
      setDragKey(null);
      setOverKey(null);
    }} onKeyDown={e => {
      if (c.fixed || !e.altKey || e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      // "Forward" follows the reading direction, so it mirrors in Hebrew.
      const rtl = document.documentElement.dir === "rtl";
      step(c.key, e.key === "ArrowRight" !== rtl ? 1 : -1);
    }}>
          {!c.fixed && <Icon name="grip" size={12} className="col-grip" />}
          <span className="col-label">{c.label}</span>
          {c.resize && resizeHandle(c)}
        </div>)}
    </div>;
  return <div className="groups" ref={groupsRef} style={Object.fromEntries(Object.entries(widths).map(([k, w]) => [`--col-${k}`, `${w}px`]))}>
      <div className="groups-tools">
        {order.length > 0 && <button type="button" className="link-btn" onClick={() => saveOrder([])}>{tr("Reset column order")}</button>}
        <div className="col-menu" ref={colMenuRef}>
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={colMenu} aria-haspopup="true" onClick={() => setColMenu(v => !v)}>
            <Icon name="list" size={14} /> {tr("Columns")}
            {hiddenCount > 0 && <span className="chip chip-quiet num">{tr("{n} hidden", {
              n: hiddenCount
            })}</span>}
          </button>
          {colMenu && <div className="popover col-menu-pop" role="group" aria-label={tr("Columns")}>
              <p className="col-menu-title">{tr("Show columns")}</p>
              <label className="check is-disabled">
                <input type="checkbox" checked disabled /> {tr("Task")}
              </label>
              {orderedCols.map(c => <label key={c.key} className="check">
                  <input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => toggleColumn(c.key)} /> {c.label}
                </label>)}
              {hiddenCount > 0 && <button type="button" className="link-btn col-menu-all" onClick={() => saveHidden([])}>{tr("Show all")}</button>}
            </div>}
        </div>
      </div>
      {groups.map(s => {
      const list = s.tasks;
      const isCollapsed = collapsed[s.key];
      const totalWithSubs = list.reduce((n, t) => n + 1 + (subtaskMap[t.id] || []).length, 0);
      return <section key={s.key} className={`group${isCollapsed ? " is-collapsed" : ""}`} style={{
        "--c": s.color
      }}>
            {/* Zone header */}
            <button type="button" className="group-head" onClick={() => toggle(s.key)} aria-expanded={!isCollapsed}>
              <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} className={isCollapsed ? "icon-dir" : undefined} />
              <span className="group-name">{s.label}</span>
              <span className="group-count num">
                {list.length}{totalWithSubs > list.length ? ` + ${totalWithSubs - list.length} ${tr("sub")}` : ""}
              </span>
            </button>

            {!isCollapsed && <div className="group-scroll">
                <div className="group-table" role="table" aria-label={s.label}>
                  {headerRow}
                  {list.length === 0 && <div className="group-empty">{tr("No tasks")}</div>}
                  {list.map(t => <TaskRowGroup key={t.id} task={t} subtasks={subtaskMap[t.id] || []} gridCols={gridCols} columns={columns} members={members} categories={categories} customFields={customFields} fieldValues={fieldValues} canEdit={canEdit} onTaskChanged={onTaskChanged} onFieldChanged={onFieldChanged} onCommentPosted={onCommentPosted} onAddSubtask={onAddSubtask} {...rowExtras} />)}
                  {canEdit && !(groupBy === "status" && s.key === "done") && <QuickAddRow preset={s.preset} groupLabel={s.label} gridCols={gridCols} onCreate={onQuickCreate} autoOpen={composing && s.key === composeKey} onOpened={onComposed} />}
                </div>
              </div>}
          </section>;
    })}
    </div>;
}
function ListRow({
  task: t,
  indent,
  gridCols,
  columns = [],
  members = [],
  categories = [],
  customFields = [],
  fieldValues = {},
  canEdit = true,
  onTaskChanged,
  onFieldChanged,
  onCommentPosted,
  onAddSubtaskClick,
  subtaskCount = 0,
  subtasksExpanded = true,
  onToggleSubtasks,
  stages = [],
  taskById = {},
  linksOf = {},
  onDependenciesChanged,
  onDelete,
  focus,
  onFocused
}) {
  const rowRef = useRef(null);
  const wanted = focus?.id === t.id;
  useEffect(() => {
    const el = rowRef.current;
    if (!wanted || !el) return;
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
    // A short flash, so the eye finds the row.
    el.animate?.([{ boxShadow: "inset 0 0 0 100vmax color-mix(in oklab, var(--color-focus) 22%, transparent)" }, { boxShadow: "inset 0 0 0 100vmax transparent" }], { duration: 1800, easing: "ease-out" });
    onFocused?.();
  }, [wanted]);
  const description = stripHtml(t.description).trim();
  const pc = PRIO_COLORS[t.priority] || SIG.blue;
  const vals = fieldValues[String(t.id)] || {};

  // PATCH one task field. Throws on failure so InlineEdit can revert.
  const saveTask = async (field, value) => {
    const updated = await apiFetch(`/tasks/${t.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        [field]: value
      })
    });
    onTaskChanged?.(t.id, updated, field, value);
  };
  const saveField = async (fieldId, value) => {
    await apiFetch(`/tasks/${t.id}/field-values`, {
      method: "POST",
      body: JSON.stringify({
        field_id: Number(fieldId),
        value
      })
    });
    onFieldChanged?.(t.id, fieldId, value);
  };
  const overdue = t.due_date && t.status !== "done" && new Date(t.due_date) < new Date(new Date().toDateString());
  const titleRtl = isRTL(t.title);
  const cells = {
    // Only the title follows its own language (an English title in the Hebrew
    // UI reads left to right, and the other way round); every other cell is
    // centred.
    task: <div className="list-title" dir={titleRtl ? "rtl" : "ltr"}>
        {indent && <Icon name="corner-right" size={12} className="list-sub-mark icon-dir" />}
        {!indent && subtaskCount > 0 && <button onClick={e => {
        e.stopPropagation();
        onToggleSubtasks?.();
      }} title={subtasksExpanded ? tr(subtaskCount === 1 ? "Collapse 1 subtask" : "Collapse {n} subtasks", { n: subtaskCount }) : tr(subtaskCount === 1 ? "Expand 1 subtask" : "Expand {n} subtasks", { n: subtaskCount })} aria-expanded={subtasksExpanded} aria-label={subtasksExpanded ? tr("Collapse subtasks") : tr("Expand subtasks")} className={`row-toggle${subtasksExpanded ? " is-open" : ""}`}><Icon name="chevron-right" size={12} className="icon-dir" /></button>}
        {!indent && subtaskCount === 0 && <span className="row-toggle-space" />}

        {!indent && canEdit && onAddSubtaskClick && <button onClick={e => {
        e.stopPropagation();
        onAddSubtaskClick();
      }} title={tr("Add a subtask")} aria-label={tr("Add a subtask")} className="row-add-sub"><Icon name="plus" size={12} /></button>}
        <div className="list-title-text">
          <InlineEdit value={t.title} readOnly={!canEdit} onSave={v => saveTask("title", v)} title={t.title} rtl={titleRtl} align="start" render={v => <>
                <span className={`list-title-label${t.status === "done" ? " is-done" : ""}`}>{v}</span>
                {!indent && subtaskCount > 0 && <span className="chip chip-quiet num">{subtaskCount}</span>}
              </>} />
        </div>
        {canEdit && <button type="button" className="row-delete" onClick={() => onDelete?.(t)} title={tr("Delete")} aria-label={tr("Delete {name}", { name: t.title })}><Icon name="trash" size={13} /></button>}
      </div>,
    description: <DescriptionPopover value={t.description} preview={description} canEdit={canEdit} onSave={v => saveTask("description", v)} />,
    dependencies: <DependencyPopover taskId={t.id} links={linksOf[t.id]} taskById={taskById} canEdit={canEdit} onChanged={onDependenciesChanged} />,
    // A subtask follows its parent's stage; a task always has one.
    stage: indent ? <span className="cell-quiet">–</span> : <InlineEdit type="select" value={t.stage_id != null ? String(t.stage_id) : ""} readOnly={!canEdit} options={stages.map(s => ({
      value: String(s.id),
      label: s.name
    }))} onSave={async v => {
      if (v) await saveTask("stage_id", Number(v));
    }} render={() => stages.find(s => s.id === t.stage_id)?.name || <span className="cell-quiet">–</span>} />,
    status: <InlineEdit type="select" value={t.status} readOnly={!canEdit} options={STATUSES.map(s => ({
      value: s.key,
      label: trVal("status", s.key, s.label)
    }))} onSave={v => saveTask("status", v)} render={v => {
      const s = STATUSES.find(x => x.key === v);
      return <span className="cell-chip" style={{
        "--c": s?.color || SIG.slate
      }}>{trVal("status", v, s?.label || v)}</span>;
    }} />,
    priority: <InlineEdit type="select" value={t.priority} readOnly={!canEdit} options={["low", "medium", "high", "critical"].map(p => ({
      value: p,
      label: trVal("prio", p, PRIO_LABELS[p] || p)
    }))} onSave={v => saveTask("priority", v)} render={v => <span className="cell-chip cell-chip-line" style={{
      "--c": prioColor(v)
    }}>{trVal("prio", v, PRIO_LABELS[v] || v)}</span>} />,
    assignee: <InlineEdit type="select" value={t.assignee_id != null ? String(t.assignee_id) : ""} readOnly={!canEdit} placeholder={tr("Unassigned")} options={members.map(m => ({
      value: String(m.id),
      label: m.display_name
    }))} onSave={v => saveTask("assignee_id", v ? Number(v) : null)} render={() => t.assignee_name || <span className="cell-quiet">{tr("Unassigned")}</span>} />,
    collaborators: <CollaboratorPopover taskId={t.id} collaborators={t.collaborators} members={members} assigneeId={t.assignee_id} canEdit={canEdit} onChanged={(id, list) => onTaskChanged?.(id, { collaborators: list })} />,
    requester: <InlineEdit value={t.request_text ?? ""} readOnly={!canEdit} onSave={v => saveTask("request_text", v)} title={tr("Requester")} render={v => v || t.requester_name ? <span dir="auto">{v || t.requester_name}</span> : <span className="cell-quiet">–</span>} />,
    start: <InlineEdit type="date" value={t.start_date || ""} readOnly={!canEdit} onSave={v => saveTask("start_date", v)} render={v => v ? <span className="cell-date num">{fmtDate(v)}</span> : <span className="cell-quiet" aria-label={tr("No date")}>–</span>} />,
    due: <InlineEdit type="date" value={t.due_date || ""} readOnly={!canEdit} onSave={v => saveTask("due_date", v)} render={v => v ? <span className={`cell-date num${overdue ? " is-late" : ""}`}>
              {overdue && <Icon name="bell-ring" size={12} label={tr("Overdue")} />}{fmtDate(v)}
            </span> : <span className="cell-quiet" aria-label={tr("No date")}>–</span>} />,
    category: <InlineEdit type="select" value={t.category_id != null ? String(t.category_id) : ""} readOnly={!canEdit} options={categories.map(c => ({
      value: String(c.id),
      label: c.name
    }))} onSave={v => saveTask("category_id", v ? Number(v) : null)} render={() => t.category_name ? <span className="chip" style={{
      "--c": t.category_color || SIG.slate
    }}>
                {t.category_name}
              </span> : <span className="cell-quiet">–</span>} />,
    comments: <CommentPopover taskId={t.id} taskTitle={t.title} count={t.comment_count || 0} members={members} canComment={canEdit} onPosted={onCommentPosted} />,
    files: <AttachmentPopover taskId={t.id} count={t.attachment_count || 0} canEdit={canEdit} onCountChanged={(id, n) => onTaskChanged?.(id, { attachment_count: n })} />,
    created: <div className="cell-by">
        <div>{t.reporter_name || "–"}</div>
        <div className="num">{fmtDate(t.created_at)}</div>
      </div>
  };
  // Custom fields: one column each.
  customFields.forEach(f => {
    const fid = String(f.field_id ?? f.id);
    let opts = [];
    if (f.field_type === "list") {
      try {
        opts = f.options ? JSON.parse(f.options) : [];
      } catch {
        opts = [];
      }
    }
    cells[`f:${fid}`] = <InlineEdit type={f.field_type === "list" ? "select" : f.field_type === "date" ? "date" : f.field_type === "number" ? "number" : "text"} value={vals[fid] ?? ""} readOnly={!canEdit} options={opts.map(o => ({
      value: o,
      label: o
    }))} onSave={v => saveField(fid, v)} title={f.label} render={f.field_type === "date" ? v => v ? <span className="num">{fmtDate(v)}</span> : <span className="cell-quiet">–</span> : f.field_type === "list" ? v => v ? <span className="cell-chip cell-chip-line" style={{
      "--c": optionColor(opts, v)
    }}>{v}</span> : <span className="cell-quiet">–</span> : undefined} />;
  });
  // Focusable from code only: a link to this task moves focus here.
  return <div ref={rowRef} tabIndex={-1} className={`list-row${indent ? " is-sub" : ""}`} role="row" style={{
    gridTemplateColumns: gridCols,
    "--prio": pc
  }}>
      {columns.map(c => <div key={c.key} role="cell" className={`cell${c.key === "task" ? " cell-task" : ""}`}>{cells[c.key]}</div>)}
    </div>;
}

// ── Inline "add task" row ────────────────────────────────────────────────────
// Adds a task without opening the modal. Creates it in the status of whichever
// group the row sits in, so the new task lands where the user is looking.
// Enter creates and keeps the row open for a second entry; Escape closes it.
function QuickAddRow({
  preset = {},
  groupLabel,
  gridCols,
  onCreate,
  autoOpen = false,
  onOpened
}) {
  const [active, setActive] = useState(false);
  // "+ Task" in the page header opens this row.
  useEffect(() => {
    if (!autoOpen) return;
    setActive(true);
    inputRef.current?.focus();
    onOpened?.();
  }, [autoOpen]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef(null);
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active]);
  const submit = async () => {
    const t = title.trim();
    if (!t) {
      setActive(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onCreate({
        title: t,
        ...preset
      });
      setTitle("");
      inputRef.current?.focus(); // ready for the next one
    } catch (e) {
      setError(e.message || "Could not create task");
    } finally {
      setBusy(false);
    }
  };
  if (!active) {
    return <button type="button" className="quick-add" onClick={() => setActive(true)}>
        <Icon name="plus" size={14} />
        {tr("Add task to")} {groupLabel}
      </button>;
  }
  return <div className="composer">
      <div className="composer-row" style={{
      gridTemplateColumns: gridCols
    }}>
        <input ref={inputRef} className="input" placeholder={`New task in ${groupLabel}…`} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} onKeyDown={e => {
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setTitle("");
          setActive(false);
        }
      }} onBlur={() => {
        if (!title.trim() && !busy) setActive(false);
      }} />
        <div className="composer-actions">
          <button className="btn btn-primary btn-sm" onMouseDown={e => e.preventDefault()} onClick={submit} disabled={busy || !title.trim()}>
            {busy ? tr("Adding\u2026") : tr("Add")}
          </button>
          <button className="btn btn-ghost btn-sm" onMouseDown={e => e.preventDefault()} onClick={() => {
          setTitle("");
          setActive(false);
        }}>
            {tr("Cancel")}
          </button>
          <span className="composer-hint">
            {tr("Enter adds and stays open. Esc closes. Edit the other fields inline.")}
          </span>
        </div>
      </div>
      {error && <div className="composer-error" role="alert">{error}</div>}
    </div>;
}

// ── Parent row + its subtasks + an inline "add subtask" input ────────────────
// Keeps the open/closed state of the subtask composer local to the task, so
// opening one does not re-render or disturb the rest of the list.
function TaskRowGroup({
  task,
  subtasks,
  gridCols,
  columns,
  members,
  categories,
  customFields,
  fieldValues,
  canEdit,
  onTaskChanged,
  onFieldChanged,
  onCommentPosted,
  onAddSubtask,
  ...rowExtras
}) {
  const [adding, setAdding] = useState(false);
  // Expanded by default so existing behaviour is unchanged until a user
  // deliberately collapses a group.
  const [expanded, setExpanded] = useState(true);
  const focusId = rowExtras.focus?.id;
  useEffect(() => {
    if (focusId && subtasks.some(x => x.id === focusId)) setExpanded(true);
  }, [focusId]);
  return <div>
      <ListRow task={task} {...rowExtras} gridCols={gridCols} columns={columns} members={members} categories={categories} customFields={customFields} fieldValues={fieldValues} canEdit={canEdit} onTaskChanged={onTaskChanged} onFieldChanged={onFieldChanged} onCommentPosted={onCommentPosted} onAddSubtaskClick={() => setAdding(true)} subtaskCount={subtasks.length} subtasksExpanded={expanded} onToggleSubtasks={() => setExpanded(e => !e)} />

      {expanded && subtasks.map(sub => <ListRow key={sub.id} task={sub} {...rowExtras} indent gridCols={gridCols} columns={columns} members={members} categories={categories} customFields={customFields} fieldValues={fieldValues} canEdit={canEdit} onTaskChanged={onTaskChanged} onFieldChanged={onFieldChanged} onCommentPosted={onCommentPosted} />)}

      {adding && <SubtaskAddRow parent={task} gridCols={gridCols} onCreate={onAddSubtask} onClose={() => setAdding(false)} />}
    </div>;
}

// ── Inline subtask composer ──────────────────────────────────────────────────
function SubtaskAddRow({
  parent,
  gridCols,
  onCreate,
  onClose
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const submit = async () => {
    const t = title.trim();
    if (!t) {
      onClose();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onCreate({
        title: t,
        parent_task_id: parent.id,
        project_id: parent.project_id
      });
      setTitle("");
      inputRef.current?.focus(); // stay open for the next subtask
    } catch (e) {
      setError(e.message || "Could not create subtask");
    } finally {
      setBusy(false);
    }
  };
  return <div className="composer is-sub">
      <div className="composer-row" style={{
      gridTemplateColumns: gridCols
    }}>
        <div className="list-title">
          <Icon name="corner-right" size={12} className="list-sub-mark" />
          <input ref={inputRef} className="input" placeholder={`New subtask of "${parent.title}"…`} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} onKeyDown={e => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }} onBlur={() => {
          if (!title.trim() && !busy) onClose();
        }} />
        </div>
        <div className="composer-actions">
          <button className="btn btn-primary btn-sm" onMouseDown={e => e.preventDefault()} onClick={submit} disabled={busy || !title.trim()}>
            {busy ? tr("Adding\u2026") : tr("Add subtask")}
          </button>
          <button className="btn btn-ghost btn-sm" onMouseDown={e => e.preventDefault()} onClick={onClose}>{tr("Cancel")}</button>
          <span className="composer-hint">
            {tr("Enter adds and stays open. Esc closes.")}
          </span>
        </div>
      </div>
      {error && <div className="composer-error" role="alert">{error}</div>}
    </div>;
}

// ── Saved views control ──────────────────────────────────────────────────────
// A dropdown of the user's saved filter presets for this project, plus a
// "Save as…" flow to capture whatever the toolbar controls are currently set
// to. Personal to the user — not shared with the rest of the project.
function SavedViewsControl({
  savedViews,
  activeViewId,
  currentFilters,
  onApply,
  onSave,
  onDelete
}) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hasAnyFilter = currentFilters.filterStatus || currentFilters.filterAssignee || currentFilters.filterCategory || currentFilters.hideDone || Object.keys(currentFilters.fieldFilters || {}).length > 0;
  const submit = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError("");
    try {
      await onSave(n);
      setName("");
      setSaving(false);
    } catch (e) {
      setError(e.message || "Could not save view");
    } finally {
      setBusy(false);
    }
  };
  return <div className="views-control">
      {savedViews.length > 0 && <select className="select" value={activeViewId || ""} onChange={e => {
      const v = savedViews.find(x => String(x.id) === e.target.value);
      if (v) onApply(v);
    }}>
          <option value="">{tr("My Views\u2026")}</option>
          {savedViews.map(v => <option key={v.id} value={String(v.id)}>{v.name}</option>)}
        </select>}

      {activeViewId && <button onClick={() => onDelete(activeViewId)} title={tr("Delete this saved view")} aria-label={tr("Delete this saved view")} className="icon-btn">
          <Icon name="x" size={14} />
        </button>}

      {!saving ? <button onClick={() => setSaving(true)} disabled={!hasAnyFilter} title={hasAnyFilter ? "Save current filters as a view" : "Set some filters first"} className="btn btn-ghost btn-sm">
          <Icon name="star" size={14} /> {tr("Save view")}
        </button> : <div className="popover views-popover">
          <input className="input" placeholder={tr("View name\u2026")} autoFocus value={name} onChange={e => setName(e.target.value)} onKeyDown={e => {
        if (e.key === "Enter") submit();
        if (e.key === "Escape") setSaving(false);
      }} />
          {error && <div className="composer-error" role="alert">{error}</div>}
          <div className="views-popover-actions">
            <button className="btn btn-primary btn-sm" onClick={submit} disabled={busy || !name.trim()}>{busy ? tr("Saving\u2026") : tr("Save")}</button>
            <button className="btn btn-ghost btn-sm" onClick={() => {
          setSaving(false);
          setName("");
          setError("");
        }}>{tr("Cancel")}</button>
          </div>
        </div>}
    </div>;
}