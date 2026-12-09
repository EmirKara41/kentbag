import test from "node:test";
import assert from "node:assert/strict";
import { delayOf } from "../src/delay.ts";

const now = new Date("2026-12-09T12:00:00Z");
const ago = (m: number) => new Date(now.getTime() - m * 60_000);
const base = { kind: "issue" as const, etaArrival: null, etaFinish: null };

test("waiting stages are late after their limit", () => {
  assert.equal(delayOf({ ...base, status: "received", updatedAt: ago(10) }, now), null);
  assert.match(delayOf({ ...base, status: "received", updatedAt: ago(20) }, now)!.reason, /yönlendirilmeyi bekliyor \(20 dk\)/);
  assert.equal(delayOf({ ...base, status: "routed", updatedAt: ago(25) }, now), null);
  assert.match(delayOf({ ...base, status: "reopened", updatedAt: ago(95) }, now)!.reason, /atanmayı bekliyor \(1 sa 35 dk\)/);
});

test("crew stages are late once the promised time has passed", () => {
  assert.equal(delayOf({ ...base, status: "assigned", updatedAt: ago(500), etaArrival: ago(5) }, now), null);
  const d = delayOf({ ...base, status: "en_route", updatedAt: ago(500), etaArrival: ago(40) }, now)!;
  assert.equal(d.minutes, 40);
  assert.match(d.reason, /varışı 40 dk geçti/);
  assert.match(delayOf({ ...base, status: "on_site", updatedAt: ago(10), etaFinish: ago(16) }, now)!.reason, /bitiş 16 dk/);
});

test("closed requests and fresh improvements are never late", () => {
  for (const status of ["resolved", "cancelled", "merged", "referred", "rejected"] as const)
    assert.equal(delayOf({ ...base, status, updatedAt: ago(10_000) }, now), null);
  assert.equal(delayOf({ ...base, kind: "improvement", status: "routed", updatedAt: ago(60 * 24 * 3) }, now), null);
  assert.match(delayOf({ ...base, kind: "improvement", status: "routed", updatedAt: ago(60 * 24 * 8) }, now)!.reason, /8 gün/);
});

test("a job the crew paused with a date is not late until that date has passed", () => {
  const hold = (until: Date) => ({ reason: "material" as const, note: "", until: until.toISOString(), at: ago(60).toISOString() });
  const job = { ...base, status: "on_site" as const, updatedAt: ago(600), etaFinish: ago(300) };
  assert.equal(delayOf(job, now, hold(new Date(now.getTime() + 3_600_000))), null);
  assert.match(delayOf(job, now, hold(ago(20)))!.reason, /Ertelenen iş için verilen tarih geçti/);
});
