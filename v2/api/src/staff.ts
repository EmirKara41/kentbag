import express, { type Router } from "express";
import { z } from "zod";
import {
  categories,
  activeHold,
  delayOf,
  distribute,
  fallbackTravelMinutes,
  type Hold,
  outsideServiceArea,
  referralContacts,
  referralMessage,
  serviceArea,
  institutionIds,
  institutions,
  isOpen,
  queueEta,
  statusLabel,
  teamById,
  type Action,
  type Actor,
  type CitizenRequest,
  type InstitutionId,
} from "@kentbag/shared";
import type { Context } from "./server.ts";
import { handle } from "./server.ts";
import { HttpError } from "./errors.ts";
import { getEvents, getRequest, mergeInto, photoLinker, placeInQueue, rowToRequest, saveTransition } from "./requests.ts";
import { agentSettings, setAgent } from "./settings.ts";
import { loadTeams } from "./agent.ts";
import type { CurrentUser } from "./access.ts";
import type { Row } from "./db.ts";
import { distanceMeters, NEARBY_METERS } from "./nearby.ts";
import type { DuplicateHint } from "./duplicates.ts";
import { hotspotsOf } from "./hotspots.ts";
import { findClusters } from "./clusters.ts";

/** Supporter and merged-request counts, joined onto request rows for staff lists. */
const WITH_COUNTS = `SELECT r.*,
  (SELECT count(*) FROM request_supporter s WHERE s.request_id = r.id) AS support_count,
  (SELECT count(*) FROM request m WHERE m.merged_into = r.id) AS merged_count,
  (SELECT d.status FROM request d WHERE d.id::text = r.duplicate_hint->>'id') AS duplicate_status,
  (SELECT d.institution_id FROM request d WHERE d.id::text = r.duplicate_hint->>'id') AS duplicate_institution,
  (SELECT count(*) FROM request_message rm WHERE rm.request_id = r.id) AS message_count,
  (SELECT rm.author_role FROM request_message rm WHERE rm.request_id = r.id ORDER BY rm.created_at DESC LIMIT 1) AS last_message_role
  FROM request r`;


const institutionEnum = z.enum(institutionIds as [InstitutionId, ...InstitutionId[]]);

export function staffRoutes(ctx: Context): Router {
  const router = express.Router();
  const link = photoLinker(ctx.config);
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");
  const actor = (u: CurrentUser): Actor => ({ role: u.role, userId: u.userId, institution: u.institution });

  async function shiftsOf(teamId: string) {
    const { rows } = await ctx.db.query("SELECT weekday, starts, ends FROM team_shift WHERE team_id=$1 ORDER BY weekday", [teamId]);
    return rows.map((s) => ({ weekday: Number(s.weekday), starts: s.starts as string, ends: s.ends as string }));
  }

  function row(r: CitizenRequest, counts?: Row, viewer?: CurrentUser) {
    const team = r.teamId ? teamById(r.teamId) : null;
    const hint = (counts?.duplicate_hint ?? null) as DuplicateHint | null;
    // Suggest a merge only while both requests are still open, nobody has said "keep separate",
    // and the viewer may see the other request too (an institution sees only its own).
    const mayView = !!viewer && (viewer.role === "center" || counts?.duplicate_institution === viewer.institution);
    const duplicateHint =
      hint && mayView && !counts?.duplicate_dismissed && isOpen(r.status) && counts?.duplicate_status && isOpen(counts.duplicate_status) ? hint : null;
    return {
      delay: delayOf(r, ctx.now(), activeHold(counts?.hold as Hold | null, ctx.now()) ?? (counts?.hold as Hold | null) ?? null),
      hold: (counts?.hold ?? null) as Hold | null,
      // Messages with the citizen; the last one from them means a reply is waiting.
      messages: { count: Number(counts?.message_count ?? 0), awaitingReply: counts?.last_message_role === "citizen" },
      sentBack: (counts?.sent_back_by ?? null) as string | null,
      // Came by phone: who called and how to reach them (staff only).
      intake: (counts?.intake ?? null) as { channel: "phone"; callerName: string; callerPhone: string } | { channel: "crew"; teamName: string } | null,
      feedback: (counts?.feedback ?? null) as { rating: number; comment: string; at: string } | null,
      duplicateHint,
      mergedInto: r.mergedInto,
      supportCount: Number(counts?.support_count ?? 0),
      mergedCount: Number(counts?.merged_count ?? 0),
      referral: (counts?.referral ?? null) as { district: string; province: string | null; contacts: { name: string; phone: string; why: string }[] } | null,
      photoCheck: (counts?.photo_check ?? null) as { verdict: string; note: string } | null,
      resolutionCheck: (counts?.resolution_check ?? null) as { verdict: string; note: string } | null,
      id: r.id,
      reference: r.reference,
      kind: r.kind,
      category: r.category,
      categoryName: categories[r.category].name,
      priority: r.priority,
      status: r.status,
      statusLabel: statusLabel(r),
      institution: r.institution,
      institutionName: r.institution ? institutions[r.institution].name : null,
      teamId: r.teamId,
      teamName: team?.name ?? null,
      queuePosition: r.queueOrder,
      address: r.address,
      point: r.point,
      description: r.description,
      etaArrival: r.etaArrival,
      etaFinish: r.etaFinish,
      agentReason: r.agentReason,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  async function visible(user: CurrentUser, id: string) {
    const r = await getRequest(ctx.db, id);
    if (!r || (user.role === "institution" && r.institution !== user.institution)) throw new HttpError(404, "Talep bulunamadı.");
    return r;
  }

  router.get(
    "/staff/requests",
    handle(async (req, res) => {
      const user = await staff(req);
      const params: unknown[] = [];
      const where: string[] = [];
      if (user.role === "institution") {
        params.push(user.institution);
        where.push(`institution_id=$${params.length}`);
      } else if (req.query.institution) {
        params.push(String(req.query.institution));
        where.push(`institution_id=$${params.length}`);
      }
      if (req.query.status) {
        params.push(String(req.query.status).split(","));
        where.push(`status = ANY($${params.length})`);
      }
      if (req.query.q) {
        params.push(`%${String(req.query.q)}%`);
        where.push(`(reference ILIKE $${params.length} OR description ILIKE $${params.length} OR address ILIKE $${params.length})`);
      }
      if (req.query.kind === "issue" || req.query.kind === "improvement") {
        params.push(req.query.kind);
        where.push(`kind=$${params.length}`);
      }
      const { rows } = await ctx.db.query(
        `${WITH_COUNTS} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT 300`,
        params,
      );
      res.json({ requests: rows.map((x) => row(rowToRequest(x), x, user)) });
    }),
  );

  router.get(
    "/staff/requests/:id",
    handle(async (req, res) => {
      const user = await staff(req);
      const r = await visible(user, String(req.params.id));
      const events = await getEvents(ctx.db, r.id, false);
      let citizenName: string | undefined;
      if (user.role === "center")
        citizenName = (await ctx.db.query(`SELECT name FROM "user" WHERE id=$1`, [r.citizenId])).rows[0]?.name;
      const counts = (await ctx.db.query(`${WITH_COUNTS} WHERE r.id=$1`, [r.id])).rows[0];
      const merged = (await ctx.db.query(`SELECT id, reference FROM request WHERE merged_into=$1 ORDER BY created_at`, [r.id])).rows;
      const mergedIntoReference = r.mergedInto
        ? ((await ctx.db.query(`SELECT reference FROM request WHERE id=$1`, [r.mergedInto])).rows[0]?.reference ?? null)
        : null;
      res.json({
        request: {
          ...row(r, counts, user),
          merged: merged.map((m) => ({ id: m.id, reference: m.reference })),
          mergedIntoReference,
          citizenName,
          photos: r.photoIds.map(link),
          resolutionNote: r.resolutionNote,
          resolutionPhotos: r.resolutionPhotoIds.map(link),
          events: events.map((e) => ({ id: e.id, status: e.status, type: e.type, body: e.body, public: e.public, actorRole: e.actorRole, at: e.at })),
        },
      });
    }),
  );

  router.post(
    "/staff/requests/:id/route",
    handle(async (req, res) => {
      const user = await ctx.access.requireRole(req, "center");
      const { institution } = z.object({ institution: institutionEnum }).parse(req.body);
      const r = await visible(user, String(req.params.id));
      await saveTransition(ctx, r.id, { type: "route", institution, reason: "Merkez tarafından elle yönlendirildi." }, actor(user));
      try {
        await ctx.agent.processRequest(r.id);
      } catch (error) {
        console.error("Agent failed after manual route", error);
      }
      res.json({ request: row((await getRequest(ctx.db, r.id))!) });
    }),
  );

  router.post(
    "/staff/requests/:id/assign",
    handle(async (req, res) => {
      const user = await staff(req);
      const { teamId } = z.object({ teamId: z.string() }).parse(req.body);
      const r = await getRequest(ctx.db, String(req.params.id));
      if (!r) throw new HttpError(404, "Talep bulunamadı.");
      const team = teamById(teamId);
      if (user.role === "institution" && (r.institution !== user.institution || team?.institution !== user.institution))
        throw new HttpError(403, "Bu talep veya ekip kurumunuza ait değil.");
      const label = user.role === "center" ? "Merkez" : "Kurum";
      const after = await saveTransition(ctx, r.id, { type: "assign", teamId, reason: `${label} tarafından elle atandı.` }, actor(user), {
        inside: (q) => placeInQueue(q, r.id, teamId, 10_000),
      });
      res.json({ request: row(after) });
    }),
  );

  /** Places where many reports of one kind arrived in the last hour: offered as a major outage to declare. */
  router.get(
    "/staff/clusters",
    handle(async (req, res) => {
      const user = await staff(req);
      res.json({ clusters: await findClusters(ctx.db, ctx.now(), user.role === "institution" ? user.institution : null) });
    }),
  );

  /** Undoes a merge (also an automatic one): the report becomes a problem of its own and is routed again. */
  router.post(
    "/staff/requests/:id/unmerge",
    handle(async (req, res) => {
      const user = await staff(req);
      const { reason } = z.object({ reason: z.string().max(300) }).parse(req.body);
      const r = await visible(user, String(req.params.id));
      await saveTransition(ctx, r.id, { type: "unmerge", reason }, actor(user));
      try {
        await ctx.agent.processRequest(r.id);
      } catch (error) {
        console.error("Agent failed after unmerge", error);
      }
      res.json({ request: row((await getRequest(ctx.db, r.id))!) });
    }),
  );

  router.post(
    "/staff/requests/:id/cancel",
    handle(async (req, res) => {
      const user = await staff(req);
      const { reason } = z.object({ reason: z.string() }).parse(req.body);
      const r = await visible(user, String(req.params.id));
      const after = await saveTransition(ctx, r.id, { type: "cancel", reason }, actor(user));
      res.json({ request: row(after) });
    }),
  );

  // Improvement requests: the institution decides; no crew is involved.
  const decisions = {
    plan: z.object({ note: z.string() }),
    reject: z.object({ reason: z.string() }),
    complete: z.object({ note: z.string() }),
  };
  for (const type of ["plan", "reject", "complete"] as const)
    router.post(
      `/staff/requests/:id/${type}`,
      handle(async (req, res) => {
        const user = await staff(req);
        const r = await visible(user, String(req.params.id));
        const input = decisions[type].parse(req.body) as { note?: string; reason?: string };
        const action =
          type === "reject" ? { type, reason: input.reason ?? "" } : { type, note: input.note ?? "" };
        const after = await saveTransition(ctx, r.id, action, actor(user));
        res.json({ request: row(after) });
      }),
    );

  /** Center marks a request as outside Oltu; the citizen gets the numbers to call. */
  router.post(
    "/staff/requests/:id/refer",
    handle(async (req, res) => {
      const user = await ctx.access.requireRole(req, "center");
      const { district } = z.object({ district: z.string().trim().min(2).max(60).optional() }).parse(req.body ?? {});
      const r = await visible(user, String(req.params.id));
      const found = r.point ? await ctx.locate(r.point).catch(() => null) : null;
      const place = district ? { district, province: found?.province ?? serviceArea.province } : found;
      if (!place?.district) throw new HttpError(400, "İlçe bulunamadı; ilçeyi yazın.");
      if (!outsideServiceArea(place)) throw new HttpError(409, `Bu konum ${serviceArea.district} içinde görünüyor.`);
      const referral = { ...place, contacts: referralContacts(r.category, place, r.priority) };
      const after = await saveTransition(ctx, r.id, { type: "refer", message: referralMessage(place) }, actor(user), {
        inside: (q) => q.query("UPDATE request SET referral=$2 WHERE id=$1", [r.id, JSON.stringify(referral)]).then(() => undefined),
      });
      res.json({ request: row(after) });
    }),
  );

  /** Open requests of the same category within 1.5 km, candidates for merging. */
  router.get(
    "/staff/requests/:id/similar",
    handle(async (req, res) => {
      const user = await staff(req);
      const r = await visible(user, String(req.params.id));
      if (!r.point) return void res.json({ requests: [] });
      const params: unknown[] = [r.category, r.id];
      let scope = "";
      if (user.role === "institution") {
        params.push(user.institution);
        scope = `AND r.institution_id=$${params.length}`;
      }
      const { rows } = await ctx.db.query(
        `${WITH_COUNTS} WHERE r.category=$1 AND r.id<>$2 AND r.lat IS NOT NULL
           AND r.status NOT IN ('resolved','cancelled','rejected','merged','referred') ${scope}
         ORDER BY r.created_at LIMIT 200`,
        params,
      );
      const similar = rows
        .map((x) => ({ x, distance: distanceMeters(r.point!, { lat: Number(x.lat), lng: Number(x.lng) }) }))
        .filter((s) => s.distance <= NEARBY_METERS)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 10)
        .map(({ x, distance }) => ({ ...row(rowToRequest(x), x, user), distanceMeters: Math.round(distance) }));
      res.json({ requests: similar });
    }),
  );

  /** "Not ours": the institution sends the request back to the center with the reason; the agent leaves it alone. */
  router.post(
    "/staff/requests/:id/send-back",
    handle(async (req, res) => {
      const user = await staff(req);
      const { reason } = z.object({ reason: z.string() }).parse(req.body);
      const r = await visible(user, String(req.params.id));
      const from = r.institution;
      const after = await saveTransition(ctx, r.id, { type: "send_back", reason }, actor(user), {
        inside: async (q) => {
          await q.query("UPDATE request SET sent_back_by=$2 WHERE id=$1", [r.id, from]);
        },
      });
      const counts = (await ctx.db.query(`${WITH_COUNTS} WHERE r.id=$1`, [r.id])).rows[0];
      res.json({ request: row(after, counts, user) });
    }),
  );

  /** "Not the same problem": stop suggesting a merge for this request. */
  router.post(
    "/staff/requests/:id/duplicate/dismiss",
    handle(async (req, res) => {
      const user = await staff(req);
      const r = await visible(user, String(req.params.id));
      await ctx.db.query("UPDATE request SET duplicate_dismissed=true WHERE id=$1", [r.id]);
      res.json({ request: row(r, (await ctx.db.query(`${WITH_COUNTS} WHERE r.id=$1`, [r.id])).rows[0], user) });
    }),
  );

  /** Open requests on the map, and where problems pile up over the last days. */
  router.get(
    "/staff/map",
    handle(async (req, res) => {
      const user = await staff(req);
      const { days } = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }).parse(req.query);
      const params: unknown[] = [new Date(ctx.now().getTime() - days * 86_400_000)];
      let scope = "";
      if (user.role === "institution") {
        params.push(user.institution);
        scope = `AND r.institution_id=$${params.length}`;
      }
      const { rows } = await ctx.db.query(
        `${WITH_COUNTS} WHERE r.lat IS NOT NULL ${scope}
           AND (r.status NOT IN ('resolved','cancelled','rejected','merged','referred') OR r.created_at >= $1)
         ORDER BY r.created_at DESC LIMIT 2000`,
        params,
      );
      const all = rows.map((x) => ({ r: rowToRequest(x), x }));
      const open = all.filter(({ r }) => isOpen(r.status)).map(({ r, x }) => row(r, x, user));
      // Hotspots: everything reported in the period (duplicates merged away are counted once), plus those who joined.
      const hotspots = hotspotsOf(
        all
          .filter(({ r }) => r.createdAt >= (params[0] as Date) && !["cancelled", "merged", "referred"].includes(r.status) && r.point)
          .map(({ r, x }) => ({ point: r.point!, category: r.category, weight: 1 + Number(x.support_count ?? 0), address: r.address })),
      );
      res.json({ days, open, hotspots });
    }),
  );

  /** Joins this request into another one about the same problem. */
  router.post(
    "/staff/requests/:id/merge",
    handle(async (req, res) => {
      const user = await staff(req);
      const { into } = z.object({ into: z.uuid() }).parse(req.body);
      const r = await visible(user, String(req.params.id));
      let target = await visible(user, into);
      if (target.status === "merged" && target.mergedInto) target = await visible(user, target.mergedInto);
      if (target.id === r.id) throw new HttpError(409, "Talep kendisiyle birleştirilemez.");
      if (target.category !== r.category) throw new HttpError(409, "Yalnız aynı kategorideki talepler birleştirilebilir.");
      if (!isOpen(target.status)) throw new HttpError(409, "Birleştirilecek talep açık olmalı.");
      const after = await mergeInto(ctx, r.id, target, actor(user));
      res.json({ request: row(after) });
    }),
  );

  router.post(
    "/staff/requests/:id/suggest",
    handle(async (req, res) => {
      const user = await staff(req);
      const r = await visible(user, String(req.params.id));
      res.json(await ctx.agentService.suggest(r.id));
    }),
  );

  router.get(
    "/staff/teams",
    handle(async (req, res) => {
      const user = await staff(req);
      const ids = user.role === "institution" ? [user.institution!] : req.query.institution ? [String(req.query.institution) as InstitutionId] : institutionIds;
      const now = ctx.now();
      const out = [];
      for (const id of ids) {
        for (const team of await loadTeams(ctx.db, id)) {
          const eta = queueEta({ now, teamPoint: team.point, teamPointAt: team.pointAt, jobs: team.jobs, travel: () => 0 });
          const jobs = [];
          for (const [i, job] of team.jobs.entries()) {
            const r = (await getRequest(ctx.db, job.requestId))!;
            jobs.push({ ...row(r), etaArrival: r.etaArrival ?? eta[i].arrival, etaFinish: r.etaFinish ?? eta[i].finish });
          }
          out.push({
            id: team.id,
            name: team.name,
            institution: id,
            institutionName: institutions[id].name,
            onShift: team.onShift,
            active: team.active,
            locatedAt: team.pointAt,
            shifts: await shiftsOf(team.id),
            jobs,
          });
        }
      }
      res.json({ teams: out });
    }),
  );

  /** A team's weekly plan; the crew app reminds them when a planned shift starts. */
  router.put(
    "/staff/teams/:id/shifts",
    handle(async (req, res) => {
      const user = await staff(req);
      const team = teamById(String(req.params.id));
      if (!team) throw new HttpError(404, "Ekip bulunamadı.");
      if (user.role === "institution" && team.institution !== user.institution) throw new HttpError(403, "Bu ekip kurumunuza ait değil.");
      const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
      const { shifts } = z
        .object({ shifts: z.array(z.object({ weekday: z.number().int().min(0).max(6), starts: clock, ends: clock })).max(7) })
        .parse(req.body);
      if (new Set(shifts.map((s) => s.weekday)).size !== shifts.length) throw new HttpError(400, "Her gün için tek bir mesai girilebilir.");
      if (shifts.some((s) => s.starts >= s.ends)) throw new HttpError(400, "Mesai bitişi başlangıçtan sonra olmalı.");
      await ctx.db.tx(async (q) => {
        await q.query("DELETE FROM team_shift WHERE team_id=$1", [team.id]);
        for (const s of shifts)
          await q.query("INSERT INTO team_shift (team_id, weekday, starts, ends) VALUES ($1,$2,$3,$4)", [team.id, s.weekday, s.starts, s.ends]);
      });
      res.json({ shifts: await shiftsOf(team.id) });
    }),
  );

  const WAITING_FOR_TEAM: CitizenRequest["status"][] = ["routed", "returned", "reopened"];

  /**
   * Works out how to share the chosen waiting requests among the chosen teams (or all active teams of the
   * institution). Nothing changes until the plan is sent back to /distribute.
   */
  async function planDistribution(user: CurrentUser, ids: string[], teamIds: string[] | undefined) {
    const skipped: { id: string; reference?: string; reason: string }[] = [];
    const byInstitution = new Map<InstitutionId, CitizenRequest[]>();
    for (const id of new Set(ids)) {
      let r: CitizenRequest;
      try {
        r = await visible(user, id);
      } catch {
        skipped.push({ id, reason: "Talep bulunamadı." });
        continue;
      }
      if (r.kind !== "issue") skipped.push({ id, reference: r.reference, reason: "Öneriler ekibe verilmez." });
      else if (!r.institution) skipped.push({ id, reference: r.reference, reason: "Önce bir kuruma yönlendirilmeli." });
      else if (!WAITING_FOR_TEAM.includes(r.status))
        skipped.push({ id, reference: r.reference, reason: `Ekip beklemiyor: ${statusLabel(r)}.` });
      else byInstitution.set(r.institution, [...(byInstitution.get(r.institution) ?? []), r]);
    }
    const plan: { id: string; reference: string; category: string; priority: string; address: string | null; teamId: string; teamName: string; position: number; arrival: string | null }[] = [];
    const teams: { id: string; name: string; institution: InstitutionId; before: number; added: number; onShift: boolean }[] = [];
    for (const [institution, requests] of byInstitution) {
      const all = await loadTeams(ctx.db, institution);
      // Teams picked by hand count even before their shift starts (planning the morning); otherwise only teams at work.
      const chosen = teamIds?.length
        ? all.filter((t) => teamIds.includes(t.id) && t.active).map((t) => ({ ...t, onShift: true, real: t.onShift }))
        : all.filter((t) => t.active && t.onShift).map((t) => ({ ...t, real: true }));
      const result = distribute({
        now: ctx.now(),
        items: requests.map((r) => ({ id: r.id, point: r.point, category: r.category, priority: r.priority, createdAt: r.createdAt })),
        teams: chosen,
        travel: fallbackTravelMinutes,
      });
      const byId = new Map(requests.map((r) => [r.id, r]));
      for (const a of result.plan) {
        const r = byId.get(a.id)!;
        const t = chosen.find((x) => x.id === a.teamId)!;
        plan.push({
          id: r.id,
          reference: r.reference,
          category: r.category,
          priority: r.priority,
          address: r.address,
          teamId: t.id,
          teamName: t.name,
          position: a.position,
          arrival: a.arrival ? a.arrival.toISOString() : null,
        });
      }
      for (const id of result.unplaced)
        skipped.push({ id, reference: byId.get(id)?.reference, reason: `${institutions[institution].name} için uygun ekip yok (mesaide veya seçili değil).` });
      for (const t of chosen)
        teams.push({ id: t.id, name: t.name, institution, before: t.jobs.length, added: result.plan.filter((p) => p.teamId === t.id).length, onShift: t.real });
    }
    return { plan, teams, skipped };
  }

  router.post(
    "/staff/requests/distribute/preview",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = z
        .object({ ids: z.array(z.uuid()).min(1).max(100), teamIds: z.array(z.string().max(40)).max(30).optional() })
        .parse(req.body);
      res.json(await planDistribution(user, input.ids, input.teamIds));
    }),
  );

  /** Applies a plan from the preview (possibly edited by hand): each request goes to its team at its place. */
  router.post(
    "/staff/requests/distribute",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = z
        .object({
          assignments: z
            .array(z.object({ id: z.uuid(), teamId: z.string().max(40), position: z.number().int().min(1).max(10_000).optional() }))
            .min(1)
            .max(100),
        })
        .parse(req.body);
      const results: { id: string; reference?: string; ok: boolean; error?: string }[] = [];
      const ordered = [...input.assignments].sort((a, b) => (a.position ?? 10_000) - (b.position ?? 10_000));
      for (const a of ordered) {
        let reference: string | undefined;
        try {
          const r = await visible(user, a.id);
          reference = r.reference;
          const team = teamById(a.teamId);
          if (!team || team.institution !== r.institution) throw new HttpError(400, "Ekip bu talebin kurumuna ait değil.");
          await saveTransition(ctx, r.id, { type: "assign", teamId: team.id, reason: `Toplu dağıtımla ${team.name} ekibine verildi.` }, actor(user), {
            expectStatus: WAITING_FOR_TEAM,
            inside: (q) => placeInQueue(q, r.id, team.id, a.position ?? 10_000),
          });
          results.push({ id: r.id, reference, ok: true });
        } catch (e) {
          results.push({ id: a.id, reference, ok: false, error: e instanceof Error ? e.message : "Atanamadı." });
        }
      }
      res.json({ results, done: results.filter((r) => r.ok).length });
    }),
  );

  /** Several requests at once: give them to one team, join them into the oldest, or cancel them. */
  router.post(
    "/staff/requests/bulk",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = z
        .object({
          ids: z.array(z.uuid()).min(1).max(50),
          action: z.enum(["assign", "merge", "cancel"]),
          teamId: z.string().max(40).optional(),
          reason: z.string().optional(),
        })
        .parse(req.body);
      const ids = [...new Set(input.ids)];
      const results: { id: string; reference?: string; ok: boolean; error?: string }[] = [];
      const fail = (id: string, e: unknown, reference?: string) =>
        results.push({ id, reference, ok: false, error: e instanceof Error ? e.message : "İşlem yapılamadı." });
      const requests: CitizenRequest[] = [];
      for (const id of ids) {
        try {
          requests.push(await visible(user, id));
        } catch (e) {
          fail(id, e);
        }
      }
      if (input.action === "merge") {
        const open = requests.filter((r) => isOpen(r.status)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        const target = open[0];
        if (!target || open.length < 2) throw new HttpError(400, "Birleştirmek için en az iki açık talep seçin.");
        results.push({ id: target.id, reference: target.reference, ok: true });
        for (const r of requests.filter((x) => x.id !== target.id)) {
          if (r.category !== target.category) {
            fail(r.id, new Error("Yalnız aynı kategorideki talepler birleştirilebilir."), r.reference);
            continue;
          }
          await mergeInto(ctx, r.id, target, actor(user)).then(
            () => results.push({ id: r.id, reference: r.reference, ok: true }),
            (e) => fail(r.id, e, r.reference),
          );
        }
      } else {
        if (input.action === "assign" && !input.teamId) throw new HttpError(400, "Bir ekip seçin.");
        for (const r of requests) {
          const action: Action =
            input.action === "assign"
              ? { type: "assign", teamId: input.teamId!, reason: "Toplu olarak atandı." }
              : { type: "cancel", reason: input.reason ?? "" };
          await saveTransition(ctx, r.id, action, actor(user)).then(
            () => results.push({ id: r.id, reference: r.reference, ok: true }),
            (e) => fail(r.id, e, r.reference),
          );
        }
      }
      res.json({ results, done: results.filter((r) => r.ok).length });
    }),
  );

  router.patch(
    "/staff/teams/:id",
    handle(async (req, res) => {
      const user = await staff(req);
      const team = teamById(String(req.params.id));
      if (!team) throw new HttpError(404, "Ekip bulunamadı.");
      if (user.role === "institution" && team.institution !== user.institution) throw new HttpError(403, "Bu ekip kurumunuza ait değil.");
      const { active } = z.object({ active: z.boolean() }).parse(req.body);
      await ctx.db.query("UPDATE team SET active=$2 WHERE id=$1", [team.id, active]);
      if (active) await ctx.agentService.assignWaiting(team.institution);
      res.json({ id: team.id, active });
    }),
  );

  router.get(
    "/staff/agent",
    handle(async (req, res) => {
      await staff(req);
      res.json(await agentSettings(ctx.db));
    }),
  );

  router.put(
    "/staff/agent",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = z
        .object({ center: z.boolean().optional(), institutions: z.partialRecord(institutionEnum, z.boolean()).optional() })
        .parse(req.body);
      const changes = Object.entries(input.institutions ?? {}) as [InstitutionId, boolean][];
      if (user.role === "institution" && (input.center !== undefined || changes.some(([id]) => id !== user.institution)))
        throw new HttpError(403, "Yalnız kendi kurumunuzun ajan ayarını değiştirebilirsiniz.");
      if (input.center !== undefined) await setAgent(ctx.db, "center", input.center);
      for (const [id, on] of changes) await setAgent(ctx.db, id, on);
      res.json(await agentSettings(ctx.db));
    }),
  );

  router.post(
    "/agent/sweep",
    handle(async (req, res) => {
      await staff(req);
      res.json(await ctx.agentService.sweep());
    }),
  );

  return router;
}
