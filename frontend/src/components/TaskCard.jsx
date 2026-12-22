import { tr, trVal } from "../i18n";
import { memo } from "react";
import { fmtDate } from "../App";
import Icon from "./Icon";
import { statusColor, prioColor, tint } from "../signals";
const STATUS_LABEL = { new: "New", open: "Open", in_progress: "In Progress", done: "Done" };
const PRIO_LABEL = { low: "Low", medium: "Medium", high: "High", critical: "Critical" };
function isOverdue(due_date, status) {
  if (!due_date || status === "done") return false;
  return new Date(due_date) < new Date(new Date().toDateString());
}
// Memoized: BoardView re-renders on every live-sync poll tick (every ~6s),
// but ProjectView's reconcileTasks() keeps the same `task` object reference
// for any task whose fields haven't actually changed since the last poll.
// Combined with that, memo() here means an unchanged card skips
// re-rendering entirely instead of redrawing the whole board every tick.
// Passing `onEdit` (a stable setState reference from ProjectView) rather
// than a freshly-bound `onClick` arrow is what makes this actually work —
// see the call site in BoardView.
function TaskCard({
  task,
  onEdit
}) {
  const pc = prioColor(task.priority);
  const sc = statusColor(task.status);
  const overdue = isOverdue(task.due_date, task.status);

  // A real <button>: reachable with Tab, opens with Enter/Space; hover, focus
  // and press are styled in index.css (.task-card). The priority tab sits on
  // the inline-start edge, so it mirrors in RTL.
  const statusLabel = trVal("status", task.status, STATUS_LABEL[task.status] || task.status);
  const prioLabel = trVal("prio", task.priority, PRIO_LABEL[task.priority] || task.priority);
  return <button type="button" onClick={() => onEdit(task)} className={`task-card${overdue ? " is-overdue" : ""}`} style={{
    "--prio": pc
  }}>
      <span className="task-card-title">
        {task.title}
        {task.is_collaborator && <span className="chip chip-quiet">{tr("Collaborating")}</span>}
      </span>

      {/* Description — rendered as HTML (bold/italic/lists), clamped to 2
          lines. Stripped-tag preview would lose the formatting the field
          is for; the clamp keeps a card-sized excerpt regardless. */}
      {task.description && <span className="task-card-desc" dangerouslySetInnerHTML={{
      __html: task.description
    }} />}

      <span className="task-card-meta">
        <span className="chip" style={{
        "--c": sc
      }}>{statusLabel}</span>
        <span className="chip chip-line" style={{
        "--c": pc
      }}>{prioLabel}</span>
        {task.subtask_count > 0 && <span className="chip chip-quiet num" title={tr("Subtasks done")}>
            <Icon name="subtasks" size={11} /> {task.subtask_done || 0}/{task.subtask_count}
          </span>}
        {task.assignee_name && <span className="task-card-who">
            <span className="avatar" aria-hidden="true" style={{
          "--c": `hsl(${task.assignee_id * 67 % 360},50%,38%)`
        }}>{task.assignee_name[0].toUpperCase()}</span>
            <span>{task.assignee_name.split(" ")[0]}</span>
          </span>}
      </span>

      {task.due_date && <span className={`task-card-due num${overdue ? " is-late" : ""}`}>
          <Icon name={overdue ? "bell-ring" : "calendar"} size={12} />
          {fmtDate(task.due_date)}
          {overdue && <span>{tr("Overdue")}</span>}
        </span>}
    </button>;
}
export default memo(TaskCard);
