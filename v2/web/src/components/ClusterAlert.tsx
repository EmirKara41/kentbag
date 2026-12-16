import { useCallback } from "react";
import { api } from "../api.ts";
import { usePolling } from "./hooks.ts";

export const INCIDENT_DRAFT_KEY = "kb.incident.draft";
export type IncidentDraft = { category: string; point: { lat: number; lng: number }; radiusMeters: 300 | 500 | 1000 | 2000; title: string; note: string };

type Cluster = {
  category: string;
  categoryName: string;
  count: number;
  point: { lat: number; lng: number };
  radiusMeters: 300 | 500 | 1000 | 2000;
  address: string | null;
  firstAt: string;
};

const minutesAgo = (iso: string) => Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));

/**
 * Many reports of one kind piling up in one place within the hour: offers to declare a major outage there,
 * with the kind, place and area already filled in on the Büyük arıza page.
 */
export function ClusterAlert() {
  const load = useCallback(() => api<{ clusters: Cluster[] }>("/api/staff/clusters").then((r) => r.clusters), []);
  const { data } = usePolling(load, 60_000);
  if (!data?.length) return null;
  function declare(c: Cluster) {
    const draft: IncidentDraft = {
      category: c.category,
      point: c.point,
      radiusMeters: c.radiusMeters,
      title: `${c.categoryName}${c.address ? ` · ${c.address}` : ""}`.slice(0, 120),
      note: `Son ${minutesAgo(c.firstAt)} dakikada bu bölgeden ${c.count} bildirim geldi.`,
    };
    sessionStorage.setItem(INCIDENT_DRAFT_KEY, JSON.stringify(draft));
    location.hash = "#ariza";
  }
  return (
    <div className="cluster-alerts stack tight" role="status">
      {data.map((c) => (
        <div key={`${c.category}-${c.point.lat}-${c.point.lng}`} className="cluster-alert">
          <p>
            <strong>
              {c.address ? `${c.address} çevresinde` : "Bir bölgede"} son {minutesAgo(c.firstAt)} dakikada {c.count} {c.categoryName.toLocaleLowerCase("tr-TR")} bildirimi.
            </strong>{" "}
            Büyük bir arıza olabilir. İlan ederseniz bölgeden gelen yeni bildirimler tek işte toplanır ve vatandaşa tahmini bitiş gösterilir.
          </p>
          <button className="primary" onClick={() => declare(c)}>
            Büyük arıza ilan et
          </button>
        </div>
      ))}
    </div>
  );
}
