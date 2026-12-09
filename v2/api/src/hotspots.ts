import { categories, type CategoryId, type Point } from "@kentbag/shared";

/** Grid cells of about 250 m; enough to see a street or a block, not a single house. */
export const CELL_METERS = 250;

export type Hotspot = {
  lat: number;
  lng: number;
  /** Reports and people who joined them. */
  count: number;
  category: CategoryId;
  categoryName: string;
  /** How many of them are of the main category. */
  categoryCount: number;
  /** An address written in one of the reports, to name the place in a sentence. */
  sampleAddress: string | null;
};

/** Groups reports into cells and returns the busiest ones. */
export function hotspotsOf(items: { point: Point; category: CategoryId; weight: number; address: string }[], min = 2, limit = 30): Hotspot[] {
  const cellLat = CELL_METERS / 111_000;
  const cells = new Map<string, { lat: number; lng: number; count: number; by: Map<CategoryId, number>; addresses: Map<CategoryId, string> }>();
  for (const it of items) {
    const cellLng = cellLat / Math.cos((it.point.lat * Math.PI) / 180);
    const key = `${Math.floor(it.point.lat / cellLat)}:${Math.floor(it.point.lng / cellLng)}`;
    const c = cells.get(key) ?? { lat: 0, lng: 0, count: 0, by: new Map<CategoryId, number>(), addresses: new Map<CategoryId, string>() };
    c.lat += it.point.lat * it.weight;
    c.lng += it.point.lng * it.weight;
    c.count += it.weight;
    c.by.set(it.category, (c.by.get(it.category) ?? 0) + it.weight);
    if (it.address.trim().length >= 4 && !c.addresses.has(it.category)) c.addresses.set(it.category, it.address.trim());
    cells.set(key, c);
  }
  return [...cells.values()]
    .filter((c) => c.count >= min)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((c) => {
      const [top, topCount] = [...c.by.entries()].sort((a, b) => b[1] - a[1])[0];
      return {
        lat: c.lat / c.count,
        lng: c.lng / c.count,
        count: c.count,
        category: top,
        categoryName: categories[top].name,
        categoryCount: topCount,
        // Named after a report of the main kind, so the sentence does not mix problems.
        sampleAddress: c.addresses.get(top) ?? null,
      };
    });
}
