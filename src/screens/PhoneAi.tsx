import { useEffect, useRef, useState } from 'react';
import { errorText, newId, useData } from '../data';
import { Field, Notice, useToast } from '../ui';
import { sha256Hex } from '../lib/documents';
import { compress } from '../lib/image';
import { countAsOne, MAX_IMPORT_CHARS, receiptPrompt, receiptsFromCsv } from '../lib/receipt-import';
import { takeShared } from '../lib/shared';
import { aiStatus, native, PRIVACY, type AiStatus } from '../phone/native';
import { t } from '../i18n';
import type { PendingReceipt } from './Documents';

/** Set when a photo goes to ChatGPT: only then is the clipboard looked at on return. Kept outside the page, which Android may close meanwhile. */
const WAIT_KEY = 'receipt-awaiting-chatgpt';
const WAIT_MS = 30 * 60_000;
const waiting = () => { try { return Date.now() - Number(localStorage.getItem(WAIT_KEY)) < WAIT_MS; } catch { return false; } };
const setWaiting = (on: boolean) => { try { if (on) localStorage.setItem(WAIT_KEY, String(Date.now())); else localStorage.removeItem(WAIT_KEY); } catch { /* private mode: the paste button remains */ } };

type Imported = PendingReceipt;

/**
 * Reads a receipt with the ChatGPT app on the user's phone. A web app can't start another app's AI or fetch its answer,
 * so the photo and the instruction go out through the phone's share sheet and the answer comes back by paste, through
 * Android's share sheet (installed app) or as a file. This app sends the photo nowhere itself.
 */
export function PhoneAi({ onReceipts, onExisting }: { onReceipts: (r: Imported[]) => void; onExisting: (id: string) => void }) {
  const { documents } = useData();
  const toast = useToast();
  const [photo, setPhoto] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ai, setAi] = useState(aiStatus);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const canShare = photo !== null && Boolean(navigator.canShare?.({ files: [photo] }));

  async function picked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setPhoto(null); setError(null);
    try {
      const ready = new File([await compress(file, 2400)], 'fis.jpg', { type: 'image/jpeg' });
      setPhoto(ready);
      // straight to the share list where the browser allows it without another tap; otherwise the button stays
      if (navigator.canShare?.({ files: [ready] })) send(ready, true);
    }
    catch { toast(t('Görüntü işlenemedi.', 'Gambar tidak dapat diproses.')); }
    setBusy(false);
  }

  /** Android app: camera → ChatGPT opens with the photo and the instruction, without a share list. */
  function viaApp(fromGallery: boolean) {
    // The app is in front for a moment between the camera and ChatGPT: an older answer still on the clipboard must not
    // open then as if it were this receipt, so the instruction takes its place first.
    setError(null);
    if (!ai.connected) { native!.copy(receiptPrompt()); setWaiting(true); } // connected: read here, nothing to copy
    native!.receipt(receiptPrompt(), fromGallery);
  }
  const clipboardText = async () => (native ? native.clipboard() : navigator.clipboard.readText());

  async function copyPrompt(quiet = false) {
    try {
      if (native) native.copy(receiptPrompt());
      else await navigator.clipboard.writeText(receiptPrompt());
      if (!quiet) toast(t('Talimat kopyalandı.', 'Instruksi disalin.'));
    } catch { if (!quiet) toast(t('Kopyalanamadı; metni seçip kopyalayın.', 'Tidak dapat disalin; pilih lalu salin teksnya.')); }
  }

  function send(file: File, auto = false) {
    setWaiting(true);
    void copyPrompt(true); // the receiving app may take the photo but drop the text: it can then be pasted there
    navigator.share({ files: [file], text: receiptPrompt() }).catch((e: Error) => {
      if (e.name !== 'AbortError' && !auto) toast(t('Paylaşım açılamadı. Fotoğrafı ChatGPT’de kendiniz seçin.', 'Menu berbagi tidak dapat dibuka. Pilih foto sendiri di ChatGPT.'));
    });
  }

  async function read(answer: string): Promise<boolean> {
    let ok = true;
    setError(null); setBusy(true);
    try {
      const items: Imported[] = [];
      let known: string | null = null;
      for (const draft of receiptsFromCsv(answer)) {
        const sha256 = await sha256Hex(new TextEncoder().encode(JSON.stringify(draft)).buffer);
        const saved = documents.items.find((d) => d.mine && d.sha256 === sha256 && d.status === 'approved');
        if (saved) known = saved.id;
        else if (!items.some((x) => x.sha256 === sha256)) items.push({ id: newId('documents'), sha256, draft: countAsOne(draft) }); // hashed as read, so receipts saved earlier still match
      }
      setWaiting(false);
      if (items.length) onReceipts(items);
      else if (known) { toast(t('Bu fiş daha önce kaydedildi.', 'Struk ini sudah pernah disimpan.')); onExisting(known); }
      setText(''); setPhoto(null);
    } catch (e) { ok = false; setError(errorText(e)); setText(answer); }
    setBusy(false);
    return ok;
  }

  // Shared to the installed app from ChatGPT: opened once the saved receipts are loaded, so a repeat is recognised.
  const ready = documents.synced;
  useEffect(() => {
    if (!ready) return;
    const take = () => { takeShared().then((s) => { if (s) void read(s); }).catch(() => undefined); };
    take();
    window.addEventListener('app-shared', take); // Android app already open when the text arrives
    return () => window.removeEventListener('app-shared', take);
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // Connected to the user's ChatGPT plan: the answer arrives here without leaving the app.
  useEffect(() => {
    if (!native || !ready) return;
    const look = () => { const s = aiStatus(); setAi(s); if (s.answer) void read(native!.aiAnswer()).then((ok) => { if (ok) { native!.aiDone(); setAi(aiStatus()); } }); };
    look();
    window.addEventListener('ai-state', look);
    return () => window.removeEventListener('ai-state', look);
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back from ChatGPT with the answer copied: the check opens by itself. Anything else on the clipboard (such as the
  // instruction) is ignored without a word, and the paste button remains if the browser refuses the clipboard.
  const pickUp = useRef<() => void>(() => undefined);
  const picking = useRef(false);
  pickUp.current = () => {
    if (!ready || picking.current || document.visibilityState !== 'visible' || !document.hasFocus() || !waiting()) return;
    picking.current = true;
    clipboardText()
      .then(async (s) => { try { receiptsFromCsv(s); } catch { return; } if (waiting()) await read(s); })
      .catch(() => undefined)
      .finally(() => { picking.current = false; });
  };
  useEffect(() => {
    const back = () => { pickUp.current(); };
    back();
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [ready]);

  async function paste() {
    let answer: string;
    try { answer = await clipboardText(); }
    catch { setOther(true); setError(t('Pano okunamadı. Aşağıdaki kutuya uzun basıp yapıştırın.', 'Papan klip tidak dapat dibaca. Tekan lama kotak di bawah lalu tempel.')); return; }
    await read(answer);
  }

  async function fromFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_CHARS * 2) { setError(t('Dosya çok büyük.', 'Berkas terlalu besar.')); return; }
    await read(await file.text());
  }

  return (
    <section className="group phone-ai" style={{ padding: 16, display: 'grid', gap: 12 }} aria-labelledby="pai-h">
      <h2 id="pai-h">{t('ChatGPT ile fiş oku', 'Baca struk dengan ChatGPT')}</h2>
      {canShare
        ? <>
            <button type="button" className="btn block" onClick={() => photo && send(photo)}>{t('ChatGPT’ye gönder', 'Kirim ke ChatGPT')}</button>
            <p className="small muted">{t('Listeden ChatGPT’yi seçip gönderin. Cevabı kopyalayıp buraya dönün; onay penceresi kendiliğinden açılır. Talimat fotoğrafla gelmezse orada yapıştırın.', 'Pilih ChatGPT dari daftar lalu kirim. Salin jawabannya dan kembali ke sini; jendela konfirmasi terbuka sendiri. Jika instruksi tidak ikut, tempelkan di sana.')}</p>
          </>
        : <>
            <button type="button" className="btn block" disabled={busy || ai.state !== 'idle'} onClick={() => (native ? viaApp(false) : camera.current?.click())}>{t('Fişi çek', 'Foto struk')}</button>
            <button type="button" className="btn secondary block" disabled={busy || ai.state !== 'idle'} onClick={() => (native ? viaApp(true) : gallery.current?.click())}>{t('Galeriden seç', 'Pilih dari galeri')}</button>
            {native && <p className="small muted">{t('Aceleniz varsa fişin fotoğrafını telefonun kamerasıyla çekin, sonra buradan seçin. Bir seferde 5 fotoğraf seçebilirsiniz.', 'Jika terburu-buru, foto struk dengan kamera ponsel lalu pilih di sini nanti. Bisa 5 foto sekaligus.')}</p>}
          </>}
      {native && <Plan ai={ai} onInApp={() => { setWaiting(true); native!.aiInApp(); }} />}
      {native && !ai.connected && <ol className="small muted" style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>
        <li>{t('Fotoğraf ChatGPT’de açılır, orada gönderin.', 'Foto terbuka di ChatGPT, kirim di sana.')}</li>
        <li>{t('Cevap gelince kopyala simgesine (iki kare) basın.', 'Setelah jawaban muncul, tekan ikon salin (dua kotak).')}</li>
        <li>{t('Ekranın üstünden Aile Bütçe bildirimine dokunun. Onay penceresi açılır.', 'Ketuk notifikasi Aile Bütçe di atas layar. Jendela konfirmasi terbuka.')}</li>
      </ol>}
      {!ai.connected && <button type="button" className="btn secondary block" disabled={busy} onClick={() => void paste()}>{t('ChatGPT cevabını yapıştır', 'Tempel jawaban ChatGPT')}</button>}
      {photo && !canShare && <Notice>{t('Bu tarayıcı fotoğrafı ChatGPT’ye gönderemiyor. “Diğer yollar”dan talimatı kopyalayın, fotoğrafı ChatGPT’de kendiniz seçin.', 'Peramban ini tidak dapat mengirim foto ke ChatGPT. Salin instruksi dari “Cara lain” dan pilih foto sendiri di ChatGPT.')}</Notice>}
      {error && <Notice tone="error">
        <p>{error}</p>
        {ai.connected && ai.photos > 0 && ai.state === 'idle' && <button type="button" className="btn secondary small" style={{ marginTop: 8 }} onClick={() => { setError(null); setText(''); native!.aiAgain(); }}>{t('Yeniden dene', 'Coba lagi')}</button>}
      </Notice>}
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={picked} aria-label={t('ChatGPT için fişi çek', 'Foto struk untuk ChatGPT')} />
      <input ref={gallery} type="file" accept="image/*" hidden onChange={picked} aria-label={t('ChatGPT için fiş fotoğrafı seç', 'Pilih foto struk untuk ChatGPT')} />
      <details className="more" open={other} onToggle={(e) => setOther(e.currentTarget.open)}>
        <summary>{t('Diğer yollar', 'Cara lain')}</summary>
        <div style={{ display: 'grid', gap: 12 }}>
          {ai.connected && <>
            <p className="small muted">{t('Bağlı ChatGPT hesabı', 'Akun ChatGPT terhubung')}: {ai.email || 'ChatGPT'}. <a href={USAGE} target="_blank" rel="noreferrer">{t('Kullanımı yönet', 'Kelola penggunaan')}</a></p>
            <button type="button" className="btn secondary small" disabled={ai.state !== 'idle'} onClick={() => native!.aiDisconnect()}>{t('ChatGPT bağlantısını kaldır', 'Putuskan ChatGPT')}</button>
          </>}
          <div className="btn-row">
            <button type="button" className="btn secondary small" onClick={() => void copyPrompt()}>{t('Talimatı kopyala', 'Salin instruksi')}</button>
            <label className="btn secondary small">{t('CSV dosyası seç', 'Pilih berkas CSV')}
              <input type="file" accept=".csv,.txt,text/csv,text/plain" disabled={busy} onChange={(e) => void fromFile(e)} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />
            </label>
          </div>
          <Field label={t('ChatGPT’nin cevabı', 'Jawaban ChatGPT')}>{(id) => <textarea id={id} rows={4} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
          <button type="button" className="btn secondary" disabled={busy || !text.trim()} onClick={() => void read(text)}>{t('Ürünleri çıkar', 'Ambil produk')}</button>
        </div>
      </details>
      <p className="small muted">{t('Fotoğraf ChatGPT’ye gider, burada saklanmaz. Kart numarası görünüyorsa çekmeden önce kapatın.', 'Foto dikirim ke ChatGPT dan tidak disimpan di sini. Tutup nomor kartu sebelum memotret.')}</p>
    </section>
  );
}

const USAGE = 'https://chatgpt.com/#settings/Usage';
const problem = (e: AiStatus['error']) => ({
  '': '',
  signin: t('ChatGPT bağlantısı sona ermiş. Yeniden bağlayın.', 'Koneksi ChatGPT berakhir. Hubungkan lagi.'),
  limit: t('ChatGPT üyeliğinizin kullanım hakkı şimdilik doldu.', 'Batas penggunaan paket ChatGPT Anda tercapai.'),
  plan: t('OpenAI bu ChatGPT hesabının uygulamalarda kullanılmasına izin vermedi. Plus veya Pro üyelik gerekir, girişte izin de verilmelidir.', 'OpenAI tidak mengizinkan akun ChatGPT ini dipakai di aplikasi. Perlu paket Plus atau Pro, dan izin saat masuk.'),
  net: t('ChatGPT’ye ulaşılamadı. İnternetinizi kontrol edin.', 'ChatGPT tidak dapat dihubungi. Periksa internet Anda.'),
  revoke: t('Bağlantı bu telefondan silindi ama OpenAI’ye bildirilemedi. ChatGPT ayarlarından da kaldırın.', 'Koneksi dihapus dari ponsel ini, tetapi OpenAI tidak dapat diberi tahu. Hapus juga di pengaturan ChatGPT.'),
  other: t('ChatGPT beklenmeyen bir cevap verdi.', 'ChatGPT memberi jawaban tak terduga.'),
}[e]);

/** Receipts read here with the user's own ChatGPT plan: the connection, what is going on, and what went wrong. */
function Plan({ ai, onInApp }: { ai: AiStatus; onInApp: () => void }) {
  if (ai.state === 'reading') return <Notice>{t('Fişiniz okunuyor. Onay penceresi kendiliğinden gelir, bu sırada uygulamayı kullanabilirsiniz.', 'Struk sedang dibaca. Jendela konfirmasi muncul sendiri; Anda boleh memakai aplikasi.')}</Notice>;
  if (ai.state === 'signing') return <Notice>
    <p>{t('Tarayıcıda ChatGPT’ye giriş yapıp izin verin, sonra buraya dönün.', 'Masuk ke ChatGPT di peramban, beri izin, lalu kembali ke sini.')}</p>
    <button type="button" className="btn secondary small" style={{ marginTop: 8 }} onClick={() => native!.aiConnect()}>{t('Giriş sayfasını yeniden aç', 'Buka lagi halaman masuk')}</button>
  </Notice>;
  return (
    <>
      {ai.error && <Notice tone="error">
        <p>{problem(ai.error)}</p>
        {ai.photos > 0 && <div className="btn-row" style={{ marginTop: 8 }}>
          {ai.connected && (ai.error === 'limit'
            ? <a className="btn secondary small" href={USAGE} target="_blank" rel="noreferrer">{t('Kullanımı yönet', 'Kelola penggunaan')}</a>
            : <button type="button" className="btn secondary small" onClick={() => native!.aiAgain()}>{t('Yeniden dene', 'Coba lagi')}</button>)}
          <button type="button" className="btn secondary small" onClick={onInApp}>{t('ChatGPT uygulamasında aç', 'Buka di aplikasi ChatGPT')}</button>
        </div>}
      </Notice>}
      {ai.connected
        ? <p className="small muted">{t('Fiş arkada okunur, onay penceresi buraya gelir. ChatGPT üyeliğiniz kullanılıyor.', 'Struk dibaca di latar belakang, konfirmasi muncul di sini. Memakai paket ChatGPT Anda.')}</p>
        : <Notice>
            <p>{t('Ekranınız değişmeden okunsun mu? ChatGPT hesabınızı bir kez bağlayın. Plus veya Pro üyelik gerekir, okunan fişler üyeliğinizin kullanım hakkından düşer.', 'Baca tanpa pindah layar? Hubungkan akun ChatGPT sekali. Perlu paket Plus atau Pro; struk yang dibaca memakai jatah paket Anda.')}</p>
            <p style={{ marginTop: 8 }}>{t('Seçtiğiniz fiş fotoğrafı OpenAI’ye gider ve orada okunur. Diğer kayıtlarınız gönderilmez. Bağlantı bilgisi bu telefonda durur, istediğiniz an “Diğer yollar”dan kaldırabilirsiniz.', 'Foto struk yang Anda pilih dikirim ke OpenAI dan dibaca di sana. Catatan lain tidak dikirim. Data koneksi disimpan di ponsel ini dan dapat diputus kapan saja lewat “Cara lain”.')} <a href={PRIVACY} target="_blank" rel="noreferrer">{t('Gizlilik metni', 'Kebijakan privasi')}</a></p>
            <button type="button" className="btn block" style={{ marginTop: 8 }} onClick={() => native!.aiConnect()}>{t('ChatGPT ile devam et', 'Lanjutkan dengan ChatGPT')}</button>
          </Notice>}
    </>
  );
}
