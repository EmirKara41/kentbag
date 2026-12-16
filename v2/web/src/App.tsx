import { useCallback, useEffect, useState } from "react";
import { BarChart3, ClipboardList, LayoutDashboard, MapPin, Megaphone, ScrollText, Siren, Users, Wrench } from "lucide-react";
import { api, session, type Me } from "./api.ts";
import { Login } from "./Login.tsx";
import { CenterPage } from "./center/CenterPage.tsx";
import { InstitutionPage } from "./institution/InstitutionPage.tsx";
import { AnnouncementsPage } from "./pages/AnnouncementsPage.tsx";
import { PeoplePage } from "./pages/PeoplePage.tsx";
import { ReportsPage } from "./pages/ReportsPage.tsx";
import { MapPage } from "./pages/MapPage.tsx";
import { IncidentsPage } from "./pages/IncidentsPage.tsx";
import { SummaryPage } from "./pages/SummaryPage.tsx";
import { AuditPage } from "./pages/AuditPage.tsx";
import { MaintenancePage } from "./pages/MaintenancePage.tsx";
import { ResetPassword } from "./pages/ResetPassword.tsx";
import { institutions, type InstitutionId } from "@kentbag/shared";

/** Grouped by when they are used: the day's work, planning ahead, running the organisation. */
const tabGroups = [
  {
    label: "Günlük iş",
    tabs: [
      { hash: "#ozet", label: "Özet", icon: LayoutDashboard },
      { hash: "", label: "Talepler", icon: ClipboardList },
      { hash: "#harita", label: "Harita", icon: MapPin },
      { hash: "#ariza", label: "Büyük arıza", icon: Siren },
    ],
  },
  {
    label: "Planlama",
    tabs: [
      { hash: "#bakim", label: "Bakım", icon: Wrench },
      { hash: "#duyurular", label: "Duyurular", icon: Megaphone },
    ],
  },
  {
    label: "Yönetim",
    tabs: [
      { hash: "#personel", label: "Personel", icon: Users },
      { hash: "#raporlar", label: "Raporlar", icon: BarChart3 },
      { hash: "#kayit", label: "Kayıtlar", icon: ScrollText },
    ],
  },
];
const tabs = tabGroups.flatMap((g) => g.tabs);

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

export function App() {
  if (location.pathname.startsWith("/sifre")) return <ResetPassword />;
  return <Panel />;
}

/** A signed-in account without panel rights: where its panel request stands, if it made one. */
function PanelWaiting() {
  const [app, setApp] = useState<{ status: "pending" | "approved" | "rejected"; roleLabel: string; institutionName: string | null; decisionNote: string | null } | null | undefined>(undefined);
  useEffect(() => {
    api<{ application: typeof app }>("/api/panel-applications/mine")
      .then((r) => setApp(r.application))
      .catch(() => setApp(null));
  }, []);
  if (app === undefined) return <p className="muted">Yükleniyor…</p>;
  if (!app)
    return (
      <>
        <h1>Bu hesap web paneline giremez</h1>
        <p>Vatandaş hesapları sorun bildirmek için KentBağ Android uygulamasını kullanır. Personelsen giriş ekranından “Hesap oluştur” ile başvur.</p>
      </>
    );
  const where = app.institutionName ?? app.roleLabel;
  if (app.status === "pending")
    return (
      <>
        <h1>Başvurun onay bekliyor</h1>
        <p>{where} hesabın için başvurun belediye merkezine ulaştı. Onaylandığında bu e-posta ve şifreyle yeniden giriş yap.</p>
      </>
    );
  if (app.status === "rejected")
    return (
      <>
        <h1>Başvurun onaylanmadı</h1>
        <p>{app.decisionNote ? `Belediye merkezinin notu: ${app.decisionNote}` : "Ayrıntı için belediye merkeziyle görüş."}</p>
      </>
    );
  return (
    <>
      <h1>Başvurun onaylandı</h1>
      <p>Panele girmek için çıkış yapıp yeniden giriş yap.</p>
    </>
  );
}

function Panel() {
  const hash = useHash();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(!!session.get());

  const load = useCallback(async () => {
    if (!session.get()) return setMe(null);
    setLoading(true);
    try {
      setMe(await api<Me>("/api/me"));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const out = () => setMe(null);
    window.addEventListener("kb:signed-out", out);
    return () => window.removeEventListener("kb:signed-out", out);
  }, [load]);

  const signOut = () => {
    session.clear();
    setMe(null);
  };

  if (loading) return <main className="center-screen muted">Yükleniyor…</main>;
  if (!me) return <Login onSignedIn={load} />;
  const staff = me.role === "center" || me.role === "institution";

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-row">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true" />
            KentBağ
            <span className="brand-scope">{me.role === "institution" ? institutions[me.institution as InstitutionId]?.name : "Oltu Belediyesi"}</span>
          </div>
          <div className="row account">
            <span className="who">{me.name}</span>
            <button className="link" onClick={signOut}>
              Çıkış yap
            </button>
          </div>
        </div>
        {staff && (
          <nav className="tabs" aria-label="Bölümler">
            {tabGroups.map((g) => (
              <div key={g.label} className="tab-group" role="group" aria-label={g.label}>
                {g.tabs.map((t) => (
                  <a key={t.hash} href={t.hash || "#"} aria-current={(hash === "#" ? "" : hash) === t.hash ? "page" : undefined}>
                    <t.icon size={17} aria-hidden="true" />{t.label}
                  </a>
                ))}
              </div>
            ))}
          </nav>
        )}
      </header>
      {staff && hash === "#duyurular" && (
        <AnnouncementsPage author={me.role === "center" ? "Oltu Belediyesi" : institutions[me.institution as InstitutionId]?.name ?? "Kurum"} />
      )}
      {staff && hash === "#personel" && <PeoplePage role={me.role as "center" | "institution"} institution={me.institution} />}
      {staff && hash === "#raporlar" && <ReportsPage role={me.role as "center" | "institution"} />}
      {staff && hash === "#harita" && <MapPage role={me.role as "center" | "institution"} />}
      {staff && hash === "#ozet" && <SummaryPage role={me.role as "center" | "institution"} />}
      {staff && hash === "#bakim" && <MaintenancePage role={me.role as "center" | "institution"} />}
      {staff && hash === "#kayit" && <AuditPage role={me.role as "center" | "institution"} />}
      {staff && hash === "#ariza" && <IncidentsPage role={me.role as "center" | "institution"} institution={me.institution} />}
      {me.role === "center" && !tabs.some((t) => t.hash && t.hash === hash) && <CenterPage />}
      {me.role === "institution" && !tabs.some((t) => t.hash && t.hash === hash) && <InstitutionPage institution={me.institution!} />}
      {(me.role === "crew" || me.role === "citizen") && (
        <main className="center-screen">
          <div className="panel stack narrow">
            {me.role === "citizen" ? (
              <PanelWaiting />
            ) : (
              <>
                <h1>Bu hesap web paneline giremez</h1>
                <p>Saha ekipleri işlerini KentBağ Ekip Android uygulamasından yürütür.</p>
              </>
            )}
            <button onClick={signOut}>Başka hesapla gir</button>
          </div>
        </main>
      )}
    </div>
  );
}
