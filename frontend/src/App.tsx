import { useCallback, useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "./api";
import type { SystemInfo } from "./types";
import { useSettings } from "./useSettings";
import Datasets from "./pages/Datasets";
import NewRun from "./pages/NewRun";
import Runs from "./pages/Runs";
import RunDetail from "./pages/RunDetail";
import Settings from "./pages/Settings";

type Route =
  | { page: "datasets" }
  | { page: "new" }
  | { page: "runs" }
  | { page: "run"; id: string }
  | { page: "settings" };

function parseHash(): Route {
  const h = window.location.hash.replace(/^#\/?/, "");
  const [a, b] = h.split("/");
  if (a === "datasets") return { page: "datasets" };
  if (a === "settings") return { page: "settings" };
  if (a === "runs" && b) return { page: "run", id: decodeURIComponent(b) };
  if (a === "runs") return { page: "runs" };
  return { page: "new" };
}

export function navigate(path: string) {
  window.location.hash = `#/${path}`;
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  const [needLogin, setNeedLogin] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const settings = useSettings(sys, authed);

  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  useEffect(() => setUnauthorizedHandler(() => { setNeedLogin(true); setAuthed(false); }), []);

  const loadSys = useCallback(() => {
    setAuthed(true);
    api<SystemInfo>("/system").then(setSys).catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ required: boolean; ok: boolean }>("/auth").then((a) => {
      if (a.required && !a.ok) setNeedLogin(true);
      else loadSys();
    });
  }, [loadSys]);

  if (needLogin) return <Login onDone={() => { setNeedLogin(false); loadSys(); }} />;

  const tab = route.page === "run" ? "runs" : route.page;
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">OCR</span>
          <span>PaddleOCR Bench</span>
        </div>
        <nav>
          <a className={tab === "new" ? "active" : ""} href="#/new">New benchmark</a>
          <a className={tab === "datasets" ? "active" : ""} href="#/datasets">Datasets</a>
          <a className={tab === "runs" ? "active" : ""} href="#/runs">Results</a>
          <a className={tab === "settings" ? "active" : ""} href="#/settings">Settings</a>
        </nav>
        {sys && (
          <div className="machine muted small" title={sys.fingerprint.cpu_model}>
            {sys.fingerprint.host_label || sys.fingerprint.arch} · {sys.fingerprint.effective_cores} cores ·{" "}
            {(sys.fingerprint.effective_memory_bytes / 1024 ** 3).toFixed(1)} GB
          </div>
        )}
      </header>
      <main>
        {route.page === "datasets" && <Datasets sys={sys} />}
        {route.page === "new" && <NewRun sys={sys} settings={settings} />}
        {route.page === "runs" && <Runs />}
        {route.page === "run" && <RunDetail id={route.id} />}
        {route.page === "settings" && <Settings settings={settings} />}
      </main>
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  return (
    <div className="login">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api("/login", { body: { token } });
            onDone();
          } catch {
            setErr("That token is not valid.");
          }
        }}
      >
        <h2>Access token</h2>
        <p className="muted small">This server requires the ACCESS_TOKEN it was started with.</p>
        <input type="password" autoFocus value={token} onChange={(e) => setToken(e.target.value)} />
        {err && <p className="error small">{err}</p>}
        <button className="primary" type="submit">Continue</button>
      </form>
    </div>
  );
}
