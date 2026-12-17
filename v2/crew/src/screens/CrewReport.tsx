import { useState } from "react";
import { categories, type CategoryId } from "@kentbag/shared";
import { Camera, MapPin, X } from "lucide-react";
import { api } from "../app.ts";
import { CategoryIcon } from "../../../shared/client/icons.tsx";
import { capturePhoto, currentPosition, type LocalPhoto } from "../../../shared/client/native.ts";

const kinds = (Object.keys(categories) as CategoryId[]).filter((c) => categories[c].kind === "issue");

/**
 * A problem the crew came across in the field. Their own institution's kind of work can go straight to the
 * end of their own list; anything else is sent on to the right institution.
 */
export function CrewReport({ institution, onClose, onDone }: { institution: string; onClose: () => void; onDone: (text: string) => void }) {
  const [category, setCategory] = useState<CategoryId | null>(null);
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [photos, setPhotos] = useState<LocalPhoto[]>([]);
  const [toMyQueue, setToMyQueue] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const ours = category ? categories[category].institution === institution : false;

  async function locate() {
    setError("");
    try {
      setPoint(await currentPosition());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Konum alınamadı.");
    }
  }

  async function addPhoto() {
    setError("");
    try {
      const p = await capturePhoto("camera");
      if (p) setPhotos((list) => [...list, p].slice(0, 3));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Fotoğraf eklenemedi.");
    }
  }

  async function send() {
    if (!category) return setError("Ne tür bir sorun olduğunu seçin.");
    if (description.trim().length < 10) return setError("Kısaca ne gördüğünüzü yazın (en az 10 karakter).");
    if (!point && address.trim().length < 5) return setError("Konumu alın ya da adres yazın.");
    setBusy(true);
    setError("");
    try {
      const photoIds = await Promise.all(photos.map((p) => api.uploadPhoto(p)));
      const { request } = await api.call<{ request: { reference: string; mine: boolean } }>("/api/crew/reports", {
        body: { clientRequestId, category, description: description.trim(), address: address.trim(), point, photoIds, toMyQueue: ours && toMyQueue },
      });
      onDone(request.mine ? `${request.reference} sıranızın sonuna eklendi.` : `${request.reference} ilgili kuruma gönderildi.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gönderilemedi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="crew-report stack" aria-label="Sahada tespit edilen sorun">
      <header className="spread">
        <h2>Sahada sorun bildir</h2>
        <button className="icon-button" aria-label="Kapat" onClick={onClose}>
          <X size={22} aria-hidden="true" />
        </button>
      </header>
      <div className="quick-kinds" role="group" aria-label="Sorun türü">
        {kinds.map((id) => (
          <button key={id} aria-pressed={category === id} onClick={() => setCategory(id)}>
            <CategoryIcon id={id} size={22} />
            {categories[id].name}
          </button>
        ))}
      </div>
      <label>
        Ne gördünüz?
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Örn. Kaldırım çökmüş, yayalar yola iniyor." />
      </label>
      <div className="row">
        <button onClick={() => void locate()}>
          <MapPin size={20} aria-hidden="true" />
          {point ? "Konum alındı" : "Bulunduğum yeri kullan"}
        </button>
        <button onClick={() => void addPhoto()} disabled={photos.length >= 3}>
          <Camera size={20} aria-hidden="true" />
          Fotoğraf ({photos.length}/3)
        </button>
      </div>
      {!point && (
        <label>
          Adres
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Sokak, mahalle ya da yakın bir yer" />
        </label>
      )}
      {photos.length > 0 && (
        <div className="photos">
          {photos.map((p) => (
            <img key={p.id} src={p.uri} alt="" />
          ))}
        </div>
      )}
      {category && ours && (
        <label className="check">
          <input type="checkbox" checked={toMyQueue} onChange={(e) => setToMyQueue(e.target.checked)} />
          Bu işi kendi sırama ekle
        </label>
      )}
      {category && !ours && <p className="muted">Bu iş başka bir kurumun; bildiriminiz doğru kuruma yönlendirilecek.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="go" disabled={busy} onClick={() => void send()}>
        {busy ? "Gönderiliyor…" : ours && toMyQueue ? "Bildir ve sırama ekle" : "Bildir"}
      </button>
    </section>
  );
}
