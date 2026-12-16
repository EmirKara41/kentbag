import { institutions, teamById } from "./catalog.ts";
import type {
  ActorRole,
  CitizenRequest,
  InstitutionId,
  RequestEvent,
  RequestStatus,
} from "./types.ts";

export type Action =
  | { type: "route"; institution: InstitutionId; reason: string }
  | { type: "assign"; teamId: string; reason: string }
  | { type: "depart" }
  | { type: "arrive"; remainingMinutes: number }
  | { type: "update_remaining"; remainingMinutes: number }
  | { type: "resolve"; note: string; photoIds: string[] }
  | { type: "reopen"; note: string; photoIds: string[] }
  | { type: "cancel"; reason: string }
  | { type: "decline"; reason: string }
  | { type: "plan"; note: string }
  | { type: "reject"; reason: string }
  | { type: "complete"; note: string }
  | { type: "merge"; into: string; reference: string }
  | { type: "refer"; message: string }
  /** An institution got a request that is not theirs: back to the center, with the reason. */
  | { type: "send_back"; reason: string }
  /** Staff undo a merge (also one the system made): the report is handled as a problem of its own again. */
  | { type: "unmerge"; reason: string };

export type Actor = {
  role: ActorRole;
  userId?: string;
  teamId?: string;
  institution?: InstitutionId;
};

export class TransitionError extends Error {
  constructor(
    readonly code: "invalid_state" | "forbidden" | "invalid_input",
    message: string,
  ) {
    super(message);
  }
}

const ACTIVE: RequestStatus[] = ["received", "routed", "assigned", "en_route", "on_site", "reopened", "returned", "planned"];

const rules: Record<Action["type"], { from: RequestStatus[]; to: RequestStatus }> = {
  route: { from: ["received", "reopened", "returned", "routed", "referred"], to: "routed" },
  assign: { from: ["routed", "assigned", "returned", "reopened"], to: "assigned" },
  depart: { from: ["assigned"], to: "en_route" },
  arrive: { from: ["assigned", "en_route"], to: "on_site" },
  update_remaining: { from: ["on_site"], to: "on_site" },
  resolve: { from: ["assigned", "en_route", "on_site"], to: "resolved" },
  reopen: { from: ["resolved", "merged"], to: "reopened" },
  cancel: { from: [...ACTIVE, "merged"], to: "cancelled" },
  decline: { from: ["assigned", "en_route", "on_site"], to: "returned" },
  plan: { from: ["routed", "planned"], to: "planned" },
  reject: { from: ["routed", "planned"], to: "rejected" },
  complete: { from: ["routed", "planned"], to: "resolved" },
  merge: { from: ACTIVE, to: "merged" },
  refer: { from: ["received", "routed", "returned", "reopened", "assigned"], to: "referred" },
  send_back: { from: ["routed", "returned", "reopened", "assigned"], to: "received" },
  unmerge: { from: ["merged"], to: "received" },
};

const forbid = (message = "Bu işlem için yetkiniz yok.") => new TransitionError("forbidden", message);
const invalid = (message: string) => new TransitionError("invalid_input", message);

function text(value: string, min: number, label: string) {
  const trimmed = (value ?? "").trim();
  if (trimmed.length < min || trimmed.length > 1000)
    throw invalid(`${label} en az ${min}, en fazla 1000 karakter olmalı.`);
  return trimmed;
}
function minutes(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 600)
    throw invalid("Kalan süre 1 ile 600 dakika arasında olmalı.");
  return value;
}
function photos(ids: string[]) {
  if (!Array.isArray(ids) || ids.length > 3) throw invalid("En fazla 3 fotoğraf eklenebilir.");
  return [...ids];
}

function authorize(req: CitizenRequest, action: Action, actor: Actor) {
  const ownCrew = actor.role === "crew" && !!req.teamId && actor.teamId === req.teamId;
  const ownInstitution = actor.role === "institution" && !!req.institution && actor.institution === req.institution;
  const owner = actor.role === "citizen" && actor.userId === req.citizenId;
  switch (action.type) {
    case "route":
    case "refer":
      if (actor.role !== "agent" && actor.role !== "center") throw forbid();
      return;
    case "assign":
      // A crew may hand its own job to another team of the same institution (checked below).
      if (!(actor.role === "agent" || actor.role === "center" || ownInstitution || ownCrew)) throw forbid();
      return;
    case "send_back":
      if (!ownInstitution) throw forbid();
      return;
    case "unmerge":
      // The agent frees joined reports when the request they joined is cancelled, rejected or referred.
      if (!(actor.role === "center" || actor.role === "agent" || ownInstitution)) throw forbid();
      return;
    case "depart":
    case "arrive":
    case "update_remaining":
    case "resolve":
    case "decline":
      if (!ownCrew) throw forbid("Bu iş ekibinize ait değil.");
      return;
    case "reopen":
      if (!owner) throw forbid();
      return;
    case "cancel":
      if (!(owner || actor.role === "center" || ownInstitution)) throw forbid();
      return;
    case "plan":
    case "reject":
    case "complete":
      if (!(actor.role === "center" || ownInstitution)) throw forbid();
      return;
    case "merge":
      // The agent joins new reports into a declared major outage; the API checks the institution first.
      if (!(actor.role === "center" || actor.role === "agent" || ownInstitution)) throw forbid();
      return;
  }
}

const clearAssignment = (r: CitizenRequest) => {
  r.teamId = null;
  r.queueOrder = null;
  r.remainingMinutes = null;
  r.remainingSetAt = null;
  r.etaArrival = null;
  r.etaFinish = null;
};

export function applyTransition(
  req: CitizenRequest,
  action: Action,
  actor: Actor,
  now: Date,
): { request: CitizenRequest; event: Omit<RequestEvent, "id"> } {
  authorize(req, action, actor);
  const improvement = req.kind === "improvement";
  if (improvement && action.type === "assign") throw invalid("İyileştirme önerileri ekibe atanmaz; kurum planlar.");
  if (improvement && action.type === "reopen") throw invalid("İyileştirme önerisi yeniden açılamaz; yeni öneri gönderebilirsin.");
  if (!improvement && (action.type === "plan" || action.type === "reject" || action.type === "complete"))
    throw invalid("Bu işlem yalnız iyileştirme önerileri içindir.");
  const rule = rules[action.type];
  if (!rule.from.includes(req.status))
    throw new TransitionError("invalid_state", "Talep bu işlem için uygun durumda değil.");
  const next: CitizenRequest = { ...req, photoIds: [...req.photoIds], resolutionPhotoIds: [...req.resolutionPhotoIds] };
  let body = "";
  let isPublic = true;
  switch (action.type) {
    case "route":
      clearAssignment(next);
      next.institution = action.institution;
      next.agentReason = action.reason;
      body = `${institutions[action.institution].dative} iletildi.`;
      break;
    case "assign": {
      const team = teamById(action.teamId);
      if (!team || team.institution !== req.institution)
        throw invalid("Seçilen ekip bu talebin kurumuna ait değil.");
      if (actor.role === "institution" && team.institution !== actor.institution) throw forbid();
      if (actor.role === "crew") {
        if (team.id === req.teamId) throw invalid("İşi başka bir ekibe devredin.");
        const from = teamById(req.teamId!)?.name ?? "Ekip";
        const reason = text(action.reason, 10, "Devir gerekçesi");
        clearAssignment(next);
        next.teamId = team.id;
        next.agentReason = `${from} devretti: ${reason}`;
        body = `${from} işi ${team.name.replace(/ekibi$/, "ekibine")} devretti.`;
        break;
      }
      clearAssignment(next);
      next.teamId = team.id;
      next.agentReason = action.reason;
      body = `${team.name.replace(/ekibi$/, "ekibine")} atandı.`;
      break;
    }
    case "depart":
      body = "Ekip yola çıktı.";
      break;
    case "arrive":
      next.remainingMinutes = minutes(action.remainingMinutes);
      next.remainingSetAt = now;
      next.etaArrival = null;
      body = `Ekip sahada. Tahmini kalan süre ${next.remainingMinutes} dk.`;
      break;
    case "update_remaining":
      next.remainingMinutes = minutes(action.remainingMinutes);
      next.remainingSetAt = now;
      body = `Tahmini kalan süre güncellendi: ${next.remainingMinutes} dk.`;
      break;
    case "resolve":
      next.resolutionNote = text(action.note, 10, "Yapılan işlem açıklaması");
      next.resolutionPhotoIds = photos(action.photoIds);
      next.resolvedAt = now;
      next.remainingMinutes = null;
      next.remainingSetAt = null;
      next.etaArrival = null;
      next.etaFinish = null;
      next.queueOrder = null;
      body = `Sorun giderildi: ${next.resolutionNote}`;
      break;
    case "reopen": {
      const note = text(action.note, 5, "Açıklama");
      photos(action.photoIds);
      clearAssignment(next);
      next.resolvedAt = null;
      next.mergedInto = null;
      body = `Vatandaş sorunun devam ettiğini bildirdi: ${note}`;
      break;
    }
    case "cancel":
      clearAssignment(next);
      body = `Talep iptal edildi: ${text(action.reason, 10, "Gerekçe")}`;
      // Staff cancellations are shown to the citizen with the reason.
      isPublic = actor.role !== "citizen";
      break;
    case "decline":
      clearAssignment(next);
      body = `Ekip işi iade etti: ${text(action.reason, 10, "Gerekçe")}`;
      isPublic = false;
      break;
    case "plan":
      body = `Öneri planlandı: ${text(action.note, 5, "Plan açıklaması")}`;
      break;
    case "reject":
      body = `Öneri uygulanmayacak: ${text(action.reason, 10, "Gerekçe")}`;
      break;
    case "complete":
      next.resolutionNote = text(action.note, 10, "Yapılan işlem açıklaması");
      next.resolvedAt = now;
      body = `Öneri hayata geçirildi: ${next.resolutionNote}`;
      break;
    case "refer":
      clearAssignment(next);
      next.institution = null;
      body = action.message;
      break;
    case "send_back": {
      const from = req.institution ? institutions[req.institution].name : "Kurum";
      clearAssignment(next);
      next.institution = null;
      next.agentReason = `${from} geri gönderdi: ${text(action.reason, 10, "Gerekçe")}`;
      body = "Talebin doğru kuruma yönlendirilmek üzere belediyeye geri gönderildi.";
      break;
    }
    case "unmerge":
      clearAssignment(next);
      next.mergedInto = null;
      next.institution = null;
      next.agentReason = `Birleştirme geri alındı: ${text(action.reason, 5, "Gerekçe")}`;
      body = "Talebin ayrı bir sorun olarak yeniden ele alınıyor.";
      break;
    case "merge":
      if (action.into === req.id) throw invalid("Talep kendisiyle birleştirilemez.");
      clearAssignment(next);
      next.mergedInto = action.into;
      body = `Aynı sorunla ilgili ${action.reference} numaralı taleple birleştirildi; ikisi birlikte takip ediliyor.`;
      break;
  }
  next.status = rule.to;
  next.updatedAt = now;
  return {
    request: next,
    event: {
      requestId: req.id,
      status: rule.to,
      type: action.type,
      body,
      public: isPublic,
      actorRole: actor.role,
      actorId: actor.userId ?? null,
      at: now,
    },
  };
}
