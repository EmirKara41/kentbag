import { useCallback, useEffect, useRef, useState } from "react";

export type Message = { id: string; at: string; mine: boolean; from: string; fromCitizen: boolean; body: string; photos: string[] };
type Call = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;

const time = (at: string) =>
  new Date(at).toLocaleString("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Short messages inside one request between the citizen and the staff or crew on it.
 * Phone numbers are never shown; each app passes its own API path and, if it can, a photo picker.
 */
export function Messages({
  call,
  path,
  canWrite,
  intro,
  placeholder = "Mesajını yaz…",
  pickPhoto,
  refreshMs = 20_000,
}: {
  call: Call;
  path: string;
  canWrite: boolean;
  intro?: string;
  placeholder?: string;
  /** Picks and uploads one photo; returns its id, or null when cancelled. */
  pickPhoto?: () => Promise<string | null>;
  refreshMs?: number;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [text, setText] = useState("");
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLLIElement>(null);

  const load = useCallback(async () => {
    try {
      setMessages((await call<{ messages: Message[] }>(path)).messages);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mesajlar yüklenemedi.");
    }
  }, [call, path]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);

  async function send() {
    setBusy(true);
    setError("");
    try {
      setMessages((await call<{ messages: Message[] }>(path, { body: { body: text, photoIds: photoId ? [photoId] : [] } })).messages);
      setText("");
      setPhotoId(null);
      requestAnimationFrame(() => end.current?.scrollIntoView({ block: "nearest" }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mesaj gönderilemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function addPhoto() {
    if (!pickPhoto) return;
    setBusy(true);
    setError("");
    try {
      setPhotoId(await pickPhoto());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Fotoğraf eklenemedi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="messages stack">
      {intro && <p className="muted">{intro}</p>}
      {messages && messages.length === 0 && <p className="muted">Henüz mesaj yok.</p>}
      {messages && messages.length > 0 && (
        <ol className="thread" aria-live="polite">
          {messages.map((m) => (
            <li key={m.id} className={m.mine ? "mine" : m.fromCitizen ? "citizen" : "staff"} ref={m === messages[messages.length - 1] ? end : undefined}>
              <span className="who">
                {m.mine ? "Sen" : m.from} · <time className="num">{time(m.at)}</time>
              </span>
              <span>{m.body}</span>
              {m.photos.length > 0 && (
                <span className="photos">
                  {m.photos.map((p) => (
                    <a key={p} href={p} target="_blank" rel="noreferrer">
                      <img src={p} alt="Mesajdaki fotoğraf" />
                    </a>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {canWrite && (
        <div className="stack compose">
          <label>
            <span className="sr-only">Mesaj</span>
            <textarea value={text} maxLength={500} rows={2} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
          </label>
          <div className="row">
            <button className="primary" disabled={busy || text.trim().length < 2} onClick={() => void send()}>
              Gönder
            </button>
            {pickPhoto && (
              <button disabled={busy} onClick={() => void addPhoto()}>
                {photoId ? "Fotoğraf eklendi ✓" : "Fotoğraf ekle"}
              </button>
            )}
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
