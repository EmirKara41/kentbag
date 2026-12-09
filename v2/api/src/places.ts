import express, { type Router } from "express";
import { z } from "zod";
import { oltuNeighborhoods, type SavedPlace } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { HttpError } from "./errors.ts";
import type { Db } from "./db.ts";

const labelEnum = z.enum(["home", "work"]);
const placeBody = z.object({
  point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  neighborhood: z.enum(oltuNeighborhoods as [string, ...string[]]).nullable().default(null),
});

/** A citizen's saved places, at most home and work. */
export async function placesOf(db: Db, userId: string): Promise<SavedPlace[]> {
  const { rows } = await db.query("SELECT label, lat, lng, neighborhood FROM citizen_place WHERE user_id=$1 ORDER BY label", [userId]);
  return rows.map((r) => ({ label: r.label, point: { lat: Number(r.lat), lng: Number(r.lng) }, neighborhood: r.neighborhood ?? null }));
}

/** Home and work: chosen once, so the citizen sees their own neighborhood's notices first. */
export function placeRoutes(ctx: Context): Router {
  const router = express.Router();
  const citizen = async (req: express.Request) => {
    const user = await ctx.access.requireUser(req);
    if (user.role !== "citizen") throw new HttpError(403, "Bu işlem vatandaşlar içindir.");
    return user;
  };

  router.get(
    "/places",
    handle(async (req, res) => {
      const user = await citizen(req);
      res.json({ places: await placesOf(ctx.db, user.userId) });
    }),
  );

  router.put(
    "/places/:label",
    handle(async (req, res) => {
      const user = await citizen(req);
      const label = labelEnum.parse(req.params.label);
      const input = placeBody.parse(req.body);
      await ctx.db.query(
        `INSERT INTO citizen_place (user_id, label, lat, lng, neighborhood, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id, label) DO UPDATE SET lat=EXCLUDED.lat, lng=EXCLUDED.lng, neighborhood=EXCLUDED.neighborhood, updated_at=EXCLUDED.updated_at`,
        [user.userId, label, input.point.lat, input.point.lng, input.neighborhood, ctx.now()],
      );
      res.json({ places: await placesOf(ctx.db, user.userId) });
    }),
  );

  router.delete(
    "/places/:label",
    handle(async (req, res) => {
      const user = await citizen(req);
      await ctx.db.query("DELETE FROM citizen_place WHERE user_id=$1 AND label=$2", [user.userId, labelEnum.parse(req.params.label)]);
      res.json({ places: await placesOf(ctx.db, user.userId) });
    }),
  );

  return router;
}
