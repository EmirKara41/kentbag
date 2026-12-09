import { useEffect, useState } from "react";
import { clockTime, dateTime } from "@kentbag/shared";
import { api, type StaffRequestDetail } from "../api.ts";
import { RequestDrawer } from "../components/RequestDrawer.tsx";
import { NextStep } from "../components/NextStep.tsx";

type Entry = { id: string; at: string; claimedAt: string | null; requestId: string; reference: string; body: string; public: boolean; role: string; who: string };
const ranges = [1, 7, 30, 90];

/** Who did what, when, on which request: searchable by request number, words, and staff name. */
export function AuditPage({ role }: { role: "center" | "institution" }) {
  const [q, setQ] = useState("");
  const [who, setWho] = useState("");
  const [days, setDays] = useState(7);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ q, who, days: String(days) });
      api<{ entries: Entry[] }>(`/api/staff/audit?${p}`)
        .then((r) => {
          setEntries(r.entries);
          setError("");
        })
        .catch((e) => setError(e instanceof Error ? e.message : "Kayıtlar yüklenemedi."));
    }, 300);
    return () => clearTimeout(t);
  }, [q, who, days]);

  const nextStep = (d: StaffRequestDetail, done: () => Promise<void>) => <NextStep role={role} detail={d} refresh={done} />;
  return (
    <main className="page">
      <h1>İşlem kayıtları</h1>
      <div className="row filters">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Talep numarası ya da kelime" aria-label="Talep numarası ya da kelime" />
        <input value={who} onChange={(e) => setWho(e.target.value)} placeholder="Personel adı" aria-label="Personel adı" />
        <div className="row" role="group" aria-label="Zaman aralığı">
          {ranges.map((d) => (
            <button key={d} aria-pressed={days === d} className={days === d ? "primary" : ""} onClick={() => setDays(d)}>
              {d === 1 ? "Bugün" : `${d} gün`}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {entries && !entries.length && <p className="muted">Bu aramaya uyan kayıt yok.</p>}
      {entries && entries.length > 0 && (
        <div className="table-wrap">
          <table className="data audit">
            <thead>
              <tr>
                <th>Zaman</th>
                <th>Talep</th>
                <th>Kim</th>
                <th>Ne yaptı</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="num">
                    {dateTime(e.at)}
                    {e.claimedAt && <small className="muted"> (telefonda {clockTime(e.claimedAt)})</small>}
                  </td>
                  <td>
                    <button className="link num" onClick={() => setOpen(e.requestId)}>
                      {e.reference}
                    </button>
                  </td>
                  <td>
                    {e.who}
                    {e.who !== e.role && <small className="muted"> · {e.role}</small>}
                  </td>
                  <td>
                    {e.body}
                    {!e.public && <small className="muted"> (yalnız personel)</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <small className="muted">En yeni 300 kayıt gösterilir. Vatandaşların adı kayıtlarda yer almaz.</small>
      {open && <RequestDrawer id={open} onClose={() => setOpen(null)} nextStep={nextStep} />}
    </main>
  );
}
