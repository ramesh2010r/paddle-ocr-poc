import { useState } from "react";
import type { Group, Layout, ParamDef, Values } from "../types";
import { load, save } from "../format";

interface Props {
  panelId: string;
  title: string;
  description: string;
  defs: ParamDef[];
  layout: Layout;
  values: Values;
  onChange: (key: string, value: unknown) => void;
  onMove: (key: string, group: Group) => void;
  onResetLayout: () => void;
  onResetValues: () => void;
  warnings?: Record<string, string>;
}

function isChanged(def: ParamDef, v: unknown) {
  return v !== undefined && v !== def.default;
}

export default function ParamPanel(p: Props) {
  const storeKey = `ocrbench.showAdvanced.${p.panelId}`;
  const [showAdvanced, setShowAdvanced] = useState<boolean>(() => load(storeKey, false));
  const toggle = () => {
    setShowAdvanced((s) => {
      save(storeKey, !s);
      return !s;
    });
  };

  const general = p.defs.filter((d) => (p.layout[d.key] ?? d.default_group) === "general");
  const advanced = p.defs.filter((d) => (p.layout[d.key] ?? d.default_group) === "advanced");
  const advChanged = advanced.filter((d) => isChanged(d, p.values[d.key])).length;
  const layoutCustomised = p.defs.some((d) => (p.layout[d.key] ?? d.default_group) !== d.default_group);
  const anyChanged = p.defs.some((d) => isChanged(d, p.values[d.key]));

  return (
    <section className="card panel">
      <header className="panel-head">
        <div>
          <h2>{p.title}</h2>
          <p className="muted small">{p.description}</p>
        </div>
        <label className="switch" title="Show or hide this panel's advanced settings">
          <input type="checkbox" checked={showAdvanced} onChange={toggle} />
          <span className="track"><span className="thumb" /></span>
          <span>Show advanced</span>
        </label>
      </header>

      <GroupBlock
        {...p}
        title="General"
        group="general"
        defs={general}
        empty="No general settings. Move settings here from Advanced."
      />

      {showAdvanced ? (
        <GroupBlock
          {...p}
          title="Advanced"
          group="advanced"
          defs={advanced}
          empty="No advanced settings. Move settings here from General."
        />
      ) : (
        advanced.length > 0 && (
          <button className="hidden-note" onClick={toggle}>
            {advanced.length} advanced setting{advanced.length === 1 ? "" : "s"} hidden
            {advChanged > 0 && <strong> · {advChanged} changed from default</strong>}
            <span className="muted"> · they still apply · show</span>
          </button>
        )
      )}

      <footer className="panel-foot">
        <button className="link" disabled={!anyChanged} onClick={p.onResetValues}>Reset values to defaults</button>
        <button className="link" disabled={!layoutCustomised} onClick={p.onResetLayout}>Reset General/Advanced layout</button>
      </footer>
    </section>
  );
}

function GroupBlock(
  p: Props & { title: string; group: Group; defs: ParamDef[]; empty: string },
) {
  const other: Group = p.group === "general" ? "advanced" : "general";
  return (
    <div className={`group group-${p.group}`}>
      <h3 className="group-title">
        {p.title} <span className="muted">({p.defs.length})</span>
      </h3>
      {p.defs.length === 0 && <p className="muted small empty">{p.empty}</p>}
      <div className="param-grid">
        {p.defs.map((d) => (
          <ParamRow
            key={d.key}
            def={d}
            value={p.values[d.key] ?? d.default}
            warning={p.warnings?.[d.key]}
            onChange={(v) => p.onChange(d.key, v)}
            onMove={() => p.onMove(d.key, other)}
            moveLabel={other === "advanced" ? "Move to Advanced" : "Move to General"}
            moveIcon={other === "advanced" ? "↓" : "↑"}
          />
        ))}
      </div>
    </div>
  );
}

function ParamRow(props: {
  def: ParamDef;
  value: unknown;
  warning?: string;
  onChange: (v: unknown) => void;
  onMove: () => void;
  moveLabel: string;
  moveIcon: string;
}) {
  const { def, value } = props;
  const changed = isChanged(def, value);
  const id = `param-${def.key}`;
  return (
    <div className={`param ${changed ? "changed" : ""}`}>
      <div className="param-top">
        <label htmlFor={id} className="param-label">
          {def.label}
          {changed && <span className="dot" title={`Changed from default (${String(def.default)})`} />}
        </label>
        <div className="param-actions">
          {changed && (
            <button className="icon" title={`Reset to default (${String(def.default)})`} onClick={() => props.onChange(def.default)}>
              ↺
            </button>
          )}
          <button className="icon move" title={props.moveLabel} aria-label={props.moveLabel} onClick={props.onMove}>
            {props.moveIcon}
          </button>
        </div>
      </div>
      <Control id={id} def={def} value={value} onChange={props.onChange} />
      <p className="help">{def.help}</p>
      {props.warning && <p className="warn small">{props.warning}</p>}
    </div>
  );
}

function Control({ id, def, value, onChange }: { id: string; def: ParamDef; value: unknown; onChange: (v: unknown) => void }) {
  if (def.type === "bool") {
    return (
      <label className="switch compact">
        <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
        <span className="track"><span className="thumb" /></span>
        <span>{value ? "On" : "Off"}</span>
      </label>
    );
  }
  if (def.type === "select") {
    return (
      <select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)}>
        {def.options?.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  if (def.type === "text") {
    return <input id={id} type="text" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <input
      id={id}
      type="number"
      value={value === "" || value === null || value === undefined ? "" : String(value)}
      min={def.min}
      max={def.max}
      step={def.step ?? (def.type === "int" ? 1 : 0.01)}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === "") return onChange("");
        onChange(def.type === "int" ? parseInt(raw, 10) : parseFloat(raw));
      }}
    />
  );
}
