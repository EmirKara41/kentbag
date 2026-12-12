import { useCallback, useState } from "react";
import { categories, institutions, type CategoryId, type InstitutionId } from "@kentbag/shared";
import { api } from "../api.ts";
import { usePolling } from "../components/hooks.ts";
import { AreaPicker, radii, type Area } from "../components/AreaPicker.tsx";

export type Maintenance = {
  id: string;
  institution: InstitutionId;
  institutionName: string;
  category: CategoryId;
  categoryName: string;
  title: string;
  note: string;
  point: { lat: number; lng: number };
  radiusMeters: number;
  dueDate: string;
  status: "planned" | "done" | "cancelled";
  doneNote: string | null;
  doneAt: string | null;
};

/** A hotspot on the reports page opens the form with its place and category filled in. */
export const DRAFT_KEY = "kb.maintenance.draft";
export type Draft = { category: string; point: { lat: number; lng: number }; title: string };

const issueCategories = (Object.keys(categories) as CategoryId[]).filter((c) => categories[c].kind === "issue");
const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long" });
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

function PlanForm({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
  const draft = (() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null") as Draft | null;
      sessionStorage.removeItem(DRAFT_KEY);
      return d;
    } catch {
      return null;
    }
  })();
  const [category, setCategory] = useState<CategoryId>((draft?.category as CategoryId) ?? "road");
  const [title, setTitle] = useState(draft?.title ?? "");
  const [note, setNote] = useState("");
  const [radius, setRadius] = useState<Area["radiusMeters"]>(300);
  const [point, setPoint] = useState(draft?.point ?? null);
  const [dueDate, setDueDate] = useState(inDays(14));
  const [announce, setAnnounce] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setBusy(true);
    setError("");
    try {
      await api("/api/staff/maintenance", { body: { category, title, note, point, radiusMeters: radius, dueDate, announce } });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Kaydedilemedi.");
      setBusy(false);
    }
  }

  return (
    <section className="panel stack">
      <h2>Planlı bakım</h2>
      <p className="muted">Aynı sorunun sık tekrarlandığı yerde kalıcı çözüm için iş açın. İş, sorumlu kurumun listesine düşer.</p>
      <div className="form-grid">
        <label>
          Tür
          <select value={category} onChange={(e) => setCategory(e.target.value as CategoryId)}>
            {issueCategories.map((c) => (
              <option key={c} value={c}>
                {categories[c].name} · {institutions[categories[c].institution].name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Planlanan gün
          <input type="date" value={dueDate} min={inDays(0)} onChange={(e) => setDueDate(e.target.value)} />
        </label>
      </div>
      <label>
        Yapılacak iş
        <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Örn. Okul önü yolunun yenilenmesi" />
      </label>
      <label>
        Ayrıntı (isteğe bağlı)
        <textarea value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="Örn. Son 30 günde 5 çukur bildirimi; asfalt tamamen yenilenecek." />
      </label>
      <div className="row">
        <span className="muted">Bölge:</span>
        {radii.map((r) => (
          <button key={r} aria-pressed={radius === r} onClick={() => setRadius(r)}>
            {r < 1000 ? `${r} m` : `${r / 1000} km`}
          </button>
        ))}
      </div>
      <AreaPicker area={point ? { point, radiusMeters: radius } : null} radius={radius} onPick={setPoint} />
      <small className="muted">{point ? "Bölge işaretlendi; değiştirmek için haritaya tıklayın." : "Haritaya tıklayıp yeri işaretleyin."}</small>
      <label className="check">
        <input type="checkbox" checked={announce} onChange={(e) => setAnnounce(e.target.checked)} />
        Bölgedeki vatandaşlara duyur (aynı sorunu yeni arıza diye bildirmesinler)
      </label>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !point || title.trim().length < 5} onClick={() => void save()}>
          Bakımı planla
        </button>
        <button className="link" onClick={onCancel}>
          Vazgeç
        </button>
      </div>
    </section>
  );
}

function Item({ m, role, onChange }: { m: Maintenance; role: "center" | "institution"; onChange: () => void }) {
  const [closing, setClosing] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  async function act(action: "done" | "cancel") {
    setError("");
    try {
      await api(`/api/staff/maintenance/${m.id}/${action}`, { body: { note } });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "İşlem yapılamadı.");
    }
  }
  const late = m.status === "planned" && m.dueDate < inDays(0);
  return (
    <li className="panel stack tight">
      <div className="spread">
        <strong>{m.title}</strong>
        {m.status === "planned" ? (
          <span className={`pill ${late ? "late" : "wait"}`}>{late ? "Tarihi geçti" : "Planlı"}</span>
        ) : (
          <span className="pill">{m.status === "done" ? "Tamamlandı" : "İptal edildi"}</span>
        )}
      </div>
      <span className="muted">
        {m.categoryName} · {m.institutionName} · {day(m.dueDate)}
      </span>
      {m.note && <p>{m.note}</p>}
      {m.doneNote && (
        <p>
          <b>Yapılan:</b> {m.doneNote}
        </p>
      )}
      {m.status === "planned" && !closing && (
        <div className="row">
          <button onClick={() => setClosing(true)}>Tamamlandı olarak işaretle</button>
          {role === "center" && (
            <button className="link danger" onClick={() => void act("cancel")}>
              İptal et
            </button>
          )}
        </div>
      )}
      {closing && (
        <div className="stack tight">
          <label>
            Ne yapıldı?
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Örn. Yol baştan asfaltlandı." />
          </label>
          <div className="row">
            <button className="primary" disabled={note.trim().length < 5} onClick={() => void act("done")}>
              Kaydet
            </button>
            <button className="link" onClick={() => setClosing(false)}>
              Vazgeç
            </button>
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </li>
  );
}

/** Preventive maintenance: the center plans it where problems keep coming back; institutions carry it out. */
export function MaintenancePage({ role }: { role: "center" | "institution" }) {
  const load = useCallback(() => api<{ maintenance: Maintenance[] }>("/api/staff/maintenance").then((r) => r.maintenance), []);
  const { data, error, refresh } = usePolling(load);
  const [form, setForm] = useState(() => role === "center" && !!sessionStorage.getItem(DRAFT_KEY));
  const planned = (data ?? []).filter((m) => m.status === "planned");
  const closed = (data ?? []).filter((m) => m.status !== "planned");

  return (
    <main className="page stack">
      <div className="spread">
        <h1>Planlı bakım</h1>
        {role === "center" && !form && (
          <button className="primary" onClick={() => setForm(true)}>
            Yeni bakım planla
          </button>
        )}
      </div>
      {role === "center" && !form && (
        <p className="muted">
          İpucu: <a href="#raporlar">Raporlar</a> sayfasındaki "Tekrar eden sorunlar" listesinden yer ve tür dolu olarak bakım açabilirsiniz.
        </p>
      )}
      {form && (
        <PlanForm
          onSaved={() => {
            setForm(false);
            void refresh();
          }}
          onCancel={() => setForm(false)}
        />
      )}
      {error && <p className="error">{error}</p>}
      <section className="stack">
        <h2>Bekleyen işler ({planned.length})</h2>
        {data && !planned.length && <p className="muted">Planlı bakım işi yok.</p>}
        <ul className="plain stack">
          {planned.map((m) => (
            <Item key={m.id} m={m} role={role} onChange={() => void refresh()} />
          ))}
        </ul>
      </section>
      {closed.length > 0 && (
        <section className="stack">
          <h2>Kapananlar</h2>
          <ul className="plain stack">
            {closed.map((m) => (
              <Item key={m.id} m={m} role={role} onChange={() => void refresh()} />
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
