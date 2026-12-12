import type { Hold, RequestStatus } from "@kentbag/shared";

export type CrewAction = "depart" | "arrive" | "resolve";

/** The single big button for the job in hand. */
export function nextAction(status: RequestStatus): { label: string; action: CrewAction } | null {
  if (status === "assigned") return { label: "Yola çıktım", action: "depart" };
  if (status === "en_route") return { label: "Vardım", action: "arrive" };
  if (status === "on_site") return { label: "Bitti", action: "resolve" };
  return null;
}

export const remainingChoices = [15, 30, 45, 60, 90, 120];

export type CrewJob = {
  id: string;
  reference: string;
  category: string;
  categoryName: string;
  priority: "urgent" | "high" | "normal" | "low";
  status: RequestStatus;
  description: string;
  address: string;
  point: { lat: number; lng: number } | null;
  photos: string[];
  queuePosition: number | null;
  etaArrival: string | null;
  etaFinish: string | null;
  remainingMinutes: number | null;
  createdAt: string;
  /** Paused by the crew, with the reason and the date to continue. */
  hold: Hold | null;
  /** Messages with the citizen; awaitingReply when the citizen wrote last. */
  messages: { count: number; awaitingReply: boolean };
};

export type Queue = {
  team: { id: string; name: string; institution: string; institutionName: string; onShift: boolean; active: boolean };
  jobs: CrewJob[];
  /** The team's weekly plan (weekday 0 = Sunday, local times). */
  shifts: { weekday: number; starts: string; ends: string }[];
  /** How citizens rated this team's work in the last 30 days. */
  thanks: { count: number; average: number; comments: string[] } | null;
  /** Other teams of the same institution a job can be handed to. */
  handoverTeams: { id: string; name: string; onShift: boolean; jobs: number }[];
};

/** Tap-to-fill closing notes; the crew can still edit them. */
export const readyNotes: Record<string, string[]> = {
  electricity: ["Arıza giderildi, elektrik verildi.", "Sigorta değiştirildi, elektrik verildi.", "Hat onarıldı, elektrik verildi."],
  water: ["Boru tamir edildi, su verildi.", "Vana değiştirildi, su verildi.", "Kaçak giderildi, su verildi."],
  waste: ["Konteyner boşaltıldı, çevre temizlendi.", "Moloz ve atıklar toplandı.", "Bölge süpürüldü, atıklar kaldırıldı."],
  road: ["Çukur yamandı, yol trafiğe açık.", "Asfalt onarıldı, yol güvenli.", "Kapak değiştirildi, yol güvenli."],
  ice: ["Tuzlama yapıldı, yol açık.", "Kar ve buz temizlendi.", "Kaldırım kumlandı, kayma riski giderildi."],
};

/** Today's planned shift and whether it says the team should be on or off duty now. */
export function shiftNow(shifts: Queue["shifts"], onShift: boolean, now = new Date()) {
  const today = shifts.find((s) => s.weekday === now.getDay());
  if (!today) return { today: null, hint: null };
  const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const within = hm >= today.starts && hm < today.ends;
  const hint = within && !onShift ? `Planlı mesai başladı (${today.starts}).` : !within && onShift && hm >= today.ends ? `Planlı mesai bitti (${today.ends}).` : null;
  return { today, hint };
}

/** Quick choices for when to continue a paused job, in local time. */
export function holdChoices(now = new Date()) {
  const at = (days: number, hour: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d;
  };
  const list = [
    { label: "Bugün 17:00", until: at(0, 17) },
    { label: "Yarın 09:00", until: at(1, 9) },
    { label: "2 gün sonra", until: at(2, 9) },
    { label: "1 hafta sonra", until: at(7, 9) },
  ];
  return list.filter((c) => c.until.getTime() > now.getTime() + 30 * 60_000);
}

/** All jobs in order in the phone's map app (Google Maps directions, up to 9 stops on the way). */
export function routeUrl(points: { lat: number; lng: number }[]) {
  if (!points.length) return null;
  const last = points[points.length - 1];
  const via = points.slice(0, -1).slice(0, 9).map((p) => `${p.lat},${p.lng}`).join("|");
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${last.lat},${last.lng}${via ? `&waypoints=${encodeURIComponent(via)}` : ""}`;
}
