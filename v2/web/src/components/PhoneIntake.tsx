import { useEffect, useRef, useState, type FormEvent } from "react";
import L from "leaflet";
import { categories, oltuCenter, type CategoryId } from "@kentbag/shared";
import { api } from "../api.ts";

function PointPicker({ point, onPick }: { point: { lat: number; lng: number } | null; onPick: (p: { lat: number; lng: number }) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current).setView([oltuCenter.lat, oltuCenter.lng], 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap" }).addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => pick.current({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    return () => void m.remove();
  }, []);
  useEffect(() => {
    marker.current?.remove();
    if (map.current && point)
      marker.current = L.circleMarker([point.lat, point.lng], { radius: 9, color: "#1d262b", weight: 3, fillColor: "#f2b705", fillOpacity: 1 }).addTo(map.current);
  }, [point]);
  return <div className="map area-map" ref={box} role="region" aria-label="Sorunun yeri" />;
}

/** A citizen called the center: the operator records the problem; it then goes the same way as an app report. */
export function PhoneIntake({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const [category, setCategory] = useState<CategoryId>("water");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [callerName, setCallerName] = useState("");
  const [callerPhone, setCallerPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ request: { reference: string; joinedIncident: boolean } }>("/api/staff/requests/phone", {
        body: { category, description, address, point, callerName, callerPhone },
      });
      setDone(
        r.request.joinedIncident
          ? `${r.request.reference} açıldı ve bölgedeki büyük arızaya bağlandı. Arayana tahmini bitişi söyleyebilirsiniz.`
          : `${r.request.reference} açıldı. Arayana bu numarayı verebilirsiniz.`,
      );
      setDescription("");
      setAddress("");
      setPoint(null);
      setCallerName("");
      setCallerPhone("");
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kaydedilemedi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="drawer" role="dialog" aria-label="Telefonla gelen talep">
      <div className="spread">
        <h2>Telefonla gelen talep</h2>
        <button className="link" onClick={onClose}>
          Kapat
        </button>
      </div>
      <form className="stack" onSubmit={(e) => void save(e)}>
        <div className="row">
          <label>
            Arayanın adı
            <input required minLength={2} maxLength={80} value={callerName} onChange={(e) => setCallerName(e.target.value)} />
          </label>
          <label>
            Telefonu (isteğe bağlı)
            <input inputMode="tel" maxLength={20} value={callerPhone} onChange={(e) => setCallerPhone(e.target.value)} placeholder="05xx xxx xx xx" />
          </label>
        </div>
        <label>
          Tür
          <select value={category} onChange={(e) => setCategory(e.target.value as CategoryId)}>
            {(Object.keys(categories) as CategoryId[]).map((id) => (
              <option key={id} value={id}>
                {categories[id].name}
                {categories[id].kind === "improvement" ? " (öneri)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          Ne söyledi?
          <textarea required minLength={10} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Adres veya tarif
          <input maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Örn. Cumhuriyet Mah. 5. Sokak, caminin yanı" />
        </label>
        <PointPicker point={point} onPick={setPoint} />
        <small className="muted">Yeri biliyorsanız haritaya tıklayın; bilmiyorsanız adres yeterli.</small>
        {error && <p className="error">{error}</p>}
        {done && <p className="agent-note">{done}</p>}
        <button className="primary" disabled={busy}>
          {busy ? "Kaydediliyor…" : "Talebi aç"}
        </button>
      </form>
    </aside>
  );
}
