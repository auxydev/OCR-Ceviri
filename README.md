# OCR Çeviri

Ekranda bir alan seç: eklenti oradaki yazıyı okur, istediğin dile çevirir ve sonucu yazının olduğu yerde gösterir. Normal web metni, görseller, manga balonları ve video altyazıları için çalışır. Chrome (Manifest V3) eklentisi.

## Neler yapar

- **Sayfa alanı:** Seçtiğin bölgedeki paragrafların çevirisi orijinal metnin üstüne, aynı yazı tipi ve renkle yerleşir. Sürüklemek yerine bir paragrafa tıklarsan yalnızca onu çevirir. Göz simgesiyle orijinale bakıp geri dönebilirsin.
- **Sözlük:** Bir kelimeye tıkla; çeviri, kelime türüne göre diğer karşılıkları, tanım ve okunuş tek kartta gelir.
- **Görsel ve manga:** Ekran görüntüsünden yazıyı okur, her balonu ayrı ayrı çevirir ve arka plan rengini örnekleyerek çeviriyi balonun içine basar.
- **Video altyazısı:** YouTube, Netflix, Udemy, Disney+, Prime Video gibi oynatıcıların altyazılarını takip eder, her yeni satırı alttaki çubukta çevirir. Altyazı DOM'da yoksa seçtiğin bölgeyi düzenli aralıklarla okur.
- **Sağ tık:** Seçili metni ya da bir görseldeki yazıyı doğrudan çevir.
- **Geçmiş:** Son 50 çeviri saklanır; popup'ta birine tıklayınca çeviri panoya kopyalanır.

## Kurulum

1. `OCR-Ceviri-v2.0.0.zip` dosyasını bir klasöre çıkar (ya da depoyu klonla).
2. Chrome'da `chrome://extensions` adresini aç.
3. Sağ üstteki **Geliştirici modu**nu aç.
4. **Paketlenmemiş öğe yükle**'ye tıkla ve içinde `manifest.json` bulunan klasörü seç.

Önceki sürüm yüklüyse önce onu kaldır ya da aynı klasörün üzerine kopyalayıp **Yeniden yükle**'ye bas. Ayarların ve geçmişin korunur.

## Kullanım

| İşlem | Windows / Linux | macOS |
| --- | --- | --- |
| Seçili modla alan seç | Ctrl+Shift+S | Cmd+Shift+S |
| Doğrudan sözlük modu | Ctrl+Shift+Y | Cmd+Shift+Y |
| Seçimi iptal et / çevirileri kaldır | Esc | Esc |
| Popup'ta mod değiştir | 1 – 4 | 1 – 4 |

Kısayolları `chrome://extensions/shortcuts` adresinden değiştirebilirsin.

## Yazı tanıma motoru

Ayarlardan iki motor arasında seçim yapılır:

- **Cihazda (varsayılan):** [Tesseract.js](https://github.com/naptha/tesseract.js) eklentinin içinde çalışır; görüntü bilgisayarından çıkmaz ve istek sınırı yoktur. Türkçe ve İngilizce verisi pakette gelir. Diğer diller ilk kullanımda bir kez indirilir ve tarayıcıda saklanır. Kaynak dil "Dili algıla" iken Türkçe + İngilizce ile okur; Japonca, Korece, Çince gibi diller için kaynak dili seçmen gerekir.
- **OCR.space:** Kaynak dili kendisi algılar, Asya dillerinde daha iyidir. Görüntü OCR.space sunucusuna gönderilir. Ortak deneme anahtarı sık sık sınıra takılır; [ocr.space/ocrapi](https://ocr.space/ocrapi) adresinden ücretsiz kendi anahtarını alıp ayarlara girebilirsin.

Çeviri Google Çeviri'nin herkese açık uç noktasıyla yapılır.

## Nasıl çalışır

```
popup / kısayol / sağ tık
        │
        ▼
src/background.js  (servis çalışanı)
  ├─ sayfaya src/content.js yerleştirir (yalnızca istendiğinde, activeTab ile)
  ├─ ekran görüntüsü alır, çeviri ve sözlük isteklerini yapar, geçmişi yazar
  └─ OCR ─► src/offscreen.html  (Tesseract web worker'ı)  ya da  OCR.space
        │
        ▼
src/content.js  (Shadow DOM içinde, sayfanın stillerine dokunmadan)
  ├─ alan seçimi, sayfadaki metni bulma
  ├─ yerinde çeviri, sözlük kartı, görsel boyama
  └─ canlı altyazı çubuğu
```

Sayfada seçilebilir metin varsa doğrudan o kullanılır (hızlı ve hatasız). Yoksa ekran görüntüsü alınır, seçilen bölge kırpılıp büyütülür ve OCR'a gönderilir.

## Dosyalar

```
manifest.json
src/
  background.js   servis çalışanı: çeviri, OCR yönlendirme, ekran görüntüsü, geçmiş
  content.js      sayfa içi arayüz ve mantık
  overlay.css     sayfa içi arayüzün stilleri
  offscreen.*     cihaz içi OCR
  popup.*         eklenti penceresi
  langs.js        dil listesi ve varsayılan ayarlar
icons/            eklenti simgeleri
fonts/            Atkinson Hyperlegible Next (SIL OFL)
vendor/           Tesseract.js, çekirdek ve tur/eng dil verisi (Apache 2.0)
```

## Lisans

MIT. Paketlenen üçüncü taraf bileşenlerin lisansları `vendor/` ve `fonts/` klasörlerindedir.
