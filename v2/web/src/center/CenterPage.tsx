import { useCallback, useMemo, useState } from "react";
import { clockTime, institutionIds, institutions, isLive, type RequestStatus } from "@kentbag/shared";
import { api, type StaffRequest, type StaffRequestDetail } from "../api.ts";
import { usePolling, useAgentSettings } from "../components/hooks.ts";
import { RequestDrawer } from "../components/RequestDrawer.tsx";
import { DelayFlag, DuplicateFlag, HoldFlag, MessageFlag, PhotoFlag, Priority, StatusPill } from "../components/parts.tsx";
import { NextStep } from "../components/NextStep.tsx";
import { BulkBar } from "../components/BulkBar.tsx";
import { PhoneIntake } from "../components/PhoneIntake.tsx";

const filters: { key: string; label: string; match: (r: StaffRequest) => boolean; alert?: boolean }[] = [
  { key: "late", label: "Geciken", match: (r) => !!r.delay, alert: true },
  { key: "sentBack", label: "Kurum geri gönderdi", match: (r) => !!r.sentBack && r.status === "received", alert: true },
  { key: "replies", label: "Vatandaş yanıtı", match: (r) => !!r.messages?.awaitingReply },
  { key: "duplicates", label: "Olası tekrar", match: (r) => !!r.duplicateHint },
  { key: "received", label: "Onay bekleyen", match: (r) => r.status === "received" },
  { key: "waiting", label: "Atama bekleyen", match: (r) => r.kind === "issue" && (r.status === "routed" || r.status === "returned" || r.status === "reopened") },
  { key: "ideas", label: "Öneriler", match: (r) => r.kind === "improvement" && (r.status === "routed" || r.status === "planned") },
  { key: "live", label: "Sahada", match: (r) => isLive(r.status as RequestStatus) },
  { key: "resolved", label: "Çözülen", match: (r) => r.status === "resolved" },
  { key: "referred", label: "Yetki dışı", match: (r) => r.status === "referred" },
];

export function CenterPage() {
  const load = useCallback(() => api<{ requests: StaffRequest[] }>("/api/staff/requests").then((r) => r.requests), []);
  const { data, error, refresh } = usePolling(load);
  const { settings, update } = useAgentSettings();
  const [filter, setFilter] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [phone, setPhone] = useState(false);
  const toggle = (id: string) => setPicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  const rows = useMemo(() => {
    const f = filters.find((x) => x.key === filter);
    const q = query.trim().toLocaleLowerCase("tr");
    return (data ?? []).filter(
      (r) => (!f || f.match(r)) && (!q || `${r.reference} ${r.address} ${r.description}`.toLocaleLowerCase("tr").includes(q)),
    );
  }, [data, filter, query]);

  const nextStep = (d: StaffRequestDetail, done: () => Promise<void>) => (
    <NextStep
      role="center"
      detail={d}
      refresh={async () => {
        await done();
        await refresh();
      }}
    />
  );

  return (
    <main className="page">
      <div className="spread">
        <div className="row">
          <h1>Bütün talepler</h1>
          <button className="primary" onClick={() => setPhone(true)}>
            Telefonla gelen talep
          </button>
        </div>
        {settings && (
          <div className="switches" aria-label="Yapay zekâ ajanı">
            <button className="switch" aria-pressed={settings.center} onClick={() => void update({ center: !settings.center })}>
              <b aria-hidden="true" />
              Ajan · Tüm sistem
            </button>
            {institutionIds.map((id) => (
              <button
                key={id}
                className="switch"
                aria-pressed={settings.center && settings.institutions[id]}
                disabled={!settings.center}
                onClick={() => void update({ institutions: { [id]: !settings.institutions[id] } })}
              >
                <b aria-hidden="true" />
                {institutions[id].name}
              </button>
            ))}
          </div>
        )}
      </div>
      {settings && !settings.center && (
        <p className="agent-note">Ajan kapalı. Yeni talepler "Onay bekleyen" listesinde durur; kurumu siz seçersiniz.</p>
      )}
      <div className="counters">
        {filters.map((f) => {
          const count = data ? data.filter(f.match).length : null;
          return (
            <button
              key={f.key}
              className={`counter ${f.alert && count ? "alert" : ""}`}
              aria-pressed={filter === f.key}
              onClick={() => setFilter(filter === f.key ? null : f.key)}
            >
              <span className="muted">{f.label}</span>
              <strong className="num">{count ?? "–"}</strong>
            </button>
          );
        })}
      </div>
      <input aria-label="Taleplerde ara" placeholder="Talep numarası, adres veya açıklama ara" value={query} onChange={(e) => setQuery(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <div className="list">
        {rows.map((r) => (
          <div key={r.id} className={`pick-row ${picked.has(r.id) ? "picked" : ""}`}>
          <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`${r.reference} seç`} />
          <button className="list-row" onClick={() => setOpen(r.id)}>
            <span className="stack tight">
              <strong>
                {r.categoryName} {r.kind === "improvement" ? <span className="kind-tag">Öneri</span> : <Priority value={r.priority} />}
                {r.supportCount + r.mergedCount > 0 && <span className="support"> · +{r.supportCount + r.mergedCount} etkilenen</span>}{" "}
                <PhotoFlag check={r.photoCheck} /> <DelayFlag delay={r.delay} /> <HoldFlag hold={r.hold} /> <DuplicateFlag hint={r.duplicateHint} />{" "}
                <MessageFlag messages={r.messages} />
              </strong>
              <span className="meta">
                {r.reference} · {r.address || "Haritada işaretli"}
              </span>
            </span>
            <span className="meta">
              {r.institutionName ?? "Kurum seçilmedi"}
              {r.teamName ? ` · ${r.teamName}` : ""}
              {r.etaArrival && (r.status === "assigned" || r.status === "en_route") ? ` · varış ${clockTime(r.etaArrival)}` : ""}
            </span>
            <StatusPill status={r.status} label={r.statusLabel} />
          </button>
          </div>
        ))}
        {!data && !error && <p className="empty">Talepler yükleniyor…</p>}
        {data && !rows.length && <p className="empty">Bu görünümde talep yok.</p>}
      </div>
      <BulkBar selected={(data ?? []).filter((r) => picked.has(r.id))} onDone={refresh} onClear={() => setPicked(new Set())} />
      {open && <RequestDrawer id={open} onClose={() => setOpen(null)} nextStep={nextStep} />}
      {phone && <PhoneIntake onClose={() => setPhone(false)} onCreated={refresh} />}
    </main>
  );
}
