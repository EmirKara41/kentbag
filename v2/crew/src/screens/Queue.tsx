import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import { clockTime, dateTime, holdReasons, type HoldReason } from "@kentbag/shared";
import { api } from "../app.ts";
import { holdChoices, nextAction, shiftNow, readyNotes, remainingChoices, routeUrl, type CrewJob, type Queue } from "../crew.ts";
import { enqueue, flush, localStatus, pending, type Pending } from "../outbox.ts";
import { Messages } from "../../../shared/client/Messages.tsx";
import { CategoryIcon, Plate } from "../../../shared/client/icons.tsx";
import { ArrowLeftRight, Ban, Clock, Megaphone, MessageCircle, Navigation, Pause, X } from "lucide-react";
import { CrewReport } from "./CrewReport.tsx";
import { capturePhoto, currentPosition, isNative, onResume, openInMaps, preparePhoto, type LocalPhoto } from "../../../shared/client/native.ts";
import { PullToRefresh } from "../../../shared/client/PullToRefresh.tsx";

const priorityText = { urgent: "Acil", high: "Yüksek", normal: "Normal", low: "Düşük" } as const;

async function reportLocation() {
  try {
    await api.call("/api/crew/location", { body: { point: await currentPosition() } });
  } catch {
    /* location is best-effort; the flow continues without it */
  }
}

function MinutesPicker({ title, onPick }: { title: string; onPick: (m: number) => void }) {
  return (
    <div className="stack">
      <strong>{title}</strong>
      <div className="minutes">
        {remainingChoices.map((m) => (
          <button key={m} onClick={() => onPick(m)}>
            {m < 60 ? `${m} dk` : m % 60 ? `${Math.floor(m / 60)},5 sa` : `${m / 60} sa`}
          </button>
        ))}
      </div>
    </div>
  );
}

type Send = (action: Pending["action"], body?: Record<string, unknown>, photos?: LocalPhoto[]) => void;

function HoldForm({ onHold }: { onHold: (body: Record<string, unknown>) => void }) {
  const [reason, setReason] = useState<HoldReason | null>(null);
  const [until, setUntil] = useState<Date | null>(null);
  const [note, setNote] = useState("");
  return (
    <div className="stack">
      <strong>Neden erteliyorsunuz?</strong>
      <div className="choices">
        {(Object.keys(holdReasons) as HoldReason[]).map((r) => (
          <button key={r} aria-pressed={reason === r} onClick={() => setReason(r)}>
            {holdReasons[r]}
          </button>
        ))}
      </div>
      <strong>Ne zaman devam edersiniz?</strong>
      <div className="choices">
        {holdChoices().map((c) => (
          <button key={c.label} aria-pressed={until?.getTime() === c.until.getTime()} onClick={() => setUntil(c.until)}>
            {c.label}
          </button>
        ))}
      </div>
      <label>
        Not (isteğe bağlı)
        <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Örn. Boru siparişi verildi" />
      </label>
      <button className="go big" disabled={!reason || !until} onClick={() => onHold({ reason, until: until!.toISOString(), note: note.trim() })}>
        İşi ertele
      </button>
      <small className="muted">Vatandaşa neden ve ne zaman devam edileceği bildirilir.</small>
    </div>
  );
}

/** Hand the job to another team of the same institution, with a short reason. */
function HandoverForm({ teams, onHand }: { teams: Queue["handoverTeams"]; onHand: (body: Record<string, unknown>) => void }) {
  const [team, setTeam] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  if (!teams.length) return <p className="muted">Kurumunuzda devredilebilecek başka ekip yok.</p>;
  return (
    <div className="stack">
      <strong>Hangi ekibe devrediyorsunuz?</strong>
      <div className="choices">
        {teams.map((t) => (
          <button key={t.id} aria-pressed={team === t.id} onClick={() => setTeam(t.id)}>
            {t.name}
            <small className="muted">
              {" "}
              · {t.onShift ? "mesaide" : "mesai dışı"} · {t.jobs} iş
            </small>
          </button>
        ))}
      </div>
      <label>
        Neden?
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Örn. Bu iş için onların aracı ve malzemesi gerekiyor." />
      </label>
      <button className="go big" disabled={!team || reason.trim().length < 10} onClick={() => onHand({ teamId: team, reason: reason.trim() })}>
        İşi devret
      </button>
      <small className="muted">İş diğer ekibin listesine geçer; vatandaş yeni ekibi görür.</small>
    </div>
  );
}

function CurrentJob({ job, status, onSend, teams }: { job: CrewJob; status: string; onSend: Send; teams: Queue["handoverTeams"] }) {
  const [step, setStep] = useState<"none" | "arrive" | "remaining" | "resolve" | "decline" | "hold" | "handover">("none");
  const [talk, setTalk] = useState(job.messages?.awaitingReply ?? false);
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState<LocalPhoto[]>([]);
  const [error, setError] = useState("");
  const action = nextAction(status as CrewJob["status"]);
  const notes = readyNotes[job.category] ?? [];

  function send(a: Pending["action"], body: Record<string, unknown> = {}, withPhotos: LocalPhoto[] = []) {
    onSend(a, body, withPhotos);
    setStep("none");
    setNote("");
    setPhotos([]);
  }

  async function addPhoto(source: "camera" | "gallery", file?: File) {
    try {
      const p = file ? await preparePhoto(file) : await capturePhoto(source);
      if (p) setPhotos((l) => [...l, p].slice(0, 3));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Fotoğraf eklenemedi.");
    }
  }

  return (
    <section className="stack current" aria-label="Elinizdeki iş">
      <header className="order-head">
        <div className="spread">
          <h2>
            <CategoryIcon id={job.category} size={26} />
            {job.categoryName}
          </h2>
          <span className={`prio prio-${job.priority}`}>{priorityText[job.priority]}</span>
        </div>
        <span className="order-meta">{job.address || "Haritada işaretli konum"}</span>
      </header>
      <div className="order-body">
      <div className="spread">
        <Plate>{job.reference}</Plate>
        {job.point && (
          <button onClick={() => openInMaps(job.point!, job.categoryName)}>
            <Navigation size={20} aria-hidden="true" />
            Yol tarifi
          </button>
        )}
      </div>
      <p>{job.description}</p>
      {job.photos.length > 0 && (
        <div className="photos">
          {job.photos.map((p) => (
            <img key={p} src={p} alt="Vatandaşın fotoğrafı" />
          ))}
        </div>
      )}
      {status === "on_site" && job.etaFinish && <p className="eta">Tahmini bitiş {clockTime(job.etaFinish)}</p>}

      {step === "none" && action && (
        <div className="action-dock">
          <button className="go huge" onClick={() => (action.action === "depart" ? send("depart") : setStep(action.action === "arrive" ? "arrive" : "resolve"))}>
            {action.label}
          </button>
        </div>
      )}
      {step === "arrive" && <MinutesPicker title="İş yaklaşık ne kadar sürer?" onPick={(m) => send("arrive", { remainingMinutes: m })} />}
      {step === "remaining" && <MinutesPicker title="Ne kadar kaldı?" onPick={(m) => send("remaining", { remainingMinutes: m })} />}
      {step === "hold" && <HoldForm onHold={(body) => send("hold", body)} />}
      {step === "handover" && <HandoverForm teams={teams} onHand={(body) => send("handover", body)} />}
      {step === "resolve" && (
        <div className="stack">
          {notes.length > 0 && (
            <div className="choices" role="group" aria-label="Hazır notlar">
              {notes.map((n) => (
                <button key={n} aria-pressed={note === n} onClick={() => setNote(n)}>
                  {n}
                </button>
              ))}
            </div>
          )}
          <label>
            Ne yaptınız?
            <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Hazır nottan seçin ya da yazın." />
          </label>
          <small className="muted">Yazmak yerine klavyedeki mikrofona dokunup söyleyebilirsiniz.</small>
          <div className="photos">
            {photos.map((p) => (
              <img key={p.id} src={p.uri} alt="" />
            ))}
          </div>
          {photos.length < 3 &&
            (isNative ? (
              <div className="row">
                <button onClick={() => void addPhoto("camera")}>Fotoğraf çek</button>
                <button onClick={() => void addPhoto("gallery")}>Galeriden seç</button>
              </div>
            ) : (
              <label className="button">
                Fotoğraf ekle (isteğe bağlı)
                <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && void addPhoto("gallery", e.target.files[0])} />
              </label>
            ))}
          <button className="go huge" disabled={note.trim().length < 10} onClick={() => send("resolve", { note }, photos)}>
            İşi kapat
          </button>
          <small className="muted">Vatandaşa bildirim gider. Çekim yoksa bağlantı gelince gönderilir.</small>
        </div>
      )}
      {step === "decline" && (
        <div className="stack">
          <label>
            Neden yapamıyorsunuz?
            <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Örn. Adreste arıza bulunamadı, konum yanlış." />
          </label>
          <button className="danger" disabled={note.trim().length < 10} onClick={() => send("decline", { reason: note })}>
            İşi kuruma iade et
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {step === "none" && (
        <div className="stack talk">
          <button aria-expanded={talk} onClick={() => setTalk((v) => !v)}>
            <MessageCircle size={20} aria-hidden="true" />
            {job.messages?.count ? `Vatandaşla mesajlar (${job.messages.count})` : "Vatandaşa soru sor"}
            {job.messages?.awaitingReply && <span className="badge-new"> Yeni yanıt</span>}
          </button>
          {talk && (
            <Messages
              call={api.call}
              path={`/api/crew/jobs/${job.id}/messages`}
              canWrite
              intro="Vatandaşa uygulama üzerinden yazılır, telefon numaraları paylaşılmaz."
              placeholder="Örn. Kapı kapalı, tam yer neresi?"
            />
          )}
        </div>
      )}
      <div className="secondary-actions">
        {step !== "none" && (
          <button onClick={() => setStep("none")}>
            <X size={22} aria-hidden="true" />
            Vazgeç
          </button>
        )}
        {step === "none" && status === "on_site" && (
          <button onClick={() => setStep("remaining")}>
            <Clock size={22} aria-hidden="true" />
            Kalan süre
          </button>
        )}
        {step === "none" && (
          <button onClick={() => setStep("hold")}>
            <Pause size={22} aria-hidden="true" />
            Ertele
          </button>
        )}
        {step === "none" && (
          <button onClick={() => setStep("handover")}>
            <ArrowLeftRight size={22} aria-hidden="true" />
            Devret
          </button>
        )}
        {step === "none" && (
          <button className="danger" onClick={() => setStep("decline")}>
            <Ban size={22} aria-hidden="true" />
            Yapamıyoruz
          </button>
        )}
      </div>
      </div>
    </section>
  );
}

/** Today's jobs in order on a small map, and one tap to open them all in the phone's map app. */
function DayRoute({ jobs }: { jobs: CrewJob[] }) {
  const box = useRef<HTMLDivElement>(null);
  const points = jobs.flatMap((j) => (j.point ? [j.point] : []));
  const key = points.map((p) => `${p.lat},${p.lng}`).join(";");
  useEffect(() => {
    if (!box.current || !points.length) return;
    const m = L.map(box.current, { zoomControl: false }).setView([points[0].lat, points[0].lng], 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap" }).addTo(m);
    L.polyline(points.map((p) => [p.lat, p.lng] as [number, number]), { color: "#1d262b", weight: 3, dashArray: "6 6" }).addTo(m);
    points.forEach((p, i) =>
      L.marker([p.lat, p.lng], { icon: L.divIcon({ className: "stop-pin", html: `<span>${i + 1}</span>`, iconSize: [28, 28] }) }).addTo(m),
    );
    if (points.length > 1) m.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])).pad(0.2));
    return () => void m.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const url = routeUrl(points);
  if (!points.length) return null;
  return (
    <details className="panel route">
      <summary>Günün rotası · {points.length} durak</summary>
      <div className="route-map" ref={box} />
      {url && (
        <a className="button" href={url} target="_system" rel="noreferrer">
          Tüm rotayı navigasyonda aç
        </a>
      )}
    </details>
  );
}

function Thanks({ thanks }: { thanks: NonNullable<Queue["thanks"]> }) {
  return (
    <section className="panel thanks">
      <strong>
        Vatandaşlardan <span className="stars">★</span> {thanks.average.toLocaleString("tr-TR")} / 5
      </strong>
      <span className="muted">Son 30 günde {thanks.count} değerlendirme</span>
      {thanks.comments.map((c) => (
        <q key={c}>{c}</q>
      ))}
    </section>
  );
}

export function QueueScreen({ onSignOut }: { onSignOut: () => void }) {
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState("");
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(pending().length);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState("");
  const [focus, setFocus] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setQueue(await api.call<Queue>("/api/crew/queue"));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "İş listesi yüklenemedi.");
    }
  }, []);

  /** Sends what is waiting, then refreshes; runs after each action, on a timer and when the app comes back. */
  const sync = useCallback(async () => {
    const r = await flush();
    setWaiting(pending().length);
    setOffline(r.offline);
    if (r.rejected.length) setNotice(r.rejected.join(" "));
    if (!r.offline) await load();
  }, [load]);

  useEffect(() => {
    void sync();
    const timer = setInterval(() => void sync(), 15_000);
    const stop = onResume(() => void sync());
    const online = () => void sync();
    window.addEventListener("online", online);
    window.addEventListener("kb:refresh", online);
    return () => {
      clearInterval(timer);
      stop();
      window.removeEventListener("online", online);
      window.removeEventListener("kb:refresh", online);
    };
  }, [sync]);

  useEffect(() => {
    if (!queue?.team.onShift) return;
    void reportLocation();
    const timer = setInterval(() => void reportLocation(), 3 * 60_000);
    return () => clearInterval(timer);
  }, [queue?.team.onShift]);

  async function toggleShift() {
    if (!queue) return;
    try {
      await api.call("/api/crew/shift", { body: { onShift: !queue.team.onShift } });
      if (!queue.team.onShift) await reportLocation();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mesai durumu değiştirilemedi.");
    }
  }

  function send(jobId: string): Send {
    return (action, body = {}, photos = []) => {
      enqueue({ jobId, action, body, photos });
      setWaiting(pending().length);
      setNotice("");
      if (action !== "hold") setFocus(null);
      void reportLocation();
      void sync();
    };
  }

  // Jobs as they will be once waiting actions arrive; paused ones wait in their own list.
  const jobs = (queue?.jobs ?? [])
    .map((j) => ({ job: j, status: localStatus(j.id, j.status), held: !!j.hold || pending().some((p) => p.jobId === j.id && p.action === "hold") }))
    .filter((x) => x.status !== "gone");
  const active = jobs.filter((x) => !x.held || x.job.id === focus);
  const held = jobs.filter((x) => x.held && x.job.id !== focus);
  const [current, ...rest] = active;
  const plan = shiftNow(queue?.shifts ?? [], !!queue?.team.onShift);

  return (
    <main className="screen crew">
      <PullToRefresh onRefresh={sync} />
      <header className="spread">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          {queue?.team.name ?? "KentBağ Ekip"}
        </div>
        <button className="link" onClick={onSignOut}>
          Çıkış
        </button>
      </header>
      {queue && <section className="field-summary"><small>GÖREVLERİM</small><h1>{jobs.length} görev</h1><span>{queue.team.name}</span></section>}
      {reported && (
        <p className="agent-note" role="status">
          {reported}{" "}
          <button className="link" onClick={() => setReported("")}>
            Tamam
          </button>
        </p>
      )}
      {queue && !reporting && (
        <button className="report-field" onClick={() => setReporting(true)}>
          <Megaphone size={20} aria-hidden="true" />
          Sahada sorun gördüm, bildir
        </button>
      )}
      {queue && reporting && (
        <CrewReport
          institution={queue.team.institution}
          onClose={() => setReporting(false)}
          onDone={(text) => {
            setReporting(false);
            setReported(text);
            void sync();
          }}
        />
      )}
      {waiting > 0 && (
        <p className={`outbox ${offline ? "offline" : ""}`} role="status">
          {offline ? `Çekim yok: ${waiting} işlem telefonda bekliyor, bağlantı gelince kendiliğinden gönderilecek.` : `${waiting} işlem gönderiliyor…`}
        </p>
      )}
      {notice && (
        <p className="error" role="alert">
          {notice}
        </p>
      )}
      {queue && (
        <div className={`shift ${queue.team.onShift ? "on" : ""}`}>
          <div>
            <strong>{queue.team.onShift ? "Mesaideyiz" : "Mesai dışı"}</strong>
            <p className="muted">{queue.team.onShift ? "Yeni işler size atanabilir." : "Size yeni iş atanmaz."}</p>
            {plan.today && (
              <p className="muted">
                Bugünkü plan {plan.today.starts}–{plan.today.ends}
              </p>
            )}
            {plan.hint && <p className="shift-hint">{plan.hint}</p>}
          </div>
          <button className={queue.team.onShift ? "" : "go"} onClick={() => void toggleShift()}>
            {queue.team.onShift ? "Mesaiyi bitir" : "Mesaiye başla"}
          </button>
        </div>
      )}
      {error && !offline && <p className="error">{error}</p>}
      {queue && !current && !held.length && <p className="muted">Şu anda size atanmış iş yok. Yeni iş gelince burada görünür.</p>}
      {current && <CurrentJob key={current.job.id + current.status} job={current.job} status={current.status} onSend={send(current.job.id)} teams={queue?.handoverTeams ?? []} />}
      {rest.length > 0 && (
        <section className="stack">
          <h2>Sıradaki işler</h2>
          {rest.map(({ job: j }, i) => (
            <div key={j.id} className="panel queue-item">
              <strong>
                {i + 2}. {j.categoryName} <span className={`prio prio-${j.priority}`}>{priorityText[j.priority]}</span>
              </strong>
              <span className="muted">{j.address || "Haritada işaretli konum"}</span>
              {j.etaArrival && <span className="num">Tahmini başlama {clockTime(j.etaArrival)}</span>}
              {j.messages?.awaitingReply && <span className="badge-new">Vatandaş yanıt verdi</span>}
            </div>
          ))}
        </section>
      )}
      {active.length > 1 && <DayRoute jobs={active.map((x) => x.job)} />}
      {held.length > 0 && (
        <section className="stack">
          <h2>Ertelenen işler</h2>
          {held.map(({ job: j }) => (
            <div key={j.id} className="panel queue-item held">
              <strong>{j.categoryName}</strong>
              <span className="muted">{j.address || "Haritada işaretli konum"}</span>
              {j.hold && (
                <span>
                  {holdReasons[j.hold.reason]} · devam {dateTime(j.hold.until)}
                </span>
              )}
              <button onClick={() => setFocus(j.id)}>Bu işe şimdi devam et</button>
            </div>
          ))}
        </section>
      )}
      {queue?.thanks && <Thanks thanks={queue.thanks} />}
    </main>
  );
}
