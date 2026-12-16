import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import { z } from "zod";
import { institutionIds, institutions, teamById, type InstitutionId } from "@kentbag/shared";
import { handle, type Context } from "./server.ts";
import { HttpError } from "./errors.ts";
import type { CurrentUser } from "./access.ts";
import type { Db } from "./db.ts";

const institutionEnum = z.enum(institutionIds as [InstitutionId, ...InstitutionId[]]);
const roleLabel = { center: "Belediye merkezi", institution: "Kurum", crew: "Saha ekibi" } as const;

const newAccount = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.email().transform((e) => e.trim().toLowerCase()),
  password: z.string().min(8).max(128),
  role: z.enum(["center", "institution", "crew"]),
  institution: institutionEnum.optional(),
  teamId: z.string().optional(),
});

/** Ends every session and push registration of a user (on deactivation or role change). */
async function signOutEverywhere(db: Db, userId: string) {
  await db.query(`DELETE FROM session WHERE "userId"=$1`, [userId]);
  await db.query(`DELETE FROM push_token WHERE user_id=$1`, [userId]);
}

/** Staff accounts, crew applications and the "forgot password" entry point. */
export function peopleRoutes(ctx: Context): Router {
  const router = express.Router();
  const staff = (req: express.Request) => ctx.access.requireRole(req, "center", "institution");

  /** Institutions manage only their own crews; the center manages everyone. */
  function canManage(user: CurrentUser, target: { role: string; institution?: string | null }) {
    if (user.role === "center") return true;
    return target.role === "crew" && target.institution === user.institution;
  }

  function accountRow(r: Record<string, any>) {
    const team = r.team_id ? teamById(r.team_id) : null;
    return {
      userId: r.user_id,
      name: r.name,
      email: r.email,
      role: r.role,
      roleLabel: roleLabel[r.role as keyof typeof roleLabel],
      institution: r.institution_id,
      institutionName: r.institution_id ? institutions[r.institution_id as InstitutionId]?.name : null,
      teamId: r.team_id,
      teamName: team?.name ?? null,
      active: r.active,
      createdAt: r.created_at,
    };
  }

  router.get(
    "/staff/accounts",
    handle(async (req, res) => {
      const user = await staff(req);
      const scoped = user.role === "institution";
      const { rows } = await ctx.db.query(
        `SELECT s.*, u.name, u.email FROM staff s JOIN "user" u ON u.id = s.user_id
         ${scoped ? "WHERE s.institution_id=$1 AND s.role='crew'" : ""}
         ORDER BY s.role, s.institution_id NULLS FIRST, s.team_id NULLS FIRST, u.name`,
        scoped ? [user.institution] : [],
      );
      res.json({ accounts: rows.map(accountRow) });
    }),
  );

  router.post(
    "/staff/accounts",
    handle(async (req, res) => {
      const user = await staff(req);
      const input = newAccount.parse(req.body);
      const team = input.teamId ? teamById(input.teamId) : null;
      const institution = input.role === "crew" ? team?.institution : input.role === "institution" ? input.institution : undefined;
      if (input.role === "crew" && !team) throw new HttpError(400, "Ekip seç.");
      if (input.role === "institution" && !institution) throw new HttpError(400, "Kurum seç.");
      if (!canManage(user, { role: input.role, institution })) throw new HttpError(403, "Bu hesabı açma yetkin yok.");
      // Only new addresses: promoting an existing account by e-mail would hand staff rights to whoever
      // registered that address first. Existing citizens join through their own crew application instead.
      if ((await ctx.db.query(`SELECT 1 FROM "user" WHERE lower(email)=$1`, [input.email])).rows.length)
        throw new HttpError(
          409,
          "Bu e-postayla zaten bir hesap var. Kişi vatandaş uygulamasından “Saha ekibine başvur” ile başvurabilir; ya da başka bir e-posta kullanın.",
        );
      const created = await ctx.auth.api.signUpEmail({ body: { name: input.name, email: input.email, password: input.password } });
      const userId = created.user.id;
      await ctx.db.query(`INSERT INTO staff (user_id, role, institution_id, team_id) VALUES ($1,$2,$3,$4)`, [
        userId, input.role, institution ?? null, input.role === "crew" ? team!.id : null,
      ]);
      // Sign-up opened a session for the new account; the person signs in with their own password.
      await signOutEverywhere(ctx.db, userId);
      const { rows } = await ctx.db.query(`SELECT s.*, u.name, u.email FROM staff s JOIN "user" u ON u.id=s.user_id WHERE s.user_id=$1`, [userId]);
      res.status(201).json({ account: accountRow(rows[0]) });
    }),
  );

  router.patch(
    "/staff/accounts/:userId",
    handle(async (req, res) => {
      const user = await staff(req);
      const { active } = z.object({ active: z.boolean() }).parse(req.body);
      const target = (await ctx.db.query("SELECT * FROM staff WHERE user_id=$1", [String(req.params.userId)])).rows[0];
      if (!target || !canManage(user, { role: target.role, institution: target.institution_id })) throw new HttpError(404, "Hesap bulunamadı.");
      if (target.user_id === user.userId) throw new HttpError(409, "Kendi hesabını kapatamazsın.");
      await ctx.db.query("UPDATE staff SET active=$2 WHERE user_id=$1", [target.user_id, active]);
      if (!active) await signOutEverywhere(ctx.db, target.user_id);
      const { rows } = await ctx.db.query(`SELECT s.*, u.name, u.email FROM staff s JOIN "user" u ON u.id=s.user_id WHERE s.user_id=$1`, [target.user_id]);
      res.json({ account: accountRow(rows[0]) });
    }),
  );

  // --- Crew applications from the citizen app ---------------------------------------------

  function applicationRow(r: Record<string, any>) {
    const team = teamById(r.team_id);
    return {
      id: r.id,
      name: r.name,
      email: r.email,
      phone: r.phone,
      note: r.note,
      institution: r.institution_id,
      institutionName: institutions[r.institution_id as InstitutionId]?.name ?? r.institution_id,
      teamId: r.team_id,
      teamName: team?.name ?? r.team_id,
      status: r.status as "pending" | "approved" | "rejected",
      decisionNote: r.decision_note,
      decidedAt: r.decided_at,
      createdAt: r.created_at,
    };
  }

  router.post(
    "/applications",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      if (user.role !== "citizen") throw new HttpError(409, "Bu hesap zaten personel hesabı.");
      const input = z
        .object({ teamId: z.string(), phone: z.string().trim().min(10).max(20), note: z.string().trim().max(500).default("") })
        .parse(req.body);
      const team = teamById(input.teamId);
      if (!team) throw new HttpError(400, "Ekip seç.");
      const pending = await ctx.db.query("SELECT 1 FROM crew_application WHERE user_id=$1 AND status='pending'", [user.userId]);
      if (pending.rows.length) throw new HttpError(409, "Bekleyen bir başvurun var; sonucu çıkınca yenisini yapabilirsin.");
      const id = randomUUID();
      await ctx.db.query(
        `INSERT INTO crew_application (id, user_id, institution_id, team_id, phone, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, user.userId, team.institution, team.id, input.phone, input.note, ctx.now()],
      );
      const { rows } = await ctx.db.query(
        `SELECT a.*, u.name, u.email FROM crew_application a JOIN "user" u ON u.id=a.user_id WHERE a.id=$1`,
        [id],
      );
      res.status(201).json({ application: applicationRow(rows[0]) });
    }),
  );

  router.get(
    "/applications/mine",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const { rows } = await ctx.db.query(
        `SELECT a.*, u.name, u.email FROM crew_application a JOIN "user" u ON u.id=a.user_id
         WHERE a.user_id=$1 ORDER BY a.created_at DESC LIMIT 1`,
        [user.userId],
      );
      res.json({ application: rows[0] ? applicationRow(rows[0]) : null });
    }),
  );

  router.get(
    "/staff/applications",
    handle(async (req, res) => {
      const user = await staff(req);
      const scoped = user.role === "institution";
      const { rows } = await ctx.db.query(
        `SELECT a.*, u.name, u.email FROM crew_application a JOIN "user" u ON u.id=a.user_id
         ${scoped ? "WHERE a.institution_id=$1" : ""}
         ORDER BY (a.status='pending') DESC, a.created_at DESC LIMIT 200`,
        scoped ? [user.institution] : [],
      );
      res.json({ applications: rows.map(applicationRow) });
    }),
  );

  for (const decision of ["approve", "reject"] as const)
    router.post(
      `/staff/applications/:id/${decision}`,
      handle(async (req, res) => {
        const user = await staff(req);
        const { note } = z.object({ note: z.string().trim().max(500).default("") }).parse(req.body ?? {});
        if (decision === "reject" && note.length < 5) throw new HttpError(400, "Ret gerekçesi yaz (en az 5 karakter).");
        const id = String(req.params.id);
        await ctx.db.tx(async (q) => {
          const app = (await q.query("SELECT * FROM crew_application WHERE id=$1 FOR UPDATE", [id])).rows[0];
          if (!app || (user.role === "institution" && app.institution_id !== user.institution)) throw new HttpError(404, "Başvuru bulunamadı.");
          if (app.status !== "pending") throw new HttpError(409, "Bu başvuru zaten sonuçlandı.");
          if (decision === "approve") {
            if ((await q.query("SELECT 1 FROM staff WHERE user_id=$1", [app.user_id])).rows.length)
              throw new HttpError(409, "Bu kişi zaten personel.");
            await q.query(`INSERT INTO staff (user_id, role, institution_id, team_id) VALUES ($1,'crew',$2,$3)`, [
              app.user_id, app.institution_id, app.team_id,
            ]);
          }
          await q.query(
            `UPDATE crew_application SET status=$2, decision_note=$3, decided_by=$4, decided_at=$5 WHERE id=$1`,
            [id, decision === "approve" ? "approved" : "rejected", note || null, user.userId, ctx.now()],
          );
          if (decision === "approve") await signOutEverywhere(q, app.user_id);
        });
        const { rows } = await ctx.db.query(
          `SELECT a.*, u.name, u.email FROM crew_application a JOIN "user" u ON u.id=a.user_id WHERE a.id=$1`,
          [id],
        );
        res.json({ application: applicationRow(rows[0]) });
      }),
    );

  // --- Web panel accounts asked for from the sign-in page; the center decides ---------------

  function panelRow(r: Record<string, any>) {
    return {
      id: r.id,
      name: r.name,
      email: r.email,
      phone: r.phone,
      note: r.note,
      role: r.role as "center" | "institution",
      roleLabel: roleLabel[r.role as keyof typeof roleLabel],
      institution: r.institution_id,
      institutionName: r.institution_id ? institutions[r.institution_id as InstitutionId]?.name : null,
      status: r.status as "pending" | "approved" | "rejected",
      decisionNote: r.decision_note,
      decidedAt: r.decided_at,
      createdAt: r.created_at,
    };
  }
  const PANEL_SELECT = `SELECT a.*, u.name, u.email FROM panel_application a JOIN "user" u ON u.id=a.user_id`;

  /** Creates the account and a pending request for panel access. Nothing opens until the center approves. */
  router.post(
    "/panel-applications",
    handle(async (req, res) => {
      const input = z
        .object({
          name: z.string().trim().min(2).max(80),
          email: z.email().transform((e) => e.trim().toLowerCase()),
          password: z.string().min(8, "Şifre en az 8 karakter olmalı.").max(128),
          role: z.enum(["center", "institution"]),
          institution: institutionEnum.optional(),
          phone: z.string().trim().min(10, "Telefon numarasını yaz.").max(20),
          note: z.string().trim().max(500).default(""),
        })
        .parse(req.body);
      if (input.role === "institution" && !input.institution) throw new HttpError(400, "Kurum seç.");
      if ((await ctx.db.query(`SELECT 1 FROM "user" WHERE lower(email)=$1`, [input.email])).rows.length)
        throw new HttpError(409, "Bu e-postayla zaten bir hesap var. Giriş yap ya da “Şifremi unuttum” ile şifreni yenile.");
      // Through the auth handler, so the sign-up rate limit (per address of the caller) applies here too.
      const response = await ctx.auth.handler(
        new Request(`${ctx.config.baseUrl}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ctx.config.baseUrl, "x-vercel-forwarded-for": req.ip ?? "unknown" },
          body: JSON.stringify({ name: input.name, email: input.email, password: input.password }),
        }),
      );
      if (response.status === 429) throw new HttpError(429, "Çok fazla deneme yapıldı. Bir dakika sonra tekrar dene.");
      const created = (await response.json().catch(() => null)) as { user?: { id: string } } | null;
      if (!response.ok || !created?.user?.id) throw new HttpError(400, "Hesap oluşturulamadı. Bilgileri kontrol edip tekrar dene.");
      const userId = created.user.id;
      // Sign-up opened a session; the person signs in after approval.
      await signOutEverywhere(ctx.db, userId);
      const id = randomUUID();
      await ctx.db.query(
        `INSERT INTO panel_application (id, user_id, role, institution_id, phone, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, userId, input.role, input.role === "institution" ? input.institution : null, input.phone, input.note, ctx.now()],
      );
      res.status(201).json({ application: panelRow((await ctx.db.query(`${PANEL_SELECT} WHERE a.id=$1`, [id])).rows[0]) });
    }),
  );

  /** For someone signed in without panel rights: where their request stands. */
  router.get(
    "/panel-applications/mine",
    handle(async (req, res) => {
      const user = await ctx.access.requireUser(req);
      const { rows } = await ctx.db.query(`${PANEL_SELECT} WHERE a.user_id=$1 ORDER BY a.created_at DESC LIMIT 1`, [user.userId]);
      res.json({ application: rows[0] ? panelRow(rows[0]) : null });
    }),
  );

  router.get(
    "/staff/panel-applications",
    handle(async (req, res) => {
      await ctx.access.requireRole(req, "center");
      const { rows } = await ctx.db.query(`${PANEL_SELECT} ORDER BY (a.status='pending') DESC, a.created_at DESC LIMIT 200`);
      res.json({ applications: rows.map(panelRow) });
    }),
  );

  for (const decision of ["approve", "reject"] as const)
    router.post(
      `/staff/panel-applications/:id/${decision}`,
      handle(async (req, res) => {
        const user = await ctx.access.requireRole(req, "center");
        const { note } = z.object({ note: z.string().trim().max(500).default("") }).parse(req.body ?? {});
        if (decision === "reject" && note.length < 5) throw new HttpError(400, "Ret gerekçesi yaz (en az 5 karakter).");
        const id = String(req.params.id);
        await ctx.db.tx(async (q) => {
          const app = (await q.query("SELECT * FROM panel_application WHERE id=$1 FOR UPDATE", [id])).rows[0];
          if (!app) throw new HttpError(404, "Başvuru bulunamadı.");
          if (app.status !== "pending") throw new HttpError(409, "Bu başvuru zaten sonuçlandı.");
          if (decision === "approve") {
            if ((await q.query("SELECT 1 FROM staff WHERE user_id=$1", [app.user_id])).rows.length) throw new HttpError(409, "Bu kişi zaten personel.");
            await q.query(`INSERT INTO staff (user_id, role, institution_id, team_id) VALUES ($1,$2,$3,NULL)`, [app.user_id, app.role, app.institution_id]);
          }
          await q.query(`UPDATE panel_application SET status=$2, decision_note=$3, decided_by=$4, decided_at=$5 WHERE id=$1`, [
            id,
            decision === "approve" ? "approved" : "rejected",
            note || null,
            user.userId,
            ctx.now(),
          ]);
          // Any session opened before approval was a citizen one; the person signs in again with panel rights.
          await signOutEverywhere(q, app.user_id);
        });
        res.json({ application: panelRow((await ctx.db.query(`${PANEL_SELECT} WHERE a.id=$1`, [id])).rows[0]) });
      }),
    );

  // --- Forgot password: the apps do not know the web address, so the server picks the page ---

  router.post(
    "/password/forgot",
    handle(async (req, res) => {
      const { email } = z.object({ email: z.email() }).parse(req.body);
      const page = ctx.config.resetPage ?? `${ctx.config.webOrigins[0] ?? ctx.config.baseUrl}/sifre`;
      const response = await ctx.auth.handler(
        new Request(`${ctx.config.baseUrl}/api/auth/request-password-reset`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ctx.config.baseUrl,
            "x-vercel-forwarded-for": req.ip ?? "unknown",
          },
          body: JSON.stringify({ email: email.trim().toLowerCase(), redirectTo: page }),
        }),
      );
      if (response.status === 429) throw new HttpError(429, "Çok fazla deneme yapıldı. Bir dakika sonra tekrar dene.");
      // Same answer whether or not the address exists.
      res.json({ ok: true });
    }),
  );

  return router;
}
