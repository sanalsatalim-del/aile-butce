import { useEffect, useState } from 'react';
import { wipeAll } from '../store';
import { CurrencySwitch, Notice, Sheet } from '../ui';
import { BackupSection } from '../screens/Backup';
import { LangSwitch, locale, t } from '../i18n';
import { backupStatus, native, PRIVACY, SOURCE } from './native';

/** The last tab. */
export function PhoneSettings() {
  const [wipe, setWipe] = useState(false);
  const box = { padding: 16, display: 'grid', gap: 12 };
  return (
    <>
      <section className="group" style={box}>
        <h2>{t('Kayıtlarınız bu telefonda', 'Catatan Anda ada di ponsel ini')}</h2>
        <p className="small muted">{t('Hesap açılmaz. Dışarıya yalnızca okutmak istediğiniz fişin fotoğrafı gider, o da sizin ChatGPT hesabınıza. Uygulama silinirse veya telefon kaybolursa kayıtlar yalnızca yedekten geri gelir.', 'Tanpa akun. Yang dikirim keluar hanya foto struk yang ingin Anda baca, ke akun ChatGPT Anda sendiri. Jika aplikasi dihapus atau ponsel hilang, catatan hanya bisa kembali dari cadangan.')}</p>
      </section>
      {native && <AutoBackup />}
      <section className="group" style={box}><BackupSection /></section>
      <section className="group" style={box}>
        <h2>{t('Görünüm', 'Tampilan')}</h2>
        <LangSwitch />
        <CurrencySwitch />
      </section>
      <button className="btn danger" onClick={() => setWipe(true)}>{t('Tüm kayıtları sil', 'Hapus semua catatan')}</button>
      <p className="small muted"><a href={PRIVACY} target="_blank" rel="noreferrer">{t('Gizlilik metni', 'Kebijakan privasi')}</a> · <a href={SOURCE} target="_blank" rel="noreferrer">{t('Kaynak kodu', 'Kode sumber')}</a></p>
      {native && <p className="small muted">{t('Sürüm', 'Versi')} {native.version()}</p>}
      {wipe && (
        <Sheet title={t('Tüm kayıtlar silinsin mi?', 'Hapus semua catatan?')} onClose={() => setWipe(false)}>
          <p>{t('Bu telefondaki bütün hesaplar, hareketler ve fişler silinir. Yedeğiniz yoksa geri getirilemez.', 'Semua akun, transaksi, dan struk di ponsel ini dihapus. Tanpa cadangan, tidak dapat dikembalikan.')}</p>
          <button className="btn danger block" onClick={() => wipeAll()}>{t('Evet, hepsini sil', 'Ya, hapus semua')}</button>
          <button className="btn ghost" onClick={() => setWipe(false)}>{t('Vazgeç', 'Batal')}</button>
        </Sheet>
      )}
    </>
  );
}

/** What the automatic backup last did, and the second place for it. */
function AutoBackup() {
  const [s, setS] = useState(backupStatus);
  useEffect(() => {
    const f = () => setS(backupStatus());
    window.addEventListener('backup-state', f);
    return () => window.removeEventListener('backup-state', f);
  }, []);
  const when = (ms: number) => new Date(ms).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return (
    <section className="group" style={{ padding: 16, display: 'grid', gap: 12 }} aria-labelledby="yedek-h">
      <h2 id="yedek-h">{t('Otomatik yedek', 'Cadangan otomatis')}</h2>
      <p className="small">{s.at ? t(`Telefonda: ${when(s.at)}`, `Di ponsel: ${when(s.at)}`) : t('Telefonda: henüz yok', 'Di ponsel: belum ada')}</p>
      <p className="small muted">{t('Kendiliğinden alınır. İndirilenler içindeki “Aile Butce Yedek” klasöründe son 7 günün dosyası durur.', 'Dibuat sendiri. Berkas 7 hari terakhir ada di folder “Aile Butce Yedek” dalam Unduhan.')}</p>
      {s.failed && <Notice tone="error">{t('Telefondaki son yedek alınamadı. Telefonda boş yer olup olmadığına bakın.', 'Cadangan terakhir di ponsel gagal. Periksa ruang kosong.')}</Notice>}
      {s.place
        ? <>
            <p className="small">{s.place === 'drive' ? 'Google Drive' : s.farName || t('Seçtiğiniz dosya', 'Berkas pilihan Anda')}: {s.farAt ? when(s.farAt) : t('yedek alınıyor', 'sedang dicadangkan')}</p>
            {s.place === 'other' && <Notice tone="warn">{t('Seçtiğiniz yer Google Drive değil. Dosya bu telefondaysa telefon kaybolunca o da gider.', 'Tempat ini bukan Google Drive. Jika berkasnya di ponsel ini, akan ikut hilang bersama ponsel.')}</Notice>}
            {s.farFailed && <Notice tone="error">{t('Buraya yazılamadı. Dosya silinmiş olabilir, yeri yeniden seçin.', 'Tidak dapat menulis ke sini. Berkas mungkin terhapus; pilih lagi tempatnya.')}</Notice>}
            <div className="btn-row">
              <button className="btn secondary small" onClick={() => native!.backupElsewhere()}>{t('Yeri değiştir', 'Ganti tempat')}</button>
              <button className="btn secondary small" onClick={() => native!.backupElsewhereOff()}>{t('Kapat', 'Matikan')}</button>
            </div>
          </>
        : <>
            <p className="small">{t('Telefon kaybolursa diye Google Drive’a da yedeklensin. Bir kez ayarlanır: açılan pencerede sol üstteki menüden Drive’ı seçin, sonra Kaydet’e basın.', 'Cadangkan juga ke Google Drive untuk berjaga jika ponsel hilang. Sekali saja: pilih Drive dari menu kiri atas, lalu Simpan.')}</p>
            <button className="btn" onClick={() => native!.backupElsewhere()}>{t('Google Drive’a da yedekle', 'Cadangkan juga ke Google Drive')}</button>
          </>}
    </section>
  );
}
