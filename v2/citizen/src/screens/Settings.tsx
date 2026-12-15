import { useState } from "react";
import { api } from "../app.ts";
import { pushAvailable } from "../../../shared/client/native.ts";
import { Apply } from "./Apply.tsx";
import { applyTextSize, savedTextSize, textSizes, type TextSize } from "../textSize.ts";
import { ChevronLeft } from "lucide-react";

export function Settings({ onBack, onSignOut, onPlaces }: { onBack: () => void; onSignOut: () => void; onPlaces: () => void }) {
  const [on, setOn] = useState(localStorage.getItem("kb.push") !== "off");
  const [size, setSize] = useState<TextSize>(savedTextSize());
  const [error, setError] = useState("");

  async function toggle() {
    const next = !on;
    setError("");
    try {
      const token = localStorage.getItem("kb.push.token");
      if (token) await api.call("/api/push/token", { body: { token, enabled: next } });
      localStorage.setItem("kb.push", next ? "on" : "off");
      setOn(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ayar kaydedilemedi.");
    }
  }

  return (
    <main className="screen">
      <header className="spread">
        <button className="link" onClick={onBack}>
          <ChevronLeft size={22} aria-hidden="true" />
          Geri
        </button>
        <h1 className="title">Ayarlar</h1>
        <span />
      </header>
      <section className="panel stack">
        <div className="spread">
          <div>
            <strong>Bildirimler</strong>
            <p className="muted">Talebin ilerlediğinde telefonuna bildirim gelsin.</p>
          </div>
          <button className="switch" aria-pressed={on} onClick={() => void toggle()} disabled={!pushAvailable}>
            {on ? "Açık" : "Kapalı"}
          </button>
        </div>
        {!pushAvailable && <small className="muted">Bu sürümde telefon bildirimi yok; durumu uygulamadan izleyebilirsin.</small>}
        {error && <p className="error">{error}</p>}
      </section>
      <section className="panel stack">
        <strong id="text-size">Yazı boyutu</strong>
        <div className="kind-switch three" role="group" aria-labelledby="text-size">
          {textSizes.map((t) => (
            <button
              key={t.id}
              aria-pressed={size === t.id}
              style={{ fontSize: `${t.px}px` }}
              onClick={() => {
                applyTextSize(t.id);
                setSize(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>
      <button className="settings-link" onClick={onPlaces}>
        <strong>Yerlerim</strong>
        <span className="muted">Ev ve iş yerin: o bölgenin duyuruları öne çıkar.</span>
      </button>
      <Apply />
      <button onClick={onSignOut}>Çıkış yap</button>
    </main>
  );
}
