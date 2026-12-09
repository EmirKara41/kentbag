import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import { isLive, oltuCenter, type RequestStatus } from "@kentbag/shared";
import { api, type MapData, type StaffRequest, type StaffRequestDetail } from "../api.ts";
import { usePolling } from "../components/hooks.ts";
import { RequestDrawer } from "../components/RequestDrawer.tsx";
import { NextStep } from "../components/NextStep.tsx";

const ranges = [
  { days: 7, label: "7 gün" },
  { days: 30, label: "30 gün" },
  { days: 90, label: "90 gün" },
];

/** One colour per state, the same words as the legend: late, crew working, waiting. */
const tone = (r: StaffRequest) =>
  r.delay ? { fill: "#c0392b", label: "Geciken" } : isLive(r.status as RequestStatus) ? { fill: "#1f5fa8", label: "Ekip işte" } : { fill: "#f2b705", label: "Bekliyor" };

/** Open requests where they are, and the blocks where problems keep coming back. */
export function MapPage({ role }: { role: "center" | "institution" }) {
  const [days, setDays] = useState(30);
  const [showOpen, setShowOpen] = useState(true);
  const [showHeat, setShowHeat] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => api<MapData>(`/api/staff/map?days=${days}`), [days]);
  const { data, error, refresh } = usePolling(load);

  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current).setView([oltuCenter.lat, oltuCenter.lng], 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap" }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    return () => void m.remove();
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g || !data) return;
    g.clearLayers();
    const top = Math.max(1, ...data.hotspots.map((h) => h.count));
    if (showHeat)
      for (const h of data.hotspots) {
        L.circle([h.lat, h.lng], {
          radius: 140 + 12 * h.count,
          stroke: false,
          fillColor: "#c0392b",
          fillOpacity: 0.12 + 0.33 * (h.count / top),
          interactive: false,
        }).addTo(g);
      }
    if (showOpen)
      for (const r of data.open) {
        if (!r.point) continue;
        L.circleMarker([r.point.lat, r.point.lng], { radius: 8, color: "#1d262b", weight: 2, fillColor: tone(r).fill, fillOpacity: 1 })
          .bindTooltip(`${r.categoryName} · ${r.reference} · ${r.delay ? r.delay.reason : r.statusLabel}`)
          .on("click", () => setOpen(r.id))
          .addTo(g);
      }
    if (!fitted.current) {
      const points = [...data.open.flatMap((r) => (r.point ? [[r.point.lat, r.point.lng] as [number, number]] : [])), ...data.hotspots.map((h) => [h.lat, h.lng] as [number, number])];
      if (points.length) m.fitBounds(L.latLngBounds(points).pad(0.15), { maxZoom: 16 });
      fitted.current = true;
    }
  }, [data, showOpen, showHeat]);

  const late = (data?.open ?? []).filter((r) => r.delay);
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
    <main className="page map-page">
      <div className="spread">
        <h1>Harita</h1>
        <div className="row" role="group" aria-label="Yoğunluk için zaman aralığı">
          {ranges.map((r) => (
            <button key={r.days} aria-pressed={days === r.days} className={days === r.days ? "primary" : ""} onClick={() => setDays(r.days)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="map-layout">
        <div className="big-map" ref={box} role="region" aria-label="Açık talepler ve yoğun bölgeler haritası" />
        <aside className="map-side stack">
          <fieldset className="layers">
            <legend>Katmanlar</legend>
            <label>
              <input type="checkbox" checked={showOpen} onChange={(e) => setShowOpen(e.target.checked)} /> Açık talepler ({data?.open.length ?? "–"})
            </label>
            <label>
              <input type="checkbox" checked={showHeat} onChange={(e) => setShowHeat(e.target.checked)} /> Yoğunluk, son {days} gün
            </label>
          </fieldset>
          <ul className="legend" aria-label="Renkler">
            <li>
              <i style={{ background: "#c0392b" }} /> Geciken
            </li>
            <li>
              <i style={{ background: "#1f5fa8" }} /> Ekip işte
            </li>
            <li>
              <i style={{ background: "#f2b705" }} /> Bekliyor
            </li>
            <li>
              <i className="heat" /> Sık sorun çıkan bölge
            </li>
          </ul>
          <section className="stack tight">
            <h2>En çok sorun çıkan yerler</h2>
            {data && !data.hotspots.length && <p className="muted">Bu aralıkta aynı bölgede tekrar eden sorun yok.</p>}
            <ol className="hotspots">
              {(data?.hotspots ?? []).slice(0, 6).map((h, i) => (
                <li key={i}>
                  <button className="link" onClick={() => map.current?.flyTo([h.lat, h.lng], 17)}>
                    {h.categoryName} ağırlıklı bölge
                  </button>
                  <span className="num">{h.count} bildirim</span>
                </li>
              ))}
            </ol>
          </section>
          <section className="stack tight">
            <h2>Geciken işler ({late.length})</h2>
            {data && !late.length && <p className="muted">Geciken iş yok.</p>}
            {late.map((r) => (
              <button key={r.id} className="late-row" onClick={() => setOpen(r.id)}>
                <strong>
                  {r.categoryName} <span className="num muted">{r.reference}</span>
                </strong>
                <span>{r.delay!.reason}</span>
              </button>
            ))}
          </section>
        </aside>
      </div>
      {open && <RequestDrawer id={open} onClose={() => setOpen(null)} nextStep={nextStep} />}
    </main>
  );
}
