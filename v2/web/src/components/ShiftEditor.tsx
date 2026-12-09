import { useState } from "react";
import { api } from "../api.ts";

export type Shift = { weekday: number; starts: string; ends: string };
// Monday first, as people plan a week; JS weekday numbers (0 = Sunday) are kept for storage.
const days = [
  { weekday: 1, name: "Pazartesi", short: "Pzt" },
  { weekday: 2, name: "Salı", short: "Sal" },
  { weekday: 3, name: "Çarşamba", short: "Çar" },
  { weekday: 4, name: "Perşembe", short: "Per" },
  { weekday: 5, name: "Cuma", short: "Cum" },
  { weekday: 6, name: "Cumartesi", short: "Cmt" },
  { weekday: 0, name: "Pazar", short: "Paz" },
];

export const shiftSummary = (shifts: Shift[]) =>
  shifts.length ? days.filter((d) => shifts.some((s) => s.weekday === d.weekday)).map((d) => d.short).join(", ") : "Plan yok";

/** A team's weekly plan: which days, from when to when. */
export function ShiftEditor({ teamId, shifts, onSaved }: { teamId: string; shifts: Shift[]; onSaved: () => Promise<void> }) {
  const [rows, setRows] = useState(() =>
    days.map((d) => {
      const s = shifts.find((x) => x.weekday === d.weekday);
      return { ...d, on: !!s, starts: s?.starts ?? "08:00", ends: s?.ends ?? "17:00" };
    }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (weekday: number, patch: Partial<(typeof rows)[number]>) => setRows((l) => l.map((r) => (r.weekday === weekday ? { ...r, ...patch } : r)));

  async function save() {
    setBusy(true);
    setError("");
    try {
      await api(`/api/staff/teams/${teamId}/shifts`, {
        method: "PUT",
        body: { shifts: rows.filter((r) => r.on).map(({ weekday, starts, ends }) => ({ weekday, starts, ends })) },
      });
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Kaydedilemedi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shift-editor stack tight">
      {rows.map((r) => (
        <div key={r.weekday} className="shift-row">
          <label className="check">
            <input type="checkbox" checked={r.on} onChange={(e) => set(r.weekday, { on: e.target.checked })} /> {r.name}
          </label>
          <input type="time" value={r.starts} disabled={!r.on} onChange={(e) => set(r.weekday, { starts: e.target.value })} aria-label={`${r.name} başlangıç`} />
          <input type="time" value={r.ends} disabled={!r.on} onChange={(e) => set(r.weekday, { ends: e.target.value })} aria-label={`${r.name} bitiş`} />
        </div>
      ))}
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={busy} onClick={() => void save()}>
        Planı kaydet
      </button>
      <small className="muted">Ekip uygulaması mesai saati gelince "Mesaiye başla" hatırlatması gösterir.</small>
    </div>
  );
}
