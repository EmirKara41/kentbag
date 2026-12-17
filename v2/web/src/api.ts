const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") ?? "";
const KEY = "kb.token";

export const session = {
  get: () => sessionStorage.getItem(KEY),
  set: (token: string) => sessionStorage.setItem(KEY, token),
  clear: () => sessionStorage.removeItem(KEY),
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = session.get();
  const response = await fetch(base + path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    if (response.status === 401) {
      session.clear();
      window.dispatchEvent(new Event("kb:signed-out"));
    }
    throw new ApiError(response.status, data.error ?? "Sunucuya ulaşılamadı. Bağlantını kontrol et.");
  }
  return data as T;
}

export type Me = { role: "citizen" | "center" | "institution" | "crew"; name: string; institution?: string; teamId?: string };

export type StaffRequest = {
  id: string;
  reference: string;
  kind: "issue" | "improvement";
  category: string;
  categoryName: string;
  priority: "urgent" | "high" | "normal" | "low";
  status: import("@kentbag/shared").RequestStatus;
  statusLabel: string;
  institution: string | null;
  institutionName: string | null;
  teamId: string | null;
  teamName: string | null;
  queuePosition: number | null;
  address: string;
  point: { lat: number; lng: number } | null;
  description: string;
  etaArrival: string | null;
  etaFinish: string | null;
  agentReason: string | null;
  mergedInto: string | null;
  supportCount: number;
  mergedCount: number;
  referral?: { district: string; province: string | null; contacts: { name: string; phone: string; why: string }[] } | null;
  photoCheck?: { verdict: "ok" | "doubtful" | "unrelated"; note: string } | null;
  resolutionCheck?: { verdict: "confirmed" | "unclear" | "mismatch"; note: string } | null;
  /** Late at its current stage, and why (null when on time). */
  delay: { minutes: number; reason: string } | null;
  /** Paused by the crew: reason and the date they will continue. */
  hold?: { reason: "material" | "weather" | "access" | "other"; note: string; until: string; at: string } | null;
  /** Came by phone to the center: who called and how to reach them. */
  intake?: { channel: "phone"; callerName: string; callerPhone: string } | { channel: "crew"; teamName: string } | null;
  /** The citizen's rating after the fix. */
  feedback: { rating: number; comment: string; at: string } | null;
  /** A likely earlier report of the same problem, suggested for merging. */
  duplicateHint: { id: string; reference: string; distanceMeters: number; createdAt: string } | null;
  /** Messages with the citizen; awaitingReply when the citizen wrote last. */
  messages?: { count: number; awaitingReply: boolean };
  /** The institution that sent it back to the center as not theirs. */
  sentBack?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StaffRequestDetail = StaffRequest & {
  citizenName?: string;
  merged: { id: string; reference: string }[];
  mergedIntoReference: string | null;
  photos: string[];
  resolutionNote?: string | null;
  resolutionPhotos: string[];
  events: { id: string; status: string; type: string; body: string; public: boolean; actorRole: string; at: string }[];
};

export type TeamBoard = {
  id: string;
  name: string;
  institution: string;
  institutionName: string;
  onShift: boolean;
  active: boolean;
  locatedAt: string | null;
  shifts: { weekday: number; starts: string; ends: string }[];
  jobs: StaffRequest[];
};

export type AgentSettings = { center: boolean; institutions: Record<string, boolean> };

export type Announcement = {
  id: string;
  title: string;
  body: string;
  from: string;
  institution: string | null;
  neighborhood: string | null;
  requestReference: string | null;
  startsAt: string;
  endsAt: string;
  active: boolean;
  canEnd?: boolean;
  category: string | null;
  categoryName: string | null;
  area: { point: { lat: number; lng: number }; radiusMeters: number } | null;
};

export type Account = {
  userId: string;
  name: string;
  email: string;
  role: "center" | "institution" | "crew";
  roleLabel: string;
  institution: string | null;
  institutionName: string | null;
  teamId: string | null;
  teamName: string | null;
  active: boolean;
};

export type Application = {
  id: string;
  name: string;
  email: string;
  phone: string;
  note: string;
  institutionName: string;
  teamName: string;
  status: "pending" | "approved" | "rejected";
  decisionNote: string | null;
  createdAt: string;
};

export type Summary = {
  total: number;
  open: number;
  resolved: number;
  improvements: number;
  merged: number;
  avgArrivalMinutes: number | null;
  avgResolutionMinutes: number | null;
  reopenRate: number | null;
  ratingCount: number;
  avgRating: number | null;
  fastArrivalRate: number | null;
};

export type Report = {
  days: number;
  summary: Summary;
  byInstitution: (Summary & { institution: string; name: string })[];
  byCategory: (Summary & { category: string; name: string; kind: string })[];
  scorecard: (Summary & {
    institution: string;
    name: string;
    score: number | null;
    previous: { score: number | null; avgResolutionMinutes: number | null; avgRating: number | null };
  })[];
  hotspots: { lat: number; lng: number; count: number; category: string; categoryName: string; categoryCount: number; sampleAddress: string | null }[];
  unrouted: number;
};

export type MapData = {
  days: number;
  open: StaffRequest[];
  hotspots: { lat: number; lng: number; count: number; category: string; categoryName: string }[];
};

/** Downloads a file from the API with the session token (CSV export). */
export async function download(path: string, filename: string) {
  const token = session.get();
  const response = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new ApiError(response.status, "Dosya indirilemedi.");
  const url = URL.createObjectURL(await response.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
