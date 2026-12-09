import type { CitizenRequest } from "./types.ts";

/** A request that has waited longer than it should at its current stage, and why. */
export type Delay = { minutes: number; reason: string };

/** The crew paused the job (material, weather, access) and said when they will continue. */
export type HoldReason = "material" | "weather" | "access" | "other";
export type Hold = { reason: HoldReason; note: string; until: string; at: string };
export const holdReasons: Record<HoldReason, string> = {
  material: "Malzeme bekleniyor",
  weather: "Hava koşulları uygun değil",
  access: "Yere ulaşılamıyor",
  other: "Başka bir neden",
};
export const activeHold = (hold: Hold | null | undefined, now: Date) => (hold && new Date(hold.until) > now ? hold : null);

/** How long each stage may take before the panel calls it late (minutes; improvements in days). */
export const delayLimits = { received: 15, waiting: 30, arrivalGrace: 15, finishGrace: 15, improvementDays: 7 };

const MINUTE = 60_000;
const since = (from: Date, now: Date) => Math.floor((now.getTime() - from.getTime()) / MINUTE);
const span = (m: number) => (m < 60 ? `${m} dk` : m < 1440 ? `${Math.floor(m / 60)} sa ${m % 60} dk` : `${Math.floor(m / 1440)} gün`);

/**
 * Is this request late at its current stage? Waiting stages count from the last change (updatedAt);
 * crew stages count from the promised arrival or finish time.
 */
export function delayOf(
  r: Pick<CitizenRequest, "status" | "kind" | "updatedAt" | "etaArrival" | "etaFinish">,
  now: Date,
  hold: Hold | null = null,
): Delay | null {
  // Paused by the crew with a date: not late until that date has passed.
  if (hold && ["assigned", "en_route", "on_site"].includes(r.status)) {
    const over = since(new Date(hold.until), now);
    return over >= 0 ? { minutes: over, reason: `Ertelenen iş için verilen tarih geçti (${span(Math.max(1, over))})` } : null;
  }
  const waited = since(r.updatedAt, now);
  if (r.kind === "improvement") {
    if ((r.status === "received" || r.status === "routed") && waited >= delayLimits.improvementDays * 1440)
      return { minutes: waited, reason: `Öneri yanıt bekliyor (${span(waited)})` };
    return null;
  }
  if (r.status === "received" && waited >= delayLimits.received) return { minutes: waited, reason: `Kuruma yönlendirilmeyi bekliyor (${span(waited)})` };
  if ((r.status === "routed" || r.status === "returned" || r.status === "reopened") && waited >= delayLimits.waiting)
    return { minutes: waited, reason: `Ekip atanmayı bekliyor (${span(waited)})` };
  if ((r.status === "assigned" || r.status === "en_route") && r.etaArrival) {
    const late = since(r.etaArrival, now);
    if (late >= delayLimits.arrivalGrace) return { minutes: late, reason: `Ekip tahmini varışı ${span(late)} geçti` };
  }
  if (r.status === "on_site" && r.etaFinish) {
    const late = since(r.etaFinish, now);
    if (late >= delayLimits.finishGrace) return { minutes: late, reason: `Tahmini bitiş ${span(late)} geçti` };
  }
  return null;
}
