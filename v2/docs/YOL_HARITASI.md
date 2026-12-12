# KentBağ yol haritası: belediyeye ürün olarak sunulana kadar

Sıra: önce taraf taraf eksikler (vatandaş → saha ekibi → kurum → belediye merkezi), sonra güvenlik
güçlendirmesi, sonra ürünleştirme. Her adımdan sonra kısa bir değerlendirme yapılır.

## 1. Vatandaş (şimdi)

- [x] **Telefon bildirimleri (Android):** Firebase projesi `kentbag` kuruldu; vatandaş 2.6.0 ve ekip 1.2.0 bildirimlerle derlendi. Gerçek telefonda doğrulandı (9 Aralık 2026).
- [x] **Dürüst bekleme bilgisi:** Gecikme vatandaşa da yumuşak bir dille görünsün; tahmini varış kaydıysa "14:30'dan 15:10'a kaydı" yazsın; gecikmenin belediyeye bildirildiği söylensin.
- [x] **Kayıtlı yerlerim:** Ev ve iş yeri bir kez seçilsin; o mahallelerin duyuruları ve yakındaki sorunlar ana ekranın başında çıksın.
- [x] **Mahalleye göre duyuru:** Planlı kesinti duyuruları "senin mahallende" diye öne çıksın.
- [x] **Bildirmeden önce kesinti kontrolü:** Seçilen yerde aynı türde planlı kesinti varsa önce o gösterilsin ("14:00'te biter").
- [x] **Erişilebilirlik:** Yazı boyutu ayarı; açıklama alanında klavye mikrofonuyla konuşarak yazma ipucu.

## 2. Saha ekibi

- [x] Çevrimdışı kuyruk: "Vardım", "Bitti" ve fotoğraflar sinyal gelince kendiliğinden gönderilsin.
- [x] "Malzeme bekliyor / ertelendi" durumu: neden ve yeni tarih; vatandaş da görsün.
- [x] Eldivenle basılabilen büyük düğmeler, hazır kapanış notları, klavye mikrofonuyla sesli not.
- [x] Günün rotası: işler haritada sıralı, tek dokunuşla navigasyona.
- [x] Ekibe teşekkür: vatandaş puanları ve notları ekibe de görünsün.

## 3. Aracı kurum

- [x] Büyük arıza modu: kurum bir olay açar ("trafo arızası, tahmini 16:00"); bölgeden gelen talepler otomatik bağlanır, vatandaşa hemen bilgi gider.
- [x] Toplu işlem: birkaç talebi tek seferde birleştir, ata, kapat.
- [x] Vardiya ve ekip planı: haftalık mesai; ekip uygulaması mesai saatinde hatırlatır.
- [ ] Kurumun kendi sistemine düzenli veri aktarımı (ürünleştirme aşamasında, anahtar yönetimiyle birlikte).

## 4. Belediye merkezi

- [x] Telefondan (153) gelen talebi panelden vatandaş adına açma.
- [x] Günlük özet: dünün sayıları, gecikenler, en yavaş kurum, en düşük puanlı işler.
- [x] Kurum karnesi: varış, çözüm, memnuniyet ve yeniden açılma tek puanda; aylık kıyas.
- [x] Yatırım için yoğunluk raporu: "Son 90 günde aynı sokakta 9 yol hasarı".
- [x] Kim ne yaptı izinin aranabilir olması.

## 5. Arayüz ilkeleri (her adımda)

- Vatandaş: tek ana eylem; her ekranda "şimdi ne oluyor, sırada ne var".
- Panel: önce sorunlu işler; klavye kısayolları ve toplu seçim.
- Saha: büyük dokunma alanları, güneşte okunur kontrast, en fazla iki dokunuş.

## 6. Güvenlik güçlendirmesi

- [ ] Canlıda demo girişini kapatmak; Gemini anahtarını yenilemek.
- [ ] Personel hesaplarına güçlü şifre ve iki adımlı doğrulama.
- [ ] Hız sınırları ve kötüye kullanım denetimi, denetim kaydı.
- [ ] Bağımsız güvenlik incelemesi.

## 7. iOS

- [x] Firebase'de vatandaş iOS uygulaması kaydı (`com.kentbag.vatandas`), yapılandırma dosyası depo dışında
- [x] Vatandaş ve ekip uygulamalarının Xcode projeleri (`citizen/ios`, `crew/ios`), Türkçe kamera, konum ve fotoğraf izin açıklamaları
- [ ] Ekip uygulamasının Firebase iOS kaydı (`com.kentbag.ekip`)
- [ ] Apple Developer hesabı (yıllık ücretli): uygulama kimlikleri, imza, APNs anahtarı → Firebase Cloud Messaging
- [ ] iOS'ta bildirim için Firebase Messaging eklentisi (iOS'ta cihaz APNs anahtarı verir; sunucu FCM anahtarı bekliyor)
- [ ] Derleme için bir Mac ve Xcode ya da bulut derleme hizmeti; TestFlight ile deneme, ardından App Store

## 8. Ürünleştirme

- [ ] KVKK: aydınlatma metni, açık rıza, hesap silme, saklama süreleri.
- [ ] Hata takibi, izleme, düzenli veritabanı yedeği.
- [ ] Google Play yayını; iPhone için sürüm.
- [ ] Birden fazla belediyeyi aynı sistemde çalıştırma.
- [ ] Belediye için kurulum ve eğitim dokümanı.

## 6b. Hizmet iyileştirmeleri (ikinci tur)

- [x] Talep içi mesajlaşma: kurum ya da ekip soru sorar, vatandaş cevaplar ya da fotoğraf ekler (numaralar paylaşılmaz)
- [x] Başka ekibe devir: ekip işi kendi kurumundaki uygun ekibe gerekçeyle devreder
- [x] Yanlış kurum iadesi: kurum, kendisine yanlış düşen talebi gerekçeyle merkeze geri gönderir
- [x] Önleyici bakım: belediye panelinde, tekrar eden sorunlardan planlı bakım işi açılır
- [x] Aylık otomatik rapor e-postası (yönetime)
- [x] Aylık vatandaş memnuniyet anketi
- [ ] Arayüzün elden geçirilmesi ve genel değerlendirme
- Sonraya: SMS bildirimi (ücretli sağlayıcı gerekir). Muhtarlık sistemin dışında.

## Yapılanlar

- [x] Çözüm teyidi ve memnuniyet puanı, gecikme uyarıları (personel), otomatik birleştirme önerisi, panel haritası
- [x] Ana ekranda "Çevrende bildirilen sorunlar" ve tek dokunuşla katılma
- [x] Katılma ve takip hataları, fotoğraflardaki konum bilgisinin silinmesi
