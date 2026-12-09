import test from "node:test";
import assert from "node:assert/strict";
import { noticeCovers, noticeEverywhere, waitNote } from "../src/citizen.ts";

const now = new Date("2026-12-09T12:00:00Z");
const ago = (m: number) => new Date(now.getTime() - m * 60_000);
const later = (m: number) => new Date(now.getTime() + m * 60_000);
const base = { kind: "issue" as const, etaArrival: null, etaFinish: null, updatedAt: ago(1) };

test("a slipped arrival is told with both times", () => {
  const note = waitNote({ ...base, status: "assigned", etaArrival: later(40) }, later(0), now)!;
  assert.match(note, /bir önceki işte/);
  assert.match(note, /idi, şimdi/);
  assert.equal(waitNote({ ...base, status: "assigned", etaArrival: later(5) }, later(0), now), null, "a few minutes is not worth a note");
});

test("waiting too long is explained and the citizen hears the municipality was told", () => {
  assert.match(waitNote({ ...base, status: "routed", updatedAt: ago(45) }, null, now)!, /boşta ekip yok.*belediye/);
  assert.match(waitNote({ ...base, status: "received", updatedAt: ago(20) }, null, now)!, /yönlendirilmeyi bekliyor/);
  assert.match(waitNote({ ...base, status: "on_site", etaFinish: ago(30) }, null, now)!, /uzun sürüyor/);
  assert.equal(waitNote({ ...base, status: "routed", updatedAt: ago(5) }, null, now), null);
  assert.equal(waitNote({ ...base, status: "resolved", updatedAt: ago(999) }, null, now), null);
});

test("a notice reaches a place by drawn area or by neighborhood name", () => {
  const home = { point: { lat: 40.545, lng: 41.993 }, neighborhood: "Cumhuriyet" };
  assert.ok(noticeCovers({ point: { lat: 40.546, lng: 41.993 }, radiusMeters: 500, neighborhood: null }, home));
  assert.ok(!noticeCovers({ point: { lat: 40.56, lng: 41.993 }, radiusMeters: 500, neighborhood: null }, home));
  assert.ok(noticeCovers({ point: null, radiusMeters: null, neighborhood: "Cumhuriyet" }, home));
  assert.ok(!noticeCovers({ point: null, radiusMeters: null, neighborhood: "Kale" }, home));
  assert.ok(noticeEverywhere({ point: null, radiusMeters: null, neighborhood: null }));
});

test("a paused job tells the citizen why and when work continues", () => {
  const until = new Date(now.getTime() + 20 * 3_600_000);
  const note = waitNote({ ...base, status: "on_site" }, null, now, { reason: "material", note: "Boru siparişi verildi", until: until.toISOString(), at: now.toISOString() })!;
  assert.match(note, /erteledi: Malzeme bekleniyor \(Boru siparişi verildi\)\. Tahmini devam:/);
});
