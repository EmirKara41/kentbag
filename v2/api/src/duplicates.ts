import type { CitizenRequest } from "@kentbag/shared";
import type { Db } from "./db.ts";
import { distanceMeters } from "./nearby.ts";

/** Same category, still open, this close and this recent: probably the same problem reported twice. */
export const DUPLICATE_METERS = 300;
export const DUPLICATE_HOURS = 72;

export type DuplicateHint = { id: string; reference: string; distanceMeters: number; createdAt: string };

/** The nearest likely earlier report of the same problem, or null. Rule-based; staff decide. */
export async function findDuplicate(db: Db, r: CitizenRequest): Promise<DuplicateHint | null> {
  if (!r.point) return null;
  const dLat = DUPLICATE_METERS / 111_000;
  const dLng = dLat / Math.cos((r.point.lat * Math.PI) / 180);
  const { rows } = await db.query(
    `SELECT id, reference, lat, lng, created_at FROM request
     WHERE category=$1 AND id<>$2 AND created_at >= $3 AND created_at <= $4
       AND status NOT IN ('resolved','cancelled','rejected','merged','referred')
       AND lat BETWEEN $5 AND $6 AND lng BETWEEN $7 AND $8
     ORDER BY created_at LIMIT 50`,
    [
      r.category,
      r.id,
      new Date(r.createdAt.getTime() - DUPLICATE_HOURS * 3_600_000),
      r.createdAt,
      r.point.lat - dLat,
      r.point.lat + dLat,
      r.point.lng - dLng,
      r.point.lng + dLng,
    ],
  );
  const best = rows
    .map((x) => ({ x, d: distanceMeters(r.point!, { lat: Number(x.lat), lng: Number(x.lng) }) }))
    .filter((c) => c.d <= DUPLICATE_METERS)
    .sort((a, b) => a.d - b.d)[0];
  if (!best) return null;
  return { id: best.x.id, reference: best.x.reference, distanceMeters: Math.round(best.d), createdAt: new Date(best.x.created_at).toISOString() };
}

/** Looks for an earlier report of the same problem and remembers it on the request. */
export async function noteDuplicate(db: Db, r: CitizenRequest) {
  const hint = await findDuplicate(db, r);
  if (hint) await db.query("UPDATE request SET duplicate_hint=$2 WHERE id=$1", [r.id, JSON.stringify(hint)]);
  return hint;
}
