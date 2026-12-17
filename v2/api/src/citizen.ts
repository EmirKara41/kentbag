import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import { fileTypeFromBuffer } from "file-type";
import { imageSize } from "image-size";
import { categories, inOltuBox, isOpen, waitNote, outsideServiceArea, referralContacts, referralMessage, type CategoryId, type CitizenRequest, type RequestEvent } from "@kentbag/shared";
import type { Context } from "./server.ts";
import { handle } from "./server.ts";
import { HttpError, assertClean } from "./errors.ts";
import { citizenView, getEvents, getRequest, insertEvent, mergeInto, photoLinker, rowToRequest, saveTransition } from "./requests.ts";
import { verifyPhotoUrl } from "./photos.ts";
import { withTimeout } from "./vision.ts";
import { stripMetadata } from "./metadata.ts";
import { autoJoinTarget, noteDuplicate } from "./duplicates.ts";
import { incidentInfo, joinIncident } from "./incidents.ts";
import { distanceMeters, NEARBY_METERS } from "./nearby.ts";

const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const categoryEnum = z.enum(Object.keys(categories) as [CategoryId, ...CategoryId[]]);
const createBody = z.object({
  clientRequestId: z.string().min(8).max(80),
  category: categoryEnum,
  description: z.string().trim().min(10).max(1000),
  address: z.string().trim().max(300).default(""),
  point: point.nullable().optional(),
  photoIds: z.array(z.uuid()).max(3).default([]),
  /** Where the phone is while reporting; used only to check the reporter is in Oltu, never stored. */
  reporterPoint: point.nullable().optional(),
});
const noteBody = z.object({ note: z.string(), photoIds: z.array(z.uuid()).max(3).default([]) });
const reasonBody = z.object({ reason: z.string() });
const feedbackBody = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(500).default("") });
const nearbyQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  category: categoryEnum,
});
// The home screen lists every open problem around the citizen, whatever the category.
const nearbyAnyQuery = nearbyQuery.extend({ category: categoryEnum.optional() });

const referenceFor = (id: string) => "KB-" + id.replace(/-/g, "").slice(0, 6).toUpperCase();

export function citizenRoutes(ctx: Context): Router {
  const router = express.Router();

  /** Inside Oltu district: by the looked-up district, or by a rough box when the lookup gives nothing. */
  async function inOltu(p: { lat: number; lng: number }) {
    const place = await ctx.locate(p).catch(() => null);
    return place?.district ? !outsideServiceArea(place) : inOltuBox(p);
  }

  /**
   * Oltu residents may report anything in Oltu from anywhere; others only while they are in Oltu.
   * A resident is someone with a saved home or work place in Oltu.
   */
  async function mayReport(userId: string, reporterPoint: { lat: number; lng: number } | null | undefined) {
    if (ctx.reporterCheck === false) return true;
    if (reporterPoint && (await inOltu(reporterPoint))) return true;
    const { rows } = await ctx.db.query("SELECT lat, lng FROM citizen_place WHERE user_id=$1", [userId]);
    for (const r of rows) if (await inOltu({ lat: Number(r.lat), lng: Number(r.lng) })) return true;
    return false;
  }

  /** Joins a new report into the same problem reported just before nearby; staff can undo it from the panel. */
  async function autoJoin(created: CitizenRequest) {
    const targetId = await autoJoinTarget(ctx.db, created);
    const target = targetId ? await getRequest(ctx.db, targetId) : null;
    if (!target) return false;
    await mergeInto(ctx, created.id, target, { role: "agent" });
    // The target's institution may undo it; the note tells staff why it happened.
    await ctx.db.query("UPDATE request SET institution_id=$2, agent_reason=$3 WHERE id=$1", [
      created.id,
      target.institution,
      `Otomatik birleştirildi: aynı yerde (150 m içinde) son 24 saatte bildirilen ${target.reference} ile aynı sorun.`,
    ]);
    return true;
  }
  const link = photoLinker(ctx.config);
  const lastRetry = new Map<string, number>();
  const locationCalls = new Map<string, number[]>();

  /** Shared budget for location-based lookups (nearby list and following), so the map cannot be scanned. */
  function throttleLocation(userId: string) {
    const nowMs = ctx.now().getTime();
    const recent = (locationCalls.get(userId) ?? []).filter((t) => nowMs - t < 60_000);
    if (recent.length >= 20) throw new HttpError(429, "Çok sık denendi. Biraz sonra tekrar dene.");
    locationCalls.set(userId, [...recent, nowMs]);
  }

  async function ownPhotos(userId: string, ids: string[], requestId: string | null) {
    if (!ids.length) return;
    const { rows } = await ctx.db.query(`SELECT id, owner_id, request_id FROM photo WHERE id = ANY($1::uuid[])`, [ids]);
    if (
      rows.length !== ids.length ||
      rows.some((p) => p.owner_id !== userId || (p.request_id && p.request_id !== requestId))
    )
      throw new HttpError(409, "Fotoğraflardan biri sana ait değil veya başka bir talepte kullanılmış.");
  }

  async function ownRequest(userId: string, id: string) {
    const r = await getRequest(ctx.db, id);
    if (!r || r.citizenId !== userId) throw new HttpError(404, "Talep bulunamadı.");
    return r;
  }

  const isSupporter = async (userId: string, id: string) =>
    (await ctx.db.query("SELECT 1 FROM request_supporter WHERE request_id=$1 AND user_id=$2", [id, userId])).rows.length > 0;

  /** Whether anyone besides the owner reported or follows this problem. */
  async function othersAffected(id: string) {
    const { rows } = await ctx.db.query(
      `SELECT (SELECT count(*) FROM request_supporter WHERE request_id=$1)
            + (SELECT count(*) FROM request WHERE merged_into=$1 AND status='merged') AS n`,
      [id],
    );
    return Number(rows[0].n) > 0;
  }

  /**
   * The request through which this citizen already follows the problem `id`, if any: `id` itself when they
   * joined it, or their own report merged into it. (A merge moves a duplicate's supporters to the main request.)
   */
  const LINKED = `COALESCE(
      (SELECT r.id WHERE EXISTS (SELECT 1 FROM request_supporter s WHERE s.request_id=r.id AND s.user_id=$2)),
      (SELECT m.id FROM request m WHERE m.merged_into=r.id AND m.status='merged' AND m.citizen_id=$2
       ORDER BY m.created_at LIMIT 1))`;
  async function linkedId(id: string, userId: string): Promise<string | null> {
    const { rows } = await ctx.db.query(`SELECT ${LINKED} AS open_id FROM request r WHERE r.id=$1`, [id, userId]);
    return rows[0]?.open_id ?? null;
  }

  /**
   * What a citizen sees. A merged request shows the progress of the request it joined;
   * a followed request (someone else's) hides that person's text and photos.
   */
  async function view(id: string, viewerId: string) {
    const r = (await getRequest(ctx.db, id))!;
    const own = r.citizenId === viewerId;
    let shown: CitizenRequest = r;
    let events: RequestEvent[] = await getEvents(ctx.db, id, true);
    let mergedWith: string | null = null;
    if (r.status === "merged" && r.mergedInto) {
      const primary = await getRequest(ctx.db, r.mergedInto);
      if (primary) {
        mergedWith = primary.reference;
        const mergedAt = [...events].reverse().find((e) => e.type === "merge")?.at ?? r.updatedAt;
        shown = {
          ...primary,
          id: r.id,
          reference: r.reference,
          citizenId: r.citizenId,
          kind: r.kind,
          category: r.category,
          description: r.description,
          address: r.address || primary.address,
          point: r.point ?? primary.point,
          photoIds: r.photoIds,
          createdAt: r.createdAt,
          mergedInto: primary.id,
        };
        const later = (await getEvents(ctx.db, primary.id, true)).filter((e) => e.at > mergedAt && e.actorRole !== "citizen");
        events = [...events, ...later].sort((a, b) => a.at.getTime() - b.at.getTime());
      }
    }
    if (!own) {
      // A follower sees the shared problem's progress, not the reporter's words, photos, address or exact spot.
      shown = { ...shown, description: "", address: "", photoIds: [], point: null };
      events = events.filter((e) => e.actorRole !== "citizen");
    }
    const primaryDone = r.status === "merged" && !isOpen(shown.status);
    // Others joined this very request: it is no longer the reporter's alone to cancel.
    const joined = own && (await othersAffected(r.id));
    const extra = (await ctx.db.query("SELECT referral, feedback FROM request WHERE id=$1", [r.id])).rows[0] ?? {};
    // For a merged request, the promise of the request it follows.
    const followed = (await ctx.db.query("SELECT eta_promised, hold FROM request WHERE id=$1", [shown.mergedInto ?? r.id])).rows[0] ?? {};
    const promised = followed.eta_promised;
    const feedback = own ? ((extra.feedback ?? null) as Feedback | null) : null;
    return {
      ...citizenView(shown, events, link),
      relation: own ? ("own" as const) : ("following" as const),
      mergedWith,
      othersAffected: await othersAffected(shown.mergedInto ?? r.id),
      canReopen: own && shown.kind === "issue" && (r.status === "resolved" || primaryDone),
      canCancel: own && !joined && (isOpen(r.status) || (r.status === "merged" && !primaryDone)),
      referral: r.status === "referred" ? (extra.referral ?? null) : null,
      // After the work is done, the reporter confirms it and rates it once.
      feedback,
      canRate: own && !feedback && shown.status === "resolved",
      // Part of a known major outage: what it is and when it should end.
      incident: shown.mergedInto ? await incidentInfo(ctx, shown.mergedInto) : null,
      // Slower than it should be: one honest sentence about why.
      waitNote: waitNote(shown, promised ? new Date(promised) : null, ctx.now(), followed.hold ?? null),
    };
  }

  /** The reporter's confirmation of a finished job. A "not fixed" answer reopens instead (see /reopen). */
  type Feedback = { rating: number; comment: string; at: string };

  async function visibleTo(userId: string, id: string) {
    const r = await getRequest(ctx.db, id);
    if (!r || (r.citizenId !== userId && !(await isSupporter(userId, id)))) throw new HttpError(404, "Talep bulunamadı.");
    return r;
  }

  router.put(
    "/photos/:clientId",
    express.raw({ type: ["image/jpeg", "image/png"], limit: "3mb" }),
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const clientId = String(req.params.clientId);
      if (!/^[\w-]{1,80}$/.test(clientId)) throw new HttpError(400, "Geçersiz fotoğraf kimliği.");
      const existing = await ctx.db.query(`SELECT id FROM photo WHERE owner_id=$1 AND client_id=$2`, [user.userId, clientId]);
      if (existing.rows[0]) return void res.json({ id: existing.rows[0].id });
      const raw = req.body as Buffer;
      if (!Buffer.isBuffer(raw) || !raw.length) throw new HttpError(400, "Fotoğraf okunamadı.");
      const type = await fileTypeFromBuffer(raw);
      if (!type || !["image/jpeg", "image/png"].includes(type.mime)) throw new HttpError(400, "Yalnızca JPEG veya PNG fotoğraf yüklenebilir.");
      // Hidden location (EXIF GPS) and other metadata never reach storage, staff or the vision model.
      let bytes: Buffer;
      try {
        bytes = stripMetadata(raw, type.mime);
      } catch {
        throw new HttpError(400, "Fotoğraf okunamadı.");
      }
      const size = imageSize(bytes);
      if (!size.width || !size.height || size.width > 8000 || size.height > 8000) throw new HttpError(400, "Fotoğraf boyutu uygun değil.");
      // Nudity, gore and the like never reach storage. A failing or slow check lets the photo through.
      if (ctx.photoJudge?.safety) {
        const check = await withTimeout(ctx.photoJudge.safety({ bytes, mime: type.mime }), 8000).catch((e) => {
          console.error("Photo safety check failed; photo allowed", e);
          return null;
        });
        if (check?.verdict === "block")
          throw new HttpError(422, "Bu fotoğraf uygunsuz içerik nedeniyle kabul edilmedi. Sorunu gösteren başka bir fotoğraf ekleyebilirsin.");
      }
      const id = randomUUID();
      const path = await ctx.photos.put(`${user.userId}/${id}.${type.ext}`, bytes, type.mime);
      await ctx.db.query(`INSERT INTO photo (id, owner_id, client_id, path, content_type) VALUES ($1,$2,$3,$4,$5)`, [
        id, user.userId, clientId, path, type.mime,
      ]);
      res.json({ id });
    }),
  );

  router.get(
    "/photos/:id",
    handle(async (req, res) => {
      const id = String(req.params.id);
      if (!verifyPhotoUrl(ctx.config.secret, id, String(req.query.expires ?? ""), String(req.query.signature ?? "")))
        throw new HttpError(403, "Fotoğraf bağlantısının süresi dolmuş.");
      const { rows } = await ctx.db.query(`SELECT path, content_type FROM photo WHERE id=$1`, [id]);
      const bytes = rows[0] ? await ctx.photos.get(rows[0].path) : null;
      if (!bytes) throw new HttpError(404, "Fotoğraf bulunamadı.");
      res.setHeader("Cache-Control", "private, max-age=600");
      res.type(rows[0].content_type).send(bytes);
    }),
  );

  router.post(
    "/requests",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const input = createBody.parse(req.body);
      assertClean(input.description, input.address);
      if (!input.point && input.address.length < 5) throw new HttpError(400, "Konum seç veya adres yaz.");
      const existing = await ctx.db.query(`SELECT * FROM request WHERE citizen_id=$1 AND client_request_id=$2`, [
        user.userId, input.clientRequestId,
      ]);
      if (existing.rows[0]) return void res.status(200).json({ request: await view(existing.rows[0].id, user.userId) });
      if (!(await mayReport(user.userId, input.reporterPoint)))
        throw new HttpError(
          403,
          "KentBağ'dan yalnızca Oltu'da bulunanlar ya da Oltu'da yaşayanlar bildirim yapabilir. Oltu'da yaşıyorsan Ayarlar > Yerlerim'den evini ekle; Oltu'daysan konum iznini aç.",
        );
      await ownPhotos(user.userId, input.photoIds, null);
      const id = randomUUID();
      const now = ctx.now();
      const point = input.point ?? (input.address ? await ctx.geocode(input.address) : null);
      const created = await ctx.db.tx(async (q) => {
        const { rows } = await q.query(
          `INSERT INTO request (id, reference, citizen_id, client_request_id, kind, category, description, address, lat, lng, photo_ids, status, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'received',$12,$12)
           ON CONFLICT (citizen_id, client_request_id) DO NOTHING RETURNING *`,
          [id, referenceFor(id), user.userId, input.clientRequestId, categories[input.category].kind, input.category,
            input.description, input.address, point?.lat ?? null, point?.lng ?? null, input.photoIds, now],
        );
        if (!rows[0]) return null;
        if (input.photoIds.length) await q.query(`UPDATE photo SET request_id=$1 WHERE id = ANY($2::uuid[])`, [id, input.photoIds]);
        await insertEvent(q, { requestId: id, status: "received", type: "created", body: "Talebin alındı.", public: true, actorRole: "citizen", actorId: user.userId, at: now });
        return rowToRequest(rows[0]);
      });
      if (!created) {
        const again = await ctx.db.query(`SELECT id FROM request WHERE citizen_id=$1 AND client_request_id=$2`, [user.userId, input.clientRequestId]);
        return void res.status(200).json({ request: await view(again.rows[0].id, user.userId) });
      }
      // Inside a known major outage: join it at once, no second crew. Otherwise the usual way.
      const joined = await joinIncident(ctx, created).catch((e) => {
        console.error("Incident check failed", e);
        return false;
      });
      // The same problem reported moments ago, a few steps away: join that job instead of sending a second crew.
      const autoJoined = joined || ctx.autoJoin === false ? false : await autoJoin(created).catch((e) => {
        console.error("Auto-join failed", e);
        return false;
      });
      if (!joined && !autoJoined) {
        // Staff see a merge suggestion when the same problem was reported nearby shortly before.
        await noteDuplicate(ctx.db, created).catch((e) => console.error("Duplicate check failed", e));
        try {
          await ctx.agent.processRequest(created.id);
        } catch (error) {
          console.error("Agent failed; sweep will retry", error);
        }
      }
      res.status(201).json({ request: await view(created.id, user.userId) });
    }),
  );

  router.get(
    "/requests/mine",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      // Retry the agent for this citizen's stuck requests, so nothing waits for a staff panel to be open.
      // At most once a minute per citizen and 3 requests per retry, so polling cannot multiply the work.
      const nowMs = ctx.now().getTime();
      if (nowMs - (lastRetry.get(user.userId) ?? 0) >= 60_000) {
        lastRetry.set(user.userId, nowMs);
        const stuck = await ctx.db.query(
          `SELECT id FROM request WHERE citizen_id=$1 AND status IN ('received','routed','returned','reopened') AND updated_at <= $2
             AND (kind='issue' OR status='received')
           ORDER BY created_at LIMIT 3`,
          [user.userId, new Date(nowMs - 60_000)],
        );
        for (const row of stuck.rows) await ctx.agent.processRequest(row.id).catch((e) => console.error("Agent retry failed", e));
      }
      // Own requests and the ones this citizen follows ("Ben de etkileniyorum").
      const { rows } = await ctx.db.query(
        `SELECT id, created_at FROM request WHERE citizen_id=$1
         UNION SELECT r.id, r.created_at FROM request_supporter s JOIN request r ON r.id=s.request_id WHERE s.user_id=$1
         ORDER BY created_at DESC LIMIT 100`,
        [user.userId],
      );
      res.json({ requests: await Promise.all(rows.map((r) => view(r.id, user.userId))) });
    }),
  );

  router.get(
    "/requests/nearby",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      if (user.role !== "citizen") throw new HttpError(403, "Bu işlem vatandaşlar içindir.");
      throttleLocation(user.userId);
      const { lat, lng, category } = nearbyAnyQuery.parse(req.query);
      const dLat = NEARBY_METERS / 111_000;
      const dLng = dLat / Math.cos((lat * Math.PI) / 180);
      const { rows } = await ctx.db.query(
        `SELECT r.*, ${LINKED} AS open_id
         FROM request r WHERE ($1::text IS NULL OR r.category=$1) AND r.citizen_id<>$2
           AND r.status NOT IN ('resolved','cancelled','rejected','merged','referred')
           AND r.lat BETWEEN $3 AND $4 AND r.lng BETWEEN $5 AND $6
         ORDER BY r.created_at DESC LIMIT 50`,
        [category ?? null, user.userId, lat - dLat, lat + dLat, lng - dLng, lng + dLng],
      );
      const here = { lat, lng };
      const nearby = rows
        .map((row) => {
          const r = rowToRequest(row);
          return { r, openId: (row.open_id as string | null) ?? null, distance: distanceMeters(here, r.point!) };
        })
        .filter((x) => x.distance <= NEARBY_METERS)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, category ? 5 : 8);
      res.json({
        requests: nearby.map(({ r, openId, distance }) => {
          const v = citizenView({ ...r, description: "", photoIds: [] }, [], link);
          return {
            id: v.id,
            reference: v.reference,
            kind: v.kind,
            category: v.category,
            categoryName: v.categoryName,
            status: v.status,
            statusLabel: v.statusLabel,
            etaArrival: v.etaArrival,
            etaFinish: v.etaFinish,
            createdAt: v.createdAt,
            // Rounded, and no address: enough to recognise the problem, not to locate a person.
            distanceMeters: Math.max(100, Math.round(distance / 100) * 100),
            // Already following it (directly or through a merged duplicate): openId is what this person can open.
            supporting: openId !== null,
            openId,
          };
        }),
      });
    }),
  );

  /** Before sending: is the chosen spot inside Oltu? If not, whom to call instead. */
  router.get(
    "/area",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      throttleLocation(user.userId);
      const { lat, lng, category } = nearbyQuery.parse(req.query);
      const place = await ctx.locate({ lat, lng }).catch(() => null);
      if (!outsideServiceArea(place)) return void res.json({ outside: false, place });
      res.json({ outside: true, place, message: referralMessage(place!), contacts: referralContacts(category, place!) });
    }),
  );

  router.get(
    "/requests/:id",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const r = await visibleTo(user.userId, String(req.params.id));
      res.json({ request: await view(r.id, user.userId) });
    }),
  );

  router.post(
    "/requests/:id/support",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      if (user.role !== "citizen") throw new HttpError(403, "Bu işlem vatandaşlar içindir.");
      throttleLocation(user.userId);
      const where = point.parse(req.body?.point);
      let r = await getRequest(ctx.db, String(req.params.id));
      if (r?.status === "merged" && r.mergedInto) r = await getRequest(ctx.db, r.mergedInto);
      if (!r || !isOpen(r.status)) throw new HttpError(404, "Bu sorun artık açık değil.");
      // Only people near the problem can join it, so request ids cannot be used to follow strangers.
      if (!r.point || distanceMeters(where, r.point) > NEARBY_METERS) throw new HttpError(404, "Yakınında böyle bir sorun bulunamadı.");
      if (r.citizenId === user.userId) throw new HttpError(409, "Bu talebi zaten sen bildirdin.");
      // Already on this problem through a merged duplicate: open that instead of adding a second entry.
      const linked = await linkedId(r.id, user.userId);
      if (linked) return void res.json({ request: await view(linked, user.userId) });
      await ctx.db.query("INSERT INTO request_supporter (request_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [r.id, user.userId]);
      res.json({ request: await view(r.id, user.userId) });
    }),
  );

  router.delete(
    "/requests/:id/support",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      await ctx.db.query("DELETE FROM request_supporter WHERE request_id=$1 AND user_id=$2", [String(req.params.id), user.userId]);
      res.status(204).end();
    }),
  );

  router.post(
    "/requests/:id/reopen",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const r = await ownRequest(user.userId, String(req.params.id));
      const input = noteBody.parse(req.body);
      assertClean(input.note);
      if (r.status === "merged" && r.mergedInto) {
        const primary = await getRequest(ctx.db, r.mergedInto);
        if (primary && isOpen(primary.status))
          throw new HttpError(409, "Birleştirildiğin talep hâlâ sürüyor; iş bitince sorun devam ederse yeniden açabilirsin.");
      }
      await ownPhotos(user.userId, input.photoIds, r.id);
      await saveTransition(ctx, r.id, { type: "reopen", note: input.note, photoIds: input.photoIds }, { role: "citizen", userId: user.userId });
      // Not fixed after all: any earlier rating no longer stands; they rate again after the next fix.
      await ctx.db.query("UPDATE request SET feedback=NULL WHERE id=$1", [r.id]);
      if (input.photoIds.length) await ctx.db.query(`UPDATE photo SET request_id=$1 WHERE id = ANY($2::uuid[])`, [r.id, input.photoIds]);
      try {
        await ctx.agent.processRequest(r.id);
      } catch (error) {
        console.error("Agent failed; sweep will retry", error);
      }
      res.json({ request: await view(r.id, user.userId) });
    }),
  );

  /** "Yes, it is fixed": the reporter confirms the job and rates it 1-5, once per fix. */
  router.post(
    "/requests/:id/feedback",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const r = await ownRequest(user.userId, String(req.params.id));
      const input = feedbackBody.parse(req.body);
      assertClean(input.comment);
      const shown = (await view(r.id, user.userId)) as { canRate: boolean; feedback: unknown };
      if (shown.feedback) throw new HttpError(409, "Bu iş için puanını zaten verdin.");
      if (!shown.canRate) throw new HttpError(409, "İş tamamlanınca puan verebilirsin.");
      const feedback: Feedback = { rating: input.rating, comment: input.comment, at: ctx.now().toISOString() };
      await ctx.db.query("UPDATE request SET feedback=$2 WHERE id=$1", [r.id, JSON.stringify(feedback)]);
      res.json({ request: await view(r.id, user.userId) });
    }),
  );

  router.post(
    "/requests/:id/cancel",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const r = await ownRequest(user.userId, String(req.params.id));
      const input = reasonBody.parse(req.body);
      if (await othersAffected(r.id))
        throw new HttpError(409, "Bu soruna başka vatandaşlar da katıldı; talebi iptal edemezsin. Sorun düzeldiyse ekip yerinde kontrol edip kapatacak.");
      await saveTransition(ctx, r.id, { type: "cancel", reason: input.reason }, { role: "citizen", userId: user.userId });
      res.json({ request: await view(r.id, user.userId) });
    }),
  );

  return router;
}
