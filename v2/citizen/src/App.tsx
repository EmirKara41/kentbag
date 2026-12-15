import { useCallback, useEffect, useState } from "react";
import { api, session, signedOut } from "./app.ts";
import { Login } from "./screens/Login.tsx";
import { Home } from "./screens/Home.tsx";
import { Places } from "./screens/Places.tsx";
import type { ReportStart } from "./report.ts";
import { Report } from "./screens/Report.tsx";
import { RequestDetail } from "./screens/RequestDetail.tsx";
import { Settings } from "./screens/Settings.tsx";
import { enablePush } from "../../shared/client/native.ts";
import { Camera, House, Settings as SettingsIcon } from "lucide-react";

type View = { name: "home" } | { name: "report"; start?: ReportStart } | { name: "detail"; id: string } | { name: "settings" } | { name: "places" };

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [view, setView] = useState<View>({ name: "home" });

  const check = useCallback(async () => {
    if (!(await session.get())) return setSignedIn(false);
    try {
      const me = await api.call<{ role: string }>("/api/me");
      setSignedIn(me.role === "citizen");
      if (me.role !== "citizen") await session.clear();
    } catch {
      setSignedIn(false);
    }
  }, []);

  useEffect(() => {
    void check();
    const out = () => setSignedIn(false);
    signedOut.addEventListener("out", out);
    return () => signedOut.removeEventListener("out", out);
  }, [check]);

  useEffect(() => {
    if (!signedIn || localStorage.getItem("kb.push") === "off") return;
    void enablePush(
      (token) => void api.call("/api/push/token", { body: { token, enabled: true } }).then(() => localStorage.setItem("kb.push.token", token)),
      (id) => setView({ name: "detail", id }),
    ).catch(() => {});
  }, [signedIn]);

  if (signedIn === null) return <main className="splash muted">KentBağ açılıyor…</main>;
  if (!signedIn) return <Login onSignedIn={() => void check()} />;

  const tabbed = view.name === "home" || view.name === "settings";
  return (
    <div className={`app ${tabbed ? "has-tabbar" : ""}`}>
      {view.name === "home" && (
        <Home onReport={(start) => setView({ name: "report", start })} onOpen={(id) => setView({ name: "detail", id })} onSettings={() => setView({ name: "settings" })} onPlaces={() => setView({ name: "places" })} />
      )}
      {view.name === "report" && <Report start={view.start} onCancel={() => setView({ name: "home" })} onSent={(id) => setView({ name: "detail", id })} />}
      {view.name === "places" && <Places onBack={() => setView({ name: "home" })} />}
      {view.name === "detail" && <RequestDetail id={view.id} onBack={() => setView({ name: "home" })} />}
      {view.name === "settings" && (
        <Settings
          onBack={() => setView({ name: "home" })}
          onPlaces={() => setView({ name: "places" })}
          onSignOut={async () => {
            await session.clear();
            setSignedIn(false);
            setView({ name: "home" });
          }}
        />
      )}
      {tabbed && (
        <nav className="tabbar" aria-label="Ana bölümler">
          <button aria-current={view.name === "home" ? "page" : undefined} onClick={() => setView({ name: "home" })}>
            <House size={24} aria-hidden="true" />
            Ana sayfa
          </button>
          <button className="tab-report" onClick={() => setView({ name: "report" })} aria-label="Sorun bildir">
            <Camera size={28} aria-hidden="true" />
          </button>
          <button aria-current={view.name === "settings" ? "page" : undefined} onClick={() => setView({ name: "settings" })}>
            <SettingsIcon size={24} aria-hidden="true" />
            Ayarlar
          </button>
        </nav>
      )}
    </div>
  );
}
