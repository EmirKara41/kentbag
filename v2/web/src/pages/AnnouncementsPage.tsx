import { useCallback, useState, type FormEvent } from "react";
import { categories, dateTime, oltuNeighborhoods, type CategoryId } from "@kentbag/shared";
import { api, type Announcement } from "../api.ts";
import { AreaPicker, radii, type Area } from "../components/AreaPicker.tsx";
import { usePolling } from "../components/hooks.ts";

const durations = [
  { hours: 3, label: "3 saat" },
  { hours: 12, label: "12 saat" },
  { hours: 24, label: "1 gün" },
  { hours: 72, label: "3 gün" },
  { hours: 168, label: "1 hafta" },
];

export function AnnouncementsPage({ author }: { author: string }) {
  const load = useCallback(() => api<{ announcements: Announcement[] }>("/api/staff/announcements").then((r) => r.announcements), []);
  const { data, error, refresh } = usePolling(load, 60_000);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [neighborhood, setNeighborhood] = useState("");
  const [hours, setHours] = useState(24);
  const [reference, setReference] = useState("");
  const [category, setCategory] = useState<CategoryId | "">("");
  const [drawArea, setDrawArea] = useState(false);
  const [center, setCenter] = useState<Area["point"] | null>(null);
  const [radius, setRadius] = useState<Area["radiusMeters"]>(500);
  const area: Area | null = drawArea && center ? { point: center, radiusMeters: radius } : null;
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [done, setDone] = useState("");

  async function publish(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError("");
    setDone("");
    try {
      await api("/api/staff/announcements", {
        body: { title, body, neighborhood: neighborhood || null, hours, requestReference: reference.trim() || undefined, category: category || null, area },
      });
      setTitle("");
      setBody("");
      setReference("");
      setCenter(null);
      setDone("Duyuru yayınlandı. Vatandaşlar uygulamanın ana ekranında görüyor.");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Duyuru yayınlanamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function end(id: string) {
    await api(`/api/staff/announcements/${id}/end`, { body: {} });
    await refresh();
  }

  return (
    <main className="page">
      <h1>Duyurular</h1>
      <div className="grid-2">
        <form className="panel stack" onSubmit={(e) => void publish(e)}>
          <h2>Yeni duyuru</h2>
          <p className="muted">{author} adına yayınlanır. Planlı kesinti, bakım, hava uyarısı gibi herkesi ilgilendiren konular için.</p>
          <label>
            Başlık
            <input required minLength={3} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Örn. Planlı su kesintisi" />
          </label>
          <label>
            Açıklama
            <textarea required minLength={10} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Ne olacak, ne zaman, ne kadar sürecek?" />
          </label>
          <label>
            Konu
            <select value={category} onChange={(e) => setCategory(e.target.value as CategoryId | "")}>
              <option value="">Genel duyuru</option>
              {(Object.keys(categories) as CategoryId[])
                .filter((id) => categories[id].kind === "issue")
                .map((id) => (
                  <option key={id} value={id}>
                    {categories[id].name}
                  </option>
                ))}
            </select>
            <small className="muted">Konu seçilirse, o bölgede aynı türde sorun bildirmek isteyen vatandaşa önce bu duyuru gösterilir.</small>
          </label>
          <div className="row">
            <label>
              Mahalle
              <select value={neighborhood} onChange={(e) => setNeighborhood(e.target.value)}>
                <option value="">Tüm Oltu</option>
                {oltuNeighborhoods.map((n) => (
                  <option key={n} value={n}>
                    {n} Mah.
                  </option>
                ))}
              </select>
            </label>
            <label>
              Yayında kalsın
              <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {durations.map((d) => (
                  <option key={d.hours} value={d.hours}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={drawArea} onChange={(e) => setDrawArea(e.target.checked)} /> Etkilenen bölgeyi haritada işaretle
          </label>
          {drawArea && (
            <div className="stack tight">
              <AreaPicker area={area} radius={radius} onPick={setCenter} />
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
              <small className="muted">{center ? "Evi ya da iş yeri bu dairede olan vatandaşlar duyuruyu en üstte görür." : "Haritada bölgenin ortasına tıklayın."}</small>
            </div>
          )}
          <label>
            İlgili talep (isteğe bağlı)
            <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Örn. KB-1A2B3C" />
          </label>
          {formError && <p className="error">{formError}</p>}
          {done && <p className="agent-note">{done}</p>}
          <button className="primary" disabled={busy}>
            {busy ? "Yayınlanıyor…" : "Duyuruyu yayınla"}
          </button>
        </form>
        <section className="stack">
          <h2>Son duyurular</h2>
          {error && <p className="error">{error}</p>}
          {data && !data.length && <p className="muted">Henüz duyuru yok.</p>}
          {(data ?? []).map((a) => (
            <article key={a.id} className={`card notice ${a.active ? "" : "ended"}`}>
              <div className="spread">
                <strong>{a.title}</strong>
                <span className={`pill ${a.active ? "live" : "off"}`}>{a.active ? "Yayında" : "Bitti"}</span>
              </div>
              <p>{a.body}</p>
              <span className="muted">
                {a.from}
                {a.categoryName ? ` · ${a.categoryName}` : ""} · {a.neighborhood ? `${a.neighborhood} Mah.` : a.area ? "Haritada işaretli bölge" : "Tüm Oltu"}
                {a.area ? ` (${a.area.radiusMeters < 1000 ? `${a.area.radiusMeters} m` : `${a.area.radiusMeters / 1000} km`})` : ""} · {a.active ? `${dateTime(a.endsAt)} tarihine kadar` : `${dateTime(a.endsAt)} bitti`}
                {a.requestReference ? ` · ${a.requestReference}` : ""}
              </span>
              {a.active && a.canEnd && (
                <button className="link" onClick={() => void end(a.id)}>
                  Yayından kaldır
                </button>
              )}
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
