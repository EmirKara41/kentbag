import test from "node:test";
import assert from "node:assert/strict";
import { hasProfanity } from "../src/index.ts";

test("swear words are caught even when disguised", () => {
  for (const t of ["siktir git", "S.i.k.t.i.r", "s1ktir", "siiiiktir", "orospu çocuğu", "ŞEREFSİZ ekip", "amk geldiniz mi", "s i k t i r", "mal herif"])
    assert.equal(hasProfanity(t), true, t);
});

test("ordinary report and message text is allowed", () => {
  for (const t of [
    "Ana boru patladı, sokak su altında.",
    "Sıkıntı devam ediyor, ekip gelmedi.",
    "Amaç sadece yolun düzelmesi, çok teşekkürler.",
    "Götürdükleri çöp konteyneri geri gelmedi.",
    "Kapı kapalı, arka kapıdan girin.",
    "Ama elektrik hâlâ yok.",
    "Sıkı sıkı bağlanmış kablo sarkıyor.",
    "Malzeme gelince bakacağız.",
    "Pazartesi sabah gelebilir misiniz?",
    "Okulun arkasındaki ana yol",
    "Kablo direğe sıkıştı, kaldırım taşı sökük.",
  ])
    assert.equal(hasProfanity(t), false, t);
});
