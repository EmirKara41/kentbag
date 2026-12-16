import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Sharing many waiting requests among several teams of one institution.
let clock = new Date("2026-12-16T07:00:00Z");
let api: TestApi;
let citizen: Headers;
let electricity: Headers;
let water: Headers;
const teams = ["elk-ariza", "elk-bakim", "elk-trafo"];

before(async () => {
  api = await startTestApi({ now: () => clock });
  citizen = await api.signUpCitizen("distribute@example.test");
  electricity = await api.login("demo-kurum-electricity@kentbag.app");
  water = await api.login("demo-kurum-water@kentbag.app");
  // Before the shift: nobody is at work, so the agent leaves the new requests waiting for a person.
  await api.db.query("UPDATE team SET on_shift=false, located_at=$1, lat=40.5405, lng=41.9905", [clock]);
});
after(async () => api.close());

const report = async (i: number) => {
  clock = new Date(clock.getTime() + 60_000);
  const point = { lat: 40.538 + (i % 4) * 0.002, lng: 41.988 + Math.floor(i / 4) * 0.002 };
  const body = { clientRequestId: crypto.randomUUID(), category: "electricity", description: `Elektrik yok, sokak ${i}.`, address: `Sokak ${i}`, point, photoIds: [] };
  return (await request(api.app).post("/api/requests").set(citizen).send(body).expect(201)).body.request.id as string;
};

test("12 waiting requests are shared evenly among 3 chosen teams, then applied", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) ids.push(await report(i));
  const statuses = (await api.db.query("SELECT DISTINCT status FROM request WHERE id = ANY($1)", [ids])).rows.map((r) => r.status);
  assert.deepEqual(statuses, ["routed"], "nobody is on shift, so they wait");

  // With no team on shift and none chosen, nothing can be planned.
  const none = (await request(api.app).post("/api/staff/requests/distribute/preview").set(electricity).send({ ids }).expect(200)).body;
  assert.equal(none.plan.length, 0);
  assert.equal(none.skipped.length, 12);

  const preview = (await request(api.app).post("/api/staff/requests/distribute/preview").set(electricity).send({ ids, teamIds: teams }).expect(200)).body;
  assert.equal(preview.plan.length, 12);
  const counts = teams.map((t) => preview.plan.filter((p: { teamId: string }) => p.teamId === t).length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `uneven: ${counts}`);
  assert.equal(preview.teams.length, 3);
  assert.equal(preview.teams[0].onShift, false, "the preview says the team is not at work yet");
  // Nothing changed yet.
  assert.equal((await api.db.query("SELECT count(*)::int AS n FROM request WHERE id = ANY($1) AND team_id IS NOT NULL", [ids])).rows[0].n, 0);

  // Another institution sees none of them.
  const foreign = (await request(api.app).post("/api/staff/requests/distribute/preview").set(water).send({ ids, teamIds: teams }).expect(200)).body;
  assert.equal(foreign.plan.length, 0);

  const assignments = preview.plan.map((p: { id: string; teamId: string; position: number }) => ({ id: p.id, teamId: p.teamId, position: p.position }));
  // A team of another institution is refused for that request, the rest go through.
  assignments[0] = { ...assignments[0], teamId: "su-ariza" };
  const applied = (await request(api.app).post("/api/staff/requests/distribute").set(electricity).send({ assignments }).expect(200)).body;
  assert.equal(applied.done, 11);
  assert.match(applied.results.find((r: { ok: boolean }) => !r.ok).error, /kurumuna ait değil/);

  const rows = (await api.db.query("SELECT team_id, queue_order, agent_reason FROM request WHERE id = ANY($1) AND team_id IS NOT NULL ORDER BY team_id, queue_order", [ids])).rows;
  assert.equal(rows.length, 11);
  for (const t of teams) {
    const order = rows.filter((r) => r.team_id === t).map((r) => Number(r.queue_order));
    assert.deepEqual(order, order.map((_, i) => i + 1), `queue of ${t} has no gaps`);
  }
  assert.match(rows[0].agent_reason, /Toplu dağıtımla/);

  // Applying the same plan again changes nothing: those requests are no longer waiting.
  const again = (await request(api.app).post("/api/staff/requests/distribute").set(electricity).send({ assignments: assignments.slice(1, 3) }).expect(200)).body;
  assert.equal(again.done, 0);
});
