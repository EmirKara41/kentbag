import { useCallback, useState } from "react";
import { api, type StaffRequestDetail } from "../api.ts";
import { usePolling } from "../components/hooks.ts";
import { RequestDrawer } from "../components/RequestDrawer.tsx";
import { NextStep } from "../components/NextStep.tsx";

type Block = { created: number; createdBefore: number; resolved: number; open: number; late: number; avgResolutionMinutes: number | null };
type Summary = {
  total: Block;
  byInstitution: (Block & { institution: string; name: string })[];
  slowest: { name: string; late: number; avgResolutionMinutes: number | null } | null;
  late: { id: string; reference: string; categoryName: string; institutionName: string; reason: string }[];
  lowRatings: { id: string; reference: string; rating: number; comment: string; institutionName: string | null }[];
  incidents: number;
  hotspot: { count: number; categoryName: string; categoryCount: number; sampleAddress: string | null } | null;
};

const duration = (m: number | null) => (m == null ? "–" : m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`);
function trend(now: number, before: number) {
  if (now === before) return "dünle aynı";
  return now > before ? `önceki 24 saatten ${now - before} fazla` : `önceki 24 saatten ${before - now} az`;
}

/** The morning page: what happened in the last 24 hours and what needs attention now. */
export function SummaryPage({ role }: { role: "center" | "institution" }) {
  const load = useCallback(() => api<Summary>("/api/staff/summary"), []);
  const { data: s, error, refresh } = usePolling(load, 60_000);
  const [open, setOpen] = useState<string | null>(null);
  const nextStep = (d: StaffRequestDetail, done: () => Promise<void>) => (
    <NextStep
      role={role}
      detail={d}
      refresh={async () => {
        await done();
        await refresh();
      }}
    />
  );
  return (
    <main className="page">
      <h1>Günün özeti</h1>
      {error && <p className="error">{error}</p>}
      {!s && !error && <p className="muted">Hazırlanıyor…</p>}
      {s && (
        <>
          <div className="tiles">
            <div className="tile">
              <span className="muted">Son 24 saatte gelen</span>
              <strong className="num">{s.total.created}</strong>
              <small>{trend(s.total.created, s.total.createdBefore)}</small>
            </div>
            <div className="tile">
              <span className="muted">Son 24 saatte çözülen</span>
              <strong className="num">{s.total.resolved}</strong>
              <small>ortalama çözüm (7 gün) {duration(s.total.avgResolutionMinutes)}</small>
            </div>
            <div className="tile">
              <span className="muted">Açık</span>
              <strong className="num">{s.total.open}</strong>
              <small>{s.incidents ? `${s.incidents} büyük arıza sürüyor` : "büyük arıza yok"}</small>
            </div>
            <div className={`tile ${s.total.late ? "alert" : ""}`}>
              <span className="muted">Şu an geciken</span>
              <strong className="num">{s.total.late}</strong>
              <small>{s.slowest ? `en çok ${s.slowest.name} (${s.slowest.late})` : "gecikme yok"}</small>
            </div>
          </div>
          {s.hotspot && (
            <p className="agent-note">
              Son 7 günde {s.hotspot.sampleAddress ? `${s.hotspot.sampleAddress} çevresinde` : "aynı bölgede"} {s.hotspot.categoryCount} {s.hotspot.categoryName.toLocaleLowerCase("tr")}{" "}
              bildirimi var. <a href="#harita">Haritada gör</a>
            </p>
          )}
          <div className="grid-2">
            <section className="stack">
              <h2>Gecikenler</h2>
              {!s.late.length && <p className="muted">Geciken iş yok.</p>}
              {s.late.map((l) => (
                <button key={l.id} className="late-row" onClick={() => setOpen(l.id)}>
                  <strong>
                    {l.categoryName} <span className="num muted">{l.reference}</span>
                  </strong>
                  <span>
                    {l.institutionName} · {l.reason}
                  </span>
                </button>
              ))}
            </section>
            <section className="stack">
              <h2>Memnun kalmayanlar (7 gün)</h2>
              {!s.lowRatings.length && <p className="muted">1 ya da 2 yıldız verilen iş yok.</p>}
              {s.lowRatings.map((l) => (
                <button key={l.id} className="late-row" onClick={() => setOpen(l.id)}>
                  <strong>
                    {"★".repeat(l.rating)} <span className="num muted">{l.reference}</span>
                  </strong>
                  <span>
                    {l.institutionName ?? ""}
                    {l.comment ? ` · “${l.comment}”` : ""}
                  </span>
                </button>
              ))}
            </section>
          </div>
          {role === "center" && s.byInstitution.length > 0 && (
            <section className="stack">
              <h2>Kurumlar</h2>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Kurum</th>
                      <th className="num">Gelen (24 sa)</th>
                      <th className="num">Çözülen (24 sa)</th>
                      <th className="num">Açık</th>
                      <th className="num">Geciken</th>
                      <th className="num">Ort. çözüm (7 gün)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.byInstitution.map((b) => (
                      <tr key={b.institution}>
                        <td>{b.name}</td>
                        <td className="num">{b.created}</td>
                        <td className="num">{b.resolved}</td>
                        <td className="num">{b.open}</td>
                        <td className="num">{b.late}</td>
                        <td className="num">{duration(b.avgResolutionMinutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
      {open && <RequestDrawer id={open} onClose={() => setOpen(null)} nextStep={nextStep} />}
    </main>
  );
}
