import { useEffect, useMemo, useState } from "react";
import { api, type StaffRequest, type TeamBoard } from "../api.ts";

type Planned = {
  id: string;
  reference: string;
  category: string;
  priority: string;
  address: string | null;
  teamId: string;
  teamName: string;
  position: number;
  arrival: string | null;
};
type Preview = {
  plan: Planned[];
  teams: { id: string; name: string; institution: string; before: number; added: number; onShift: boolean }[];
  skipped: { id: string; reference?: string; reason: string }[];
};
type Result = { id: string; reference?: string; ok: boolean; error?: string };

const time = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" }).format(new Date(iso)) : "—";

/**
 * Shares the selected waiting requests among several teams. The system proposes who goes where (nearest and
 * least busy first, urgent first); staff can move any request to another team before applying.
 */
export function Distribute({ selected, institution, onDone, onClose }: { selected: StaffRequest[]; institution: string; onDone: (message: string) => Promise<void>; onClose: () => void }) {
  const [teams, setTeams] = useState<TeamBoard[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [moved, setMoved] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ teams: TeamBoard[] }>(`/api/staff/teams?institution=${institution}`)
      .then((r) => {
        const active = r.teams.filter((t) => t.active);
        setTeams(active);
        const atWork = active.filter((t) => t.onShift);
        // Before the shift nobody is at work yet: start with every team ticked so the morning can be planned.
        setChosen(new Set((atWork.length ? atWork : active).map((t) => t.id)));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Ekipler yüklenemedi."));
  }, [institution]);

  const toggle = (id: string) => {
    setPreview(null);
    setChosen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  };

  async function plan() {
    setBusy(true);
    setError("");
    setMoved({});
    try {
      setPreview(await api<Preview>("/api/staff/requests/distribute/preview", { body: { ids: selected.map((r) => r.id), teamIds: [...chosen] } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Plan hazırlanamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const assignments = preview.plan.map((p) => (moved[p.id] ? { id: p.id, teamId: moved[p.id] } : { id: p.id, teamId: p.teamId, position: p.position }));
      const r = await api<{ results: Result[]; done: number }>("/api/staff/requests/distribute", { body: { assignments } });
      const failed = r.results.filter((x) => !x.ok);
      const teamCount = new Set(assignments.map((a) => a.teamId)).size;
      await onDone(
        failed.length
          ? `${r.done} talep ${teamCount} ekibe dağıtıldı; ${failed.length} talep dağıtılamadı: ${failed.map((f) => `${f.reference ?? ""} ${f.error ?? ""}`.trim()).join(" · ")}`
          : `${r.done} talep ${teamCount} ekibe dağıtıldı.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Dağıtım yapılamadı.");
    } finally {
      setBusy(false);
    }
  }

  // Per team: what it already has, and what the plan (with hand moves) gives it.
  const columns = useMemo(() => {
    if (!preview) return [];
    return preview.teams.map((t) => ({
      ...t,
      items: preview.plan.filter((p) => (moved[p.id] ?? p.teamId) === t.id),
    }));
  }, [preview, moved]);
  const most = Math.max(1, ...columns.map((c) => c.before + c.items.length));

  return (
    <div className="distribute stack" role="region" aria-label="Ekiplere dağıt">
      <div className="spread">
        <h3>{selected.length} talebi ekiplere dağıt</h3>
        <button className="link" onClick={onClose}>
          Kapat
        </button>
      </div>
      {!teams && !error && <p className="muted">Ekipler yükleniyor…</p>}
      {teams && (
        <fieldset className="team-picks">
          <legend>Hangi ekipler alsın?</legend>
          {teams.map((t) => (
            <label key={t.id} className={`team-pick ${chosen.has(t.id) ? "on" : ""}`}>
              <input type="checkbox" checked={chosen.has(t.id)} onChange={() => toggle(t.id)} />
              <span>
                <strong>{t.name}</strong>
                <small>
                  {t.jobs.length} iş sırada · {t.onShift ? "mesaide" : "mesai dışı"}
                </small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {!preview && (
        <div className="row">
          <button className="primary" disabled={busy || !chosen.size} onClick={() => void plan()}>
            {busy ? "Hesaplanıyor…" : "Dağıtım planını hazırla"}
          </button>
          <small className="muted">Önce acil ve eski işler yerleşir; her iş en erken varabilecek ekibe gider. Plan, siz onaylayana kadar uygulanmaz.</small>
        </div>
      )}
      {preview && (
        <>
          <div className="plan-columns">
            {columns.map((c) => (
              <section key={c.id} className="plan-column">
                <header>
                  <strong>{c.name}</strong>
                  <span className="muted">
                    {c.before} mevcut + <b>{c.items.length} yeni</b>
                    {!c.onShift && " · mesai dışı"}
                  </span>
                  <span className="load" aria-hidden="true">
                    <i style={{ width: `${(c.before / most) * 100}%` }} className="old" />
                    <i style={{ width: `${(c.items.length / most) * 100}%` }} />
                  </span>
                </header>
                <ol>
                  {c.items.map((p) => (
                    <li key={p.id} className={moved[p.id] ? "moved" : ""}>
                      <span className="stack tight">
                        <span>
                          <span className="plate small">{p.reference}</span> {p.address || "Haritada işaretli"}
                        </span>
                        <small className="muted">
                          {p.priority === "urgent" ? "Acil · " : p.priority === "high" ? "Yüksek · " : ""}
                          {moved[p.id] ? "elle taşındı" : `tahmini varış ${time(p.arrival)}`}
                        </small>
                      </span>
                      <select
                        aria-label={`${p.reference} için ekip`}
                        value={moved[p.id] ?? p.teamId}
                        onChange={(e) =>
                          setMoved((m) => {
                            const next = { ...m };
                            if (e.target.value === p.teamId) delete next[p.id];
                            else next[p.id] = e.target.value;
                            return next;
                          })
                        }
                      >
                        {preview.teams
                          .filter((t) => t.institution === c.institution)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </select>
                    </li>
                  ))}
                  {c.items.length === 0 && <li className="muted">Bu ekibe yeni iş düşmedi.</li>}
                </ol>
              </section>
            ))}
          </div>
          {preview.skipped.length > 0 && (
            <p className="agent-note">
              {preview.skipped.length} talep plana girmedi: {preview.skipped.map((s) => `${s.reference ?? ""} ${s.reason}`.trim()).join(" · ")}
            </p>
          )}
          <div className="row">
            <button className="primary" disabled={busy || !preview.plan.length} onClick={() => void apply()}>
              {busy ? "Dağıtılıyor…" : `Planı uygula: ${preview.plan.length} talep`}
            </button>
            <button disabled={busy} onClick={() => setPreview(null)}>
              Ekipleri değiştir
            </button>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
