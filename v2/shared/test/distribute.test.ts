import test from "node:test";
import assert from "node:assert/strict";
import { distribute, fallbackTravelMinutes, type CandidateTeam, type DistributeItem } from "../src/index.ts";

const now = new Date("2026-12-16T08:00:00Z");
const base = { lat: 40.54, lng: 41.99 };
const team = (id: string, dx = 0): CandidateTeam => ({
  id,
  name: id,
  onShift: true,
  active: true,
  point: { lat: base.lat, lng: base.lng + dx },
  pointAt: now,
  jobs: [],
});
const item = (i: number, priority: DistributeItem["priority"] = "normal"): DistributeItem => ({
  id: `r${String(i).padStart(2, "0")}`,
  point: { lat: base.lat + (i % 5) * 0.002, lng: base.lng + Math.floor(i / 5) * 0.002 },
  category: "electricity",
  priority,
  createdAt: new Date(now.getTime() - (100 - i) * 60_000),
});

test("20 requests are shared fairly among 5 teams", () => {
  const teams = ["a", "b", "c", "d", "e"].map((id, i) => team(id, i * 0.001));
  const items = Array.from({ length: 20 }, (_, i) => item(i));
  const { plan, unplaced } = distribute({ now, items, teams, travel: fallbackTravelMinutes });
  assert.equal(unplaced.length, 0);
  assert.equal(plan.length, 20);
  const counts = teams.map((t) => plan.filter((p) => p.teamId === t.id).length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, `uneven: ${counts}`);
  // Positions inside each team are 1..n without gaps.
  for (const t of teams) {
    const pos = plan.filter((p) => p.teamId === t.id).map((p) => p.position).sort((a, b) => a - b);
    assert.deepEqual(pos, pos.map((_, i) => i + 1));
  }
});

test("urgent requests are placed first and a busy team gets fewer", () => {
  const busy = team("busy");
  busy.jobs = Array.from({ length: 4 }, (_, i) => ({
    requestId: `old${i}`,
    status: "assigned" as const,
    point: base,
    category: "electricity" as const,
    remainingMinutes: null,
    remainingSetAt: null,
    etaArrival: null,
  }));
  const items = [...Array.from({ length: 6 }, (_, i) => item(i)), item(9, "urgent")];
  const { plan } = distribute({ now, items, teams: [busy, team("free")], travel: fallbackTravelMinutes });
  assert.equal(plan[0].id, "r09");
  const free = plan.filter((p) => p.teamId === "free").length;
  assert.ok(free > plan.length - free, "the idle team should take most of the work");
});

test("teams off shift take nothing; with no team the requests stay unplaced", () => {
  const off = { ...team("off"), onShift: false };
  const r = distribute({ now, items: [item(1)], teams: [off], travel: fallbackTravelMinutes });
  assert.deepEqual(r.unplaced, ["r01"]);
});
