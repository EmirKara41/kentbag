import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { scoreOf } from "../src/reports.ts";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Municipal center needs: phone intake, daily summary, audit trail, scorecard and hotspot report.
let clock = new Date("2026-12-09T09:00:00Z");
let api: TestApi;
let citizen: Headers;
let center: Headers;
let water: Headers;

before(async () => {
  api = await startTestApi({ now: () => clock });
  citizen = await api.signUpCitizen("center-needs@example.test");
  center = await api.login("demo-merkez@kentbag.app");
  water = await api.login("demo-kurum-water@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1", [clock]);
});
after(async () => api.close());

const report = (category: string, point: { lat: number; lng: number }, address = "Sokak") => {
  clock = new Date(clock.getTime() + 60_000);
  return request(api.app)
    .post("/api/requests")
    .set(citizen)
    .send({ clientRequestId: crypto.randomUUID(), category, description: "Sokakta sorun var, lütfen bakılsın.", address, point, photoIds: [] })
    .expect(201)
    .then((r) => r.body.request);
};

test("the center records a phone call as a request; it goes the usual way and shows who called", async () => {
  const call = { category: "water", description: "Arayan: sabahtan beri su yok, yaşlı bir hasta var.", address: "Cumhuriyet Mah. 5. Sokak", point: { lat: 40.5452, lng: 41.9935 }, callerName: "Hatice Yılmaz", callerPhone: "0532 000 00 00" };
  await request(api.app).post("/api/staff/requests/phone").set(water).send(call).expect(403);
  await request(api.app).post("/api/staff/requests/phone").set(center).send({ ...call, callerPhone: "abc" }).expect(400);
  const r = (await request(api.app).post("/api/staff/requests/phone").set(center).send(call).expect(201)).body.request;
  assert.match(r.reference, /^KB-/);
  assert.equal(r.status, "assigned", "routed and assigned like an app report");
  const staff = (await request(api.app).get(`/api/staff/requests/${r.id}`).set(water).expect(200)).body.request;
  assert.equal(staff.intake.callerName, "Hatice Yılmaz");
  assert.equal(staff.intake.callerPhone, "0532 000 00 00");
  const trail = (await request(api.app).get("/api/staff/audit").query({ q: r.reference }).set(center).expect(200)).body.entries;
  const created = trail.find((e: { body: string }) => e.body === "Talep telefonla alındı.");
  assert.equal(created.who, "Demo Belediye Merkezi");
});

test("the daily summary shows what came in, what is late and what citizens disliked", async () => {
  const r = await report("water", { lat: 40.536, lng: 41.986 });
  await api.db.query("UPDATE request SET eta_arrival=$2 WHERE id=$1", [r.id, new Date(clock.getTime() - 40 * 60_000)]);
  const fixed = await report("waste", { lat: 40.54, lng: 41.995 });
  const team = (await api.db.query("SELECT team_id FROM request WHERE id=$1", [fixed.id])).rows[0].team_id;
  const crew = await api.login(`demo-${team}@kentbag.app`);
  await request(api.app).post(`/api/crew/jobs/${fixed.id}/resolve`).set(crew).send({ note: "Konteyner boşaltıldı.", photoIds: [] }).expect(200);
  await request(api.app).post(`/api/requests/${fixed.id}/feedback`).set(citizen).send({ rating: 1, comment: "Çöpler hâlâ etrafta." }).expect(200);

  const s = (await request(api.app).get("/api/staff/summary").set(center).expect(200)).body;
  assert.ok(s.total.created >= 3);
  assert.ok(s.total.resolved >= 1);
  assert.ok(s.late.some((l: { id: string; reason: string }) => l.id === r.id && /varışı/.test(l.reason)));
  assert.equal(s.byInstitution.length, 5);
  assert.equal(s.slowest.name, "Su ve Kanalizasyon");
  assert.deepEqual(s.lowRatings.map((x: { reference: string }) => x.reference), [fixed.reference]);
  const mine = (await request(api.app).get("/api/staff/summary").set(water).expect(200)).body;
  assert.deepEqual(mine.byInstitution, []);
  assert.ok(mine.late.every((l: { institutionName: string }) => l.institutionName === "Su ve Kanalizasyon"));
});

test("the audit trail names staff but never citizens", async () => {
  const r = await report("road", { lat: 40.53, lng: 41.98 });
  const all = (await request(api.app).get("/api/staff/audit").query({ q: r.reference }).set(center).expect(200)).body.entries;
  assert.equal(all.find((e: { type: string }) => e.type === "created").who, "Vatandaş");
  assert.ok(all.some((e: { who: string }) => e.who === "Ajan (sistem)"));
  const byName = (await request(api.app).get("/api/staff/audit").query({ who: "Merkez" }).set(center).expect(200)).body.entries;
  assert.ok(byName.length > 0 && byName.every((e: { who: string }) => e.who === "Demo Belediye Merkezi"));
  // An institution sees only its own requests' steps.
  const theirs = (await request(api.app).get("/api/staff/audit").set(water).expect(200)).body.entries;
  assert.ok(!theirs.some((e: { reference: string }) => e.reference === r.reference));
});

test("the scorecard gives each institution one number with the previous period beside it; repeat problems are named", async () => {
  assert.equal(scoreOf({ avgRating: 5, reopenRate: 0, fastArrivalRate: 100 }), 100);
  assert.equal(scoreOf({ avgRating: null, reopenRate: null, fastArrivalRate: null }), null);
  assert.equal(scoreOf({ avgRating: 4, reopenRate: null, fastArrivalRate: null }), 80, "missing parts are left out");
  for (const d of [0, 0.0002, 0.0004]) await report("road", { lat: 40.5221 + d, lng: 41.9705 }, "Kale Mah. Okul önü");
  const rep = (await request(api.app).get("/api/staff/reports").query({ days: 30 }).set(center).expect(200)).body;
  assert.equal(rep.scorecard.length, 5);
  const waste = rep.scorecard.find((s: { institution: string }) => s.institution === "cleaning");
  assert.equal(waste.avgRating, 1);
  assert.ok(typeof waste.score === "number");
  assert.ok("previous" in waste);
  const spot = rep.hotspots.find((h: { categoryName: string }) => h.categoryName === "Yol hasarı");
  assert.ok(spot && spot.count >= 3);
  assert.equal(spot.sampleAddress, "Kale Mah. Okul önü");
});
