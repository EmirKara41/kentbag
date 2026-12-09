import test from "node:test";
import assert from "node:assert/strict";
import { holdChoices, readyNotes, routeUrl } from "../src/crew.ts";

test("continue-later choices are all in the future; today's evening drops out late in the day", () => {
  const morning = new Date(2026, 11, 9, 9, 0);
  assert.deepEqual(holdChoices(morning).map((c) => c.label), ["Bugün 17:00", "Yarın 09:00", "2 gün sonra", "1 hafta sonra"]);
  const evening = new Date(2026, 11, 9, 16, 45);
  assert.ok(!holdChoices(evening).some((c) => c.label === "Bugün 17:00"));
  assert.ok(holdChoices(evening).every((c) => c.until > evening));
});

test("the route opens every stop in order, last one as the destination", () => {
  assert.equal(routeUrl([]), null);
  const url = new URL(routeUrl([{ lat: 40.1, lng: 41.1 }, { lat: 40.2, lng: 41.2 }, { lat: 40.3, lng: 41.3 }])!);
  assert.equal(url.searchParams.get("destination"), "40.3,41.3");
  assert.equal(url.searchParams.get("waypoints"), "40.1,41.1|40.2,41.2");
});

test("ready closing notes are long enough to send as they are", () => {
  for (const notes of Object.values(readyNotes)) for (const n of notes) assert.ok(n.length >= 10, n);
});

test("the shift plan reminds the crew to start, and says when the planned shift is over", async () => {
  const { shiftNow } = await import("../src/crew.ts");
  const monday = (h: number, m = 0) => new Date(2026, 11, 7, h, m); // 7 Dec 2026 is a Monday
  const plan = [{ weekday: 1, starts: "08:00", ends: "17:00" }];
  assert.match(shiftNow(plan, false, monday(9)).hint!, /mesai başladı \(08:00\)/);
  assert.equal(shiftNow(plan, true, monday(9)).hint, null);
  assert.match(shiftNow(plan, true, monday(17, 30)).hint!, /mesai bitti \(17:00\)/);
  assert.equal(shiftNow(plan, false, monday(7)).hint, null);
  assert.equal(shiftNow(plan, false, new Date(2026, 11, 8, 9)).today, null, "no plan on Tuesday");
});
