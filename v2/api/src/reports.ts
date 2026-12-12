import express, { type Router } from "express";
import { z } from "zod";
import { categories, institutionIds, institutions, isOpen, statusLabel, teamById, type InstitutionId } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { rowToRequest } from "./requests.ts";
import { hotspotsOf } from "./hotspots.ts";

/** "Fast" arrival for the scorecard: a crew on site within two hours of the report. */
const FAST_ARRIVAL_MINUTES = 120;

const DAY = 86_400_000;
const query = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });

export type Line = ReturnType<typeof rowToRequest> & {
  arrivedAt: Date | null;
  reopened: boolean;
  supportCount: number;
  rating: number | null;
};

const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));
const average = (values: number[]) => (values.length ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : null);

export function summarize(lines: Line[]) {
  const issues = lines.filter((l) => l.kind === "issue" && l.status !== "merged");
  const arrival = issues.filter((l) => l.arrivedAt).map((l) => minutesBetween(l.createdAt, l.arrivedAt!));
  const resolution = issues.filter((l) => l.status === "resolved" && l.resolvedAt).map((l) => minutesBetween(l.createdAt, l.resolvedAt!));
  const everResolved = issues.filter((l) => l.status === "resolved" || l.reopened);
  const ratings = lines.flatMap((l) => (l.rating == null ? [] : [l.rating]));
  return {
    total: lines.length,
    open: lines.filter((l) => isOpen(l.status)).length,
    resolved: lines.filter((l) => l.status === "resolved").length,
    improvements: lines.filter((l) => l.kind === "improvement").length,
    merged: lines.filter((l) => l.status === "merged").length,
    avgArrivalMinutes: average(arrival),
    avgResolutionMinutes: average(resolution),
    reopenRate: everResolved.length ? Math.round((issues.filter((l) => l.reopened).length / everResolved.length) * 100) : null,
    // Citizens' 1-5 rating after a confirmed fix.
    ratingCount: ratings.length,
    avgRating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
    fastArrivalRate: arrival.length ? Math.round((arrival.filter((m) => m <= FAST_ARRIVAL_MINUTES).length / arrival.length) * 100) : null,
  };
}

/**
 * One number per institution, 0-100, from what citizens feel: 40% satisfaction (rating out of 5), 30% fixes
 * that held (not reopened), 30% fast arrivals (within two hours). Missing parts are left out and the rest reweighted.
 */
export function scoreOf(s: { avgRating: number | null; reopenRate: number | null; fastArrivalRate: number | null }) {
  const parts = [
    { w: 0.4, v: s.avgRating == null ? null : (s.avgRating / 5) * 100 },
    { w: 0.3, v: s.reopenRate == null ? null : 100 - s.reopenRate },
    { w: 0.3, v: s.fastArrivalRate },
  ].filter((p) => p.v != null) as { w: number; v: number }[];
  if (!parts.length) return null;
  const weight = parts.reduce((a, p) => a + p.w, 0);
  return Math.round(parts.reduce((a, p) => a + p.w * p.v, 0) / weight);
}

/** Requests created in [since, until), with what the reports need; optionally one institution's only. */
export async function loadLines(db: Context["db"], since: Date, until: Date, institution?: InstitutionId): Promise<Line[]> {
  const params: unknown[] = [since, until];
  let scope = "";
  if (institution) {
    params.push(institution);
    scope = "AND r.institution_id=$3";
  }
  const { rows } = await db.query(
    `SELECT r.*,
       (SELECT min(e.created_at) FROM request_event e WHERE e.request_id=r.id AND e.type='arrive') AS arrived_at,
       EXISTS (SELECT 1 FROM request_event e WHERE e.request_id=r.id AND e.type='reopen') AS reopened,
       (SELECT count(*) FROM request_supporter s WHERE s.request_id=r.id) AS support_count
     FROM request r WHERE r.created_at >= $1 AND r.created_at < $2 ${scope} ORDER BY r.created_at DESC`,
    params,
  );
  return rows.map((row) => ({
    ...rowToRequest(row),
    arrivedAt: row.arrived_at ? new Date(row.arrived_at) : null,
    reopened: row.reopened,
    supportCount: Number(row.support_count),
    rating: row.feedback?.rating ?? null,
  }));
}

/** Numbers for the center and institutions; institutions see only their own requests. */
export function reportRoutes(ctx: Context): Router {
  const router = express.Router();
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");

  async function load(req: express.Request, previous = false) {
    const user = await staff(req);
    const { days } = query.parse(req.query);
    // The period itself, or the same length just before it (for the scorecard's comparison).
    // Up to and including this moment for the period; the previous one ends where this one starts.
    const until = new Date(ctx.now().getTime() + (previous ? -days * DAY : 1));
    const since = new Date(until.getTime() - days * DAY);
    const lines = await loadLines(ctx.db, since, until, user.role === "institution" ? user.institution : undefined);
    return { user, days, since, lines };
  }

  router.get(
    "/staff/reports",
    handle(async (req, res) => {
      const { user, days, since, lines } = await load(req);
      const before = (await load(req, true)).lines;
      const scopeIds = user.role === "institution" ? [user.institution!] : institutionIds;
      res.json({
        scorecard: scopeIds.map((id) => {
          const now = summarize(lines.filter((l) => l.institution === id));
          const prev = summarize(before.filter((l) => l.institution === id));
          return { institution: id, name: institutions[id].name, ...now, score: scoreOf(now), previous: { score: scoreOf(prev), avgResolutionMinutes: prev.avgResolutionMinutes, avgRating: prev.avgRating } };
        }),
        // Where the same kind of problem keeps coming back: input for repair and investment plans.
        hotspots: hotspotsOf(
          lines
            .filter((l) => l.point && !["cancelled", "merged", "referred"].includes(l.status))
            .map((l) => ({ point: l.point!, category: l.category, weight: 1 + l.supportCount, address: l.address })),
          3,
          10,
        ),
        days,
        since,
        summary: summarize(lines),
        byInstitution: scopeIds.map((id) => ({
          institution: id,
          name: institutions[id].name,
          ...summarize(lines.filter((l) => l.institution === id)),
        })),
        byCategory: (Object.keys(categories) as (keyof typeof categories)[])
          .map((id) => ({ category: id, name: categories[id].name, kind: categories[id].kind, ...summarize(lines.filter((l) => l.category === id)) }))
          .filter((c) => c.total > 0),
        unrouted: user.role === "center" ? lines.filter((l) => !l.institution && isOpen(l.status)).length : 0,
      });
    }),
  );

  router.get(
    "/staff/reports.csv",
    handle(async (req, res) => {
      const { days, lines } = await load(req);
      const iso = (d: Date | null) => (d ? d.toISOString().replace("T", " ").slice(0, 16) : "");
      const cell = (v: unknown) => {
        const s = v == null ? "" : String(v);
        // Quote everything; neutralise spreadsheet formulas from citizen text.
        return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
      };
      const header = ["Referans", "Tür", "Kategori", "Kurum", "Ekip", "Durum", "Öncelik", "Adres", "Oluşturma (UTC)", "Varış (UTC)", "Çözüm (UTC)", "Varış süresi (dk)", "Çözüm süresi (dk)", "Destek", "Yeniden açıldı", "Vatandaş puanı (1-5)"];
      const body = lines.map((l) => [
        l.reference,
        l.kind === "improvement" ? "İyileştirme" : "Arıza",
        categories[l.category].name,
        l.institution ? institutions[l.institution as InstitutionId].name : "",
        l.teamId ? teamById(l.teamId)?.name ?? l.teamId : "",
        statusLabel(l),
        { urgent: "Acil", high: "Yüksek", normal: "Normal", low: "Düşük" }[l.priority],
        l.address,
        iso(l.createdAt),
        iso(l.arrivedAt),
        iso(l.resolvedAt),
        l.arrivedAt ? minutesBetween(l.createdAt, l.arrivedAt) : "",
        l.resolvedAt ? minutesBetween(l.createdAt, l.resolvedAt) : "",
        l.supportCount,
        l.reopened ? "Evet" : "Hayır",
        l.rating ?? "",
      ]);
      const csv = "﻿" + [header, ...body].map((r) => r.map(cell).join(";")).join("\r\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="kentbag-rapor-son-${days}-gun.csv"`);
      res.send(csv);
    }),
  );

  return router;
}
