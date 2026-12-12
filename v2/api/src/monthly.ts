import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import { categories, institutionIds, institutions, type CategoryId, type InstitutionId } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { HttpError } from "./errors.ts";
import { loadLines, scoreOf, summarize } from "./reports.ts";
import { hotspotsOf } from "./hotspots.ts";
import type { Mail } from "./mail.ts";

const DAY = 86_400_000;
/** Months follow Turkey's clock (UTC+3, no daylight saving). */
const TR = 3 * 3_600_000;
const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];

export const monthOf = (d: Date) => new Date(d.getTime() + TR).toISOString().slice(0, 7);
export const previousMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
};
export const monthName = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
/** [start, end) of a month in Turkey time. */
export function monthRange(m: string) {
  const [y, mo] = m.split("-").map(Number);
  return { since: new Date(Date.UTC(y, mo - 1, 1) - TR), until: new Date(Date.UTC(y, mo, 1) - TR) };
}

const categoryEnum = z.enum(Object.keys(categories) as [CategoryId, ...CategoryId[]]);
const maintenanceBody = z.object({
  category: categoryEnum,
  title: z.string().trim().min(5).max(120),
  note: z.string().trim().max(1000).default(""),
  point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  radiusMeters: z.number().int().min(50).max(3000).default(250),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  institution: z.enum(institutionIds as [InstitutionId, ...InstitutionId[]]).optional(),
  /** Tell citizens nearby, so they do not report the work as a new problem. */
  announce: z.boolean().default(false),
});
const surveyBody = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(500).default("") });

/** Everything the monthly report shows, for the whole municipality or one institution. */
export async function monthlyReport(ctx: Context, month: string, institution?: InstitutionId) {
  const { since, until } = monthRange(month);
  const before = monthRange(previousMonth(month));
  const [lines, prevLines] = await Promise.all([
    loadLines(ctx.db, since, until, institution),
    loadLines(ctx.db, before.since, before.until, institution),
  ]);
  const now = summarize(lines);
  const prev = summarize(prevLines);
  const scope = institution ? [institution] : institutionIds;
  const survey = (
    await ctx.db.query("SELECT count(*) AS n, avg(rating) AS avg FROM survey_answer WHERE month=$1", [month])
  ).rows[0];
  const maintenance = (
    await ctx.db.query(
      `SELECT count(*) FILTER (WHERE status='done' AND done_at >= $1 AND done_at < $2) AS done,
              count(*) FILTER (WHERE status='planned') AS planned
       FROM maintenance WHERE ($3::text IS NULL OR institution_id=$3)`,
      [since, until, institution ?? null],
    )
  ).rows[0];
  return {
    month,
    monthName: monthName(month),
    scope: institution ? institutions[institution].name : "Tüm belediye",
    summary: now,
    previous: { total: prev.total, resolved: prev.resolved, avgResolutionMinutes: prev.avgResolutionMinutes, avgRating: prev.avgRating, score: scoreOf(prev) },
    score: scoreOf(now),
    institutions: scope.map((id) => {
      const s = summarize(lines.filter((l) => l.institution === id));
      return { institution: id, name: institutions[id].name, total: s.total, resolved: s.resolved, avgArrivalMinutes: s.avgArrivalMinutes, avgRating: s.avgRating, score: scoreOf(s) };
    }),
    hotspots: hotspotsOf(
      lines
        .filter((l) => l.point && !["cancelled", "merged", "referred"].includes(l.status))
        .map((l) => ({ point: l.point!, category: l.category, weight: 1 + l.supportCount, address: l.address })),
      3,
      5,
    ),
    survey: { count: Number(survey.n), avg: survey.avg == null ? null : Math.round(Number(survey.avg) * 10) / 10 },
    maintenance: { done: Number(maintenance.done), planned: Number(maintenance.planned) },
  };
}

type Report = Awaited<ReturnType<typeof monthlyReport>>;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const minutes = (m: number | null) => (m == null ? "—" : m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`);
const change = (a: number | null, b: number | null, unit = "") =>
  a == null || b == null || a === b ? "" : ` (önceki ay ${b}${unit})`;

/** One page for the mayor and managers: what came in, how fast it was fixed, how citizens feel. */
export function monthlyMail(to: string, name: string, r: Report, panelUrl: string): Mail {
  const lines = [
    `Gelen talep: ${r.summary.total}${change(r.summary.total, r.previous.total)}`,
    `Çözülen: ${r.summary.resolved}${change(r.summary.resolved, r.previous.resolved)}`,
    `Ortalama varış: ${minutes(r.summary.avgArrivalMinutes)}`,
    `Ortalama çözüm: ${minutes(r.summary.avgResolutionMinutes)}`,
    `Çözüm puanı (vatandaş): ${r.summary.avgRating ?? "—"} / 5${change(r.summary.avgRating, r.previous.avgRating)}`,
    `Hizmet puanı: ${r.score ?? "—"} / 100${change(r.score, r.previous.score)}`,
    `Aylık memnuniyet anketi: ${r.survey.avg ?? "—"} / 5 (${r.survey.count} yanıt)`,
    `Planlı bakım: bu ay ${r.maintenance.done} tamamlandı, ${r.maintenance.planned} planlı iş bekliyor`,
  ];
  const table = r.institutions
    .map((i) => `${i.name}: ${i.total} talep, ${i.resolved} çözüldü, varış ${minutes(i.avgArrivalMinutes)}, puan ${i.score ?? "—"}`)
    .join("\n");
  const spots = r.hotspots.map((h) => `${h.sampleAddress || "Konum"} çevresi: ${h.categoryCount} ${h.categoryName.toLocaleLowerCase("tr")} bildirimi`).join("\n");
  const text = `Merhaba ${name},\n\nKentBağ ${r.monthName} raporu (${r.scope}):\n\n${lines.join("\n")}\n\nKurumlar:\n${table}\n${
    spots ? `\nTekrar eden sorunlar:\n${spots}\n` : ""
  }\nAyrıntılar panelde: ${panelUrl}\n\nKentBağ`;
  const row = (cells: string[]) => `<tr>${cells.map((c) => `<td style="padding:6px 10px;border-bottom:1px solid #e3e7ea">${esc(c)}</td>`).join("")}</tr>`;
  const html = `<div style="font:15px/1.6 system-ui,sans-serif;color:#1d262b;max-width:640px">
<p>Merhaba ${esc(name)},</p>
<h2 style="margin:0 0 4px">KentBağ · ${esc(r.monthName)} raporu</h2>
<p style="color:#4b5a62;margin-top:0">${esc(r.scope)}</p>
<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
<h3>Kurumlar</h3>
<table style="border-collapse:collapse;font-size:14px">${row(["Kurum", "Talep", "Çözülen", "Ort. varış", "Puan"])}${r.institutions
    .map((i) => row([i.name, String(i.total), String(i.resolved), minutes(i.avgArrivalMinutes), i.score == null ? "—" : String(i.score)]))
    .join("")}</table>
${spots ? `<h3>Tekrar eden sorunlar</h3><ul>${r.hotspots.map((h) => `<li>${esc(`${h.sampleAddress || "Konum"} çevresi: ${h.categoryCount} ${h.categoryName.toLocaleLowerCase("tr")} bildirimi`)}</li>`).join("")}</ul>` : ""}
<p><a href="${esc(panelUrl)}" style="display:inline-block;background:#1d262b;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700">Paneli aç</a></p>
<p style="color:#4b5a62">Bu e-posta her ayın ilk günü otomatik gönderilir.</p></div>`;
  return { to, subject: `KentBağ ${r.monthName} raporu`, text, html };
}

/** Planned maintenance, the monthly survey and the monthly report. */
export function monthlyRoutes(ctx: Context): Router {
  const router = express.Router();
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");
  const panelUrl = () => (process.env.PANEL_URL || "https://kentbag2-web.vercel.app") + "/#raporlar";

  // ---- Preventive maintenance ----
  const maintenanceRow = (m: Record<string, any>) => ({
    id: m.id as string,
    institution: m.institution_id as InstitutionId,
    institutionName: institutions[m.institution_id as InstitutionId]?.name ?? m.institution_id,
    category: m.category as CategoryId,
    categoryName: categories[m.category as CategoryId]?.name ?? m.category,
    title: m.title as string,
    note: m.note as string,
    point: { lat: Number(m.lat), lng: Number(m.lng) },
    radiusMeters: Number(m.radius_m),
    dueDate: typeof m.due_date === "string" ? m.due_date.slice(0, 10) : new Date(m.due_date).toISOString().slice(0, 10),
    status: m.status as "planned" | "done" | "cancelled",
    doneNote: (m.done_note ?? null) as string | null,
    createdAt: m.created_at,
    doneAt: m.done_at ?? null,
  });

  router.get(
    "/staff/maintenance",
    handle(async (req, res) => {
      const user = await staff(req);
      const { rows } = await ctx.db.query(
        `SELECT * FROM maintenance WHERE ($1::text IS NULL OR institution_id=$1)
         ORDER BY (status='planned') DESC, due_date, created_at DESC LIMIT 200`,
        [user.role === "institution" ? user.institution : null],
      );
      res.json({ maintenance: rows.map(maintenanceRow) });
    }),
  );

  /** The center plans work where a problem keeps coming back; the responsible institution carries it out. */
  router.post(
    "/staff/maintenance",
    handle(async (req, res) => {
      const user = await ctx.access.requireRole(req, "center");
      const input = maintenanceBody.parse(req.body);
      const institution = input.institution ?? categories[input.category].institution;
      const id = randomUUID();
      const now = ctx.now();
      await ctx.db.query(
        `INSERT INTO maintenance (id, institution_id, category, title, note, lat, lng, radius_m, due_date, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, institution, input.category, input.title, input.note, input.point.lat, input.point.lng, input.radiusMeters, input.dueDate, user.userId, now],
      );
      if (input.announce) {
        // Shown to citizens nearby from now until the end of the planned day.
        const ends = new Date(Date.parse(`${input.dueDate}T00:00:00Z`) - 3 * 3_600_000 + DAY);
        await ctx.db.query(
          `INSERT INTO announcement (id, institution_id, title, body, neighborhood, request_id, starts_at, ends_at, created_by, created_at, category, lat, lng, radius_m)
           VALUES ($1,$2,$3,$4,NULL,NULL,$5,$6,$7,$5,$8,$9,$10,$11)`,
          [
            randomUUID(),
            institution,
            `Planlı bakım: ${input.title}`,
            input.note || `${institutions[institution].name} bu bölgede planlı bakım yapacak.`,
            now,
            ends,
            user.userId,
            input.category,
            input.point.lat,
            input.point.lng,
            input.radiusMeters,
          ],
        );
      }
      res.status(201).json({ maintenance: maintenanceRow((await ctx.db.query("SELECT * FROM maintenance WHERE id=$1", [id])).rows[0]) });
    }),
  );

  router.post(
    "/staff/maintenance/:id/:action",
    handle(async (req, res) => {
      const user = await staff(req);
      const action = String(req.params.action);
      if (action !== "done" && action !== "cancel") throw new HttpError(404, "Bulunamadı.");
      const m = (await ctx.db.query("SELECT * FROM maintenance WHERE id=$1", [String(req.params.id)])).rows[0];
      if (!m || (user.role === "institution" && m.institution_id !== user.institution)) throw new HttpError(404, "Bakım işi bulunamadı.");
      if (action === "cancel" && user.role !== "center") throw new HttpError(403, "Planlı bakımı yalnız belediye iptal eder.");
      const { note } = z.object({ note: z.string().trim().max(500).default("") }).parse(req.body ?? {});
      if (action === "done" && note.length < 5) throw new HttpError(400, "Yapılan işi kısaca yazın.");
      const { rows } = await ctx.db.query(
        `UPDATE maintenance SET status=$2, done_note=$3, done_at=$4 WHERE id=$1 AND status='planned' RETURNING *`,
        [m.id, action === "done" ? "done" : "cancelled", note || null, ctx.now()],
      );
      if (!rows[0]) throw new HttpError(409, "Bu bakım işi zaten kapandı.");
      res.json({ maintenance: maintenanceRow(rows[0]) });
    }),
  );

  // ---- Monthly satisfaction survey ----
  /** Due once a month for citizens who have used the service or had the app for a week. */
  router.get(
    "/survey",
    handle(async (req, res) => {
      const user = await ctx.access.requireRole(req, "citizen");
      const month = monthOf(ctx.now());
      const answered = (await ctx.db.query("SELECT 1 FROM survey_answer WHERE user_id=$1 AND month=$2", [user.userId, month])).rows.length > 0;
      const used = (
        await ctx.db.query(
          `SELECT (SELECT "createdAt" FROM "user" WHERE id=$1) AS joined,
                  EXISTS (SELECT 1 FROM request WHERE citizen_id=$1) OR EXISTS (SELECT 1 FROM request_supporter WHERE user_id=$1) AS active`,
          [user.userId],
        )
      ).rows[0];
      const settled = used?.joined && ctx.now().getTime() - new Date(used.joined).getTime() >= 7 * DAY;
      res.json({ month, monthName: monthName(month), due: !answered && !!(used?.active || settled) });
    }),
  );

  router.post(
    "/survey",
    handle(async (req, res) => {
      const user = await ctx.access.requireRole(req, "citizen");
      const input = surveyBody.parse(req.body);
      const month = monthOf(ctx.now());
      const { rows } = await ctx.db.query(
        `INSERT INTO survey_answer (user_id, month, rating, comment, created_at) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (user_id, month) DO NOTHING RETURNING month`,
        [user.userId, month, input.rating, input.comment, ctx.now()],
      );
      if (!rows[0]) throw new HttpError(409, "Bu ayın anketini zaten yanıtladın. Teşekkürler!");
      res.status(201).json({ ok: true });
    }),
  );

  /** Results month by month; comments are shown without names. */
  router.get(
    "/staff/survey",
    handle(async (req, res) => {
      await staff(req);
      const { rows } = await ctx.db.query(
        `SELECT month, count(*) AS n, avg(rating) AS avg,
                count(*) FILTER (WHERE rating<=2) AS low, count(*) FILTER (WHERE rating>=4) AS high
         FROM survey_answer GROUP BY month ORDER BY month DESC LIMIT 12`,
      );
      const comments = (
        await ctx.db.query(
          "SELECT month, rating, comment, created_at FROM survey_answer WHERE comment<>'' ORDER BY created_at DESC LIMIT 30",
        )
      ).rows.map((c) => ({ month: c.month, rating: Number(c.rating), comment: c.comment as string, at: c.created_at }));
      res.json({
        months: rows.map((r) => ({
          month: r.month as string,
          monthName: monthName(r.month),
          count: Number(r.n),
          avg: Math.round(Number(r.avg) * 10) / 10,
          lowShare: Math.round((Number(r.low) / Number(r.n)) * 100),
          highShare: Math.round((Number(r.high) / Number(r.n)) * 100),
        })),
        comments,
      });
    }),
  );

  // ---- Monthly report ----
  router.get(
    "/staff/monthly-report",
    handle(async (req, res) => {
      const user = await staff(req);
      const month = z.string().regex(monthRe).default(previousMonth(monthOf(ctx.now()))).parse(req.query.month);
      res.json({ report: await monthlyReport(ctx, month, user.role === "institution" ? user.institution : undefined) });
    }),
  );

  /** Sends a month's report to every center and institution manager with a real address. */
  async function send(month: string) {
    if (!ctx.mailer) throw new HttpError(503, "E-posta gönderimi bu sunucuda kurulu değil.");
    const { rows } = await ctx.db.query(
      `SELECT u.email, u.name, s.role, s.institution_id FROM staff s JOIN "user" u ON u.id=s.user_id
       WHERE s.active AND s.role IN ('center','institution') AND u.email NOT LIKE '%@kentbag.app' AND u.email NOT LIKE '%.local'`,
    );
    const reports = new Map<string, Report>();
    let sent = 0;
    for (const r of rows) {
      const key = r.role === "center" ? "*" : r.institution_id;
      if (!reports.has(key)) reports.set(key, await monthlyReport(ctx, month, r.role === "center" ? undefined : r.institution_id));
      try {
        await ctx.mailer(monthlyMail(r.email, r.name || "Yönetici", reports.get(key)!, panelUrl()));
        sent++;
      } catch (e) {
        console.error("Monthly report mail failed", e);
      }
    }
    return sent;
  }

  /** The center can send the report by hand, for instance to check it before the first automatic one. */
  router.post(
    "/staff/monthly-report/send",
    handle(async (req, res) => {
      await ctx.access.requireRole(req, "center");
      const month = z.string().regex(monthRe).default(previousMonth(monthOf(ctx.now()))).parse(req.body?.month);
      res.json({ sent: await send(month) });
    }),
  );

  /** Scheduled on the 1st of each month (Vercel cron); sends last month's report once. */
  router.get(
    "/cron/monthly-report",
    handle(async (req, res) => {
      const secret = process.env.CRON_SECRET;
      const digest = (s: string) => createHash("sha256").update(s).digest();
      if (!secret || !timingSafeEqual(digest(req.get("authorization") ?? ""), digest(`Bearer ${secret}`))) throw new HttpError(401, "Yetkisiz.");
      const month = previousMonth(monthOf(ctx.now()));
      // Claim the month first so two runs never both send.
      const claimed = await ctx.db.query(
        "INSERT INTO monthly_report (month, sent_at, recipients) VALUES ($1,$2,0) ON CONFLICT (month) DO NOTHING RETURNING month",
        [month, ctx.now()],
      );
      if (!claimed.rows[0]) return void res.json({ month, skipped: "already sent" });
      const sent = await send(month);
      await ctx.db.query("UPDATE monthly_report SET recipients=$2 WHERE month=$1", [month, sent]);
      res.json({ month, sent });
    }),
  );

  return router;
}
