import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// "Hesap oluştur" on the panel sign-in page: an account that opens nothing until the center approves it.
let api: TestApi;
let center: Headers;
let water: Headers;

before(async () => {
  api = await startTestApi();
  center = await api.login("demo-merkez@kentbag.app");
  water = await api.login("demo-kurum-water@kentbag.app");
});
after(async () => api.close());

const apply = (body: Record<string, unknown>) =>
  request(api.app)
    .post("/api/panel-applications")
    .send({ name: "Ayşe Yılmaz", password: "guclu-sifre-123", phone: "0442 555 12 34", note: "Su idaresi çağrı merkezi", ...body });
const signIn = async (email: string) => {
  const r = await request(api.app).post("/api/auth/sign-in/email").set("Origin", "http://localhost:5173").send({ email, password: "guclu-sifre-123" });
  assert.equal(r.status, 200);
  return { Authorization: `Bearer ${r.headers["set-auth-token"]}` };
};

test("a panel account waits for the center; approved, it opens the institution panel", async () => {
  const created = (await apply({ email: "ayse@su.example.test", role: "institution", institution: "water" }).expect(201)).body.application;
  assert.equal(created.status, "pending");
  assert.equal(created.institutionName, "Su ve Kanalizasyon");

  // Before approval: signed in, but no staff rights and the request is visible to its owner.
  const before = await signIn("ayse@su.example.test");
  assert.equal((await request(api.app).get("/api/me").set(before).expect(200)).body.role, "citizen");
  await request(api.app).get("/api/staff/requests").set(before).expect(403);
  assert.equal((await request(api.app).get("/api/panel-applications/mine").set(before).expect(200)).body.application.status, "pending");

  // Only the center sees and decides.
  await request(api.app).get("/api/staff/panel-applications").set(water).expect(403);
  await request(api.app).post(`/api/staff/panel-applications/${created.id}/approve`).set(water).send({}).expect(403);
  const list = (await request(api.app).get("/api/staff/panel-applications").set(center).expect(200)).body.applications;
  assert.ok(list.some((a: { id: string }) => a.id === created.id));
  await request(api.app).post(`/api/staff/panel-applications/${created.id}/approve`).set(center).send({}).expect(200);
  await request(api.app).post(`/api/staff/panel-applications/${created.id}/approve`).set(center).send({}).expect(409);

  // The old session is closed; a new sign-in has institution rights for water only.
  await request(api.app).get("/api/me").set(before).expect(401);
  const after = await signIn("ayse@su.example.test");
  const me = (await request(api.app).get("/api/me").set(after).expect(200)).body;
  assert.equal(me.role, "institution");
  assert.equal(me.institution, "water");
});

test("rejection needs a reason; an existing address and a missing institution are refused", async () => {
  const r = (await apply({ email: "biri@example.test", role: "center" }).expect(201)).body.application;
  await request(api.app).post(`/api/staff/panel-applications/${r.id}/reject`).set(center).send({ note: "x" }).expect(400);
  await request(api.app).post(`/api/staff/panel-applications/${r.id}/reject`).set(center).send({ note: "Belediyede böyle bir personel yok." }).expect(200);
  const signed = await signIn("biri@example.test");
  assert.equal((await request(api.app).get("/api/me").set(signed).expect(200)).body.role, "citizen");
  assert.equal((await request(api.app).get("/api/panel-applications/mine").set(signed).expect(200)).body.application.status, "rejected");

  await apply({ email: "demo-merkez@kentbag.app", role: "center" }).expect(409);
  await apply({ email: "yeni@example.test", role: "institution" }).expect(400);
  await apply({ email: "kisa@example.test", role: "center", password: "123" }).expect(400);
});
