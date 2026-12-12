import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import type { Mail } from "../src/mail.ts";
import { monthOf, monthRange, previousMonth } from "../src/monthly.ts";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// Second round of service needs: messages, handover, send-back, preventive maintenance, monthly survey and report.
let clock = new Date("2026-12-10T09:00:00Z");
let api: TestApi;
let citizen: Headers;
let other: Headers;
let center: Headers;
let water: Headers;
const sent: Mail[] = [];
const pushes: { tokens: string[]; title: string }[] = [];

before(async () => {
  api = await startTestApi({
    now: () => clock,
    mailer: async (m) => void sent.push(m),
    pushSend: async (tokens, msg) => {
      pushes.push({ tokens, title: msg.title });
      return { invalidTokens: [] };
    },
  });
  citizen = await api.signUpCitizen("service-needs@example.test");
  other = await api.signUpCitizen("service-other@example.test");
  center = await api.login("demo-merkez@kentbag.app");
  water = await api.login("demo-kurum-water@kentbag.app");
  await api.db.query("UPDATE team SET located_at=$1, on_shift=true", [clock]);
});
after(async () => api.close());

const tick = () => (clock = new Date(clock.getTime() + 60_000));
const report = (category: string, point = { lat: 40.5401, lng: 41.9902 }) => {
  tick();
  return request(api.app)
    .post("/api/requests")
    .set(citizen)
    .send({ clientRequestId: crypto.randomUUID(), category, description: "Sokakta sorun var, lütfen bakılsın.", address: "Okul önü", point, photoIds: [] })
    .expect(201)
    .then((r) => r.body.request);
};
const teamOf = async (id: string) => (await api.db.query("SELECT team_id FROM request WHERE id=$1", [id])).rows[0].team_id as string;

test("staff, crew and the citizen talk inside a request; nobody else can read it", async () => {
  const r = await report("water");
  const team = await teamOf(r.id);
  const crew = await api.login(`demo-${team}@kentbag.app`);
  await request(api.app).post("/api/push/token").set(citizen).send({ token: "citizen-phone-token", enabled: true });

  const asked = (await request(api.app).post(`/api/crew/jobs/${r.id}/messages`).set(crew).send({ body: "Kapı kapalı, tam yer neresi?" }).expect(201)).body.messages;
  assert.equal(asked.length, 1);
  assert.ok(pushes.some((p) => p.tokens.includes("citizen-phone-token") && /mesaj/.test(p.title)), "the citizen is told");

  const mine = (await request(api.app).get(`/api/requests/${r.id}/messages`).set(citizen).expect(200)).body.messages;
  assert.equal(mine[0].from.endsWith("ekibi"), true);
  assert.equal(mine[0].mine, false);
  await request(api.app).post(`/api/requests/${r.id}/messages`).set(citizen).send({ body: "Okulun arka kapısı, yeşil bina." }).expect(201);

  const job = (await request(api.app).get("/api/crew/queue").set(crew).expect(200)).body.jobs.find((j: { id: string }) => j.id === r.id);
  assert.deepEqual(job.messages, { count: 2, awaitingReply: true });
  const seen = (await request(api.app).get(`/api/staff/requests/${r.id}`).set(water).expect(200)).body.request;
  assert.deepEqual(seen.messages, { count: 2, awaitingReply: true });

  // Another citizen (even a follower) and another institution cannot read or write.
  await request(api.app).get(`/api/requests/${r.id}/messages`).set(other).expect(404);
  const power = await api.login("demo-kurum-electricity@kentbag.app");
  await request(api.app).get(`/api/staff/requests/${r.id}/messages`).set(power).expect(404);
  await request(api.app).post(`/api/requests/${r.id}/messages`).set(citizen).send({ body: "x" }).expect(400);
});

test("a crew hands a job to another team of the same institution, with a reason", async () => {
  const r = await report("water");
  const team = await teamOf(r.id);
  const crew = await api.login(`demo-${team}@kentbag.app`);
  const { handoverTeams } = (await request(api.app).get("/api/crew/queue").set(crew).expect(200)).body;
  assert.ok(handoverTeams.length >= 1 && handoverTeams.every((t: { id: string }) => t.id !== team));
  const target = handoverTeams[0].id;
  await api.db.query("UPDATE team SET active=false WHERE id=$1", [target]);
  await request(api.app).post(`/api/crew/jobs/${r.id}/handover`).set(crew).send({ teamId: target, reason: "Bu iş kanalizasyon hattında, onların aracı var." }).expect(409);
  await api.db.query("UPDATE team SET active=true WHERE id=$1", [target]);
  await request(api.app).post(`/api/crew/jobs/${r.id}/handover`).set(crew).send({ teamId: target, reason: "kısa" }).expect(400);
  await request(api.app).post(`/api/crew/jobs/${r.id}/handover`).set(crew).send({ teamId: "elk-ariza", reason: "Bu iş elektrikçilerin, onlara gitsin." }).expect(400);
  await request(api.app).post(`/api/crew/jobs/${r.id}/handover`).set(crew).send({ teamId: target, reason: "Bu iş kanalizasyon hattında, onların aracı var." }).expect(200);
  assert.equal(await teamOf(r.id), target);
  // The old crew no longer sees it; the request says who handed it over and why.
  await request(api.app).post(`/api/crew/jobs/${r.id}/handover`).set(crew).send({ teamId: team, reason: "Geri alıyorum, bizim işimiz." }).expect(409);
  const staffView = (await request(api.app).get(`/api/staff/requests/${r.id}`).set(water).expect(200)).body.request;
  assert.match(staffView.agentReason, /devretti: Bu iş kanalizasyon/);
});

test("an institution sends a request that is not theirs back; the agent leaves it for the center", async () => {
  const r = await report("water");
  await request(api.app).post(`/api/staff/requests/${r.id}/send-back`).set(water).send({ reason: "kısa" }).expect(400);
  const power = await api.login("demo-kurum-electricity@kentbag.app");
  await request(api.app).post(`/api/staff/requests/${r.id}/send-back`).set(power).send({ reason: "Bizim değil, başka kurumun işi." }).expect(404);
  const back = (await request(api.app).post(`/api/staff/requests/${r.id}/send-back`).set(water).send({ reason: "Su hattı değil, yağmur suyu kanalı; Fen İşleri bakmalı." }).expect(200)).body.request;
  assert.equal(back.status, "received");
  assert.equal(back.institution, null);
  assert.equal(back.sentBack, "water");
  // The agent does not route it again on its own.
  const after = (await request(api.app).get(`/api/staff/requests/${r.id}`).set(center).expect(200)).body.request;
  assert.equal(after.status, "received");
  // The citizen is told in plain words; the institution's reason stays inside.
  const mine = (await request(api.app).get(`/api/requests/${r.id}`).set(citizen).expect(200)).body.request;
  assert.ok(mine.events.some((e: { body: string }) => /belediyeye geri gönderildi/.test(e.body)));
  // The center routes it by hand.
  await request(api.app).post(`/api/staff/requests/${r.id}/route`).set(center).send({ institution: "public-works" }).expect(200);
});

test("the center plans maintenance where problems repeat; the institution closes it; citizens are told", async () => {
  const body = { category: "road", title: "Okul önü yolunun yenilenmesi", note: "Asfalt tamamen yenilenecek.", point: { lat: 40.5401, lng: 41.9902 }, radiusMeters: 200, dueDate: "2026-12-20", announce: true };
  await request(api.app).post("/api/staff/maintenance").set(water).send(body).expect(403);
  const m = (await request(api.app).post("/api/staff/maintenance").set(center).send(body).expect(201)).body.maintenance;
  assert.equal(m.institution, "public-works");
  assert.equal(m.status, "planned");
  const notice = (await api.db.query("SELECT * FROM announcement WHERE title LIKE 'Planlı bakım:%'")).rows[0];
  assert.equal(notice.category, "road");

  // Water does not see the roads' work; roads does and closes it.
  assert.deepEqual((await request(api.app).get("/api/staff/maintenance").set(water).expect(200)).body.maintenance, []);
  await request(api.app).post(`/api/staff/maintenance/${m.id}/done`).set(water).send({ note: "Yapıldı, bitti." }).expect(404);
  const roads = await api.login("demo-kurum-public-works@kentbag.app");
  await request(api.app).post(`/api/staff/maintenance/${m.id}/cancel`).set(roads).send({}).expect(403);
  await request(api.app).post(`/api/staff/maintenance/${m.id}/done`).set(roads).send({ note: "" }).expect(400);
  const done = (await request(api.app).post(`/api/staff/maintenance/${m.id}/done`).set(roads).send({ note: "Yol baştan asfaltlandı." }).expect(200)).body.maintenance;
  assert.equal(done.status, "done");
  await request(api.app).post(`/api/staff/maintenance/${m.id}/done`).set(roads).send({ note: "Yol baştan asfaltlandı." }).expect(409);
});

test("the satisfaction survey comes once a month and results are anonymous", async () => {
  // A citizen who has reported something is asked; a brand-new one is not.
  const fresh = await api.signUpCitizen("service-fresh@example.test");
  assert.equal((await request(api.app).get("/api/survey").set(fresh).expect(200)).body.due, false);
  const s = (await request(api.app).get("/api/survey").set(citizen).expect(200)).body;
  assert.equal(s.due, true);
  assert.equal(s.monthName, "Aralık 2026");
  await request(api.app).post("/api/survey").set(citizen).send({ rating: 6 }).expect(400);
  await request(api.app).post("/api/survey").set(citizen).send({ rating: 4, comment: "Ekipler hızlı geliyor." }).expect(201);
  await request(api.app).post("/api/survey").set(citizen).send({ rating: 5 }).expect(409);
  assert.equal((await request(api.app).get("/api/survey").set(citizen).expect(200)).body.due, false);
  await request(api.app).get("/api/survey").set(water).expect(403);

  const results = (await request(api.app).get("/api/staff/survey").set(water).expect(200)).body;
  assert.deepEqual(results.months[0], { month: "2026-12", monthName: "Aralık 2026", count: 1, avg: 4, lowShare: 0, highShare: 100 });
  assert.equal(results.comments[0].comment, "Ekipler hızlı geliyor.");
  assert.equal(JSON.stringify(results).includes("service-needs"), false, "no names or addresses");
});

test("months follow Turkey's clock", () => {
  assert.equal(monthOf(new Date("2026-11-30T21:30:00Z")), "2026-12");
  assert.equal(previousMonth("2026-01"), "2025-12");
  const { since, until } = monthRange("2026-12");
  assert.equal(since.toISOString(), "2026-11-30T21:00:00.000Z");
  assert.equal(until.toISOString(), "2026-12-31T21:00:00.000Z");
});

test("the monthly report goes out once, on the 1st, to managers with real addresses", async () => {
  await api.db.query(`UPDATE "user" SET email='baskan@belediye.example' WHERE email='demo-merkez@kentbag.app'`);
  await api.db.query(`UPDATE "user" SET email='su@belediye.example' WHERE email='demo-kurum-water@kentbag.app'`);
  clock = new Date("2027-01-01T06:00:00Z");
  const preview = (await request(api.app).get("/api/staff/monthly-report").set(center).expect(200)).body.report;
  assert.equal(preview.month, "2026-12");
  assert.ok(preview.summary.total >= 3);
  assert.equal(preview.survey.count, 1);
  assert.equal(preview.maintenance.done, 1);
  const theirs = (await request(api.app).get("/api/staff/monthly-report").set(water).expect(200)).body.report;
  assert.equal(theirs.scope, "Su ve Kanalizasyon");
  assert.equal(theirs.institutions.length, 1);

  await request(api.app).get("/api/cron/monthly-report").expect(401);
  process.env.CRON_SECRET = "test-cron-secret";
  await request(api.app).get("/api/cron/monthly-report").set("Authorization", "Bearer wrong").expect(401);
  const run = (await request(api.app).get("/api/cron/monthly-report").set("Authorization", "Bearer test-cron-secret").expect(200)).body;
  assert.equal(run.month, "2026-12");
  assert.equal(run.sent, 2);
  assert.deepEqual(sent.map((m) => m.to).sort(), ["baskan@belediye.example", "su@belediye.example"]);
  assert.match(sent[0].subject, /Aralık 2026 raporu/);
  assert.ok(!sent.some((m) => m.to.endsWith("@kentbag.app")));
  const again = (await request(api.app).get("/api/cron/monthly-report").set("Authorization", "Bearer test-cron-secret").expect(200)).body;
  assert.equal(again.skipped, "already sent");
  assert.equal(sent.length, 2);
  delete process.env.CRON_SECRET;
});
