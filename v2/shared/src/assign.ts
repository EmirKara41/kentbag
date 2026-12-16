import { queueEta, type QueueJob, type TravelFn } from "./eta.ts";
import type { CategoryId, Point, Priority } from "./types.ts";

export type CandidateTeam = {
  id: string;
  name: string;
  onShift: boolean;
  active: boolean;
  point: Point | null;
  pointAt: Date | null;
  jobs: QueueJob[];
};

export type TeamChoice = { teamId: string; position: number; arrival: Date | null; reason: string };

export const clock = (d: Date) =>
  new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" }).format(d);

/** Index where a new job enters the queue: urgent goes right after the job in hand. */
function insertIndex(jobs: QueueJob[], priority: Priority) {
  if (priority !== "urgent") return jobs.length;
  const inHand = jobs.findIndex((j) => j.status === "on_site" || j.status === "en_route");
  return inHand === -1 ? 0 : inHand + 1;
}

export function chooseTeam(input: {
  now: Date;
  request: { id: string; point: Point | null; category: CategoryId; priority: Priority };
  teams: CandidateTeam[];
  travel: TravelFn;
}): TeamChoice | null {
  const { now, request, travel } = input;
  const candidates = input.teams
    .filter((t) => t.active && t.onShift)
    .map((team) => {
      const index = insertIndex(team.jobs, request.priority);
      const newJob: QueueJob = {
        requestId: request.id,
        status: "assigned",
        point: request.point,
        category: request.category,
        remainingMinutes: null,
        remainingSetAt: null,
        etaArrival: null,
      };
      const jobs = [...team.jobs.slice(0, index), newJob, ...team.jobs.slice(index)];
      const eta = queueEta({ now, teamPoint: team.point, teamPointAt: team.pointAt, jobs, travel });
      return { team, position: index + 1, arrival: eta[index].arrival, queueLength: team.jobs.length };
    });
  if (!candidates.length) return null;
  const timed = candidates.filter((c) => c.arrival);
  const pick = timed.length
    ? timed.sort((a, b) => a.arrival!.getTime() - b.arrival!.getTime() || a.team.id.localeCompare(b.team.id))[0]
    : candidates.sort((a, b) => a.queueLength - b.queueLength || a.team.id.localeCompare(b.team.id))[0];
  const reason = pick.arrival
    ? `${pick.team.name} seçildi: sırada ${pick.position}. iş, tahmini varış ${clock(pick.arrival)}.`
    : `${pick.team.name} seçildi: varış süresi hesaplanamadı, en kısa sıra seçildi (sırada ${pick.position}. iş).`;
  return { teamId: pick.team.id, position: pick.position, arrival: pick.arrival, reason };
}


export type DistributeItem = { id: string; point: Point | null; category: CategoryId; priority: Priority; createdAt: Date };
export type Allocation = { id: string; teamId: string; position: number; arrival: Date | null };

const urgency: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/**
 * Shares many waiting requests among several teams. Most urgent and oldest go first; each one goes to the team
 * that would reach it soonest given everything already handed out in this plan, so queues even out by arrival
 * time rather than by a plain count, and a team that is far away or busy naturally gets fewer.
 */
export function distribute(input: { now: Date; items: DistributeItem[]; teams: CandidateTeam[]; travel: TravelFn }) {
  const teams = input.teams.filter((t) => t.active && t.onShift).map((t) => ({ ...t, jobs: [...t.jobs] }));
  const order = [...input.items].sort(
    (a, b) => urgency[a.priority] - urgency[b.priority] || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  const plan: Allocation[] = [];
  const unplaced: string[] = [];
  for (const item of order) {
    const choice = chooseTeam({ now: input.now, request: item, teams, travel: input.travel });
    if (!choice) {
      unplaced.push(item.id);
      continue;
    }
    const team = teams.find((t) => t.id === choice.teamId)!;
    team.jobs.splice(choice.position - 1, 0, {
      requestId: item.id,
      status: "assigned",
      point: item.point,
      category: item.category,
      remainingMinutes: null,
      remainingSetAt: null,
      etaArrival: null,
    });
    plan.push({ id: item.id, teamId: team.id, position: choice.position, arrival: choice.arrival });
  }
  return { plan, unplaced };
}
