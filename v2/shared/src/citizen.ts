import type { CitizenRequest, Point } from "./types.ts";
import { delayOf, holdReasons, type Hold } from "./delay.ts";
import { clockTime, dateTime } from "./stages.ts";

export function metersBetween(a: Point, b: Point) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** A slip of the arrival time worth telling the citizen about. */
export const SLIP_MINUTES = 10;

/**
 * One honest sentence for the citizen when their request is slower than it should be.
 * The same rules flag it as late on the staff panel, so it can say the municipality has been told.
 */
export function waitNote(
  r: Pick<CitizenRequest, "status" | "kind" | "updatedAt" | "etaArrival" | "etaFinish">,
  promised: Date | null,
  now: Date,
  hold: Hold | null = null,
): string | null {
  if (hold && ["assigned", "en_route", "on_site"].includes(r.status) && new Date(hold.until) > now)
    return `Ekip işi erteledi: ${holdReasons[hold.reason]}${hold.note ? ` (${hold.note})` : ""}. Tahmini devam: ${dateTime(hold.until)}.`;
  if ((r.status === "assigned" || r.status === "en_route") && promised && r.etaArrival) {
    const slip = Math.round((r.etaArrival.getTime() - promised.getTime()) / 60_000);
    if (slip >= SLIP_MINUTES)
      return `Ekip bir önceki işte beklenenden uzun kaldı. Tahmini varış ${clockTime(promised)} idi, şimdi ${clockTime(r.etaArrival)}.`;
  }
  const delay = delayOf(r, now, hold);
  if (!delay) return null;
  const told = "Gecikme belediye panelinde işaretlendi.";
  if (r.kind === "improvement") return `Önerin hâlâ değerlendirmede. ${told}`;
  if (r.status === "received") return `Talebin normalden uzun süredir yönlendirilmeyi bekliyor. ${told}`;
  if (r.status === "routed" || r.status === "returned" || r.status === "reopened")
    return `Şu an bu iş için boşta ekip yok; ilk boşalan ekibe verilecek. ${told}`;
  if (r.status === "on_site") return `İş beklenenden uzun sürüyor; ekip sahada çalışmaya devam ediyor.`;
  return `Ekip tahmini varış saatini geçti; yolda olabilir. ${told}`;
}

export type SavedPlace = { label: "home" | "work"; point: Point; neighborhood: string | null };
export type AreaNotice = { point: Point | null; radiusMeters: number | null; neighborhood: string | null };

/** Does an announcement apply to this place? By drawn area, or by the neighborhood name. */
export function noticeCovers(a: AreaNotice, place: { point: Point; neighborhood?: string | null }) {
  if (a.point && a.radiusMeters && metersBetween(a.point, place.point) <= a.radiusMeters) return true;
  return !!a.neighborhood && a.neighborhood === place.neighborhood;
}

/** An announcement with no area and no neighborhood is for the whole district. */
export const noticeEverywhere = (a: AreaNotice) => !a.point && !a.neighborhood;
