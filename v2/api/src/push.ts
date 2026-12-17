import express, { type Router } from "express";
import { z } from "zod";
import { categories, institutions, teamById, type CitizenRequest, type RequestStatus } from "@kentbag/shared";
import type { Db } from "./db.ts";
import type { ChangeHook } from "./requests.ts";
import { handle, type Context } from "./server.ts";

export type PushMessage = { title: string; body: string; data: { requestId: string; target: "citizen" | "crew" } };
export type PushSend = (tokens: string[], msg: PushMessage) => Promise<{ invalidTokens: string[] }>;

/** FCM sender from a base64 service-account JSON; undefined when not configured. */
export async function firebaseSend(serviceAccountBase64: string | undefined): Promise<PushSend | undefined> {
  if (!serviceAccountBase64) return undefined;
  const { initializeApp, cert, getApps } = await import("firebase-admin/app");
  const { getMessaging } = await import("firebase-admin/messaging");
  const account = JSON.parse(Buffer.from(serviceAccountBase64, "base64").toString("utf8"));
  const app = getApps()[0] ?? initializeApp({ credential: cert(account) });
  return async (tokens, msg) => {
    const result = await getMessaging(app).sendEachForMulticast({
      tokens,
      notification: { title: msg.title, body: msg.body },
      data: msg.data,
      android: { priority: "high", notification: { channelId: "kentbag" } },
    });
    const invalidTokens = result.responses
      .map((r) => (r.success ? null : r.error?.code))
      .flatMap((code, i) =>
        code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token" ? [tokens[i]] : [],
      );
    return { invalidTokens };
  };
}

const citizenTitle: Partial<Record<RequestStatus, string>> = {
  routed: "Talebiniz iletildi",
  assigned: "Ekip atandı",
  en_route: "Ekip yolda",
  on_site: "Ekip sahada",
  resolved: "Sorununuz çözüldü",
  cancelled: "Talebiniz iptal edildi",
  merged: "Talebiniz benzer bir taleple birleştirildi",
  referred: "Talebiniz yetki alanımız dışında",
};

const improvementTitle: Partial<Record<RequestStatus, string>> = {
  routed: "Öneriniz kuruma iletildi",
  planned: "Öneriniz planlandı",
  rejected: "Öneriniz değerlendirildi",
  resolved: "Öneriniz hayata geçirildi",
  cancelled: "Öneriniz iptal edildi",
  merged: "Öneriniz benzer bir öneriyle birleştirildi",
  referred: "Öneriniz yetki alanımız dışında",
};

type Follower = { userId: string; openId: string; reference: string; own: boolean };

/**
 * Everyone following a request, each with the request they can open in the app: its supporters open this
 * request (a merge moves a duplicate's supporters here); owners of duplicates merged into it open their own report.
 */
async function followers(db: Db, requestId: string, reference: string): Promise<Follower[]> {
  const { rows } = await db.query(
    `SELECT s.user_id, NULL::uuid AS open_id, NULL AS reference, false AS own FROM request_supporter s WHERE s.request_id=$1
     UNION ALL SELECT m.citizen_id, m.id, m.reference, true FROM request m WHERE m.merged_into=$1 AND m.status='merged'`,
    [requestId],
  );
  const seen = new Set<string>();
  const out: Follower[] = [];
  // Own duplicates first, so someone who both reported and joined is told about their own report.
  for (const r of [...rows].sort((a, b) => Number(b.own) - Number(a.own))) {
    if (seen.has(r.user_id)) continue;
    seen.add(r.user_id);
    out.push({ userId: r.user_id, openId: r.open_id ?? requestId, reference: r.reference ?? reference, own: r.own });
  }
  return out;
}

async function tokensFor(db: Db, userIds: string[]) {
  if (!userIds.length) return [];
  const { rows } = await db.query("SELECT token FROM push_token WHERE enabled AND user_id = ANY($1)", [userIds]);
  return rows.map((r) => r.token as string);
}

async function crewUserIds(db: Db, teamId: string) {
  const { rows } = await db.query("SELECT user_id FROM staff WHERE team_id=$1 AND active", [teamId]);
  return rows.map((r) => r.user_id as string);
}

const place = (r: CitizenRequest) => r.address || "Haritada işaretli konum";

/** Sends a notice to every citizen with notifications on (announcements). Staff devices are skipped. */
export async function broadcastToCitizens(db: Db, send: PushSend, msg: { title: string; body: string }) {
  const { rows } = await db.query(
    `SELECT token FROM push_token p WHERE enabled AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.user_id=p.user_id)`,
  );
  const tokens = rows.map((r) => r.token as string);
  for (let i = 0; i < tokens.length; i += 500) {
    const { invalidTokens } = await send(tokens.slice(i, i + 500), { ...msg, data: { requestId: "", target: "citizen" } });
    if (invalidTokens.length) await db.query("DELETE FROM push_token WHERE token = ANY($1)", [invalidTokens]);
  }
}

export function pushHook(db: Db, send: PushSend): ChangeHook {
  async function deliver(userIds: string[], msg: PushMessage) {
    const tokens = await tokensFor(db, userIds);
    if (!tokens.length) return;
    try {
      const { invalidTokens } = await send(tokens, msg);
      if (invalidTokens.length) await db.query("DELETE FROM push_token WHERE token = ANY($1)", [invalidTokens]);
    } catch (error) {
      console.error("Push delivery failed", error);
    }
  }
  return async ({ before, after, event }) => {
    const title = event.type === "hold" ? "İş ertelendi" : (after.kind === "improvement" ? improvementTitle : citizenTitle)[after.status];
    if (event.public && event.actorRole !== "citizen" && title) {
      // A crew's own report has the crew member as its "citizen": they follow it in the crew app, not by push.
      const reporterIsStaff = (await db.query("SELECT 1 FROM staff WHERE user_id=$1", [after.citizenId])).rows.length > 0;
      if (!reporterIsStaff) await deliver([after.citizenId], {
        title,
        body: `${after.reference} · ${event.body}`,
        data: { requestId: after.id, target: "citizen" },
      });
      // Followers learn about progress of the shared problem, not about the merge itself. Each message opens the
      // request that person can see, and never carries the reporter's address.
      const list = after.status === "merged" ? [] : (await followers(db, after.id, after.reference)).filter((f) => f.userId !== after.citizenId);
      const groups = new Map<string, Follower[]>();
      for (const f of list) groups.set(`${f.openId}|${f.own}`, [...(groups.get(`${f.openId}|${f.own}`) ?? []), f]);
      const short = title.replace(/^Talebiniz |^Öneriniz /, "").replace(/^./, (c) => c.toLocaleUpperCase("tr"));
      for (const group of groups.values()) {
        const { openId, reference, own } = group[0];
        await deliver(
          group.map((f) => f.userId),
          own
            ? { title, body: `${reference} · ${event.body}`, data: { requestId: openId, target: "citizen" } }
            : { title: `Takip ettiğin sorun: ${short}`, body: `${categories[after.category].name} · ${reference}`, data: { requestId: openId, target: "citizen" } },
        );
      }
    }
    if (after.teamId && after.teamId !== before.teamId) {
      await deliver(await crewUserIds(db, after.teamId), {
        title: `Yeni iş: ${categories[after.category].name}`,
        body: `${place(after)} · ${after.priority === "urgent" ? "ACİL · " : ""}${after.reference}`,
        data: { requestId: after.id, target: "crew" },
      });
    }
    if (before.teamId && before.teamId !== after.teamId && event.actorRole !== "crew") {
      const team = teamById(before.teamId);
      await deliver(await crewUserIds(db, before.teamId), {
        title: "İş sıranız değişti",
        body: `${after.reference} artık ${team ? "ekibinizde" : "sizde"} değil${after.institution ? ` (${institutions[after.institution].name})` : ""}.`,
        data: { requestId: after.id, target: "crew" },
      });
    }
  };
}

export function pushRoutes(ctx: Context): Router {
  const router = express.Router();
  router.post(
    "/push/token",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const { token, enabled } = z.object({ token: z.string().min(10).max(4096), enabled: z.boolean() }).parse(req.body);
      await ctx.db.query(
        `INSERT INTO push_token (token, user_id, enabled, updated_at) VALUES ($1,$2,$3,now())
         ON CONFLICT (token) DO UPDATE SET user_id=EXCLUDED.user_id, enabled=EXCLUDED.enabled, updated_at=now()`,
        [token, user.userId, enabled],
      );
      res.status(204).end();
    }),
  );
  router.delete(
    "/push/token/:token",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      await ctx.db.query("DELETE FROM push_token WHERE token=$1 AND user_id=$2", [String(req.params.token), user.userId]);
      res.status(204).end();
    }),
  );
  return router;
}
