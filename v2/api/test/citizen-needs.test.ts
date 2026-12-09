import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Citizen needs: honest waiting, saved places, neighborhood notices first, outage check before reporting.
const clock = new Date("2026-12-09T09:00:00Z");
let api: TestApi;
let ali: Headers;
let ayse: Headers;
let center: Headers;
let water: Headers;
const home = { lat: 40.5452, lng: 41.9935 };

before(async () => {
  api = await startTestApi({ now: () => clock });
  ali = await api.signUpCitizen("ali-needs@example.test");
  ayse = await api.signUpCitizen("ayse-needs@example.test");
  center = await api.login("demo-merkez@kentbag.app");
  water = await api.login("demo-kurum-water@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1", [clock]);
});
after(async () => api.close());

const announce = (who: Headers, body: Record<string, unknown>) =>
  request(api.app)
    .post("/api/staff/announcements")
    .set(who)
    .send({ body: "Ana hat bakımı nedeniyle su verilemeyecek.", hours: 6, ...body })
    .expect(201)
    .then((r) => r.body.announcement);

test("a slipped arrival is explained to the citizen with the first promised time", async () => {
  const r = (
    await request(api.app)
      .post("/api/requests")
      .set(ali)
      .send({ clientRequestId: crypto.randomUUID(), category: "water", description: "Sokakta su yok, basınç sıfır.", address: "Sokak", point: home, photoIds: [] })
      .expect(201)
  ).body.request;
  assert.equal(r.status, "assigned");
  const stored = (await api.db.query("SELECT eta_promised, eta_arrival FROM request WHERE id=$1", [r.id])).rows[0];
  assert.ok(stored.eta_promised, "the first arrival time is kept");
  assert.equal(r.waitNote, null, "on time: nothing to explain");
  // The team's earlier job ran long: arrival moved 40 minutes later than promised.
  await api.db.query("UPDATE request SET eta_arrival = eta_promised + interval '40 minutes' WHERE id=$1", [r.id]);
  const v = (await request(api.app).get(`/api/requests/${r.id}`).set(ali).expect(200)).body.request;
  assert.match(v.waitNote, /bir önceki işte.*idi, şimdi/);
});

test("a citizen saves home and work; staff cannot; only known neighborhoods", async () => {
  let places = (await request(api.app).put("/api/places/home").set(ali).send({ point: home, neighborhood: "Cumhuriyet" }).expect(200)).body.places;
  assert.equal(places.length, 1);
  places = (await request(api.app).put("/api/places/work").set(ali).send({ point: { lat: 40.5401, lng: 41.9989 }, neighborhood: "Kale" }).expect(200)).body.places;
  assert.deepEqual(places.map((p: { label: string }) => p.label), ["home", "work"]);
  await request(api.app).put("/api/places/home").set(ali).send({ point: home, neighborhood: "Atlantis" }).expect(400);
  await request(api.app).put("/api/places/garden").set(ali).send({ point: home }).expect(400);
  await request(api.app).get("/api/places").set(center).expect(403);
  assert.equal((await request(api.app).get("/api/places").set(ayse).expect(200)).body.places.length, 0, "each citizen sees only their own");
});

test("notices for home and work come first and say where", async () => {
  await announce(center, { title: "Genel duyuru: bayram mesaisi" });
  await announce(water, { title: "İş yerinin mahallesinde kesinti", category: "water", neighborhood: "Kale" });
  await announce(water, { title: "Evinin çevresinde su kesintisi", category: "water", area: { point: { lat: 40.5455, lng: 41.9938 }, radiusMeters: 500 } });
  await announce(water, { title: "Uzak bir yerde kesinti", category: "water", area: { point: { lat: 40.57, lng: 41.97 }, radiusMeters: 300 } });
  const mine = (await request(api.app).get("/api/announcements").set(ali).expect(200)).body;
  assert.equal(mine.hasPlaces, true);
  assert.deepEqual(
    mine.announcements.slice(0, 2).map((a: { near: string; title: string }) => [a.near, a.title]),
    [
      ["home", "Evinin çevresinde su kesintisi"],
      ["work", "İş yerinin mahallesinde kesinti"],
    ],
  );
  assert.equal(mine.announcements.at(-1).title, "Uzak bir yerde kesinti", "unrelated areas last");
  const water1 = mine.announcements[0];
  assert.equal(water1.categoryName, "Su kesintisi");
  assert.equal(water1.area.radiusMeters, 500);
  const theirs = (await request(api.app).get("/api/announcements").set(ayse).expect(200)).body;
  assert.equal(theirs.hasPlaces, false);
  assert.ok(theirs.announcements.every((a: { near: string | null }) => a.near === null));
});

test("before reporting, a planned outage of the same kind at that spot is shown", async () => {
  const at = (who: Headers, point: { lat: number; lng: number }, category: string) =>
    request(api.app).get("/api/outages").query({ ...point, category }).set(who).expect(200).then((r) => r.body.outages);
  const near = await at(ayse, { lat: 40.5457, lng: 41.994 }, "water");
  assert.deepEqual(near.map((o: { title: string }) => o.title), ["Evinin çevresinde su kesintisi"]);
  assert.ok(near[0].endsAt);
  assert.equal((await at(ayse, { lat: 40.5457, lng: 41.994 }, "electricity")).length, 0, "other kinds do not count");
  assert.equal((await at(ayse, { lat: 40.53, lng: 41.95 }, "water")).length, 0, "far away does not count");
  // A notice given only by neighborhood name reaches the spot through a saved place nearby.
  const byName = await at(ali, { lat: 40.5402, lng: 41.999 }, "water");
  assert.ok(byName.some((o: { title: string }) => o.title === "İş yerinin mahallesinde kesinti"));
});
