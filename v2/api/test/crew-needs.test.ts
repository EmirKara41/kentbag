import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import type { PushMessage } from "../src/push.ts";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Crew needs: pausing a job with a reason and a date, offline actions keeping their real time, thanks from citizens.
let clock = new Date("2026-12-09T08:00:00Z");
const sent: { tokens: string[]; msg: PushMessage }[] = [];
let api: TestApi;
let citizen: Headers;
let center: Headers;

before(async () => {
  api = await startTestApi({
    now: () => clock,
    pushSend: async (tokens, msg) => {
      sent.push({ tokens, msg });
      return { invalidTokens: [] };
    },
  });
  citizen = await api.signUpCitizen("crew-needs@example.test");
  center = await api.login("demo-merkez@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1", [clock]);
  await request(api.app).post("/api/push/token").set(citizen).send({ token: "citizen-token-123", enabled: true }).expect(204);
});
after(async () => api.close());

const minutes = (m: number) => new Date(clock.getTime() + m * 60_000);
async function job(category = "water", point = { lat: 40.5452, lng: 41.9935 }) {
  const r = (
    await request(api.app)
      .post("/api/requests")
      .set(citizen)
      .send({ clientRequestId: crypto.randomUUID(), category, description: "Sokakta su yok, basınç sıfır.", address: "Sokak", point, photoIds: [] })
      .expect(201)
  ).body.request;
  const team = (await api.db.query("SELECT team_id FROM request WHERE id=$1", [r.id])).rows[0].team_id;
  return { id: r.id as string, crew: await api.login(`demo-${team}@kentbag.app`) };
}
const crewDo = (crew: Headers, id: string, action: string, body: Record<string, unknown> = {}) =>
  request(api.app).post(`/api/crew/jobs/${id}/${action}`).set(crew).send(body);

test("the crew pauses a job for material; the citizen is told why and until when, and it is not counted late", async () => {
  const { id, crew } = await job();
  await crewDo(crew, id, "depart").expect(200);
  await crewDo(crew, id, "arrive", { remainingMinutes: 30 }).expect(200);
  await crewDo(crew, id, "hold", { reason: "material", until: minutes(-5).toISOString() }).expect(400);
  await crewDo(crew, id, "hold", { reason: "material", until: minutes(60 * 24 * 20).toISOString() }).expect(400);

  sent.length = 0;
  const until = minutes(60 * 20);
  await crewDo(crew, id, "hold", { reason: "material", note: "Boru siparişi verildi", until: until.toISOString() }).expect(200);
  assert.ok(sent.some((s) => s.tokens.includes("citizen-token-123") && s.msg.title === "İş ertelendi"), "the citizen gets a notification");

  const queue = (await request(api.app).get("/api/crew/queue").set(crew).expect(200)).body;
  assert.equal(queue.jobs.find((j: { id: string }) => j.id === id).hold.reason, "material");

  clock = minutes(180); // well past the original finish estimate
  const v = (await request(api.app).get(`/api/requests/${id}`).set(citizen).expect(200)).body.request;
  assert.match(v.waitNote, /erteledi: Malzeme bekleniyor \(Boru siparişi verildi\)/);
  assert.ok(v.events.some((e: { body: string }) => /Ekip işi erteledi/.test(e.body)));
  const staff = (await request(api.app).get(`/api/staff/requests/${id}`).set(center).expect(200)).body.request;
  assert.equal(staff.delay, null, "paused with a date: not late");
  assert.equal(staff.hold.reason, "material");

  // Back at work: the pause ends.
  await crewDo(crew, id, "remaining", { remainingMinutes: 15 }).expect(200);
  assert.equal((await api.db.query("SELECT hold FROM request WHERE id=$1", [id])).rows[0].hold, null);
});

test("an action sent late from an offline phone notes when it was pressed, but the record keeps server time", async () => {
  const { id, crew } = await job("electricity", { lat: 40.55, lng: 41.99 });
  clock = minutes(40);
  const doneAt = minutes(-25);
  await crewDo(crew, id, "depart", { at: doneAt.toISOString() }).expect(200);
  const ev = (await api.db.query("SELECT created_at, claimed_at FROM request_event WHERE request_id=$1 AND type='depart'", [id])).rows[0];
  assert.equal(new Date(ev.created_at).toISOString(), clock.toISOString(), "server time is the record");
  assert.equal(new Date(ev.claimed_at).toISOString(), doneAt.toISOString(), "the phone's time is kept as a note");
  // A time in the future, or before the job's last change, is not kept at all.
  await crewDo(crew, id, "arrive", { remainingMinutes: 30, at: minutes(30).toISOString() }).expect(200);
  const arrive = (await api.db.query("SELECT claimed_at FROM request_event WHERE request_id=$1 AND type='arrive'", [id])).rows[0];
  assert.equal(arrive.claimed_at, null);
});

test("a pause ends when the job goes to another team, and a stale team cannot pause it", async () => {
  const { id, crew } = await job("water", { lat: 40.548, lng: 41.991 });
  await crewDo(crew, id, "hold", { reason: "weather", until: minutes(600).toISOString() }).expect(200);
  const water = await api.login("demo-kurum-water@kentbag.app");
  const before = (await api.db.query("SELECT team_id FROM request WHERE id=$1", [id])).rows[0].team_id;
  const other = before === "su-ariza" ? "su-kanal" : "su-ariza";
  await request(api.app).post(`/api/staff/requests/${id}/assign`).set(water).send({ teamId: other }).expect(200);
  assert.equal((await api.db.query("SELECT hold FROM request WHERE id=$1", [id])).rows[0].hold, null);
  await crewDo(crew, id, "hold", { reason: "weather", until: minutes(600).toISOString() }).expect(409);
});

test("the crew sees how citizens rated their recent work", async () => {
  const { id, crew } = await job("waste", { lat: 40.54, lng: 41.995 });
  await crewDo(crew, id, "resolve", { note: "Konteyner boşaltıldı, çevre temizlendi.", photoIds: [] }).expect(200);
  await request(api.app).post(`/api/requests/${id}/feedback`).set(citizen).send({ rating: 5, comment: "Çok hızlı geldiler, teşekkürler." }).expect(200);
  const queue = (await request(api.app).get("/api/crew/queue").set(crew).expect(200)).body;
  assert.equal(queue.thanks.count, 1);
  assert.equal(queue.thanks.average, 5);
  assert.deepEqual(queue.thanks.comments, ["Çok hızlı geldiler, teşekkürler."]);
});
