import { useState, type FormEvent } from "react";
import { institutionIds, institutions, type InstitutionId } from "@kentbag/shared";
import { api } from "../api.ts";

/**
 * "Hesap oluştur" on the panel sign-in page. The account is created at once, but it opens the panel only
 * after the municipal center approves it on the Personel page.
 */
export function PanelSignUp({ onBack }: { onBack: () => void }) {
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "institution" as "center" | "institution", institution: "electricity" as InstitutionId, phone: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/panel-applications", { body: { ...form, institution: form.role === "institution" ? form.institution : undefined } });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Hesap oluşturulamadı.");
    } finally {
      setBusy(false);
    }
  }

  if (sent)
    return (
      <div className="stack">
        <h2>Başvurun alındı</h2>
        <p className="agent-note">
          Hesabın oluşturuldu. Belediye merkezi onayladığında bu e-posta ve şifreyle panele girebilirsin. Onaydan önce giriş yaparsan başvurunun durumunu görürsün.
        </p>
        <button type="button" className="primary" onClick={onBack}>
          Girişe dön
        </button>
      </div>
    );

  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h2>Hesap oluştur</h2>
      <p className="muted">Belediye ve kurum personeli içindir. Hesap, belediye merkezi onaylayınca açılır.</p>
      <label>
        Ad soyad
        <input required minLength={2} maxLength={80} autoComplete="name" value={form.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label>
        E-posta
        <input type="email" required autoComplete="username" value={form.email} onChange={(e) => set({ email: e.target.value })} />
      </label>
      <label>
        Şifre
        <input type="password" required minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} />
        <small className="muted">En az 8 karakter.</small>
      </label>
      <label>
        Nerede çalışıyorsun?
        <select value={form.role} onChange={(e) => set({ role: e.target.value as "center" | "institution" })}>
          <option value="institution">Bir kurumda (elektrik, su, temizlik…)</option>
          <option value="center">Belediye merkezinde</option>
        </select>
      </label>
      {form.role === "institution" && (
        <label>
          Kurum
          <select value={form.institution} onChange={(e) => set({ institution: e.target.value as InstitutionId })}>
            {institutionIds.map((id) => (
              <option key={id} value={id}>
                {institutions[id].name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Telefon
        <input type="tel" required minLength={10} maxLength={20} autoComplete="tel" value={form.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="0442 …" />
      </label>
      <label>
        Görevin (isteğe bağlı)
        <input maxLength={500} value={form.note} onChange={(e) => set({ note: e.target.value })} placeholder="Örn. Çağrı merkezi operatörü" />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="primary" disabled={busy}>
        {busy ? "Gönderiliyor…" : "Hesabı oluştur ve onaya gönder"}
      </button>
      <button type="button" className="link" onClick={onBack}>
        Zaten hesabım var, giriş yap
      </button>
    </form>
  );
}
