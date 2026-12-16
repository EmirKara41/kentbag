import { useCallback, useEffect, useState } from "react";
import { categories, dateTime, isLive, isOpen, type CategoryId } from "@kentbag/shared";
import { api, placeName, type Announcement, type CitizenView, type NearbyProblem, type SavedPlace } from "../app.ts";
import { etaLine } from "../../../shared/client/RouteStrip.tsx";
import { currentPosition, onResume } from "../../../shared/client/native.ts";
import type { ReportStart } from "../report.ts";
import { ArrowUpRight, ChevronRight, FileText, Lightbulb, MapPin, Megaphone, UserRound } from "lucide-react";
import { CategoryIcon, Plate } from "../../../shared/client/icons.tsx";
import { PullToRefresh } from "../../../shared/client/PullToRefresh.tsx";

const quick = (Object.keys(categories) as CategoryId[]).filter((id) => categories[id].kind === "issue");
const AROUND_KEY = "kb.around";
const remembered = () => {
  try {
    return localStorage.getItem(AROUND_KEY) === "on";
  } catch {
    return false;
  }
};

function Card({ r, onOpen }: { r: CitizenView; onOpen: (id: string) => void }) {
  const open = isOpen(r.status);
  return (
    <button className={`request-card ${isLive(r.status) ? "live" : ""} ${open ? "" : "past"}`} onClick={() => onOpen(r.id)}>
      <span className="card-top">
        <span className="card-icon">
          <CategoryIcon id={r.category} size={20} />
        </span>
        <strong className="card-title">
          {r.categoryName}
          {r.kind === "improvement" && <span className="tag">Öneri</span>}
          {r.relation === "following" && <span className="tag">Takip ediyorsun</span>}
        </strong>
        <Plate small>{r.reference.replace(/^KB-/, "")}</Plate>
      </span>
      {open && <span className="eta">{etaLine(r.status, r.etaArrival, r.etaFinish, r.queuePosition, r.kind)}</span>}
      {open && r.waitNote && <span className="wait-note">{r.waitNote}</span>}
      <span className="card-foot muted">
        {r.statusLabel}
        {r.mergedWith ? ` · ${r.mergedWith} ile birlikte` : ""}
        <ChevronRight size={18} aria-hidden="true" />
      </span>
    </button>
  );
}

function Notice({ n }: { n: Announcement }) {
  return (
    <article className={`notice ${n.near ? "mine" : ""}`}>
      {n.near && <span className="notice-where">{n.near === "home" ? "Evinin bölgesinde" : "İş yerinin bölgesinde"}</span>}
      <span className="muted">
        {n.from}
        {n.categoryName ? ` · ${n.categoryName}` : ""} · {n.neighborhood ? `${n.neighborhood} Mah.` : n.where === "everywhere" ? "Tüm ilçe" : "Belirli bir bölge"}
      </span>
      <strong>{n.title}</strong>
      <span>{n.body}</span>
      <small className="muted">Bitiş: {dateTime(n.endsAt)}</small>
    </article>
  );
}

/** Notices for the citizen's own places first; the rest tucked away. Without saved places, an invitation. */
function Notices({ notices, places, onPlaces }: { notices: Announcement[]; places: SavedPlace[] | null; onPlaces: () => void }) {
  const mine = notices.filter((n) => n.near || n.where === "everywhere");
  const others = notices.filter((n) => !n.near && n.where !== "everywhere");
  const hasPlaces = (places?.length ?? 0) > 0;
  return (
    <>
      {places !== null && !hasPlaces && (
        <button className="places-invite" onClick={onPlaces}>
          <strong>Evini ekle</strong>
          <span>Mahallendeki su ve elektrik kesintilerini ilk sen gör.</span>
        </button>
      )}
      {(hasPlaces ? mine : notices).length > 0 && (
        <section className="stack" aria-label="Duyurular">
          {(hasPlaces ? mine : notices).map((n) => (
            <Notice key={n.id} n={n} />
          ))}
        </section>
      )}
      {hasPlaces && others.length > 0 && (
        <details className="other-notices">
          <summary>Diğer bölgelerdeki duyurular ({others.length})</summary>
          <div className="stack">
            {others.map((n) => (
              <Notice key={n.id} n={n} />
            ))}
          </div>
        </details>
      )}
    </>
  );
}

/** Open problems other people reported around the citizen; joining one is one tap. */
function AroundMe({ places, onOpen, onJoined }: { places: SavedPlace[]; onOpen: (id: string) => void; onJoined: () => void }) {
  const [state, setState] = useState<"idle" | "locating" | "ready">("idle");
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [from, setFrom] = useState<"here" | "home" | "work">("here");
  const [items, setItems] = useState<NearbyProblem[]>([]);
  const [joining, setJoining] = useState<string | null>(null);
  const [error, setError] = useState("");

  const look = useCallback(async (place?: SavedPlace) => {
    setState("locating");
    setError("");
    try {
      // Around the phone, or around a saved place (useful when not at home, or without GPS).
      const here = place ? place.point : await currentPosition();
      setFrom(place ? place.label : "here");
      setPoint(here);
      const q = new URLSearchParams({ lat: String(here.lat), lng: String(here.lng) });
      setItems((await api.call<{ requests: NearbyProblem[] }>(`/api/requests/nearby?${q}`)).requests);
      try {
        if (!place) localStorage.setItem(AROUND_KEY, "on");
      } catch {
        /* remembering is a convenience */
      }
      setState("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Yakındaki sorunlar yüklenemedi.");
      setState("idle");
    }
  }, []);

  useEffect(() => {
    if (remembered()) void look();
  }, [look]);

  async function join(n: NearbyProblem) {
    if (!point) return;
    setJoining(n.id);
    setError("");
    try {
      const { request } = await api.call<{ request: CitizenView }>(`/api/requests/${n.id}/support`, { body: { point } });
      setItems((list) => list.map((x) => (x.id === n.id ? { ...x, supporting: true, openId: request.id } : x)));
      onJoined();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Katılınamadı.");
    } finally {
      setJoining(null);
    }
  }

  return (
    <section className="around" aria-labelledby="around-title">
      <div className="spread">
        <h2 id="around-title">Çevrende bildirilen sorunlar</h2>
        {state === "ready" && (
          <button className="link" onClick={() => void look(places.find((p) => p.label === from))}>
            Yenile
          </button>
        )}
      </div>
      {places.length > 0 && (
        <div className="around-from" role="group" aria-label="Nerenin çevresi">
          <button aria-pressed={state === "ready" && from === "here"} onClick={() => void look()}>
            Bulunduğum yer
          </button>
          {places.map((p) => (
            <button key={p.label} aria-pressed={state === "ready" && from === p.label} onClick={() => void look(p)}>
              {placeName[p.label]}
            </button>
          ))}
        </div>
      )}
      {state !== "ready" && !places.length && (
        <div className="around-start">
          <p>Komşunun bildirdiği bir sorundan sen de etkileniyorsan yeniden bildirmen gerekmez: katıl, ilerlemeyi birlikte izleyin.</p>
          <button className="primary" disabled={state === "locating"} onClick={() => void look()}>
            {state === "locating" ? "Konumun alınıyor…" : "Konumumu kullan"}
          </button>
        </div>
      )}
      {state === "locating" && places.length > 0 && <p className="muted">Yükleniyor…</p>}
      {state === "ready" && !items.length && <p className="muted">1,5 km içinde açık bir sorun yok.</p>}
      {state === "ready" && items.length > 0 && (
        <ol className="around-list">
          {items.map((n) => (
            <li key={n.id}>
              <div className="around-text">
                <span>
                  <strong>{n.categoryName}</strong> <span className="num">{n.distanceMeters} m</span>
                </span>
                <span className="muted">{n.statusLabel}</span>
              </div>
              {n.supporting ? (
                <button className="following" onClick={() => onOpen(n.openId ?? n.id)}>
                  Takip ediyorsun
                </button>
              ) : (
                <button className="join" disabled={joining !== null} onClick={() => void join(n)}>
                  {joining === n.id ? "Katılınıyor…" : n.kind === "improvement" ? "Ben de destekliyorum" : "Ben de etkileniyorum"}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

const SURVEY_SKIP = "kb.survey.skipped";

/** Once a month: "How happy are you with the municipality's services?" Can be put off until next month. */
function MonthlySurvey() {
  const [state, setState] = useState<{ month: string; monthName: string } | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .call<{ due: boolean; month: string; monthName: string }>("/api/survey")
      .then((s) => s.due && localStorage.getItem(SURVEY_SKIP) !== s.month && setState(s))
      .catch(() => {});
  }, []);

  if (!state) return null;
  if (done)
    return (
      <section className="panel survey" role="status">
        <strong>Teşekkürler!</strong> Yanıtın belediyeye isimsiz olarak iletildi.
      </section>
    );

  async function send() {
    setBusy(true);
    setError("");
    try {
      await api.call("/api/survey", { body: { rating, comment } });
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Yanıt gönderilemedi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel stack survey" aria-labelledby="survey-title">
      <h2 id="survey-title">{state.monthName} anketi</h2>
      <p>Bu ay belediye hizmetlerinden ne kadar memnunsun? Yanıtın isimsiz kalır.</p>
      <div className="rate" role="radiogroup" aria-labelledby="survey-title">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} role="radio" aria-checked={rating === n} aria-label={`${n} — ${surveyWords[n]}`} className={n <= rating ? "on" : ""} onClick={() => setRating(n)}>
            ★
          </button>
        ))}
      </div>
      <span className="muted">{rating ? surveyWords[rating] : "Bir yıldıza dokun."}</span>
      {rating > 0 && (
        <label>
          Belediyeye iletmek istediğin bir şey var mı? (isteğe bağlı)
          <textarea value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} placeholder="Örn. Sokak lambaları geç tamir ediliyor." />
        </label>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="primary" disabled={!rating || busy} onClick={() => void send()}>
          Gönder
        </button>
        <button
          className="link"
          onClick={() => {
            localStorage.setItem(SURVEY_SKIP, state.month);
            setState(null);
          }}
        >
          Şimdi değil
        </button>
      </div>
    </section>
  );
}

const surveyWords = ["", "Hiç memnun değilim", "Memnun değilim", "İdare eder", "Memnunum", "Çok memnunum"];

export function Home({
  signedIn,
  onNearby,
  onReport,
  onOpen,
  onSettings,
  onPlaces,
}: {
  signedIn: boolean;
  onNearby: () => void;
  onReport: (start?: ReportStart) => void;
  onOpen: (id: string) => void;
  onSettings: () => void;
  onPlaces: () => void;
}) {
  const [requests, setRequests] = useState<CitizenView[] | null>(null);
  const [notices, setNotices] = useState<Announcement[]>([]);
  const [places, setPlaces] = useState<SavedPlace[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setRequests((await api.call<{ requests: CitizenView[] }>("/api/requests/mine")).requests);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Talepler yüklenemedi.");
    }
    api
      .call<{ announcements: Announcement[] }>("/api/announcements")
      .then((r) => setNotices(r.announcements))
      .catch(() => {});
    api
      .call<{ places: SavedPlace[] }>("/api/places")
      .then((r) => setPlaces(r.places))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    void load();
    const timer = setInterval(() => void load(), 20_000);
    const stop = onResume(() => void load());
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [load, signedIn]);

  const active = (requests ?? []).filter((r) => isOpen(r.status));
  const past = (requests ?? []).filter((r) => !isOpen(r.status));
  // A long list buries the rest of the home screen: show the newest few and let the citizen open the rest.
  const [allActive, setAllActive] = useState(false);
  const [allPast, setAllPast] = useState(false);
  const shownActive = allActive ? active : active.slice(0, 3);
  const shownPast = allPast ? past : past.slice(0, 3);

  return (
    <main className="screen home">
      <PullToRefresh onRefresh={load} />
      <header className="spread">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          KentBağ
        </div>
        <button className="icon-button" onClick={onSettings} aria-label="Hesabım">
          <UserRound size={21} aria-hidden="true" />
        </button>
      </header>
      <section className="city-cover" aria-labelledby="home-place">
        <small>YAŞADIĞIN YER</small>
        <h1 id="home-place">{places?.find((p) => p.label === "home")?.neighborhood ?? "Oltu"} · Erzurum</h1>
      </section>
      <div className="report-entry-pair">
        <button onClick={() => onReport()}><Megaphone /><ArrowUpRight /><strong>Sorun bildir</strong></button>
        <button onClick={() => onReport({ kind: "improvement" })}><Lightbulb /><ArrowUpRight /><strong>Öneri paylaş</strong></button>
      </div>
      <section>
        <h2>Hızlı bildirim</h2>
        <div className="services" role="group" aria-label="Sorunun türü">
          {quick.map((id) => (
            <button key={id} aria-label={categories[id].name} onClick={() => onReport({ category: id })}>
              <span><CategoryIcon id={id} size={23} /></span>
              {({ electricity: "Elektrik", water: "Su", waste: "Temizlik" } as Partial<Record<CategoryId, string>>)[id] ?? categories[id].name}
            </button>
          ))}
        </div>
      </section>
      {signedIn && places !== null ? <AroundMe places={places} onOpen={onOpen} onJoined={() => void load()} /> :
        !signedIn && <button className="nearby-entry" onClick={onNearby}><span><strong>Yakınımdaki sorunlar</strong><small>Mevcut bir bildirime katıl →</small></span><MapPin /></button>}
      {!signedIn && <section><h2>Kayıtlarım</h2><button className="records-entry" onClick={onNearby}><FileText /><span><strong>Taleplerini takip et</strong><small>Giriş yaparak güncellemeleri gör.</small></span><b>Giriş yap</b></button></section>}
      {signedIn && <Notices notices={notices} places={places} onPlaces={onPlaces} />}

      {error && <p className="error">{error}</p>}
      {signedIn && requests === null && <p className="muted">Taleplerin yükleniyor…</p>}
      {active.length > 0 && (
        <section className="stack">
          <h2>
            Taleplerim <span className="count num">{active.length}</span>
          </h2>
          {shownActive.map((r) => (
            <Card key={r.id} r={r} onOpen={onOpen} />
          ))}
          {active.length > 3 && (
            <button className="show-more" onClick={() => setAllActive((v) => !v)}>
              {allActive ? "Daha az göster" : `Tümünü göster (${active.length})`}
            </button>
          )}
        </section>
      )}



      {signedIn && <MonthlySurvey />}

      {past.length > 0 && (
        <section className="stack">
          <h2>Geçmiş</h2>
          {shownPast.map((r) => (
            <Card key={r.id} r={r} onOpen={onOpen} />
          ))}
          {past.length > 3 && (
            <button className="show-more" onClick={() => setAllPast((v) => !v)}>
              {allPast ? "Daha az göster" : `Tümünü göster (${past.length})`}
            </button>
          )}
        </section>
      )}


    </main>
  );
}
