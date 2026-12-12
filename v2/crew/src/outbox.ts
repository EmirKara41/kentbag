import type { LocalPhoto } from "../../shared/client/native.ts";
import { ApiError } from "../../shared/client/api.ts";
import { api } from "./app.ts";

/**
 * Crew actions wait here until they reach the server, so "Vardım" or "Bitti" pressed with no signal is not lost.
 * Each says when it was pressed; the server keeps that as a note next to its own time. Kept on the phone (localStorage).
 */
export type Pending = {
  id: string;
  jobId: string;
  action: "depart" | "arrive" | "remaining" | "resolve" | "decline" | "hold" | "handover";
  body: Record<string, unknown>;
  photos: LocalPhoto[];
  at: string;
};

const KEY = "kb.crew.outbox";

export function pending(): Pending[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Pending[];
  } catch {
    return [];
  }
}

function save(items: Pending[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    // Storage full (photos): keep the action, drop its photos rather than lose the action itself.
    localStorage.setItem(KEY, JSON.stringify(items.map((i) => ({ ...i, photos: [] }))));
  }
}

export function enqueue(item: Omit<Pending, "id" | "at">) {
  save([...pending(), { ...item, id: crypto.randomUUID(), at: new Date().toISOString() }]);
}

let running: Promise<FlushResult> | null = null;
export type FlushResult = { sent: number; offline: boolean; rejected: string[] };

/** Sends waiting actions in order. Stops at the first network failure; a refused action is dropped and reported. */
export function flush(): Promise<FlushResult> {
  running ??= (async () => {
    const result: FlushResult = { sent: 0, offline: false, rejected: [] };
    for (;;) {
      const [next] = pending();
      if (!next) break;
      try {
        const photoIds = await Promise.all(next.photos.map((p) => api.uploadPhoto(p)));
        const body = next.action === "resolve" ? { ...next.body, photoIds } : next.body;
        await api.call(`/api/crew/jobs/${next.jobId}/${next.action}`, { body: { ...body, at: next.at } });
        result.sent++;
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) {
          result.offline = true;
          break;
        }
        // The server said no (the job moved on, or was taken back): nothing to retry.
        result.rejected.push(e instanceof Error ? e.message : "Bir işlem gönderilemedi.");
      }
      save(pending().filter((p) => p.id !== next.id));
    }
    return result;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** The status a job will have once its waiting actions arrive. */
export function localStatus(jobId: string, status: string) {
  let s = status;
  for (const p of pending().filter((x) => x.jobId === jobId)) {
    if (p.action === "depart") s = "en_route";
    if (p.action === "arrive") s = "on_site";
    if (p.action === "resolve" || p.action === "decline" || p.action === "handover") s = "gone";
  }
  return s;
}
