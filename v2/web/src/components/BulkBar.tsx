import { useEffect, useState } from "react";
import { api, type StaffRequest, type TeamBoard } from "../api.ts";
import { Distribute } from "./Distribute.tsx";

type Result = { id: string; reference?: string; ok: boolean; error?: string };

/** Appears when requests are ticked: join them, give them to one team, or cancel them, in one go. */
export function BulkBar({
  selected,
  onDone,
  onClear,
  distributeSignal = 0,
}: {
  selected: StaffRequest[];
  onDone: () => Promise<void>;
  onClear: () => void;
  /** Changes when a page asks to open the distribution panel straight away (e.g. "share all waiting"). */
  distributeSignal?: number;
}) {
  const [mode, setMode] = useState<"none" | "assign" | "distribute" | "cancel">("none");
  const [teams, setTeams] = useState<TeamBoard[]>([]);
  const [teamId, setTeamId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const institutions = new Set(selected.map((r) => r.institution));
  const institution = institutions.size === 1 ? [...institutions][0] : null;

  useEffect(() => {
    if (distributeSignal) setMode("distribute");
  }, [distributeSignal]);

  useEffect(() => {
    if (mode !== "assign" || !institution) return;
    api<{ teams: TeamBoard[] }>(`/api/staff/teams?institution=${institution}`)
      .then((r) => setTeams(r.teams.filter((t) => t.active)))
      .catch(() => setTeams([]));
  }, [mode, institution]);

  async function run(action: "merge" | "assign" | "cancel", extra: Record<string, unknown> = {}) {
    setBusy(true);
    setMessage("");
    try {
      const r = await api<{ results: Result[]; done: number }>("/api/staff/requests/bulk", { body: { ids: selected.map((s) => s.id), action, ...extra } });
      const failed = r.results.filter((x) => !x.ok);
      setMessage(
        failed.length
          ? `${r.done} talep tamam; ${failed.length} talep yapılamadı: ${failed.map((f) => `${f.reference ?? ""} ${f.error ?? ""}`.trim()).join(" · ")}`
          : `${r.done} talep tamam.`,
      );
      setMode("none");
      setReason("");
      await onDone();
      if (!failed.length) onClear();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "İşlem yapılamadı.");
    } finally {
      setBusy(false);
    }
  }

  if (!selected.length && !message) return null;
  return (
    <div className="bulk-bar" role="region" aria-label="Seçili talepler">
      {selected.length > 0 && (
        <div className="row">
          <strong>{selected.length} talep seçildi</strong>
          <button disabled={busy || selected.length < 2} onClick={() => void run("merge")} title="En eski talepte toplanır">
            Birleştir
          </button>
          <button disabled={busy || !institution} onClick={() => setMode(mode === "assign" ? "none" : "assign")} title={institution ? "" : "Aynı kurumun taleplerini seçin"}>
            Ekibe ata
          </button>
          <button
            disabled={busy || !institution || selected.length < 2}
            onClick={() => setMode(mode === "distribute" ? "none" : "distribute")}
            title={institution ? "Birden fazla ekibe dengeli paylaştırır" : "Aynı kurumun taleplerini seçin"}
          >
            Ekiplere dağıt
          </button>
          <button className="danger" disabled={busy} onClick={() => setMode(mode === "cancel" ? "none" : "cancel")}>
            İptal et
          </button>
          <button className="link" onClick={onClear}>
            Seçimi temizle
          </button>
        </div>
      )}
      {mode === "assign" && (
        <div className="row">
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)} aria-label="Ekip">
            <option value="">Ekip seçin</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.jobs.length} iş sırada{t.onShift ? "" : " · mesai dışı"}
              </option>
            ))}
          </select>
          <button className="primary" disabled={busy || !teamId} onClick={() => void run("assign", { teamId })}>
            {selected.length} talebi ata
          </button>
        </div>
      )}
      {mode === "distribute" && institution && (
        <Distribute
          selected={selected}
          institution={institution}
          onClose={() => setMode("none")}
          onDone={async (text) => {
            setMessage(text);
            setMode("none");
            await onDone();
            onClear();
          }}
        />
      )}
      {mode === "cancel" && (
        <div className="row">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Gerekçe (vatandaş görür), en az 10 karakter" aria-label="İptal gerekçesi" />
          <button className="danger" disabled={busy || reason.trim().length < 10} onClick={() => void run("cancel", { reason })}>
            {selected.length} talebi iptal et
          </button>
        </div>
      )}
      {message && (
        <p className="muted" role="status">
          {message}{" "}
          <button className="link" onClick={() => setMessage("")}>
            Kapat
          </button>
        </p>
      )}
    </div>
  );
}
