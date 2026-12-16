import { useCallback, useEffect, useState, type FormEvent } from "react";
import { categories, dateTime, type CategoryId } from "@kentbag/shared";
import { api, type StaffRequestDetail, type TeamBoard } from "../api.ts";
import { usePolling } from "../components/hooks.ts";
import { AreaPicker, radii, type Area } from "../components/AreaPicker.tsx";
import { RequestDrawer } from "../components/RequestDrawer.tsx";
import { NextStep } from "../components/NextStep.tsx";
import { INCIDENT_DRAFT_KEY, type IncidentDraft } from "../components/ClusterAlert.tsx";

type Incident = {
  id: string;
  title: string;
  note: string;
  categoryName: string;
  institutionName: string;
  area: Area;
  expectedEnd: string;
  requestId: string;
  reference: string;
  affected: number;
  open: boolean;
  createdAt: string;
};

const hoursChoices = [2, 4, 6, 12, 24, 48, 72];

/** Major outages: declare one, and the reports in its area join a single job while citizens see the expected end. */
export function IncidentsPage({ role, institution }: { role: "center" | "institution"; institution?: string }) {
  const load = useCallback(() => api<{ incidents: Incident[] }>("/api/staff/incidents").then((r) => r.incidents), []);
  const { data, error, refresh } = usePolling(load);
  const issueKinds = (Object.keys(categories) as CategoryId[]).filter(
    (id) => categories[id].kind === "issue" && (role === "center" || categories[id].institution === institution),
  );
  // Filled in when staff came here from a "many reports here" alert.
  const [draft] = useState<IncidentDraft | null>(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(INCIDENT_DRAFT_KEY) ?? "null") as IncidentDraft | null;
      sessionStorage.removeItem(INCIDENT_DRAFT_KEY);
      return d && issueKinds.includes(d.category as CategoryId) ? d : null;
    } catch {
      return null;
    }
  });
  const [category, setCategory] = useState<CategoryId>((draft?.category as CategoryId) ?? issueKinds[0]);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [note, setNote] = useState(draft?.note ?? "");
  const [center, setCenter] = useState<Area["point"] | null>(draft?.point ?? null);
  const [radius, setRadius] = useState<Area["radiusMeters"]>(draft?.radiusMeters ?? 500);
  const [hours, setHours] = useState(6);
  const [teams, setTeams] = useState<TeamBoard[]>([]);
  const [teamId, setTeamId] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [done, setDone] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const inst = categories[category].institution;
    api<{ teams: TeamBoard[] }>(`/api/staff/teams?institution=${inst}`)
      .then((r) => setTeams(r.teams.filter((t) => t.active)))
      .catch(() => setTeams([]));
    setTeamId("");
  }, [category]);

  async function declare(e: FormEvent) {
    e.preventDefault();
    if (!center) return setFormError("Haritada arızanın ortasına tıklayın.");
    setBusy(true);
    setFormError("");
    setDone("");
    try {
      const r = await api<{ incident: { reference: string; joined: number } }>("/api/staff/incidents", {
        body: { category, title, note, area: { point: center, radiusMeters: radius }, hours, teamId: teamId || undefined },
      });
      setDone(`${r.incident.reference} açıldı. Bölgedeki ${r.incident.joined} açık talep bu kayda bağlandı; yeni bildirimler de otomatik bağlanacak.`);
      setTitle("");
      setNote("");
      setCenter(null);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Kaydedilemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function close(id: string) {
    await api(`/api/staff/incidents/${id}/close`, { body: {} });
    await refresh();
  }

  const nextStep = (d: StaffRequestDetail, done2: () => Promise<void>) => (
    <NextStep
      role={role}
      detail={d}
      refresh={async () => {
        await done2();
        await refresh();
      }}
    />
  );

  return (
    <main className="page">
      <h1>Büyük arıza</h1>
      <div className="grid-2">
        <form className="panel stack" onSubmit={(e) => void declare(e)}>
          <h2>Arıza bildir</h2>
          <p className="muted">
            Bir bölgeyi etkileyen arızayı biliyorsanız buradan açın. O bölgeden gelen aynı türdeki bildirimler tek işe bağlanır; vatandaş "biliyoruz" mesajını ve tahmini bitişi
            hemen görür.
          </p>
          <label>
            Tür
            <select value={category} onChange={(e) => setCategory(e.target.value as CategoryId)}>
              {issueKinds.map((id) => (
                <option key={id} value={id}>
                  {categories[id].name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Başlık
            <input required minLength={3} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Örn. Trafo arızası" />
          </label>
          <label>
            Açıklama (isteğe bağlı)
            <textarea maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Etkilenen sokaklar, yapılan iş" />
          </label>
          <AreaPicker area={center ? { point: center, radiusMeters: radius } : null} radius={radius} onPick={setCenter} />
          <div className="row">
            <label>
              Yarıçap
              <select value={radius} onChange={(e) => setRadius(Number(e.target.value) as Area["radiusMeters"])}>
                {radii.map((r) => (
                  <option key={r} value={r}>
                    {r < 1000 ? `${r} m` : `${r / 1000} km`}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tahmini süre
              <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {hoursChoices.map((h) => (
                  <option key={h} value={h}>
                    {h < 24 ? `${h} saat` : `${h / 24} gün`}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Ekip (isteğe bağlı)
              <select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
                <option value="">Ajan seçsin</option>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {formError && <p className="error">{formError}</p>}
          {done && <p className="agent-note">{done}</p>}
          <button className="primary" disabled={busy}>
            {busy ? "Açılıyor…" : "Büyük arızayı aç"}
          </button>
        </form>
        <section className="stack">
          <h2>Arızalar</h2>
          {error && <p className="error">{error}</p>}
          {data && !data.length && <p className="muted">Açık büyük arıza yok.</p>}
          {(data ?? []).map((i) => (
            <article key={i.id} className={`card notice ${i.open ? "" : "ended"}`}>
              <div className="spread">
                <strong>{i.title}</strong>
                <span className={`pill ${i.open ? "live" : "off"}`}>{i.open ? "Sürüyor" : "Kapandı"}</span>
              </div>
              <span className="muted">
                {i.categoryName} · {i.institutionName} · {i.area.radiusMeters < 1000 ? `${i.area.radiusMeters} m` : `${i.area.radiusMeters / 1000} km`} çevre
              </span>
              <span>
                <b className="num">{i.affected}</b> vatandaş bu arızayı bildirdi ya da katıldı · tahmini bitiş {dateTime(i.expectedEnd)}
              </span>
              <div className="row">
                <button className="link" onClick={() => setOpen(i.requestId)}>
                  {i.reference} işini aç
                </button>
                {i.open && (
                  <button className="link" onClick={() => void close(i.id)}>
                    Yeni bildirimleri bağlamayı bitir
                  </button>
                )}
              </div>
            </article>
          ))}
        </section>
      </div>
      {open && <RequestDrawer id={open} onClose={() => setOpen(null)} nextStep={nextStep} />}
    </main>
  );
}
