import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import { institutions, isOpen, teamById, type CitizenRequest } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { HttpError, assertClean } from "./errors.ts";
import { getRequest, photoLinker } from "./requests.ts";
import type { CurrentUser } from "./access.ts";

const body = z.object({ body: z.string().trim().min(2).max(500), photoIds: z.array(z.uuid()).max(1).default([]) });
type Role = "citizen" | "center" | "institution" | "crew";

/**
 * Short messages inside one request, between the reporting citizen and the staff or crew handling it.
 * Phone numbers are never exchanged; followers and other citizens do not see them.
 */
export function messageRoutes(ctx: Context): Router {
  const router = express.Router();
  const link = photoLinker(ctx.config);

  /** Who may read and write this request's messages, and in which role. */
  async function access(user: CurrentUser, id: string): Promise<{ r: CitizenRequest; role: Role }> {
    const r = await getRequest(ctx.db, id);
    if (!r) throw new HttpError(404, "Talep bulunamadı.");
    if (user.role === "citizen" && r.citizenId === user.userId && r.status !== "merged") return { r, role: "citizen" };
    if (user.role === "center") return { r, role: "center" };
    if (user.role === "institution" && r.institution === user.institution) return { r, role: "institution" };
    if (user.role === "crew" && r.teamId === user.teamId) return { r, role: "crew" };
    throw new HttpError(404, "Talep bulunamadı.");
  }

  function label(role: Role, r: CitizenRequest, authorId: string, viewer: CurrentUser) {
    if (role === "citizen") return authorId === viewer.userId ? "Sen" : "Vatandaş";
    if (role === "crew") return r.teamId ? (teamById(r.teamId)?.name ?? "Saha ekibi") : "Saha ekibi";
    if (role === "institution") return r.institution ? institutions[r.institution].name : "Kurum";
    return "Belediye";
  }

  async function list(r: CitizenRequest, viewer: CurrentUser) {
    const { rows } = await ctx.db.query("SELECT * FROM request_message WHERE request_id=$1 ORDER BY created_at", [r.id]);
    return rows.map((m) => ({
      id: m.id,
      at: m.created_at,
      mine: m.author_id === viewer.userId,
      from: label(m.author_role, r, m.author_id, viewer),
      fromCitizen: m.author_role === "citizen",
      body: m.body,
      photos: (m.photo_ids as string[]).map(link),
    }));
  }

  async function notify(r: CitizenRequest, role: Role, text: string) {
    if (!ctx.pushSend) return;
    // Staff or crew wrote: the citizen hears it. The citizen wrote: the crew on the job hears it.
    const userIds =
      role === "citizen"
        ? r.teamId
          ? (await ctx.db.query("SELECT user_id FROM staff WHERE team_id=$1 AND active", [r.teamId])).rows.map((x) => x.user_id as string)
          : []
        : [r.citizenId];
    if (!userIds.length) return;
    const tokens = (await ctx.db.query("SELECT token FROM push_token WHERE enabled AND user_id = ANY($1)", [userIds])).rows.map((x) => x.token as string);
    if (!tokens.length) return;
    await ctx
      .pushSend(tokens, {
        title: role === "citizen" ? `Vatandaş yanıt verdi · ${r.reference}` : `Talebinle ilgili bir mesaj var · ${r.reference}`,
        body: text.slice(0, 140),
        data: { requestId: r.id, target: role === "citizen" ? "crew" : "citizen" },
      })
      .catch((e) => console.error("Message push failed", e));
  }

  for (const base of ["/requests/:id/messages", "/staff/requests/:id/messages", "/crew/jobs/:id/messages"]) {
    router.get(
      base,
      handle(async (req, res) => {
        const user = await ctx.access.requireUser(req);
        const { r } = await access(user, String(req.params.id));
        res.json({ messages: await list(r, user) });
      }),
    );
    router.post(
      base,
      handle(async (req, res) => {
        const user = await ctx.access.requireUser(req);
        const { r, role } = await access(user, String(req.params.id));
        if (!isOpen(r.status) && r.status !== "resolved") throw new HttpError(409, "Bu talep kapandı; mesaj gönderilemez.");
        const input = body.parse(req.body);
        assertClean(input.body);
        if (input.photoIds.length) {
          const { rows } = await ctx.db.query("SELECT owner_id, request_id FROM photo WHERE id = ANY($1::uuid[])", [input.photoIds]);
          if (rows.length !== input.photoIds.length || rows.some((p) => p.owner_id !== user.userId || (p.request_id && p.request_id !== r.id)))
            throw new HttpError(409, "Fotoğraf sana ait değil.");
          await ctx.db.query("UPDATE photo SET request_id=$1 WHERE id = ANY($2::uuid[])", [r.id, input.photoIds]);
        }
        await ctx.db.query(
          "INSERT INTO request_message (id, request_id, author_role, author_id, body, photo_ids, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [randomUUID(), r.id, role, user.userId, input.body, input.photoIds, ctx.now()],
        );
        await notify(r, role, input.body);
        res.status(201).json({ messages: await list(r, user) });
      }),
    );
  }

  return router;
}
