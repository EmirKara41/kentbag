import { useEffect, useState } from "react";
import { api } from "../api.ts";

type SurveyMonth = { month: string; monthName: string; count: number; avg: number; lowShare: number; highShare: number };
type MonthlyReport = {
  month: string;
  monthName: string;
  scope: string;
  summary: { total: number; resolved: number; avgArrivalMinutes: number | null; avgResolutionMinutes: number | null; avgRating: number | null };
  previous: { total: number; resolved: number; score: number | null };
  score: number | null;
  survey: { count: number; avg: number | null };
  maintenance: { done: number; planned: number };
};

const duration = (m: number | null) => (m == null ? "–" : m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`);

/** Monthly citizen satisfaction: one row per month, comments without names. */
export function SurveyResults() {
  const [data, setData] = useState<{ months: SurveyMonth[]; comments: { month: string; rating: number; comment: string }[] } | null>(null);
  useEffect(() => {
    api<typeof data>("/api/staff/survey").then(setData, () => setData({ months: [], comments: [] }));
  }, []);
  if (!data) return null;
  return (
    <section className="stack">
      <h2>Aylık memnuniyet anketi</h2>
      <p className="muted">Vatandaş uygulamasında ayda bir kez sorulur: "Bu ay belediye hizmetlerinden ne kadar memnunsun?" Yanıtlar isimsizdir.</p>
      {!data.months.length ? (
        <p className="muted">Henüz yanıt yok. İlk yanıtlar bu ay gelmeye başlar.</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Ay</th>
                <th className="num">Yanıt</th>
                <th className="num">Ortalama</th>
                <th className="num">Memnun (4-5)</th>
                <th className="num">Memnun değil (1-2)</th>
              </tr>
            </thead>
            <tbody>
              {data.months.map((m) => (
                <tr key={m.month}>
                  <td>{m.monthName}</td>
                  <td className="num">{m.count}</td>
                  <td className="num">{m.avg.toLocaleString("tr-TR")} / 5</td>
                  <td className="num">%{m.highShare}</td>
                  <td className="num">%{m.lowShare}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.comments.length > 0 && (
        <details>
          <summary>Vatandaş yorumları ({data.comments.length})</summary>
          <ul>
            {data.comments.map((c, i) => (
              <li key={i}>
                {"★".repeat(c.rating)} “{c.comment}”
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Last month's one-page report, as it goes out by e-mail on the 1st; the center can also send it now. */
export function MonthlyReportBox({ role }: { role: "center" | "institution" }) {
  const [r, setR] = useState<MonthlyReport | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    api<{ report: MonthlyReport }>("/api/staff/monthly-report").then((x) => setR(x.report), () => {});
  }, []);
  if (!r) return null;
  async function send() {
    setStatus("Gönderiliyor…");
    try {
      const { sent } = await api<{ sent: number }>("/api/staff/monthly-report/send", { body: { month: r!.month } });
      setStatus(sent ? `${sent} yöneticiye e-postayla gönderildi.` : "Gerçek e-posta adresi kayıtlı yönetici yok; gönderilmedi.");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Gönderilemedi.");
    }
  }
  return (
    <section className="panel stack month-report">
      <div className="spread">
        <h2>{r.monthName} raporu</h2>
        <span className="muted">{r.scope}</span>
      </div>
      <p>
        {r.summary.total} talep geldi (önceki ay {r.previous.total}), {r.summary.resolved} tanesi çözüldü. Ortalama varış {duration(r.summary.avgArrivalMinutes)}, ortalama
        çözüm {duration(r.summary.avgResolutionMinutes)}. Hizmet puanı {r.score ?? "–"} / 100
        {r.previous.score != null ? ` (önceki ay ${r.previous.score})` : ""}. Anket ortalaması {r.survey.avg == null ? "–" : `${r.survey.avg.toLocaleString("tr-TR")} / 5`} (
        {r.survey.count} yanıt). Bu ay {r.maintenance.done} planlı bakım tamamlandı, {r.maintenance.planned} iş bekliyor.
      </p>
      <small className="muted">Bu rapor her ayın ilk günü belediye ve kurum yöneticilerine e-postayla otomatik gönderilir.</small>
      {role === "center" && (
        <div className="row">
          <button onClick={() => void send()}>Şimdi e-postayla gönder</button>
          {status && <span role="status">{status}</span>}
        </div>
      )}
    </section>
  );
}
