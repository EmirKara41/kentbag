import { useEffect, useState } from "react";
import { oltuNeighborhoods } from "@kentbag/shared";
import { api, placeName, type SavedPlace } from "../app.ts";
import { PickMap } from "../PickMap.tsx";
import { currentPosition } from "../../../shared/client/native.ts";
import { ChevronLeft } from "lucide-react";

const labels = ["home", "work"] as const;
const hints = {
  home: "Evinin olduğu bölgedeki kesinti ve duyurular ana ekranında en üstte görünür.",
  work: "İş yerinin bölgesindeki duyurular da öne çıkar.",
};

function PlaceForm({ label, saved, onSaved }: { label: "home" | "work"; saved?: SavedPlace; onSaved: (p: SavedPlace[]) => void }) {
  const [editing, setEditing] = useState(!saved);
  const [point, setPoint] = useState(saved?.point ?? null);
  const [neighborhood, setNeighborhood] = useState(saved?.neighborhood ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function locate() {
    setError("");
    try {
      setPoint(await currentPosition());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Konum alınamadı.");
    }
  }

  async function save() {
    if (!point) return;
    setBusy(true);
    setError("");
    try {
      const { places } = await api.call<{ places: SavedPlace[] }>(`/api/places/${label}`, {
        method: "PUT",
        body: { point, neighborhood: neighborhood || null },
      });
      onSaved(places);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Kaydedilemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      onSaved((await api.call<{ places: SavedPlace[] }>(`/api/places/${label}`, { method: "DELETE" })).places);
      setPoint(null);
      setNeighborhood("");
      setEditing(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Silinemedi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel stack" aria-labelledby={`place-${label}`}>
      <div className="spread">
        <h2 id={`place-${label}`}>{placeName[label]}</h2>
        {saved && !editing && (
          <button className="link" onClick={() => setEditing(true)}>
            Değiştir
          </button>
        )}
      </div>
      {saved && !editing ? (
        <p className="muted">{saved.neighborhood ? `${saved.neighborhood} Mahallesi` : "Haritada işaretli"}</p>
      ) : (
        <>
          <p className="muted">{hints[label]}</p>
          <PickMap point={point} onPick={setPoint} />
          <button onClick={() => void locate()}>Şu anki konumumu kullan</button>
          <label>
            Mahalle
            <select value={neighborhood} onChange={(e) => setNeighborhood(e.target.value)}>
              <option value="">Bilmiyorum / listede yok</option>
              {oltuNeighborhoods.map((n) => (
                <option key={n} value={n}>
                  {n} Mahallesi
                </option>
              ))}
            </select>
          </label>
          {error && <p className="error">{error}</p>}
          <div className="row">
            <button className="primary" disabled={!point || busy} onClick={() => void save()}>
              {placeName[label]} olarak kaydet
            </button>
            {saved && (
              <button className="link danger" disabled={busy} onClick={() => void remove()}>
                Sil
              </button>
            )}
          </div>
          {!point && <small className="muted">Haritada yerine dokun ya da konumunu kullan.</small>}
        </>
      )}
    </section>
  );
}

/** Home and work, chosen once. */
export function Places({ onBack }: { onBack: () => void }) {
  const [places, setPlaces] = useState<SavedPlace[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .call<{ places: SavedPlace[] }>("/api/places")
      .then((r) => setPlaces(r.places))
      .catch((e) => setError(e instanceof Error ? e.message : "Yerlerin yüklenemedi."));
  }, []);
  return (
    <main className="screen">
      <header className="spread">
        <button className="link" onClick={onBack}>
          <ChevronLeft size={22} aria-hidden="true" />
          Geri
        </button>
        <h1 className="title">Yerlerim</h1>
        <span />
      </header>
      {error && <p className="error">{error}</p>}
      {places === null && !error && <p className="muted">Yükleniyor…</p>}
      {places &&
        labels.map((label) => <PlaceForm key={label} label={label} saved={places.find((p) => p.label === label)} onSaved={setPlaces} />)}
    </main>
  );
}
