import { useEffect, useState } from "react";
import { api, download, type Report, type Summary } from "../api.ts";
import { DRAFT_KEY, type Draft } from "./MaintenancePage.tsx";
import { MonthlyReportBox, SurveyResults } from "./MonthlyParts.tsx";

/** Opens the maintenance form with this hotspot's place and kind filled in. */
function planAt(h: Report["hotspots"][number]) {
  const draft: Draft = { category: h.category, point: { lat: h.lat, lng: h.lng }, title: `${h.sampleAddress ?? "Bölge"} çevresinde kalıcı onarım` };
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  location.hash = "#bakim";
}

const ranges = [
  { days: 1, label: "Bugün" },
  { days: 7, label: "7 gün" },
  { days: 30, label: "30 gün" },
  { days: 90, label: "90 gün" },
];

const duration = (m: number | null) => (m == null ? "–" : m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`);
const percent = (p: number | null) => (p == null ? "–" : `%${p}`);
const rating = (s: Summary) => (s.avgRating == null ? "–" : `${s.avgRating.toLocaleString("tr-TR")} / 5`);

/** ▲ or ▼ against the previous period; green when it got better. */
function Change({ now, before, higherIsBetter = false }: { now: number | null; before: number | null; higherIsBetter?: boolean }) {
  if (now == null || before == null || now === before) return null;
  const up = now > before;
  const better = up === higherIsBetter;
  return (
    <span className={`change ${better ? "better" : "worse"}`} title={`Önceki dönem: ${before}`}>
      {up ? "▲" : "▼"}
    </span>
  );
}

function Tile({ label, value, note }: { label: string; value: string | number; note: string }) {
  return (
    <div className="tile">
      <span className="muted">{label}</span>
      <strong className="num">{value}</strong>
      <small>{note}</small>
    </div>
  );
}

function Rows({ rows, first }: { rows: (Summary & { name: string })[]; first: string }) {
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>{first}</th>
            <th className="num">Talep</th>
            <th className="num">Açık</th>
            <th className="num">Çözülen</th>
            <th className="num">Ort. varış</th>
            <th className="num">Ort. çözüm</th>
            <th className="num">Yeniden açılma</th>
            <th className="num">Memnuniyet</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td className="num">{r.total}</td>
              <td className="num">{r.open}</td>
              <td className="num">{r.resolved}</td>
              <td className="num">{duration(r.avgArrivalMinutes)}</td>
              <td className="num">{duration(r.avgResolutionMinutes)}</td>
              <td className="num">{percent(r.reopenRate)}</td>
              <td className="num">{rating(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportsPage({ role }: { role: "center" | "institution" }) {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setReport(null);
    api<Report>(`/api/staff/reports?days=${days}`)
      .then((r) => {
        setReport(r);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Rapor yüklenemedi."));
  }, [days]);

  async function csv() {
    try {
      await download(`/api/staff/reports.csv?days=${days}`, `kentbag-rapor-son-${days}-gun.csv`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "CSV indirilemedi.");
    }
  }

  const s = report?.summary;
  return (
    <main className="page">
      <div className="spread">
        <h1>Raporlar</h1>
        <div className="row">
          <div className="row" role="group" aria-label="Zaman aralığı">
            {ranges.map((r) => (
              <button key={r.days} aria-pressed={days === r.days} className={days === r.days ? "primary" : ""} onClick={() => setDays(r.days)}>
                {r.label}
              </button>
            ))}
          </div>
          <button onClick={() => void csv()}>CSV indir</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <MonthlyReportBox role={role} />
      {!report && !error && <p className="muted">Rapor hazırlanıyor…</p>}
      {s && (
        <>
          <div className="tiles">
            <Tile label="Talep" value={s.total} note={`${s.improvements} iyileştirme önerisi · ${s.merged} birleştirilen`} />
            <Tile label="Açık" value={s.open} note={role === "center" && report.unrouted ? `${report.unrouted} tanesi kurum bekliyor` : "henüz kapanmamış"} />
            <Tile label="Ortalama varış" value={duration(s.avgArrivalMinutes)} note="bildirimden ekibin sahaya varışına" />
            <Tile label="Ortalama çözüm" value={duration(s.avgResolutionMinutes)} note="bildirimden kapanışa (arızalar)" />
            <Tile label="Yeniden açılma" value={percent(s.reopenRate)} note="kapanıp vatandaşın yeniden açtığı" />
            <Tile label="Vatandaş memnuniyeti" value={rating(s)} note={s.ratingCount ? `${s.ratingCount} değerlendirme` : "henüz değerlendirme yok"} />
          </div>
          <section className="stack">
            <h2>Kurum karnesi</h2>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Kurum</th>
                    <th className="num">Puan</th>
                    <th className="num">Memnuniyet</th>
                    <th className="num">2 saatte varış</th>
                    <th className="num">Yeniden açılma</th>
                    <th className="num">Ort. çözüm</th>
                  </tr>
                </thead>
                <tbody>
                  {report.scorecard.map((k) => (
                    <tr key={k.institution}>
                      <td>{k.name}</td>
                      <td className="num">
                        <b>{k.score ?? "–"}</b> <Change now={k.score} before={k.previous.score} higherIsBetter />
                      </td>
                      <td className="num">
                        {rating(k)} <Change now={k.avgRating} before={k.previous.avgRating} higherIsBetter />
                      </td>
                      <td className="num">{percent(k.fastArrivalRate)}</td>
                      <td className="num">{percent(k.reopenRate)}</td>
                      <td className="num">
                        {duration(k.avgResolutionMinutes)} <Change now={k.avgResolutionMinutes} before={k.previous.avgResolutionMinutes} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small className="muted">
              Puan 100 üzerinden: %40 vatandaş memnuniyeti, %30 yeniden açılmayan işler, %30 iki saat içinde varış. Verisi olmayan kısım hesaba katılmaz. Oklar bir önceki
              aynı uzunluktaki dönemle kıyaslar.
            </small>
          </section>
          <section className="stack">
            <h2>Tekrar eden sorunlar</h2>
            {!report.hotspots.length && <p className="muted">Bu aralıkta aynı bölgede üç ya da daha fazla bildirim yok.</p>}
            <ul className="hotspot-list">
              {report.hotspots.map((h, i) => (
                <li key={i}>
                  {h.sampleAddress ? <b>{h.sampleAddress}</b> : <b>Aynı bölge</b>} çevresinde son {report.days} günde {h.categoryCount}{" "}
                  {h.categoryName.toLocaleLowerCase("tr")} bildirimi
                  {h.count > h.categoryCount ? ` (toplam ${h.count})` : ""}. <a href="#harita">Haritada gör</a>
                  {role === "center" && (
                    <>
                      {" · "}
                      <button className="link inline" onClick={() => planAt(h)}>
                        Bakım planla
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <small className="muted">Yaklaşık 250 m'lik bölgeler; katılan vatandaşlar da sayılır. Onarım ve yatırım planı için girdi olarak kullanılabilir.</small>
          </section>
          <SurveyResults />
          {role === "center" && (
            <section className="stack">
              <h2>Kurumlara göre</h2>
              <Rows rows={report.byInstitution} first="Kurum" />
            </section>
          )}
          <section className="stack">
            <h2>Kategorilere göre</h2>
            {report.byCategory.length ? <Rows rows={report.byCategory} first="Kategori" /> : <p className="muted">Bu aralıkta talep yok.</p>}
          </section>
        </>
      )}
    </main>
  );
}
