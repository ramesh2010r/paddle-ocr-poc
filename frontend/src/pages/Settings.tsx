import ParamPanel from "../components/ParamPanel";
import type { BenchmarkSettings } from "../useSettings";

export default function Settings({ settings }: { settings: BenchmarkSettings }) {
  const { defs, layout, values, err, change, move, resetLayout, resetValues, cfgWarn, tstWarn } = settings;

  if (!defs) {
    return (
      <div className="page">
        {err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head row between wrap">
        <div>
          <h1>Settings</h1>
          <p className="muted small">
            Configure PaddleOCR options and benchmark testing parameters. Values are saved automatically for future runs.
          </p>
        </div>
        <a className="button" href="#/new">Back to New benchmark</a>
      </div>

      {err && <p className="error">{err}</p>}

      <div className="panels">
        <ParamPanel
          panelId="config"
          title="Configuration"
          description="How PaddleOCR is run. These settings change processing speed and accuracy."
          defs={defs.config}
          layout={layout}
          values={values.config}
          onChange={change("config")}
          onMove={move}
          onResetLayout={resetLayout("config")}
          onResetValues={resetValues("config")}
          warnings={cfgWarn}
        />
        <ParamPanel
          panelId="testing"
          title="Testing parameters"
          description="How the benchmark is executed and measured."
          defs={defs.testing}
          layout={layout}
          values={values.testing}
          onChange={change("testing")}
          onMove={move}
          onResetLayout={resetLayout("testing")}
          onResetValues={resetValues("testing")}
          warnings={tstWarn}
        />
      </div>
    </div>
  );
}
