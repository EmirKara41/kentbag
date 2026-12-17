import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// A crew reports a problem it found itself.
let api: TestApi;
let crew: Headers;
let center: Headers;
const pushes: { tokens: string[]; title: string }[] = [];

before(async () => {
  api = await startTestApi({
    pushSend: async (tokens, msg) => {
      pushes.push({ tokens, title: msg.title });
      return { invalidTokens: [] };
    },
  });
  crew = await api.login("demo-fen-yol@kentbag.app");
  center = await api.login("demo-merkez@kentbag.app");
  await api.db.query("UPDATE team SET on_shift=true, located_at=now()");
  await request(api.app).post("/api/push/token").set(crew).send({ token: "crew-phone-token-1", enabled: true });
});
after(async () => api.close());

const send = (body: Record<string, unknown>) =>
  request(api.app)
    .post("/api/crew/reports")
    .set(crew)
    .send({ clientRequestId: crypto.randomUUID(), description: "Kaldırım çökmüş, yayalar yola iniyor.", address: "Lise arkası", point: { lat: 40.546, lng: 41.995 }, ...body });

test("a road crew puts a road problem it found at the end of its own queue", async () => {
  const r = (await send({ category: "road" }).expect(201)).body.request;
  assert.equal(r.status, "assigned");
  assert.equal(r.mine, true);
  const queue = (await request(api.app).get("/api/crew/queue").set(crew).expect(200)).body;
  assert.ok(JSON.stringify(queue).includes(r.reference), "in the crew's own list");
  const row = (await api.db.query("SELECT intake, team_id FROM request WHERE id=$1", [r.id])).rows[0];
  assert.equal(row.intake.channel, "crew");
  assert.equal(row.team_id, "fen-yol");
  // The panel shows where it came from.
  const detail = (await request(api.app).get(`/api/staff/requests/${r.id}`).set(center).expect(200)).body.request;
  assert.equal(detail.intake.channel, "crew");
  const toCrew = pushes.filter((p) => p.tokens.includes("crew-phone-token-1")).map((p) => p.title);
  assert.ok(!toCrew.some((t) => /^Talebin/.test(t)), `no citizen-style push to the crew: ${toCrew}`);
});

test("another institution's problem goes the usual way; swear words are refused", async () => {
  const r = (await send({ category: "electricity", description: "Direkte kablo kopmuş, sarkıyor." }).expect(201)).body.request;
  assert.equal(r.mine, false);
  const row = (await api.db.query("SELECT institution_id FROM request WHERE id=$1", [r.id])).rows[0];
  assert.equal(row.institution_id, "electricity");
  await send({ category: "road", description: "Şerefsiz biri yolu kazmış." }).expect(400);
  await send({ category: "lighting" }).expect(400); // improvements are not crew reports
});
