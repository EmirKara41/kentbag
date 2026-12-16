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
import { Plus, House, UserRound } from "lucide-react";

type View = { name: "home" } | { name: "report"; start?: ReportStart } | { name: "detail"; id: string } | { name: "settings" } | { name: "places" };

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [view, setView] = useState<View>({ name: "home" });

  const [authTarget, setAuthTarget] = useState<View | null>(null);
  const navigate = (target: View) => signedIn ? setView(target) : setAuthTarget(target);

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
    const out = () => { setView({ name: "home" }); setAuthTarget(null); setSignedIn(false); };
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
  if (!signedIn && authTarget) return <Login onBack={() => setAuthTarget(null)} onSignedIn={async () => {
    await check();
    setView(authTarget);
    setAuthTarget(null);
  }} />;

  const currentView = signedIn ? view : { name: "home" as const };
  const tabbed = currentView.name === "home" || currentView.name === "settings";
  return (
    <div className={`app ${tabbed ? "has-tabbar" : ""}`}>
      {currentView.name === "home" && (
        <Home key={String(signedIn)} signedIn={signedIn} onNearby={() => navigate({ name: "home" })} onReport={(start) => navigate({ name: "report", start })} onOpen={(id) => navigate({ name: "detail", id })} onSettings={() => navigate({ name: "settings" })} onPlaces={() => navigate({ name: "places" })} />
      )}
      {currentView.name === "report" && <Report start={currentView.start} onCancel={() => navigate({ name: "home" })} onSent={(id) => navigate({ name: "detail", id })} />}
      {currentView.name === "places" && <Places onBack={() => navigate({ name: "home" })} />}
      {currentView.name === "detail" && <RequestDetail id={currentView.id} onBack={() => navigate({ name: "home" })} />}
      {currentView.name === "settings" && (
        <Settings
          onBack={() => navigate({ name: "home" })}
          onPlaces={() => navigate({ name: "places" })}
          onSignOut={async () => {
            await session.clear();
            setSignedIn(false);
            setView({ name: "home" });
          }}
        />
      )}
      {tabbed && (
        <nav className="tabbar" aria-label="Ana bölümler">
          <button aria-current={currentView.name === "home" ? "page" : undefined} onClick={() => setView({ name: "home" })}>
            <House size={24} aria-hidden="true" />
            Ana sayfa
          </button>
          <button className="tab-report" onClick={() => navigate({ name: "report" })} aria-label="Sorun bildir">
            <Plus size={28} aria-hidden="true" />
          </button>
          <button aria-current={currentView.name === "settings" ? "page" : undefined} onClick={() => navigate({ name: "settings" })}>
            <UserRound size={24} aria-hidden="true" />
            Hesabım
          </button>
        </nav>
      )}
    </div>
  );
}
