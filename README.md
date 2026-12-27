# Aile Bütçe

Android için aile bütçesi uygulaması. Gelir, gider, borç, taksit, ek hesap (KMH), kredi kartı ve market ürünlerini izler. Hesap açılmaz, sunucusu yoktur, kayıtlar telefonunuzda durur. Türkçe ve Endonezce.

**[Uygulamayı indir](https://github.com/sanalsatalim-del/aile-butce/raw/main/indir/Aile-Butce.apk)** (sürüm 2.4, Android 8 ve üstü)

## Kurulum

1. Dosyayı telefonunuzda indirip açın.
2. Telefon izin isterse bu kaynağa izin verin. Uygulama mağazadan gelmediği için güvenlik uyarısı çıkabilir.
3. **Yükle**'ye basın.

Yeni sürümü aynı yoldan, eskisinin üstüne kurun. Eskisini kaldırırsanız kayıtlarınız da silinir.

## Neler yapar

- **Özet:** banka, kart, kredi ve taksitlerinizin bugünkü durumu; aylık grafikler, nakit tahmini ve takvim.
- **Fiş okuma:** fişi çekersiniz, kendi ChatGPT üyeliğiniz okur, siz onaylayınca kaydolur. Üyelikle arkada okumak için Plus veya Pro gerekir. Üyelik bağlamadan, ChatGPT uygulamasına gönderip cevabı geri alarak da olur.
- **Ürünler:** ne kadar, nereden, kaça aldığınız.
- **Yedek:** her gün telefona, isterseniz Google Drive'a.

Faiz ve taksit hesapları bilgi içindir; bankanızın bildirdiği tutar geçerlidir. Kurallar: [docs/CALCULATIONS.md](docs/CALCULATIONS.md).

## Gizlilik

Fiş fotoğrafı OpenAI'ye gider, başka kaydınız gitmez. Ayrıntılar: [GIZLILIK.md](GIZLILIK.md).

Bu bağımsız bir projedir. OpenAI ile bağlantısı yoktur, OpenAI tarafından onaylanmış veya desteklenmiş değildir. ChatGPT, OpenAI'nin markasıdır.

## Geliştirme

```
npm ci
npm run dev           # tarayıcıda; kayıtlar localStorage'da durur
npm test              # hesaplama ve kayıt testleri
npm run test:phone    # uygulamanın tamamı, tarayıcıda (CHROMIUM=<yol> verilebilir)
./android/test/run.sh # ChatGPT bağlantısının testleri (ANDROID_JAR gerekir)
./android/build.sh    # imzalı APK; kullanımı dosyanın başında
```

Kendi derlediğiniz APK sizin anahtarınızla imzalanır, bu yüzden buradan indirilen sürümün üstüne kurulamaz. Parçaların anlatımı: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
