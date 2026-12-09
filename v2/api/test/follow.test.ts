import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import type { PushMessage } from "../src/push.ts";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Joining someone else's report ("Ben de etkileniyorum") and keeping track of it, including after staff merge it.
const clock = new Date("2026-11-18T09:00:00Z");
const sent: { tokens: string[]; msg: PushMessage }[] = [];
// South of 40.40 is outside the service area; everything else is Oltu.
const locate = async (p: { lat: number; lng: number }) =>
  p.lat < 40.4 ? { district: "Narman", province: "Erzurum" } : { district: "Oltu", province: "Erzurum" };

let api: TestApi;
let owner: Headers;
let neighbour: Headers;
let third: Headers;
let electricity: Headers;

before(async () => {
  api = await startTestApi({
    now: () => clock,
    locate,
    pushSend: async (tokens, msg) => {
      sent.push({ tokens, msg });
      return { invalidTokens: [] };
    },
  });
  owner = await api.signUpCitizen("sahip@example.test");
  neighbour = await api.signUpCitizen("komsu@example.test");
  third = await api.signUpCitizen("ucuncu@example.test");
  electricity = await api.login("demo-kurum-electricity@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1", [clock]);
  for (const [who, token] of [[owner, "owner-token-123"], [neighbour, "neighbour-token-123"], [third, "third-token-123"]] as const)
    await request(api.app).post("/api/push/token").set(who).send({ token, enabled: true }).expect(204);
});
after(async () => api.close());

const report = (who: Headers, point: { lat: number; lng: number }, address = "Cumhuriyet Mah. Gül Sk. No:12") =>
  request(api.app)
    .post("/api/requests")
    .set(who)
    .send({ clientRequestId: crypto.randomUUID(), category: "electricity", description: "Sokakta elektrik yok, trafo ses çıkarıyor.", address, point, photoIds: [] })
    .expect(201)
    .then((r) => r.body.request);
const nearby = (who: Headers, point: { lat: number; lng: number }) =>
  request(api.app).get("/api/requests/nearby").query({ ...point, category: "electricity" }).set(who).expect(200).then((r) => r.body.requests);
const join = (who: Headers, id: string, point: { lat: number; lng: number }) =>
  request(api.app).post(`/api/requests/${id}/support`).set(who).send({ point });
const mine = (who: Headers) => request(api.app).get("/api/requests/mine").set(who).expect(200).then((r) => r.body.requests);
const resolve = async (id: string, note: string) => {
  const team = (await api.db.query("SELECT team_id FROM request WHERE id=$1", [id])).rows[0].team_id;
  const crew = await api.login(`demo-${team}@kentbag.app`);
  await request(api.app).post(`/api/crew/jobs/${id}/resolve`).set(crew).send({ note, photoIds: [] }).expect(200);
};

test("a follower never sees the reporter's address, not in the app and not in notifications", async () => {
  const here = { lat: 40.552, lng: 41.992 };
  const r = await report(owner, here);
  const followed = (await join(neighbour, r.id, here).expect(200)).body.request;
  assert.equal(followed.address, "");
  const again = (await request(api.app).get(`/api/requests/${r.id}`).set(neighbour).expect(200)).body.request;
  assert.equal(again.address, "");

  sent.length = 0;
  await resolve(r.id, "Trafo sigortası değiştirildi.");
  const toFollower = sent.find((s) => s.tokens.includes("neighbour-token-123"));
  assert.ok(toFollower, "follower is notified");
  assert.ok(!toFollower.msg.body.includes("Gül Sk"), "the reporter's address is not pushed to followers");
});

test("the reporter cannot cancel a problem other people have joined", async () => {
  const here = { lat: 40.556, lng: 41.996 };
  const r = await report(owner, here);
  assert.equal((await request(api.app).get(`/api/requests/${r.id}`).set(owner).expect(200)).body.request.canCancel, true);
  await join(neighbour, r.id, here).expect(200);
  const v = (await request(api.app).get(`/api/requests/${r.id}`).set(owner).expect(200)).body.request;
  assert.equal(v.canCancel, false);
  await request(api.app).post(`/api/requests/${r.id}/cancel`).set(owner).send({ reason: "Yanlışlıkla gönderdim aslında." }).expect(409);
  const followerView = (await request(api.app).get(`/api/requests/${r.id}`).set(neighbour).expect(200)).body.request;
  assert.notEqual(followerView.status, "cancelled");
  // Once the neighbour leaves, the reporter can cancel again.
  await request(api.app).delete(`/api/requests/${r.id}/support`).set(neighbour).expect(204);
  await request(api.app).post(`/api/requests/${r.id}/cancel`).set(owner).send({ reason: "Yanlışlıkla gönderdim aslında." }).expect(200);
});

test("after a merge, people who joined or reported the merged request still get notified and can open what they get", async () => {
  const a = { lat: 40.5605, lng: 41.9905 };
  const b = { lat: 40.561, lng: 41.991 };
  const main = await report(third, a);
  const dup = await report(owner, b);
  await join(neighbour, dup.id, b).expect(200); // the neighbour joined the duplicate; the merge moves them to the main one
  await request(api.app).post(`/api/staff/requests/${dup.id}/merge`).set(electricity).send({ into: main.id }).expect(200);

  sent.length = 0;
  await resolve(main.id, "Trafo yenilendi.");
  // The duplicate's reporter opens their own report; the neighbour now follows the main request.
  for (const [who, token, opens] of [[owner, "owner-token-123", dup.id], [neighbour, "neighbour-token-123", main.id]] as const) {
    const msg = sent.find((s) => s.tokens.includes(token));
    assert.ok(msg, `${token} is notified`);
    assert.equal(msg.msg.data.requestId, opens, "the notification opens the request this person can see");
    const opened = (await request(api.app).get(`/api/requests/${msg.msg.data.requestId}`).set(who).expect(200)).body.request;
    assert.equal(opened.status, "resolved");
  }
});

test("someone already on a merged duplicate is shown as following the main one and is not added twice", async () => {
  const a = { lat: 40.565, lng: 41.995 };
  const main = await report(third, a);
  const dup = await report(owner, { lat: 40.5652, lng: 41.9952 });
  await join(neighbour, dup.id, a).expect(200);
  await request(api.app).post(`/api/staff/requests/${dup.id}/merge`).set(electricity).send({ into: main.id }).expect(200);

  for (const [who, opens] of [[owner, dup.id], [neighbour, main.id]] as const) {
    const listed = (await nearby(who, a)).find((n: { id: string }) => n.id === main.id);
    assert.ok(listed, "the main request is listed");
    assert.equal(listed.supporting, true);
    assert.equal(listed.openId, opens);
    const joined = (await join(who, main.id, a).expect(200)).body.request;
    assert.equal(joined.id, opens, "joining again opens the request already followed");
    const ids = (await mine(who)).map((m: { id: string }) => m.id);
    assert.equal(ids.filter((id: string) => id === main.id || id === dup.id).length, 1, "one entry for the same problem");
  }
});

test("problems outside the service area are not offered to join", async () => {
  const outside = { lat: 40.27, lng: 41.98 };
  const r = await report(owner, outside, "Köy yolu");
  assert.equal(r.status, "referred");
  assert.ok(!(await nearby(neighbour, outside)).some((n: { id: string }) => n.id === r.id));
  const similar = (await request(api.app).get(`/api/staff/requests/${(await report(third, { lat: 40.2702, lng: 41.9802 }, "Köy yolu")).id}/similar`).set(await api.login("demo-merkez@kentbag.app")).expect(200)).body.requests;
  assert.ok(!similar.some((s: { id: string }) => s.id === r.id));
});

test("the home screen lists every open problem around the citizen, whatever the category, and joins from there", async () => {
  const here = { lat: 40.5701, lng: 41.9801 };
  const send = (who: Headers, category: string, point: { lat: number; lng: number }) =>
    request(api.app)
      .post("/api/requests")
      .set(who)
      .send({ clientRequestId: crypto.randomUUID(), category, description: "Bizim sokakta bir sorun var, bakılsın.", address: "Sokak", point, photoIds: [] })
      .expect(201)
      .then((r) => r.body.request);
  const water = await send(owner, "water", { lat: 40.5703, lng: 41.9803 });
  const road = await send(owner, "road", { lat: 40.5699, lng: 41.9799 });
  const mineToo = await send(neighbour, "waste", here);
  const list = (await request(api.app).get("/api/requests/nearby").query(here).set(neighbour).expect(200)).body.requests;
  const ids = list.map((n: { id: string }) => n.id);
  assert.ok(ids.includes(water.id) && ids.includes(road.id), "both categories are listed");
  assert.ok(!ids.includes(mineToo.id), "own reports are not offered");
  const item = list.find((n: { id: string }) => n.id === water.id);
  assert.equal(item.category, "water");
  assert.ok(!("address" in item) && !("description" in item));
  const joined = (await join(neighbour, water.id, here).expect(200)).body.request;
  assert.equal(joined.relation, "following");
  const after = (await request(api.app).get("/api/requests/nearby").query(here).set(neighbour).expect(200)).body.requests;
  assert.equal(after.find((n: { id: string }) => n.id === water.id).supporting, true);
});
