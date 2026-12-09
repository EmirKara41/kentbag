import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Faz 3: citizen rating after a fix, delay alerts, merge suggestions and the panel map.
let clock = new Date("2026-12-09T09:00:00Z");
let api: TestApi;
let ali: Headers;
let ayse: Headers;
let center: Headers;
let water: Headers;

before(async () => {
  api = await startTestApi({ now: () => clock });
  ali = await api.signUpCitizen("ali-f3@example.test");
  ayse = await api.signUpCitizen("ayse-f3@example.test");
  center = await api.login("demo-merkez@kentbag.app");
  water = await api.login("demo-kurum-water@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1", [clock]);
});
after(async () => api.close());

const report = (who: Headers, category: string, point: { lat: number; lng: number }) =>
  request(api.app)
    .post("/api/requests")
    .set(who)
    .send({ clientRequestId: crypto.randomUUID(), category, description: "Sokakta bir sorun var, lütfen bakılsın.", address: "Sokak", point, photoIds: [] })
    .expect(201)
    .then((r) => r.body.request);
const staffView = (id: string, who = center) => request(api.app).get(`/api/staff/requests/${id}`).set(who).expect(200).then((r) => r.body.request);
const citizenView = (id: string, who = ali) => request(api.app).get(`/api/requests/${id}`).set(who).expect(200).then((r) => r.body.request);
const resolve = async (id: string) => {
  const team = (await api.db.query("SELECT team_id FROM request WHERE id=$1", [id])).rows[0].team_id;
  const crew = await api.login(`demo-${team}@kentbag.app`);
  await request(api.app).post(`/api/crew/jobs/${id}/resolve`).set(crew).send({ note: "Boru tamir edildi, su verildi.", photoIds: [] }).expect(200);
};

test("after the fix the reporter confirms it with a 1-5 rating, once; staff and reports see it", async () => {
  const r = await report(ali, "water", { lat: 40.531, lng: 41.981 });
  await request(api.app).post(`/api/requests/${r.id}/feedback`).set(ali).send({ rating: 5 }).expect(409); // not done yet
  assert.equal((await citizenView(r.id)).canRate, false);
  await resolve(r.id);
  assert.equal((await citizenView(r.id)).canRate, true);
  await request(api.app).post(`/api/requests/${r.id}/feedback`).set(ali).send({ rating: 6 }).expect(400);
  await request(api.app).post(`/api/requests/${r.id}/feedback`).set(ayse).send({ rating: 4 }).expect(404); // not hers
  const rated = (await request(api.app).post(`/api/requests/${r.id}/feedback`).set(ali).send({ rating: 4, comment: "Hızlı geldiler." }).expect(200)).body.request;
  assert.equal(rated.feedback.rating, 4);
  assert.equal(rated.canRate, false);
  await request(api.app).post(`/api/requests/${r.id}/feedback`).set(ali).send({ rating: 1 }).expect(409);
  assert.equal((await staffView(r.id)).feedback.comment, "Hızlı geldiler.");
  const reportData = (await request(api.app).get("/api/staff/reports").set(center).expect(200)).body;
  assert.equal(reportData.summary.ratingCount, 1);
  assert.equal(reportData.summary.avgRating, 4);
  assert.match((await request(api.app).get("/api/staff/reports.csv").set(center).expect(200)).text, /Vatandaş puanı/);

  // "Still broken": reopening clears the rating, a new one comes after the next fix.
  await request(api.app).post(`/api/requests/${r.id}/reopen`).set(ali).send({ note: "Yine akmıyor.", photoIds: [] }).expect(200);
  const reopened = await citizenView(r.id);
  assert.equal(reopened.feedback, null);
  assert.equal(reopened.canRate, false);
});

test("the panel marks late requests and says why", async () => {
  const r = await report(ali, "water", { lat: 40.536, lng: 41.986 });
  let v = await staffView(r.id);
  assert.equal(v.status, "assigned");
  assert.equal(v.delay, null);
  // The crew should have arrived 40 minutes ago.
  await api.db.query("UPDATE request SET eta_arrival=$2 WHERE id=$1", [r.id, new Date(clock.getTime() - 40 * 60_000)]);
  v = await staffView(r.id);
  assert.equal(v.delay.minutes, 40);
  assert.match(v.delay.reason, /varışı 40 dk geçti/);
  const list = (await request(api.app).get("/api/staff/requests").set(water).expect(200)).body.requests;
  assert.ok(list.find((x: { id: string }) => x.id === r.id).delay, "late in the institution's list too");
});

test("a second report of the same problem nearby is suggested for merging; staff can merge or keep it separate", async () => {
  const first = await report(ali, "water", { lat: 40.541, lng: 41.991 });
  clock = new Date(clock.getTime() + 60 * 60_000);
  const second = await report(ayse, "water", { lat: 40.5415, lng: 41.9912 }); // ~60 m away, an hour later
  const otherKind = await report(ayse, "road", { lat: 40.5415, lng: 41.9912 });
  const far = await report(ayse, "water", { lat: 40.55, lng: 41.991 }); // ~1 km away
  let v = await staffView(second.id);
  assert.equal(v.duplicateHint.id, first.id);
  assert.equal(v.duplicateHint.reference, first.reference);
  assert.ok(v.duplicateHint.distanceMeters < 100);
  assert.equal((await staffView(otherKind.id)).duplicateHint, null);
  assert.equal((await staffView(far.id)).duplicateHint, null);

  await request(api.app).post(`/api/staff/requests/${second.id}/duplicate/dismiss`).set(center).expect(200);
  assert.equal((await staffView(second.id)).duplicateHint, null);

  const third = await report(ayse, "water", { lat: 40.5411, lng: 41.9911 });
  assert.equal((await staffView(third.id)).duplicateHint.id, first.id);
  await request(api.app).post(`/api/staff/requests/${third.id}/merge`).set(center).send({ into: first.id }).expect(200);
  assert.equal((await staffView(third.id)).duplicateHint, null, "no suggestion once merged");
});

test("the map shows open requests and where problems pile up", async () => {
  for (const d of [0, 0.0003, 0.0006]) await report(ali, "road", { lat: 40.5205 + d, lng: 41.9705 });
  const map = (await request(api.app).get("/api/staff/map").query({ days: 30 }).set(center).expect(200)).body;
  assert.ok(map.open.length >= 3);
  assert.ok(map.open.every((r: { point: unknown; status: string }) => r.point && !["resolved", "cancelled", "merged"].includes(r.status)));
  const spot = map.hotspots.find((h: { lat: number; lng: number }) => Math.abs(h.lat - 40.521) < 0.002 && Math.abs(h.lng - 41.9705) < 0.002);
  assert.ok(spot, "the three road reports form a hotspot");
  assert.ok(spot.count >= 3);
  assert.equal(spot.categoryName, "Yol hasarı");
  // An institution sees only its own requests.
  const waterMap = (await request(api.app).get("/api/staff/map").set(water).expect(200)).body;
  assert.ok(waterMap.open.every((r: { institution: string }) => r.institution === "water"));
  assert.ok(!waterMap.hotspots.some((h: { category: string }) => h.category === "road"));
});

test("an institution is not told about a possible duplicate it cannot see", async () => {
  const first = await report(ali, "water", { lat: 40.5121, lng: 41.9621 });
  clock = new Date(clock.getTime() + 10 * 60_000);
  const second = await report(ayse, "water", { lat: 40.5122, lng: 41.9622 });
  assert.equal((await staffView(second.id, water)).duplicateHint.id, first.id, "water sees it while both are water's");
  // The first one now belongs to another institution: water may no longer learn about it.
  await api.db.query("UPDATE request SET institution_id='public-works' WHERE id=$1", [first.id]);
  assert.equal((await staffView(second.id, water)).duplicateHint, null);
  assert.equal((await staffView(second.id, center)).duplicateHint.id, first.id, "the center still sees it");
});
