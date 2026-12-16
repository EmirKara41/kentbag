import { categories, type CategoryId, type InstitutionId, type Point } from "@kentbag/shared";
import type { Db } from "./db.ts";
import { distanceMeters } from "./nearby.ts";

/** Many reports of one kind, in one place, in a short time: probably a major outage nobody has declared yet. */
export const CLUSTER_MINUTES = 60;
export const CLUSTER_COUNT = 5;
export const CLUSTER_METERS = 500;
const RADII = [300, 500, 1000, 2000] as const;

export type Cluster = {
  category: CategoryId;
  categoryName: string;
  institution: InstitutionId;
  count: number;
  point: Point;
  radiusMeters: (typeof RADII)[number];
  address: string | null;
  firstAt: string;
  requestIds: string[];
};

/**
 * Reports of the last hour (merged duplicates included: each is a person who saw the problem), grouped by
 * category and place. Places already inside an open major outage of the same kind are left out.
 */
export async function findClusters(db: Db, now: Date, institution?: InstitutionId | null): Promise<Cluster[]> {
  const since = new Date(now.getTime() - CLUSTER_MINUTES * 60_000);
  const { rows } = await db.query(
    `SELECT id, category, lat, lng, address, created_at FROM request
     WHERE created_at >= $1 AND kind='issue' AND lat IS NOT NULL
       AND status NOT IN ('cancelled','referred','rejected')
     ORDER BY created_at`,
    [since],
  );
  const incidents = (await db.query("SELECT category, lat, lng, radius_m FROM incident WHERE status='open'")).rows.map((i) => ({
    category: i.category as string,
    point: { lat: Number(i.lat), lng: Number(i.lng) },
    radius: Number(i.radius_m),
  }));
  const reports = rows
    .map((r) => ({
      id: r.id as string,
      category: r.category as CategoryId,
      point: { lat: Number(r.lat), lng: Number(r.lng) },
      address: (r.address as string | null) ?? null,
      at: new Date(r.created_at),
    }))
    .filter((r) => !institution || categories[r.category].institution === institution)
    .filter((r) => !incidents.some((i) => i.category === r.category && distanceMeters(i.point, r.point) <= i.radius));

  const clusters: Cluster[] = [];
  for (const category of new Set(reports.map((r) => r.category))) {
    let left = reports.filter((r) => r.category === category);
    // Greedy: the report with the most neighbours seeds a cluster, its neighbours leave the pool, repeat.
    while (left.length >= CLUSTER_COUNT) {
      const ranked = left
        .map((r) => ({ r, near: left.filter((o) => distanceMeters(r.point, o.point) <= CLUSTER_METERS) }))
        .sort((a, b) => b.near.length - a.near.length || a.r.at.getTime() - b.r.at.getTime());
      const best = ranked[0];
      if (best.near.length < CLUSTER_COUNT) break;
      const members = best.near;
      const center = {
        lat: members.reduce((s, m) => s + m.point.lat, 0) / members.length,
        lng: members.reduce((s, m) => s + m.point.lng, 0) / members.length,
      };
      const reach = Math.max(...members.map((m) => distanceMeters(center, m.point)));
      const first = [...members].sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      clusters.push({
        category,
        categoryName: categories[category].name,
        institution: categories[category].institution as InstitutionId,
        count: members.length,
        point: { lat: Number(center.lat.toFixed(6)), lng: Number(center.lng.toFixed(6)) },
        radiusMeters: RADII.find((r) => r >= reach + 50) ?? 2000,
        address: members.find((m) => m.address)?.address ?? null,
        firstAt: first.at.toISOString(),
        requestIds: members.map((m) => m.id),
      });
      const taken = new Set(members.map((m) => m.id));
      left = left.filter((r) => !taken.has(r.id));
    }
  }
  return clusters.sort((a, b) => b.count - a.count);
}
