import { useEffect, useRef } from "react";
import L from "leaflet";
import { oltuCenter } from "@kentbag/shared";

/** A map to pick one spot: tap to place the marker. */
export function PickMap({ point, onPick }: { point: { lat: number; lng: number } | null; onPick: (p: { lat: number; lng: number }) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const map = useRef<L.Map | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const start = point ?? oltuCenter;
    const m = L.map(ref.current).setView([start.lat, start.lng], point ? 17 : 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap" }).addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => onPick({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    return () => void m.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!map.current) return;
    marker.current?.remove();
    if (point) {
      marker.current = L.circleMarker([point.lat, point.lng], { radius: 10, color: "#1d262b", weight: 3, fillColor: "#f2b705", fillOpacity: 1 }).addTo(map.current);
      map.current.setView([point.lat, point.lng], Math.max(map.current.getZoom(), 16));
    }
  }, [point]);
  return <div className="map" ref={ref} />;
}
