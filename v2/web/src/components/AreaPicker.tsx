import { useEffect, useRef } from "react";
import L from "leaflet";
import { oltuCenter } from "@kentbag/shared";

export type Area = { point: { lat: number; lng: number }; radiusMeters: 300 | 500 | 1000 | 2000 };
export const radii = [300, 500, 1000, 2000] as const;

/** Click the map to centre the affected area; the circle shows what citizens there will see. */
export function AreaPicker({ area, radius, onPick }: { area: Area | null; radius: Area["radiusMeters"]; onPick: (p: { lat: number; lng: number }) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const circle = useRef<L.Circle | null>(null);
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
    circle.current?.remove();
    if (!map.current || !area) return;
    circle.current = L.circle([area.point.lat, area.point.lng], { radius, color: "#1f5fa8", weight: 2, fillColor: "#1f5fa8", fillOpacity: 0.15 }).addTo(map.current);
  }, [area, radius]);

  return <div className="map area-map" ref={box} role="region" aria-label="Duyurunun geçerli olduğu bölge" />;
}
