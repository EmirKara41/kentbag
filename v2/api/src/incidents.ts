import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import { categories, dateTime, institutions, isOpen, metersBetween, type CategoryId, type CitizenRequest } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { HttpError } from "./errors.ts";
import { getRequest, insertEvent, mergeInto, rowToRequest, saveTransition } from "./requests.ts";

const HOUR = 3_600_000;
const issueCategory = z.enum(
  (Object.keys(categories) as CategoryId[]).filter((id) => categories[id].kind === "issue") as [CategoryId, ...CategoryId[]],
);
const body = z.object({
  category: issueCategory,
  title: z.string().trim().min(3).max(120),
  note: z.string().trim().max(1000).default(""),
  area: z.object({
    point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
    radiusMeters: z.union([z.literal(300), z.literal(500), z.literal(1000), z.literal(2000)]),
  }),
  hours: z.number().int().min(1).max(72),
  teamId: z.string().max(40).optional(),
});

const referenceFor = (id: string) => "KB-" + id.replace(/-/g, "").slice(0, 6).toUpperCase();
type IncidentRow = { id: string; institution_id: string; category: string; lat: number; lng: number; radius_m: number; request_id: string; created_by: string };

/** The open incident a new report belongs to, if it is the same kind of problem inside its area. */
async function incidentFor(ctx: Context, r: CitizenRequest): Promise<{ incident: IncidentRow; primary: CitizenRequest } | null> {
  if (!r.point) return null;
  const { rows } = await ctx.db.query("SELECT * FROM incident WHERE status='open' AND category=$1 ORDER BY created_at DESC", [r.category]);
  for (const incident of rows as IncidentRow[]) {
    if (metersBetween({ lat: Number(incident.lat), lng: Number(incident.lng) }, r.point) > incident.radius_m) continue;
    const primary = await getRequest(ctx.db, incident.request_id);
    if (primary && isOpen(primary.status) && primary.id !== r.id) return { incident, primary };
  }
  return null;
}

/**
 * Called for every new citizen report: inside an open incident's area, the report joins the incident's main
 * request at once, so no second crew is sent and the citizen sees the known expected end.
 */
export async function joinIncident(ctx: Context, r: CitizenRequest) {
  const found = await incidentFor(ctx, r);
  // Only a report that is not another institution's (a new one is not routed yet) joins.
  if (!found || (r.institution && r.institution !== found.incident.institution_id)) return false;
  await mergeInto(ctx, r.id, found.primary, { role: "agent" });
  return true;
}

/** What a citizen whose report joined an incident should see. */
export async function incidentInfo(ctx: Context, primaryId: string) {
  const row = (await ctx.db.query("SELECT title, note, expected_end, status FROM incident WHERE request_id=$1", [primaryId])).rows[0];
  if (!row || row.status !== "open") return null;
  return { title: row.title as string, note: row.note as string, expectedEnd: new Date(row.expected_end).toISOString() };
}

/** Major outages: an institution declares one; reports in its area join a single job. */
export function incidentRoutes(ctx: Context): Router {
  const router = express.Router();
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");

  router.post(
    "/staff/incidents",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = body.parse(req.body);
      const institution = categories[input.category].institution;
      if (user.role === "institution" && user.institution !== institution) throw new HttpError(403, "Bu tür arıza kurumunuzun alanında değil.");
      const now = ctx.now();
      const expectedEnd = new Date(now.getTime() + input.hours * HOUR);
      const id = randomUUID();
      const incidentId = randomUUID();
      const announcementId = randomUUID();
      const { lat, lng } = input.area.point;
      await ctx.db.tx(async (q) => {
        // The main request the whole outage is worked through; it goes to the institution straight away.
        await q.query(
          `INSERT INTO request (id, reference, citizen_id, client_request_id, kind, category, description, address, lat, lng, photo_ids, status, institution_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,'issue',$5,$6,$7,$8,$9,'{}','routed',$10,$11,$11)`,
          [id, referenceFor(id), user.userId, `incident-${incidentId}`, input.category, `${input.title}. ${input.note}`.trim(), input.title, lat, lng, institution, now],
        );
        await insertEvent(q, {
          requestId: id,
          status: "routed",
          type: "incident",
          body: `Büyük arıza kaydı açıldı: ${input.title}. Tahmini bitiş ${dateTime(expectedEnd)}.`,
          public: true,
          actorRole: user.role,
          actorId: user.userId,
          at: now,
        });
        // The citizens' heads-up: shown first to people living there, and before anyone reports it again.
        await q.query(
          `INSERT INTO announcement (id, institution_id, title, body, neighborhood, request_id, starts_at, ends_at, created_by, created_at, category, lat, lng, radius_m)
           VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$6,$9,$10,$11,$12)`,
          [
            announcementId, institution, input.title, `${input.note ? `${input.note} ` : ""}Ekipler çalışıyor; tahmini bitiş ${dateTime(expectedEnd)}.`,
            id, now, expectedEnd, user.userId, input.category, lat, lng, input.area.radiusMeters,
          ],
        );
        await q.query(
          `INSERT INTO incident (id, institution_id, category, title, note, lat, lng, radius_m, expected_end, request_id, announcement_id, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [incidentId, institution, input.category, input.title, input.note, lat, lng, input.area.radiusMeters, expectedEnd, id, announcementId, user.userId, now],
        );
      });
      const staffActor = { role: user.role as "center" | "institution", userId: user.userId, institution: user.institution };
      if (input.teamId) await saveTransition(ctx, id, { type: "assign", teamId: input.teamId, reason: "Büyük arıza için atandı." }, staffActor);
      else await ctx.agent.processRequest(id).catch((e) => console.error("Agent failed for incident", e));
      // Reports already open in the area join the incident too: this institution's own, and those not yet
      // routed anywhere. Requests handed to another institution are left alone.
      const primary = (await getRequest(ctx.db, id))!;
      const { rows } = await ctx.db.query(
        `SELECT * FROM request WHERE category=$1 AND id<>$2 AND lat IS NOT NULL
           AND (institution_id=$3 OR institution_id IS NULL)
           AND status NOT IN ('resolved','cancelled','rejected','merged','referred')`,
        [input.category, id, institution],
      );
      let joined = 0;
      for (const row of rows) {
        const r = rowToRequest(row);
        if (!r.point || metersBetween(r.point, input.area.point) > input.area.radiusMeters) continue;
        // Own requests are merged as the staff member; unrouted ones by the agent on their behalf.
        await mergeInto(ctx, r.id, primary, r.institution ? staffActor : { role: "agent" }).then(
          () => joined++,
          (e) => console.error("Could not join request to incident", e),
        );
      }
      res.status(201).json({ incident: { id: incidentId, requestId: id, reference: primary.reference, joined } });
    }),
  );

  router.get(
    "/staff/incidents",
    handle(async (req, res) => {
      const user = await staff(req);
      const params: unknown[] = [new Date(ctx.now().getTime() - 7 * 24 * HOUR)];
      let scope = "";
      if (user.role === "institution") {
        params.push(user.institution);
        scope = `AND i.institution_id=$${params.length}`;
      }
      const { rows } = await ctx.db.query(
        `SELECT i.*, r.reference, r.status AS request_status, r.team_id,
           (SELECT count(*) FROM request m WHERE m.merged_into = i.request_id) AS joined,
           (SELECT count(*) FROM request_supporter s WHERE s.request_id = i.request_id) AS supporters
         FROM incident i JOIN request r ON r.id = i.request_id
         WHERE (i.status='open' OR i.closed_at >= $1) ${scope} ORDER BY i.created_at DESC LIMIT 50`,
        params,
      );
      res.json({
        incidents: rows.map((i) => ({
          id: i.id,
          title: i.title,
          note: i.note,
          category: i.category,
          categoryName: categories[i.category as CategoryId].name,
          institutionName: institutions[i.institution_id as keyof typeof institutions].name,
          area: { point: { lat: Number(i.lat), lng: Number(i.lng) }, radiusMeters: Number(i.radius_m) },
          expectedEnd: i.expected_end,
          requestId: i.request_id,
          reference: i.reference,
          requestStatus: i.request_status,
          joined: Number(i.joined),
          affected: Number(i.joined) + Number(i.supporters),
          open: i.status === "open" && isOpen(i.request_status),
          createdAt: i.created_at,
        })),
      });
    }),
  );

  router.post(
    "/staff/incidents/:id/close",
    handle(async (req, res) => {
      const user = await staff(req);
      const i = (await ctx.db.query("SELECT * FROM incident WHERE id=$1", [String(req.params.id)])).rows[0];
      if (!i || (user.role === "institution" && i.institution_id !== user.institution)) throw new HttpError(404, "Arıza kaydı bulunamadı.");
      const now = ctx.now();
      // New reports stop joining; the notice comes down. The main request itself is closed by its crew.
      await ctx.db.query("UPDATE incident SET status='closed', closed_at=$2 WHERE id=$1 AND status='open'", [i.id, now]);
      if (i.announcement_id) await ctx.db.query("UPDATE announcement SET ends_at=LEAST(ends_at, $2) WHERE id=$1", [i.announcement_id, now]);
      res.status(204).end();
    }),
  );

  return router;
}
