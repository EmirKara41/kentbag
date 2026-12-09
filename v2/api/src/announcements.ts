import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import {
  categories,
  institutions,
  noticeCovers,
  noticeEverywhere,
  oltuNeighborhoods,
  type CategoryId,
  type InstitutionId,
  type Point,
} from "@kentbag/shared";
import { placesOf } from "./places.ts";
import { handle, type Context } from "./server.ts";
import { HttpError } from "./errors.ts";
import { getRequest } from "./requests.ts";
import { broadcastToCitizens } from "./push.ts";

const HOUR = 3_600_000;
const body = z.object({
  title: z.string().trim().min(3).max(120),
  body: z.string().trim().min(10).max(1000),
  neighborhood: z.enum(oltuNeighborhoods as [string, ...string[]]).nullable().default(null),
  // What it is about (e.g. water for a planned outage) and, optionally, the area on the map.
  category: z.enum(Object.keys(categories) as [CategoryId, ...CategoryId[]]).nullable().default(null),
  area: z
    .object({
      point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
      radiusMeters: z.union([z.literal(300), z.literal(500), z.literal(1000), z.literal(2000)]),
    })
    .nullable()
    .default(null),
  hours: z.number().int().min(1).max(24 * 30).default(24),
  requestReference: z.string().trim().max(20).optional(),
});

const from = (institution: string | null) => (institution ? institutions[institution as InstitutionId]?.name ?? institution : "Oltu Belediyesi");

/** Notices from the municipality or an institution (planned outage, maintenance) shown on the citizen home screen. */
export function announcementRoutes(ctx: Context): Router {
  const router = express.Router();
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");

  function row(r: Record<string, any>, now: Date) {
    return {
      id: r.id,
      title: r.title,
      body: r.body,
      from: from(r.institution_id),
      institution: r.institution_id,
      neighborhood: r.neighborhood,
      category: r.category ?? null,
      categoryName: r.category ? categories[r.category as CategoryId]?.name ?? null : null,
      area: r.lat == null ? null : { point: { lat: Number(r.lat), lng: Number(r.lng) }, radiusMeters: Number(r.radius_m) },
      requestId: r.request_id,
      requestReference: r.reference ?? null,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      active: new Date(r.starts_at) <= now && now < new Date(r.ends_at),
      createdAt: r.created_at,
    };
  }

  const notice = (r: Record<string, any>) => ({
    point: r.lat == null ? null : ({ lat: Number(r.lat), lng: Number(r.lng) } as Point),
    radiusMeters: r.radius_m == null ? null : Number(r.radius_m),
    neighborhood: r.neighborhood ?? null,
  });
  const active = (now: Date) =>
    ctx.db
      .query(
        `SELECT a.*, r.reference FROM announcement a LEFT JOIN request r ON r.id=a.request_id
         WHERE a.starts_at <= $1 AND a.ends_at > $1 ORDER BY a.created_at DESC LIMIT 50`,
        [now],
      )
      .then((x) => x.rows);

  /** Active notices; those for the citizen's home or work come first and say so. */
  router.get(
    "/announcements",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const now = ctx.now();
      const places = user.role === "citizen" ? await placesOf(ctx.db, user.userId) : [];
      const rank = { home: 0, work: 1, everywhere: 2, elsewhere: 3 };
      const list = (await active(now)).map((r) => {
        const near = places.find((p) => noticeCovers(notice(r), p))?.label ?? null;
        const where: keyof typeof rank = near ?? (noticeEverywhere(notice(r)) ? "everywhere" : "elsewhere");
        return { ...row(r, now), near, where };
      });
      list.sort((a, b) => rank[a.where] - rank[b.where]);
      res.json({ announcements: list.slice(0, 20), hasPlaces: places.length > 0 });
    }),
  );

  /** Before reporting: is there a planned outage of this kind where the citizen is pointing? */
  router.get(
    "/outages",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const q = z
        .object({
          lat: z.coerce.number().min(-90).max(90),
          lng: z.coerce.number().min(-180).max(180),
          category: z.enum(Object.keys(categories) as [CategoryId, ...CategoryId[]]),
        })
        .parse(req.query);
      const point = { lat: q.lat, lng: q.lng };
      // The neighborhood of a saved place close to the spot lets a notice by neighborhood name match too.
      const places = user.role === "citizen" ? await placesOf(ctx.db, user.userId) : [];
      const neighborhood = places.find((p) => noticeCovers({ point: p.point, radiusMeters: 700, neighborhood: null }, { point }))?.neighborhood ?? null;
      const now = ctx.now();
      const outages = (await active(now))
        .filter((r) => r.category === q.category && (noticeEverywhere(notice(r)) || noticeCovers(notice(r), { point, neighborhood })))
        .map((r) => row(r, now));
      res.json({ outages });
    }),
  );

  router.get(
    "/staff/announcements",
    handle(async (req, res) => {
      const user = await staff(req);
      const now = ctx.now();
      const { rows } = await ctx.db.query(
        `SELECT a.*, r.reference FROM announcement a LEFT JOIN request r ON r.id=a.request_id
         WHERE a.ends_at > $1 ORDER BY a.created_at DESC LIMIT 100`,
        [new Date(now.getTime() - 7 * 24 * HOUR)],
      );
      res.json({
        announcements: rows.map((r) => ({ ...row(r, now), canEnd: user.role === "center" || r.institution_id === user.institution })),
      });
    }),
  );

  router.post(
    "/staff/announcements",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = body.parse(req.body);
      const now = ctx.now();
      let requestId: string | null = null;
      if (input.requestReference) {
        const found = (await ctx.db.query("SELECT id FROM request WHERE upper(reference)=upper($1)", [input.requestReference])).rows[0];
        const linked = found ? await getRequest(ctx.db, found.id) : null;
        if (!linked || (user.role === "institution" && linked.institution !== user.institution))
          throw new HttpError(400, "Bu numarada bir talep bulunamadı.");
        requestId = linked.id;
      }
      const id = randomUUID();
      const institution = user.role === "institution" ? user.institution! : null;
      await ctx.db.query(
        `INSERT INTO announcement (id, institution_id, title, body, neighborhood, request_id, starts_at, ends_at, created_by, created_at, category, lat, lng, radius_m)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$7,$10,$11,$12,$13)`,
        [
          id, institution, input.title, input.body, input.neighborhood, requestId, now, new Date(now.getTime() + input.hours * HOUR), user.userId,
          input.category, input.area?.point.lat ?? null, input.area?.point.lng ?? null, input.area?.radiusMeters ?? null,
        ],
      );
      if (ctx.pushSend)
        await broadcastToCitizens(ctx.db, ctx.pushSend, {
          title: `${from(institution)}: ${input.title}`,
          body: input.neighborhood ? `${input.neighborhood} Mah. · ${input.body}` : input.body,
        }).catch((e) => console.error("Announcement push failed", e));
      const { rows } = await ctx.db.query(`SELECT a.*, r.reference FROM announcement a LEFT JOIN request r ON r.id=a.request_id WHERE a.id=$1`, [id]);
      res.status(201).json({ announcement: row(rows[0], now) });
    }),
  );

  router.post(
    "/staff/announcements/:id/end",
    handle(async (req, res) => {
      const user = await staff(req);
      const a = (await ctx.db.query("SELECT * FROM announcement WHERE id=$1", [String(req.params.id)])).rows[0];
      if (!a || (user.role === "institution" && a.institution_id !== user.institution)) throw new HttpError(404, "Duyuru bulunamadı.");
      await ctx.db.query("UPDATE announcement SET ends_at=LEAST(ends_at, $2) WHERE id=$1", [a.id, ctx.now()]);
      res.status(204).end();
    }),
  );

  return router;
}
