import { tr } from "../i18n";
import Icon from "./Icon";
import { SIG } from "../signals";

// Recursive AND/OR condition-tree editor. `node` is either a group
// ({op:"AND"|"OR", conditions:[...]}) or a leaf ({field, op, value}).
// `meta` is the GET /api/automations/meta payload (fields/operators/triggers).
// `onChange(node)` replaces this node's subtree; `onRemove()` removes it
// from its parent (omitted at the root, which can't remove itself).
export default function ConditionBuilder({ node, meta, onChange, onRemove, depth = 0 }) {
  const isGroup = node && (node.op === "AND" || node.op === "OR");

  if (isGroup) {
    const children = node.conditions || [];
    const setChild = (i, next) => {
      const copy = children.slice();
      copy[i] = next;
      onChange({ ...node, conditions: copy });
    };
    const removeChild = (i) => {
      const copy = children.slice();
      copy.splice(i, 1);
      onChange({ ...node, conditions: copy });
    };
    const addLeaf = () => {
      const firstField = Object.keys(meta.fields)[0];
      onChange({ ...node, conditions: [...children, { field: firstField, op: "eq", value: "" }] });
    };
    const addGroup = () => {
      onChange({ ...node, conditions: [...children, { op: "AND", conditions: [] }] });
    };

    return (
      <div style={{
        border: "1px solid var(--border-soft)", borderRadius: "var(--radius-lg)",
        padding: 12, background: depth % 2 ? "var(--bg-base)" : "var(--bg-surface)",
        display: "flex", flexDirection: "column", gap: 8,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="segmented" style={{ display: "inline-flex", border: "1px solid var(--border-soft)", borderRadius: 6, overflow: "hidden" }}>
            {["AND", "OR"].map(op => (
              <button key={op} type="button" onClick={() => onChange({ ...node, op })}
                style={{
                  padding: "4px 10px", fontSize: 12, fontWeight: 600, border: "none", cursor: "pointer",
                  background: node.op === op ? SIG.blue : "transparent",
                  color: node.op === op ? "#fff" : "var(--text-muted)",
                }}>
                {op === "AND" ? tr("All of") : tr("Any of")}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{tr("these conditions match:")}</span>
          <div style={{ flex: 1 }} />
          {onRemove && (
            <button type="button" onClick={onRemove} className="btn btn-ghost btn-sm" aria-label={tr("Remove group")}>
              <Icon name="trash" size={13} />
            </button>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingInlineStart: 16, borderInlineStart: "2px solid var(--border-soft)" }}>
          {children.length === 0 && (
            <div style={{ fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
              {tr("No conditions — this group always matches.")}
            </div>
          )}
          {children.map((child, i) => (
            <ConditionBuilder key={i} node={child} meta={meta} depth={depth + 1}
              onChange={(next) => setChild(i, next)} onRemove={() => removeChild(i)} />
          ))}
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={addLeaf} className="btn btn-ghost btn-sm">
            <Icon name="plus" size={13} /> {tr("Add condition")}
          </button>
          <button type="button" onClick={addGroup} className="btn btn-ghost btn-sm">
            <Icon name="plus" size={13} /> {tr("Add group")}
          </button>
        </div>
      </div>
    );
  }

  // --- leaf condition row ---
  const fieldDef = meta.fields[node.field] || { type: "text", label: node.field };
  const ops = meta.operators[fieldDef.type] || meta.operators.text;

  const valueInput = () => {
    if (fieldDef.type === "enum") {
      const options = fieldDef.source === "statuses" ? meta.statuses
        : fieldDef.source === "projects" ? meta.projects
        : (fieldDef.values || []).map(v => ({ value: v, label: v }));
      const isMulti = node.op === "in" || node.op === "not_in";
      if (isMulti) {
        const selected = Array.isArray(node.value) ? node.value : [];
        return (
          <select multiple className="input" style={{ minHeight: 64 }} value={selected}
            onChange={e => onChange({ ...node, value: Array.from(e.target.selectedOptions, o => o.value) })}>
            {options.map(o => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
          </select>
        );
      }
      return (
        <select className="input" value={node.value ?? ""} onChange={e => onChange({ ...node, value: e.target.value })}>
          <option value="">{tr("Select…")}</option>
          {options.map(o => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
        </select>
      );
    }
    if (fieldDef.type === "user") {
      const isMulti = node.op === "in";
      const selected = isMulti ? (Array.isArray(node.value) ? node.value : []) : node.value ?? "";
      return (
        <select className="input" multiple={isMulti} value={selected}
          onChange={e => onChange({ ...node, value: isMulti ? Array.from(e.target.selectedOptions, o => o.value) : e.target.value })}>
          {!isMulti && <option value="">{tr("Select…")}</option>}
          {(meta.users || []).map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
      );
    }
    if (fieldDef.type === "number") {
      return <input type="number" className="input" value={node.value ?? ""} onChange={e => onChange({ ...node, value: Number(e.target.value) })} />;
    }
    return <input type="text" className="input" value={node.value ?? ""} onChange={e => onChange({ ...node, value: e.target.value })} />;
  };

  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <select className="input" style={{ width: 150 }} value={node.field}
        onChange={e => onChange({ field: e.target.value, op: "eq", value: "" })}>
        {Object.entries(meta.fields).map(([key, def]) => (
          <option key={key} value={key}>{tr(def.label)}</option>
        ))}
      </select>
      <select className="input" style={{ width: 140 }} value={node.op}
        onChange={e => onChange({ ...node, op: e.target.value })}>
        {ops.map(([val, label]) => <option key={val} value={val}>{tr(label)}</option>)}
      </select>
      <div style={{ flex: 1, minWidth: 140 }}>{valueInput()}</div>
      <button type="button" onClick={onRemove} className="btn btn-ghost btn-sm" aria-label={tr("Remove condition")}>
        <Icon name="x" size={13} />
      </button>
    </div>
  );
}
