import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Crowds of reports about one problem: joined automatically, and a pile-up is offered as a major outage.
let clock = new Date("2026-12-16T09:00:00Z");
let api: TestApi;
let citizen: Headers;
let water: Headers;
let electricity: Headers;
let center: Headers;

before(async () => {
  api = await startTestApi({ now: () => clock, autoJoin: true });
  citizen = await api.signUpCitizen("crowd@example.test");
  water = await api.login("demo-kurum-water@kentbag.app");
  electricity = await api.login("demo-kurum-electricity@kentbag.app");
  center = await api.login("demo-merkez@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1, on_shift=true", [clock]);
});
after(async () => api.close());

const report = async (category: string, point: { lat: number; lng: number }) => {
  clock = new Date(clock.getTime() + 2 * 60_000);
  const body = { clientRequestId: crypto.randomUUID(), category, description: "Burada sorun var, lütfen bakın.", address: "Pazar yeri", point, photoIds: [] };
  return (await request(api.app).post("/api/requests").set(citizen).send(body).expect(201)).body.request;
};
const row = async (id: string) => (await api.db.query("SELECT status, merged_into, institution_id, team_id, agent_reason FROM request WHERE id=$1", [id])).rows[0];

test("a second report a few steps away joins the first; a farther one stays separate; staff can undo the join", async () => {
  const first = await report("water", { lat: 40.5401, lng: 41.9902 });
  const second = await report("water", { lat: 40.5405, lng: 41.9905 }); // ~50 m
  const far = await report("water", { lat: 40.5440, lng: 41.9902 }); // ~430 m

  const s = await row(second.id);
  assert.equal(s.status, "merged");
  assert.equal(s.merged_into, first.id);
  assert.equal(s.team_id, null, "no second crew");
  assert.equal(s.institution_id, "water");
  assert.match(s.agent_reason, /Otomatik birleştirildi/);
  assert.notEqual((await row(far.id)).status, "merged");

  // The citizen who sent the second report sees it as following the first.
  const mine = (await request(api.app).get(`/api/requests/${second.id}`).set(citizen).expect(200)).body.request;
  assert.ok(mine, "the joined report still opens for its reporter");

  // Another institution cannot undo it; the owner institution can, and the agent takes it from there.
  await request(api.app).post(`/api/staff/requests/${second.id}/unmerge`).set(electricity).send({ reason: "Ayrı sorun" }).expect(404);
  await request(api.app).post(`/api/staff/requests/${second.id}/unmerge`).set(water).send({ reason: "Bu ayrı bir boru" }).expect(200);
  const undone = await row(second.id);
  assert.equal(undone.merged_into, null);
  assert.ok(["routed", "assigned"].includes(undone.status), `status ${undone.status}`);
});

test("five reports of one kind within an hour in one place are offered as a major outage, only to their institution", async () => {
  const base = { lat: 40.5300, lng: 41.9800 };
  // Spread so some join automatically and some do not; all count as people who saw the problem.
  const offsets = [0, 0.0006, 0.0012, 0.0018, 0.0024];
  for (const d of offsets) await report("electricity", { lat: base.lat + d, lng: base.lng + d / 2 });

  const mine = (await request(api.app).get("/api/staff/clusters").set(electricity).expect(200)).body.clusters;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].category, "electricity");
  assert.equal(mine[0].count, 5);
  assert.ok([300, 500, 1000].includes(mine[0].radiusMeters));
  assert.equal((await request(api.app).get("/api/staff/clusters").set(water).expect(200)).body.clusters.length, 0);
  assert.equal((await request(api.app).get("/api/staff/clusters").set(center).expect(200)).body.clusters.length, 1);

  // Once declared, the place is no longer offered.
  await request(api.app)
    .post("/api/staff/incidents")
    .set(electricity)
    .send({ category: "electricity", title: "Trafo arızası", area: { point: mine[0].point, radiusMeters: mine[0].radiusMeters }, hours: 4 })
    .expect(201);
  assert.equal((await request(api.app).get("/api/staff/clusters").set(electricity).expect(200)).body.clusters.length, 0);

  // An hour later a quiet place is not offered either.
  clock = new Date(clock.getTime() + 61 * 60_000);
  assert.equal((await request(api.app).get("/api/staff/clusters").set(center).expect(200)).body.clusters.length, 0);
});

test("when the request others joined is cancelled, the joined reports are freed and handled on their own", async () => {
  const p = { lat: 40.5500, lng: 41.9700 };
  const first = await report("waste", p);
  const second = await report("waste", { lat: p.lat + 0.0003, lng: p.lng });
  assert.equal((await row(second.id)).status, "merged");
  await request(api.app).post(`/api/staff/requests/${first.id}/cancel`).set(center).send({ reason: "Yanlış bildirim, sahada sorun yok." }).expect(200);
  const freed = await row(second.id);
  assert.equal(freed.merged_into, null);
  assert.ok(["routed", "assigned"].includes(freed.status), `status ${freed.status}`);
});

test("a report that is not routed yet cannot gather others", async () => {
  const p = { lat: 40.5600, lng: 41.9600 };
  const first = await report("road", p);
  // Held back for a person (e.g. sent back): not a trusted target.
  await api.db.query("UPDATE request SET status='received', institution_id=NULL WHERE id=$1", [first.id]);
  const second = await report("road", { lat: p.lat + 0.0002, lng: p.lng });
  assert.notEqual((await row(second.id)).status, "merged");
});
