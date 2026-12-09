import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import { activeHold, categories, delayOf, institutionIds, institutions, isOpen, type CategoryId, type Hold, type InstitutionId } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { HttpError } from "./errors.ts";
import { insertEvent, rowToRequest } from "./requests.ts";
import { joinIncident } from "./incidents.ts";
import { noteDuplicate } from "./duplicates.ts";
import { hotspotsOf } from "./hotspots.ts";

const HOUR = 3_600_000;
const referenceFor = (id: string) => "KB-" + id.replace(/-/g, "").slice(0, 6).toUpperCase();
const phoneBody = z.object({
  category: z.enum(Object.keys(categories) as [CategoryId, ...CategoryId[]]),
  description: z.string().trim().min(10).max(1000),
  address: z.string().trim().max(300).default(""),
  point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().default(null),
  callerName: z.string().trim().min(2).max(80),
  callerPhone: z
    .string()
    .trim()
    .regex(/^[+0-9 ()-]{7,20}$/, "Telefon numarası rakamlardan oluşmalı.")
    .or(z.literal(""))
    .default(""),
});
const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));
const avg = (v: number[]) => (v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null);

/** The municipal center's own tools: taking a call, the daily summary, and who did what. */
export function centerRoutes(ctx: Context): Router {
  const router = express.Router();
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");

  /** A citizen called 153: the operator records the problem so it goes the same way as an app report. */
  router.post(
    "/staff/requests/phone",
    handle(async (req, res) => {
      const user = await ctx.access.requireRole(req, "center");
      const input = phoneBody.parse(req.body);
      if (!input.point && input.address.length < 5) throw new HttpError(400, "Konum seçin veya adres yazın.");
      const point = input.point ?? (input.address ? await ctx.geocode(input.address) : null);
      const id = randomUUID();
      const now = ctx.now();
      const intake = { channel: "phone", callerName: input.callerName, callerPhone: input.callerPhone, takenBy: user.userId };
      const created = await ctx.db.tx(async (q) => {
        const { rows } = await q.query(
          `INSERT INTO request (id, reference, citizen_id, client_request_id, kind, category, description, address, lat, lng, photo_ids, status, intake, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'{}','received',$11,$12,$12) RETURNING *`,
          [id, referenceFor(id), user.userId, `phone-${id}`, categories[input.category].kind, input.category, input.description, input.address,
            point?.lat ?? null, point?.lng ?? null, JSON.stringify(intake), now],
        );
        await insertEvent(q, { requestId: id, status: "received", type: "created", body: "Talep telefonla alındı.", public: true, actorRole: "center", actorId: user.userId, at: now });
        return rowToRequest(rows[0]);
      });
      const joined = await joinIncident(ctx, created).catch(() => false);
      if (!joined) {
        await noteDuplicate(ctx.db, created).catch((e) => console.error("Duplicate check failed", e));
        await ctx.agent.processRequest(id).catch((e) => console.error("Agent failed for phone request", e));
      }
      const after = (await ctx.db.query("SELECT reference, status FROM request WHERE id=$1", [id])).rows[0];
      res.status(201).json({ request: { id, reference: after.reference, status: after.status, joinedIncident: joined } });
    }),
  );

  /** The last 24 hours at a glance, compared with the 24 hours before. */
  router.get(
    "/staff/summary",
    handle(async (req, res) => {
      const user = await staff(req);
      const now = ctx.now();
      const dayAgo = new Date(now.getTime() - 24 * HOUR);
      const twoDaysAgo = new Date(now.getTime() - 48 * HOUR);
      const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR);
      const scoped = user.role === "institution" ? [user.institution!] : institutionIds;
      const params: unknown[] = [twoDaysAgo, weekAgo];
      const scope = user.role === "institution" ? `AND r.institution_id=$3` : "";
      if (user.role === "institution") params.push(user.institution);
      const { rows } = await ctx.db.query(
        `SELECT r.*, (SELECT count(*) FROM request_supporter s WHERE s.request_id=r.id) AS support_count FROM request r
         WHERE (r.created_at >= $1 OR r.resolved_at >= $2 OR r.status NOT IN ('resolved','cancelled','rejected','merged','referred')) ${scope}`,
        params,
      );
      const all = rows.map((x) => ({ r: rowToRequest(x), x }));
      const issues = all.filter(({ r }) => r.status !== "merged");
      const inDay = (d: Date | null, from: Date, to: Date) => !!d && d >= from && d <= to;
      const open = issues.filter(({ r }) => isOpen(r.status));
      const late = open.filter(({ r, x }) => delayOf(r, now, (x.hold as Hold | null) ?? null));
      const block = (filter: (i: InstitutionId | null) => boolean) => {
        const mine = issues.filter(({ r }) => filter(r.institution));
        const resolvedWeek = mine.filter(({ r }) => r.status === "resolved" && r.resolvedAt && r.resolvedAt >= weekAgo);
        return {
          created: mine.filter(({ r }) => inDay(r.createdAt, dayAgo, now) && r.createdAt > dayAgo).length,
          createdBefore: mine.filter(({ r }) => r.createdAt >= twoDaysAgo && r.createdAt <= dayAgo).length,
          resolved: mine.filter(({ r }) => r.status === "resolved" && inDay(r.resolvedAt, dayAgo, now)).length,
          open: mine.filter(({ r }) => isOpen(r.status)).length,
          late: mine.filter(({ r, x }) => isOpen(r.status) && delayOf(r, now, (x.hold as Hold | null) ?? null)).length,
          avgResolutionMinutes: avg(resolvedWeek.filter(({ r }) => r.kind === "issue").map(({ r }) => minutesBetween(r.createdAt, r.resolvedAt!))),
        };
      };
      const byInstitution = scoped.map((id) => ({ institution: id, name: institutions[id].name, ...block((i) => i === id) }));
      const slowest = [...byInstitution].filter((b) => b.late > 0).sort((a, b) => b.late - a.late || (b.avgResolutionMinutes ?? 0) - (a.avgResolutionMinutes ?? 0))[0] ?? null;
      const lowRatings = all
        .filter(({ r, x }) => x.feedback && x.feedback.rating <= 2 && r.resolvedAt && r.resolvedAt >= weekAgo)
        .map(({ r, x }) => ({
          id: r.id,
          reference: r.reference,
          rating: x.feedback.rating as number,
          comment: x.feedback.comment as string,
          institutionName: r.institution ? institutions[r.institution].name : null,
        }))
        .slice(0, 10);
      const incidents = Number(
        (
          await ctx.db.query(
            `SELECT count(*) AS n FROM incident i JOIN request r ON r.id=i.request_id
             WHERE i.status='open' AND r.status NOT IN ('resolved','cancelled') ${user.role === "institution" ? "AND i.institution_id=$1" : ""}`,
            user.role === "institution" ? [user.institution] : [],
          )
        ).rows[0].n,
      );
      const hot = hotspotsOf(
        all
          .filter(({ r }) => r.createdAt >= weekAgo && r.point && !["cancelled", "merged", "referred"].includes(r.status))
          .map(({ r, x }) => ({ point: r.point!, category: r.category, weight: 1 + Number(x.support_count ?? 0), address: r.address })),
        3,
        1,
      )[0];
      res.json({
        at: now,
        total: block(() => true),
        byInstitution: user.role === "center" ? byInstitution : [],
        slowest: slowest && user.role === "center" ? { name: slowest.name, late: slowest.late, avgResolutionMinutes: slowest.avgResolutionMinutes } : null,
        late: late.slice(0, 10).map(({ r, x }) => ({
          id: r.id,
          reference: r.reference,
          categoryName: categories[r.category].name,
          institutionName: r.institution ? institutions[r.institution].name : "Kurum seçilmedi",
          reason: delayOf(r, now, activeHold(x.hold as Hold | null, now) ?? (x.hold as Hold | null) ?? null)!.reason,
        })),
        lowRatings,
        incidents,
        hotspot: hot ?? null,
      });
    }),
  );

  /** Who did what, when: every step of every request, searchable. */
  router.get(
    "/staff/audit",
    handle(async (req, res) => {
      const user = await staff(req);
      const q = z
        .object({ q: z.string().trim().max(80).default(""), who: z.string().trim().max(80).default(""), days: z.coerce.number().int().min(1).max(90).default(7) })
        .parse(req.query);
      const params: unknown[] = [new Date(ctx.now().getTime() - q.days * 24 * HOUR)];
      const where = ["e.created_at >= $1"];
      if (user.role === "institution") {
        params.push(user.institution);
        where.push(`r.institution_id=$${params.length}`);
      }
      if (q.q) {
        params.push(`%${q.q}%`);
        where.push(`(r.reference ILIKE $${params.length} OR e.body ILIKE $${params.length})`);
      }
      if (q.who) {
        params.push(`%${q.who}%`);
        // Citizens are never searched by name here; staff are.
        where.push(`(u.name ILIKE $${params.length} AND e.actor_role <> 'citizen')`);
      }
      const { rows } = await ctx.db.query(
        `SELECT e.id, e.type, e.body, e.public, e.actor_role, e.created_at, e.claimed_at, r.id AS request_id, r.reference, u.name AS actor_name
         FROM request_event e JOIN request r ON r.id=e.request_id LEFT JOIN "user" u ON u.id=e.actor_id
         WHERE ${where.join(" AND ")} ORDER BY e.created_at DESC LIMIT 300`,
        params,
      );
      const roleName = { citizen: "Vatandaş", center: "Merkez", institution: "Kurum", crew: "Ekip", agent: "Ajan (sistem)" } as Record<string, string>;
      res.json({
        entries: rows.map((e) => ({
          id: e.id,
          at: e.created_at,
          claimedAt: e.claimed_at,
          requestId: e.request_id,
          reference: e.reference,
          type: e.type,
          body: e.body,
          public: e.public,
          role: roleName[e.actor_role] ?? e.actor_role,
          // A citizen's name stays out of the trail; staff are named.
          who: e.actor_role === "citizen" || e.actor_role === "agent" ? roleName[e.actor_role] : (e.actor_name ?? roleName[e.actor_role]),
        })),
      });
    }),
  );

  return router;
}
