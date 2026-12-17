import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { PNG, startTestApi, type Headers, type TestApi } from "./harness.ts";

// Who may report, words that are refused, and photos that are refused.
let api: TestApi;
let visitor: Headers;
let resident: Headers;
let safety: "allow" | "block" | "fail" = "allow";
const OLTU = { lat: 40.5452, lng: 41.9988 };
const ISTANBUL = { lat: 41.0082, lng: 28.9784 };

before(async () => {
  api = await startTestApi({
    reporterCheck: true,
    photoJudge: {
      relevance: async () => ({ verdict: "ok", note: "" }),
      resolution: async () => ({ verdict: "unclear", note: "" }),
      safety: async () => {
        if (safety === "fail") throw new Error("model down");
        return { verdict: safety, reason: safety === "block" ? "çıplaklık" : "" };
      },
    },
  });
  visitor = await api.signUpCitizen("visitor@example.test");
  resident = await api.signUpCitizen("resident@example.test");
});
after(async () => api.close());

const report = (who: Headers, extra: Record<string, unknown>) =>
  request(api.app)
    .post("/api/requests")
    .set(who)
    .send({ clientRequestId: crypto.randomUUID(), category: "road", description: "Yolda büyük bir çukur var.", address: "Cumhuriyet Cd.", point: OLTU, photoIds: [], ...extra });

test("someone in Istanbul without a home in Oltu cannot report; in Oltu or as a resident they can", async () => {
  const refused = await report(visitor, { reporterPoint: ISTANBUL }).expect(403);
  assert.match(refused.body.error, /yalnızca Oltu/);
  await report(visitor, {}).expect(403); // no location shared, no home
  await report(visitor, { reporterPoint: OLTU }).expect(201);

  await request(api.app).put("/api/places/home").set(resident).send({ point: OLTU }).expect(200);
  await report(resident, { reporterPoint: ISTANBUL }).expect(201); // lives in Oltu, reports from away
});

test("swear words are refused in reports and messages; normal text goes through", async () => {
  const bad = await report(resident, { description: "Ş.e.r.e.f.s.i.z.l.e.r yolu yapmıyor" }).expect(400);
  assert.match(bad.body.error, /uygunsuz/);
  const ok = (await report(resident, { description: "Sıkıntı büyük, yol çökmüş.", point: { lat: 40.55, lng: 41.98 } }).expect(201)).body.request;
  await request(api.app).post(`/api/requests/${ok.id}/messages`).set(resident).send({ body: "siktir edin artık" }).expect(400);
  await request(api.app).post(`/api/requests/${ok.id}/messages`).set(resident).send({ body: "Ne zaman gelirsiniz?" }).expect(201);
});

test("an indecent photo is refused at upload; an unclear one or a failing check lets it through", async () => {
  const put = (id: string) => request(api.app).put(`/api/photos/${id}`).set(resident).set("Content-Type", "image/png").send(PNG);
  safety = "block";
  const refused = await put("p-block").expect(422);
  assert.match(refused.body.error, /uygunsuz/);
  assert.equal((await api.db.query("SELECT count(*)::int AS n FROM photo WHERE client_id='p-block'")).rows[0].n, 0, "nothing stored");
  safety = "allow";
  await put("p-allow").expect(200);
  safety = "fail";
  await put("p-fail").expect(200);
});
