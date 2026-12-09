import express, { type Router } from "express";
import { z } from "zod";
import { activeHold, categories, dateTime, holdReasons, institutions, teamById, type Action, type Actor, type Hold, type HoldReason } from "@kentbag/shared";
import type { Context } from "./server.ts";
import { handle } from "./server.ts";
import { HttpError } from "./errors.ts";
import { checkResolution } from "./vision.ts";
import { getRequest, insertEvent, photoLinker, rowToRequest, saveTransition } from "./requests.ts";
import type { CurrentUser } from "./access.ts";

const minutes = z.object({ remainingMinutes: z.number().int() });
const resolveBody = z.object({ note: z.string(), photoIds: z.array(z.uuid()).max(3).default([]) });
const reasonBody = z.object({ reason: z.string() });
const holdBody = z.object({
  reason: z.enum(Object.keys(holdReasons) as [HoldReason, ...HoldReason[]]),
  note: z.string().trim().max(300).default(""),
  until: z.coerce.date(),
});
/** When the crew pressed the button; an action queued offline arrives later but keeps its real time. */
const doneAt = z.object({ at: z.coerce.date().optional() });
const DAY = 86_400_000;
const NOT_YOURS = "Bu iş artık ekibinizde değil. Liste yenilendi.";

export function crewRoutes(ctx: Context): Router {
  const router = express.Router();
  const link = photoLinker(ctx.config);
  const crewUser = (req: express.Request) => ctx.access.requireRole(req, "crew");
  const actor = (u: CurrentUser): Actor => ({ role: "crew", userId: u.userId, teamId: u.teamId, institution: u.institution });

  router.get(
    "/crew/queue",
    handle(async (req, res) => {
      const user = await crewUser(req);
      const team = (await ctx.db.query("SELECT * FROM team WHERE id=$1", [user.teamId])).rows[0];
      const { rows } = await ctx.db.query(
        `SELECT * FROM request WHERE team_id=$1 AND status IN ('assigned','en_route','on_site') ORDER BY queue_order NULLS LAST, created_at`,
        [user.teamId],
      );
      // What citizens said about this team's work in the last 30 days (anonymous).
      const rated = (
        await ctx.db.query(
          `SELECT feedback FROM request WHERE team_id=$1 AND status='resolved' AND feedback IS NOT NULL AND resolved_at >= $2
           ORDER BY resolved_at DESC LIMIT 200`,
          [user.teamId, new Date(ctx.now().getTime() - 30 * DAY)],
        )
      ).rows.map((x) => x.feedback as { rating: number; comment: string; at: string });
      const thanks = rated.length
        ? {
            count: rated.length,
            average: Math.round((rated.reduce((s, f) => s + f.rating, 0) / rated.length) * 10) / 10,
            comments: rated.filter((f) => f.comment && f.rating >= 4).slice(0, 3).map((f) => f.comment),
          }
        : null;
      const shifts = (await ctx.db.query("SELECT weekday, starts, ends FROM team_shift WHERE team_id=$1 ORDER BY weekday", [user.teamId])).rows.map(
        (s) => ({ weekday: Number(s.weekday), starts: s.starts as string, ends: s.ends as string }),
      );
      res.json({
        thanks,
        shifts,
        team: {
          id: team.id,
          name: team.name,
          institution: team.institution_id,
          institutionName: institutions[team.institution_id as keyof typeof institutions].name,
          onShift: team.on_shift,
          active: team.active,
        },
        jobs: rows.map((row) => {
          const r = rowToRequest(row);
          return {
            id: r.id,
            reference: r.reference,
            category: r.category,
            categoryName: categories[r.category].name,
            priority: r.priority,
            status: r.status,
            description: r.description,
            address: r.address,
            point: r.point,
            photos: r.photoIds.map(link),
            hold: activeHold(row.hold as Hold | null, ctx.now()),
            queuePosition: r.queueOrder,
            etaArrival: r.etaArrival,
            etaFinish: r.etaFinish,
            remainingMinutes: r.remainingMinutes,
            remainingSetAt: r.remainingSetAt,
            createdAt: r.createdAt,
          };
        }),
      });
    }),
  );

  router.post(
    "/crew/shift",
    handle(async (req, res) => {
      const user = await crewUser(req);
      const { onShift } = z.object({ onShift: z.boolean() }).parse(req.body);
      await ctx.db.query("UPDATE team SET on_shift=$2 WHERE id=$1", [user.teamId, onShift]);
      if (onShift) await ctx.agentService.assignWaiting(user.institution!);
      await ctx.teamChanged(user.teamId!);
      res.json({ onShift });
    }),
  );

  router.post(
    "/crew/location",
    handle(async (req, res) => {
      const user = await crewUser(req);
      const { point } = z.object({ point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }) }).parse(req.body);
      await ctx.db.query("UPDATE team SET lat=$2, lng=$3, located_at=$4 WHERE id=$1", [user.teamId, point.lat, point.lng, ctx.now()]);
      await ctx.teamChanged(user.teamId!);
      res.status(204).end();
    }),
  );

  router.post(
    "/crew/jobs/:id/:action",
    handle(async (req, res) => {
      const user = await crewUser(req);
      const id = String(req.params.id);
      const current = await getRequest(ctx.db, id);
      if (!current || current.teamId !== user.teamId) throw new HttpError(409, NOT_YOURS);
      if (req.params.action === "hold") {
        // Not a change of stage: the job stays where it is, with a reason and a date to continue.
        if (!["assigned", "en_route", "on_site"].includes(current.status)) throw new HttpError(409, NOT_YOURS);
        const input = holdBody.parse(req.body);
        const now = ctx.now();
        if (input.until <= now || input.until.getTime() > now.getTime() + 14 * DAY)
          throw new HttpError(400, "Devam tarihi bugünden sonra ve en fazla 14 gün içinde olmalı.");
        const hold: Hold = { reason: input.reason, note: input.note, until: input.until.toISOString(), at: now.toISOString() };
        const event = await ctx.db.tx(async (q) => {
          // Only while the job is still this team's and still in the crew's hands (checked atomically).
          const { rows } = await q.query(
            `UPDATE request SET hold=$2, updated_at=$3
             WHERE id=$1 AND team_id=$4 AND status IN ('assigned','en_route','on_site') RETURNING id`,
            [id, JSON.stringify(hold), now, user.teamId],
          );
          if (!rows.length) throw new HttpError(409, NOT_YOURS);
          return insertEvent(q, {
            requestId: id,
            status: current.status,
            type: "hold",
            body: `Ekip işi erteledi: ${holdReasons[input.reason]}${input.note ? ` (${input.note})` : ""}. Tahmini devam: ${dateTime(input.until)}.`,
            public: true,
            actorRole: "crew",
            actorId: user.userId,
            at: now,
          });
        });
        const after = (await getRequest(ctx.db, id))!;
        for (const hook of ctx.hooks) await hook({ before: current, after, event }).catch((e) => console.error("Hook failed", e));
        return void res.json({ job: { id, status: after.status, hold } });
      }
      // A queued action says when it was pressed. That is kept for information only; the server's time stays
      // the record, so delays, arrival times and reports cannot be backdated from a phone.
      const { at } = doneAt.parse(req.body ?? {});
      const now = ctx.now();
      const claimed = at && at < now && at.getTime() >= now.getTime() - DAY && at >= current.updatedAt ? at : null;
      let action: Action;
      switch (req.params.action) {
        case "depart":
          action = { type: "depart" };
          break;
        case "arrive":
          action = { type: "arrive", remainingMinutes: minutes.parse(req.body).remainingMinutes };
          break;
        case "remaining":
          action = { type: "update_remaining", remainingMinutes: minutes.parse(req.body).remainingMinutes };
          break;
        case "resolve": {
          const input = resolveBody.parse(req.body);
          if (input.photoIds.length) {
            const { rows } = await ctx.db.query("SELECT owner_id, request_id FROM photo WHERE id = ANY($1::uuid[])", [input.photoIds]);
            if (rows.length !== input.photoIds.length || rows.some((p) => p.owner_id !== user.userId || (p.request_id && p.request_id !== id)))
              throw new HttpError(409, "Fotoğraflardan biri size ait değil.");
          }
          action = { type: "resolve", note: input.note, photoIds: input.photoIds };
          break;
        }
        case "decline":
          action = { type: "decline", reason: reasonBody.parse(req.body).reason };
          break;
        default:
          throw new HttpError(404, "Bilinmeyen işlem.");
      }
      const after = await saveTransition(ctx, id, action, actor(user), {
        inside: async (q) => {
          if (claimed)
            await q.query(
              `UPDATE request_event SET claimed_at=$2
               WHERE id = (SELECT id FROM request_event WHERE request_id=$1 ORDER BY created_at DESC LIMIT 1)`,
              [id, claimed],
            );
          // Moving on, or giving the job back, ends a pause.
          await q.query("UPDATE request SET hold=NULL WHERE id=$1", [id]);
          if (action.type === "resolve" && action.photoIds.length)
            await q.query("UPDATE photo SET request_id=$1 WHERE id = ANY($2::uuid[])", [id, action.photoIds]);
        },
      });
      if (action.type === "resolve" && action.photoIds.length) {
        // Before/after comparison is advisory and slow; it runs after the crew gets the answer.
        const work = checkResolution({ db: ctx.db, photos: ctx.photos, judge: ctx.photoJudge, now: ctx.now }, id).catch((e) =>
          console.error("Resolution check failed", e),
        );
        if (ctx.defer) ctx.defer(work);
        else await work;
      }
      if (action.type === "decline") {
        try {
          await ctx.agent.processRequest(id);
        } catch (error) {
          console.error("Agent failed after decline; sweep will retry", error);
        }
      }
      const team = teamById(user.teamId!);
      res.json({ job: { id: after.id, status: after.status, teamName: team?.name } });
    }),
  );

  return router;
}
