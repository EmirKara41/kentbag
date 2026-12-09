import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Institution needs: major outage mode, bulk actions, weekly shift plans.
let clock = new Date("2026-12-09T09:00:00Z");
let api: TestApi;
let ali: Headers;
let ayse: Headers;
let water: Headers;
let electricity: Headers;
let center: Headers;
const center0 = { lat: 40.5452, lng: 41.9935 };

before(async () => {
  api = await startTestApi({ now: () => clock });
  ali = await api.signUpCitizen("ali-inst@example.test");
  ayse = await api.signUpCitizen("ayse-inst@example.test");
  water = await api.login("demo-kurum-water@kentbag.app");
  electricity = await api.login("demo-kurum-electricity@kentbag.app");
  center = await api.login("demo-merkez@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1", [clock]);
});
after(async () => api.close());

const report = (who: Headers, category: string, point: { lat: number; lng: number }) => {
  clock = new Date(clock.getTime() + 60_000);
  return request(api.app)
    .post("/api/requests")
    .set(who)
    .send({ clientRequestId: crypto.randomUUID(), category, description: "Sokakta sorun var, lütfen bakılsın.", address: "Sokak", point, photoIds: [] })
    .expect(201)
    .then((r) => r.body.request);
};

test("a declared major outage gathers the reports in its area into one job and tells citizens the expected end", async () => {
  const before = await report(ali, "water", { lat: 40.5455, lng: 41.9937 }); // already open inside the area
  await request(api.app)
    .post("/api/staff/incidents")
    .set(electricity)
    .send({ category: "water", title: "Ana boru patladı", area: { point: center0, radiusMeters: 500 }, hours: 6 })
    .expect(403);
  const created = (
    await request(api.app)
      .post("/api/staff/incidents")
      .set(water)
      .send({ category: "water", title: "Ana boru patladı", note: "Cumhuriyet Mahallesi'nde su yok.", area: { point: center0, radiusMeters: 500 }, hours: 6 })
      .expect(201)
  ).body.incident;
  assert.equal(created.joined, 1, "the open report in the area joined");
  assert.equal((await api.db.query("SELECT status, merged_into FROM request WHERE id=$1", [before.id])).rows[0].merged_into, created.requestId);

  const inside = await report(ayse, "water", { lat: 40.546, lng: 41.994 });
  assert.equal(inside.mergedWith, created.reference, "a new report joins at once");
  assert.equal(inside.incident.title, "Ana boru patladı");
  assert.ok(inside.incident.expectedEnd);
  const outside = await report(ayse, "water", { lat: 40.56, lng: 41.99 });
  assert.equal(outside.mergedWith, null);
  const otherKind = await report(ayse, "electricity", { lat: 40.546, lng: 41.994 });
  assert.equal(otherKind.mergedWith, null);

  const outages = (await request(api.app).get("/api/outages").query({ lat: 40.546, lng: 41.994, category: "water" }).set(ayse).expect(200)).body.outages;
  assert.ok(outages.some((o: { title: string }) => o.title === "Ana boru patladı"), "shown before anyone reports it again");

  const list = (await request(api.app).get("/api/staff/incidents").set(water).expect(200)).body.incidents;
  const mine = list.find((i: { id: string }) => i.id === created.id);
  assert.equal(mine.affected, 2);
  assert.equal(mine.open, true);
  assert.equal((await request(api.app).get("/api/staff/incidents").set(electricity).expect(200)).body.incidents.length, 0);

  await request(api.app).post(`/api/staff/incidents/${created.id}/close`).set(water).expect(204);
  const later = await report(ali, "water", { lat: 40.5457, lng: 41.9939 });
  assert.equal(later.mergedWith, null, "after closing, reports are separate again");
});

test("bulk actions: join selected requests into the oldest, cancel with a reason, give to one team", async () => {
  const a = await report(ali, "road", { lat: 40.53, lng: 41.98 });
  const b = await report(ayse, "road", { lat: 40.5302, lng: 41.9802 });
  const c = await report(ayse, "road", { lat: 40.5304, lng: 41.9804 });
  const works = await api.login("demo-kurum-public-works@kentbag.app");
  const merged = (await request(api.app).post("/api/staff/requests/bulk").set(works).send({ ids: [c.id, a.id, b.id], action: "merge" }).expect(200)).body;
  assert.equal(merged.done, 3);
  const rows = (await api.db.query("SELECT id, merged_into FROM request WHERE id = ANY($1::uuid[])", [[b.id, c.id]])).rows;
  assert.ok(rows.every((r) => r.merged_into === a.id), "joined into the oldest");

  const d = await report(ali, "road", { lat: 40.52, lng: 41.97 });
  const e = await report(ali, "road", { lat: 40.521, lng: 41.971 });
  const short = (await request(api.app).post("/api/staff/requests/bulk").set(works).send({ ids: [d.id], action: "cancel", reason: "yok" }).expect(200)).body;
  assert.equal(short.done, 0);
  assert.match(short.results[0].error, /Gerekçe/);
  const reassigned = (await request(api.app).post("/api/staff/requests/bulk").set(works).send({ ids: [d.id, e.id], action: "assign", teamId: "fen-kis" }).expect(200)).body;
  assert.equal(reassigned.done, 2);
  const cancelled = (
    await request(api.app).post("/api/staff/requests/bulk").set(works).send({ ids: [d.id, e.id], action: "cancel", reason: "Mükerrer kayıt, sahada sorun yok." }).expect(200)
  ).body;
  assert.equal(cancelled.done, 2);
  // Another institution's request is refused per item, not for the whole batch.
  const wat = await report(ali, "water", { lat: 40.51, lng: 41.96 });
  const mixed = (await request(api.app).post("/api/staff/requests/bulk").set(works).send({ ids: [wat.id], action: "cancel", reason: "Mükerrer kayıt, sahada sorun yok." }).expect(200)).body;
  assert.equal(mixed.results[0].ok, false);
});

test("an institution plans its teams' week; the crew app gets the plan", async () => {
  const plan = { shifts: [{ weekday: 1, starts: "08:00", ends: "17:00" }, { weekday: 2, starts: "08:00", ends: "17:00" }] };
  await request(api.app).put("/api/staff/teams/elk-ariza/shifts").set(water).send(plan).expect(403);
  await request(api.app).put("/api/staff/teams/su-ariza/shifts").set(water).send({ shifts: [{ weekday: 1, starts: "17:00", ends: "08:00" }] }).expect(400);
  await request(api.app).put("/api/staff/teams/su-ariza/shifts").set(water).send({ shifts: [plan.shifts[0], plan.shifts[0]] }).expect(400);
  const saved = (await request(api.app).put("/api/staff/teams/su-ariza/shifts").set(water).send(plan).expect(200)).body.shifts;
  assert.deepEqual(saved, plan.shifts);
  const board = (await request(api.app).get("/api/staff/teams").set(water).expect(200)).body.teams;
  assert.deepEqual(board.find((t: { id: string }) => t.id === "su-ariza").shifts, plan.shifts);
  const crew = await api.login("demo-su-ariza@kentbag.app");
  assert.deepEqual((await request(api.app).get("/api/crew/queue").set(crew).expect(200)).body.shifts, plan.shifts);
  await request(api.app).put("/api/staff/teams/su-ariza/shifts").set(center).send({ shifts: [] }).expect(200);
});

test("an outage never pulls in a request another institution is handling", async () => {
  const moved = await report(ali, "water", { lat: 40.5605, lng: 41.9705 });
  // The center gave this one to public works (say the pipe is under a road job).
  await api.db.query("UPDATE request SET institution_id='public-works' WHERE id=$1", [moved.id]);
  const created = (
    await request(api.app)
      .post("/api/staff/incidents")
      .set(water)
      .send({ category: "water", title: "Hat arızası", area: { point: { lat: 40.5605, lng: 41.9705 }, radiusMeters: 300 }, hours: 2 })
      .expect(201)
  ).body.incident;
  assert.equal(created.joined, 0);
  assert.equal((await api.db.query("SELECT merged_into FROM request WHERE id=$1", [moved.id])).rows[0].merged_into, null);
  // A new report there still joins, by the agent.
  const fresh = await report(ayse, "water", { lat: 40.5606, lng: 41.9706 });
  assert.equal(fresh.mergedWith, created.reference);
  const ev = (await api.db.query("SELECT actor_role FROM request_event WHERE request_id=$1 AND type='merge'", [fresh.id])).rows[0];
  assert.equal(ev.actor_role, "agent");
});
