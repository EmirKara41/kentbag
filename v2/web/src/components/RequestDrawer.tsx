import { useCallback, useEffect, useState, type ReactNode } from "react";
import { dateTime, holdReasons } from "@kentbag/shared";
import { api, type StaffRequestDetail } from "../api.ts";
import { AiNote, MapView, Priority, RouteStrip, Stars, StatusPill, Timeline } from "./parts.tsx";

const hoursAgo = (iso: string, from: string) => {
  const h = Math.round((new Date(from).getTime() - new Date(iso).getTime()) / 3_600_000);
  return h < 1 ? "bir saatten kısa süre önce" : h < 48 ? `${h} saat önce` : `${Math.round(h / 24)} gün önce`;
};

/** "Probably the same problem as KB-…": merge it into that one, or keep it separate. */
function DuplicateSuggestion({ detail, refresh }: { detail: StaffRequestDetail; refresh: () => Promise<void> }) {
  const hint = detail.duplicateHint!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(path, { body });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "İşlem yapılamadı.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="duplicate-note stack tight">
      <p>
        <strong>Aynı sorun olabilir:</strong> <span className="num">{hint.reference}</span> aynı türde, {hint.distanceMeters} m ötede ve{" "}
        {hoursAgo(hint.createdAt, detail.createdAt)} bildirildi.
      </p>
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => void run(`/api/staff/requests/${detail.id}/merge`, { into: hint.id })}>
          {hint.reference} ile birleştir
        </button>
        <button disabled={busy} onClick={() => void run(`/api/staff/requests/${detail.id}/duplicate/dismiss`, {})}>
          Ayrı sorun, ayrı tut
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Side panel with everything about one request and a single "next step" area. */
export function RequestDrawer({
  id,
  onClose,
  nextStep,
}: {
  id: string;
  onClose: () => void;
  nextStep: (detail: StaffRequestDetail, refresh: () => Promise<void>) => ReactNode;
}) {
  const [detail, setDetail] = useState<StaffRequestDetail | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      setDetail((await api<{ request: StaffRequestDetail }>(`/api/staff/requests/${id}`)).request);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Talep yüklenemedi.");
    }
  }, [id]);

  useEffect(() => {
    void refresh();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [refresh, onClose]);

  return (
    <aside className="drawer" role="dialog" aria-label="Talep ayrıntısı">
      <div className="spread">
        <span className="muted num">{detail?.reference}</span>
        <button className="link" onClick={onClose}>
          Kapat
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {detail && (
        <div className="stack">
          <div className="stack tight">
            <h2>
              {detail.categoryName}
              {detail.kind === "improvement" && <span className="kind-tag">İyileştirme önerisi</span>}
            </h2>
            <div className="row">
              <StatusPill status={detail.status} label={detail.statusLabel} />
              <Priority value={detail.priority} />
              <span className="muted">{dateTime(detail.createdAt)}</span>
            </div>
          </div>
          <RouteStrip status={detail.status} kind={detail.kind} etaArrival={detail.etaArrival} etaFinish={detail.etaFinish} />
          {detail.delay && (
            <p className="late-note" role="status">
              <strong>Gecikti:</strong> {detail.delay.reason}.
            </p>
          )}
          {detail.intake?.channel === "phone" && (
            <p className="agent-note">
              <strong>Telefonla geldi.</strong> Arayan: {detail.intake.callerName}
              {detail.intake.callerPhone && (
                <>
                  {" · "}
                  <a href={`tel:${detail.intake.callerPhone.replace(/\s/g, "")}`}>{detail.intake.callerPhone}</a>
                </>
              )}
              . Uygulaması olmadığı için bildirim almaz; gerekirse arayın.
            </p>
          )}
          {detail.hold && new Date(detail.hold.until) > new Date() && (
            <p className="agent-note">
              <strong>Ekip işi erteledi:</strong> {holdReasons[detail.hold.reason]}
              {detail.hold.note ? ` (${detail.hold.note})` : ""}. Tahmini devam: {dateTime(detail.hold.until)}.
            </p>
          )}
          {detail.duplicateHint && <DuplicateSuggestion detail={detail} refresh={refresh} />}
          {detail.feedback && (
            <p className="feedback-note">
              <strong>Vatandaşın değerlendirmesi:</strong> <Stars rating={detail.feedback.rating} />
              {detail.feedback.comment && <> “{detail.feedback.comment}”</>}
            </p>
          )}
          {((detail.supportCount ?? 0) > 0 || (detail.merged?.length ?? 0) > 0 || detail.mergedIntoReference) && (
            <p className="agent-note">
              {detail.mergedIntoReference && <>Bu talep <strong className="num">{detail.mergedIntoReference}</strong> ile birleştirildi; onunla birlikte kapanır. </>}
              {(detail.merged?.length ?? 0) > 0 && (
                <>
                  Birleşen talepler: <span className="num">{detail.merged.map((m) => m.reference).join(", ")}</span>.{" "}
                </>
              )}
              {detail.supportCount > 0 && <>{detail.supportCount} vatandaş "Ben de etkileniyorum" dedi.</>}
            </p>
          )}
          <section className="next panel stack">{nextStep(detail, refresh)}</section>
          <p>{detail.description}</p>
          <p className="muted">
            {detail.address || "Adres yazılmamış"}
            {detail.citizenName ? ` · Bildiren: ${detail.citizenName}` : ""}
          </p>
          {detail.point && <MapView point={detail.point} />}
          {detail.photos.length > 0 && (
            <div className="photos">
              {detail.photos.map((p) => (
                <a key={p} href={p} target="_blank" rel="noreferrer">
                  <img src={p} alt="Vatandaşın eklediği fotoğraf" />
                </a>
              ))}
            </div>
          )}
          <AiNote kind="photo" check={detail.photoCheck} />
          {detail.agentReason && (
            <p className="agent-note">
              <strong>Ajanın gerekçesi:</strong> {detail.agentReason}
            </p>
          )}
          {detail.resolutionNote && (
            <div className="stack tight">
              <h3>Ekibin kapanış notu</h3>
              <AiNote kind="fix" check={detail.resolutionCheck} />
              <p>{detail.resolutionNote}</p>
              <div className="photos">
                {detail.resolutionPhotos.map((p) => (
                  <img key={p} src={p} alt="Ekibin kapanış fotoğrafı" />
                ))}
              </div>
            </div>
          )}
          <h3>Geçmiş</h3>
          <Timeline events={detail.events} />
        </div>
      )}
    </aside>
  );
}
