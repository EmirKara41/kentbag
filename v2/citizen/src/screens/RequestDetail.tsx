import { useCallback, useEffect, useState } from "react";
import { dateTime, isLive, isOpen } from "@kentbag/shared";
import { api, type CitizenView } from "../app.ts";
import { RouteStrip, etaLine } from "../../../shared/client/RouteStrip.tsx";
import { onResume } from "../../../shared/client/native.ts";
import { ContactList } from "../../../shared/client/Referral.tsx";
import { Messages } from "../../../shared/client/Messages.tsx";
import { capturePhoto, isNative, preparePhoto } from "../../../shared/client/native.ts";
import { ChevronLeft } from "lucide-react";
import { CategoryIcon, Plate } from "../../../shared/client/icons.tsx";
import { PullToRefresh } from "../../../shared/client/PullToRefresh.tsx";

/** Lets the citizen add one photo to a message: camera roll on the phone, a file in the browser. */
async function pickPhoto(): Promise<string | null> {
  const photo = isNative
    ? await capturePhoto("gallery")
    : await new Promise<Awaited<ReturnType<typeof preparePhoto>> | null>((resolve, reject) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.onchange = () => (input.files?.[0] ? preparePhoto(input.files[0]).then(resolve, reject) : resolve(null));
        input.click();
      });
  return photo ? api.uploadPhoto(photo) : null;
}

function Stars({ value }: { value: number }) {
  return (
    <span className="stars" aria-label={`5 üzerinden ${value}`}>
      <span aria-hidden="true">{"★".repeat(value)}</span>
      <span aria-hidden="true" className="off">
        {"★".repeat(5 - value)}
      </span>
    </span>
  );
}

const ratingWords = ["", "Çok kötü", "Kötü", "İdare eder", "İyi", "Çok iyi"];

/** "Is it really fixed?" Yes: rate the job 1-5. No: reopen it (the existing form). */
function ConfirmFix({ r, onRated, onNotFixed }: { r: CitizenView; onRated: (r: CitizenView) => void; onNotFixed?: () => void }) {
  const [step, setStep] = useState<"ask" | "rate">("ask");
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setBusy(true);
    setError("");
    try {
      onRated((await api.call<{ request: CitizenView }>(`/api/requests/${r.id}/feedback`, { body: { rating, comment } })).request);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Puan gönderilemedi.");
    } finally {
      setBusy(false);
    }
  }

  if (step === "ask")
    return (
      <div className="confirm-fix stack">
        <strong>{r.kind === "improvement" ? "Önerin istediğin gibi yapıldı mı?" : "Sorun gerçekten çözüldü mü?"}</strong>
        <div className="row">
          <button className="primary" onClick={() => setStep("rate")}>
            Evet, çözüldü
          </button>
          {onNotFixed && <button onClick={onNotFixed}>Hayır, devam ediyor</button>}
        </div>
      </div>
    );
  return (
    <div className="confirm-fix stack">
      <strong id="rate-title">Hizmeti puanla</strong>
      <div className="rate" role="radiogroup" aria-labelledby="rate-title">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} role="radio" aria-checked={rating === n} aria-label={`${n} — ${ratingWords[n]}`} className={n <= rating ? "on" : ""} onClick={() => setRating(n)}>
            ★
          </button>
        ))}
      </div>
      <span className="muted">{rating ? ratingWords[rating] : "Bir yıldıza dokun."}</span>
      <label>
        Eklemek istediğin bir şey var mı? (isteğe bağlı)
        <textarea value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} placeholder="Örn. Ekip çok hızlı geldi." />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={!rating || busy} onClick={() => void send()}>
        Puanı gönder
      </button>
    </div>
  );
}

export function RequestDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [r, setR] = useState<CitizenView | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState<"none" | "reopen" | "cancel">("none");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setR((await api.call<{ request: CitizenView }>(`/api/requests/${id}`)).request);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Talep yüklenemedi.");
    }
  }, [id]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15_000);
    const stop = onResume(() => void load());
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [load]);

  async function unfollow() {
    setBusy(true);
    try {
      await api.call(`/api/requests/${id}/support`, { method: "DELETE" });
      onBack();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Takip bırakılamadı.");
      setBusy(false);
    }
  }

  async function act() {
    setBusy(true);
    setError("");
    try {
      const path = form === "reopen" ? "reopen" : "cancel";
      const body = form === "reopen" ? { note: text, photoIds: [] } : { reason: text };
      setR((await api.call<{ request: CitizenView }>(`/api/requests/${id}/${path}`, { body })).request);
      setForm("none");
      setText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "İşlem yapılamadı.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="screen">
      <PullToRefresh onRefresh={load} />
      <header className="spread">
        <button className="link" onClick={onBack}>
          <ChevronLeft size={22} aria-hidden="true" />
          Taleplerim
        </button>
        {r && <Plate>{r.reference}</Plate>}
      </header>
      {error && <p className="error">{error}</p>}
      {r && (
        <>
          <section className="stack detail-head">
            <h1>
              <span className="card-icon">
                <CategoryIcon id={r.category} size={24} />
              </span>
              {r.categoryName}
              {r.kind === "improvement" && <span className="tag">Öneri</span>}
            </h1>
            <p className={`eta big-eta ${isLive(r.status) ? "live" : ""}`}>{etaLine(r.status, r.etaArrival, r.etaFinish, r.queuePosition, r.kind)}</p>
            {r.incident && (
              <section className="panel stack outage" role="status">
                <strong>Bu bölgede bilinen bir arıza var: {r.incident.title}</strong>
                {r.incident.note && <span>{r.incident.note}</span>}
                <span>
                  Ekipler çalışıyor; tahmini bitiş <b>{dateTime(r.incident.expectedEnd)}</b>. Bildirimin bu işe bağlandı, gelişmeleri buradan izleyebilirsin.
                </span>
              </section>
            )}
            {r.waitNote && (
              <p className="wait-note" role="status">
                {r.waitNote}
              </p>
            )}
            <RouteStrip status={r.status} kind={r.kind} etaArrival={r.etaArrival} etaFinish={r.etaFinish} />
            {r.relation === "following" && <p className="note">Bu sorunu başka bir vatandaş bildirdi; sen de etkilendiğin için takip ediyorsun.</p>}
            {r.mergedWith && (
              <p className="note">
                Bu sorun daha önce {r.mergedWith} numarasıyla bildirilmiş; senin bildirimin ona eklendi. Ekip tek işte çözüyor; ilerlemeyi buradan izleyebilirsin.
              </p>
            )}
            {r.relation === "own" && r.othersAffected && !r.mergedWith && (
              <p className="note">
                Bu sorundan başka vatandaşlar da etkilendiğini bildirdi.
                {!r.canCancel && isOpen(r.status) && " Onlar da takip ettiği için talebi iptal edemezsin; sorun düzeldiyse ekip yerinde kontrol edip kapatacak."}
              </p>
            )}
            {(r.teamName || r.institutionName) && (
              <p className="muted">
                {r.institutionName}
                {r.teamName ? ` · ${r.teamName}` : ""}
              </p>
            )}
          </section>
          {r.referral && (
            <section className="panel stack referral">
              <h2>Yetki alanımız dışında</h2>
              <p>
                Bildirdiğin yer {[r.referral.district, r.referral.province].filter(Boolean).join(", ")} sınırları içinde; Oltu Belediyesi burada
                hizmet veremiyor. Sorunu şu numaralardan ilgili kuruma iletebilirsin:
              </p>
              <ContactList contacts={r.referral.contacts} />
            </section>
          )}
          {r.status === "resolved" && (
            <section className="panel stack resolved">
              <h2>{r.kind === "improvement" ? "Önerin hayata geçirildi" : "Ekip işi tamamladı"}</h2>
              {r.resolutionNote && <p>{r.resolutionNote}</p>}
              <div className="photos">
                {r.resolutionPhotos.map((p) => (
                  <img key={p} src={p} alt="Ekibin kapanış fotoğrafı" />
                ))}
              </div>
              {r.feedback && (
                <p className="rated">
                  Puanın <Stars value={r.feedback.rating} />. Teşekkürler, değerlendirmen ilgili kuruma iletildi.
                </p>
              )}
              {r.canRate && form !== "reopen" && <ConfirmFix r={r} onRated={setR} onNotFixed={r.canReopen ? () => setForm("reopen") : undefined} />}
              {!r.canRate && r.canReopen && form !== "reopen" && <button onClick={() => setForm("reopen")}>Sorun devam ediyor</button>}
            </section>
          )}
          {form !== "none" && (
            <section className="panel stack">
              <label>
                {form === "reopen" ? "Ne oluyor?" : "Neden iptal ediyorsun?"}
                <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={form === "reopen" ? "Örn. Elektrik yine gitti." : "Örn. Sorun kendiliğinden düzeldi."} />
              </label>
              <div className="row">
                <button className="primary" disabled={busy || text.trim().length < (form === "reopen" ? 5 : 10)} onClick={() => void act()}>
                  {form === "reopen" ? "Talebi yeniden aç" : "Talebi iptal et"}
                </button>
                <button className="link" onClick={() => setForm("none")}>
                  Vazgeç
                </button>
              </div>
            </section>
          )}
          {r.relation === "own" && (isOpen(r.status) || r.status === "resolved") && (
            <section className="panel stack">
              <h2>Mesajlar</h2>
              <Messages
                call={api.call}
                path={`/api/requests/${r.id}/messages`}
                canWrite
                pickPhoto={pickPhoto}
                intro="Talebinle ilgilenen ekip ya da kurum sana buradan soru sorabilir. Sen de bilgi veya fotoğraf ekleyebilirsin. Telefon numaran paylaşılmaz."
                placeholder="Örn. Okulun arka kapısı, yeşil binanın önü."
              />
            </section>
          )}
          <section className="stack">
            <h2>Geçmiş</h2>
            <ol className="timeline">
              {[...r.events].reverse().map((e) => (
                <li key={e.id}>
                  <time className="num">{dateTime(e.at)}</time>
                  {e.body}
                </li>
              ))}
            </ol>
          </section>
          {r.relation === "own" && (
          <section className="stack">
            <h2>Bildirimin</h2>
            <p>{r.description}</p>
            <p className="muted">{r.address || "Haritada işaretli konum"}</p>
            <div className="photos">
              {r.photos.map((p) => (
                <img key={p} src={p} alt="Eklediğin fotoğraf" />
              ))}
            </div>
          </section>
          )}
          {r.relation === "following" && (
            <button className="link danger" disabled={busy} onClick={() => void unfollow()}>
              Takibi bırak
            </button>
          )}
          {r.canCancel && form === "none" && (
            <button className="link danger" onClick={() => setForm("cancel")}>
              Talebi iptal et
            </button>
          )}
        </>
      )}
    </main>
  );
}
