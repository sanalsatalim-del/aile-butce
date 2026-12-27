import { useState } from 'react';
import { exportBackup, restoreBackup } from '../store';
import { errorText } from '../data';
import { Notice, Sheet, useToast } from '../ui';
import { saveFile } from '../phone/native';
import { todayTR } from '../lib/dates';
import { locale, t, useLang } from '../i18n';
import { backupMsg, checkBackup, excluded, included, reportHtml, TABLES, tableLabel, type Backup, type RestoreSummary } from '../lib/backup';

/** Download my data (readable HTML report + JSON backup) and restore a backup: preview first, then exactly that, or nothing. */

// restore_backup's own refusals (22/23/40/54…) carry a Turkish message; everything else goes through errorText.
const restoreError = (e: unknown) => backupMsg(/^(22|23|40|54)/.test(String((e as { code?: string }).code ?? '')) ? (e as Error).message : errorText(e));

/** `restoreOnly`: just the restore button (the phone app's first screen). */
export function BackupSection({ restoreOnly }: { restoreOnly?: boolean } = {}) {
  useLang();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<{ backup: Backup; summary: RestoreSummary } | null>(null);
  const [agree, setAgree] = useState(false);

  async function download(kind: 'json' | 'html') {
    setBusy(kind);
    try {
      const b = exportBackup() as unknown as Backup;
      if (kind === 'json') await saveFile(`aile-butce-yedek-${todayTR()}.json`, new Blob([JSON.stringify(b, null, 1)], { type: 'application/json' }));
      else await saveFile(`aile-butce-rapor-${todayTR()}.html`, new Blob([reportHtml(b)], { type: 'text/html' }));
    } catch (e) { toast(errorText(e)); }
    setBusy(null);
  }

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy('restore');
    try {
      if (file.size > 50_000_000) throw new Error(t('Dosya çok büyük.', 'Berkas terlalu besar.'));
      let b: unknown;
      try { b = JSON.parse(await file.text()); } catch { throw new Error(t('Bu dosya bir Aile Bütçe yedeği değil.', 'Berkas ini bukan cadangan Aile Bütçe.')); }
      const bad = checkBackup(b);
      if (bad) throw new Error(bad);
      const summary = restoreBackup(b) as unknown as RestoreSummary; // writes nothing
      setAgree(false);
      setPending({ backup: b as Backup, summary });
    } catch (err) { toast(restoreError(err)); }
    setBusy(null);
  }

  async function restore() {
    if (!pending) return;
    setBusy('restore');
    try {
      const s = restoreBackup(pending.backup, pending.summary) as unknown as RestoreSummary;
      const n = TABLES.reduce((sum, k) => sum + (s[k]?.new ?? 0), 0);
      toast(n ? t(`Geri yükleme tamamlandı: ${n} kayıt eklendi.`, `Pemulihan selesai: ${n} catatan ditambahkan.`) : t('Eklenecek kayıt yoktu; hiçbir şey değişmedi.', 'Tidak ada catatan untuk ditambahkan; tidak ada yang berubah.'));
      setPending(null);
    } catch (err) { toast(restoreError(err)); }
    setBusy(null);
  }

  const s = pending?.summary;
  const skipped = s ? TABLES.reduce((n, k) => n + (s[k]?.skipped ?? 0), 0) : 0;
  const added = s ? TABLES.reduce((n, k) => n + (s[k]?.new ?? 0), 0) : 0;
  const filled = (s?.profile as { filled?: number } | undefined)?.filled ?? 0;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {!restoreOnly && <>
      <h3 style={{ margin: 0 }}>{t('Verilerim', 'Data saya')}</h3>
      <p className="small muted" style={{ margin: 0 }}>{t('Yedek dosyası telefonun İndirilenler klasörüne kaydedilir. Kişisel finans bilgilerinizi içerir; güvenli bir yerde saklayın.', 'Berkas cadangan disimpan di folder Unduhan. Berisi data keuangan pribadi Anda; simpan di tempat aman.')}</p>
      <div className="btn-row">
        <button className="btn secondary" disabled={!!busy} onClick={() => void download('html')}>{busy === 'html' ? t('Hazırlanıyor…', 'Menyiapkan…') : t('Tam raporu indir', 'Unduh laporan lengkap')}</button>
        <button className="btn secondary" disabled={!!busy} onClick={() => void download('json')}>{busy === 'json' ? t('Hazırlanıyor…', 'Menyiapkan…') : t('JSON yedeğini indir', 'Unduh cadangan JSON')}</button>
      </div>
      </>}
      <label className="btn secondary" aria-disabled={!!busy} style={{ textAlign: 'center' }}>
        {busy === 'restore' ? t('Yedek kontrol ediliyor…', 'Memeriksa cadangan…') : t('Yedekten geri yükle', 'Pulihkan dari cadangan')}
        <input type="file" accept=".json,application/json" disabled={!!busy} onChange={(e) => void pick(e)} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />
      </label>
      {!restoreOnly && <details className="small">
        <summary>{t('Yedekte neler var, neler yok?', 'Apa yang ada dan tidak ada di cadangan?')}</summary>
        <p style={{ marginBottom: 4 }}><strong>{t('Dahil:', 'Termasuk:')}</strong></p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{included().map((x) => <li key={x}>{x}</li>)}</ul>
        <p style={{ marginBottom: 4 }}><strong>{t('Dahil değil:', 'Tidak termasuk:')}</strong></p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{excluded().map((x) => <li key={x}>{x}</li>)}</ul>
      </details>}

      {pending && s && (
        <Sheet title={t('Yedeği geri yükle', 'Pulihkan cadangan')} onClose={() => setPending(null)}>
          <p className="small">{t('Yedek tarihi', 'Tanggal cadangan')}: {new Date(pending.backup.exportedAt).toLocaleString(locale())}. {t('Henüz hiçbir şey değişmedi.', 'Belum ada yang berubah.')}</p>
          <div style={{ overflowX: 'auto' }}>
            <table className="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={{ textAlign: 'left' }}>{t('Kayıt', 'Catatan')}</th><th>{t('Yedekte', 'Di cadangan')}</th><th>{t('Eklenecek', 'Akan ditambah')}</th><th>{t('Zaten var', 'Sudah ada')}</th><th>{t('Eklenemez', 'Tidak bisa ditambah')}</th></tr></thead>
              <tbody>
                {TABLES.map((k) => s[k] && (
                  <tr key={k}><td>{tableLabel(k)}</td><td align="center">{s[k].total}</td><td align="center">{s[k].new}</td><td align="center">{s[k].existing}</td><td align="center">{s[k].skipped}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {filled > 0 && <p className="small">{t(`Profilinizdeki boş ${filled} ayar yedekten doldurulacak; dolu ayarlar değişmez.`, `${filled} pengaturan profil yang kosong akan diisi dari cadangan; yang sudah terisi tidak berubah.`)}</p>}
          <Notice>{t('“Zaten var” olan kayıtlar olduğu gibi kalır, üzerine yazılmaz.', 'Catatan yang “sudah ada” tetap seperti semula.')}</Notice>
          {skipped > 0 && <Notice tone="warn">{t(`${skipped} kayıt eklenemez: bağlı olduğu hesap, belge veya tekrarlayan kayıt artık yok (örneğin silinmiş bir fişin gideri). Bu kayıtlar geri yüklenmeyecek; diğerleri eklenecek.`,
            `${skipped} catatan tidak bisa ditambahkan: akun, dokumen, atau catatan berulang yang terkait sudah tidak ada (misalnya pengeluaran dari struk yang dihapus). Catatan ini tidak dipulihkan; yang lain akan ditambahkan.`)}</Notice>}
          {added === 0 && filled === 0
            ? <p className="small">{t('Eklenecek bir şey yok; verileriniz yedekle zaten aynı.', 'Tidak ada yang perlu ditambahkan; data Anda sudah sama dengan cadangan.')}</p>
            : <>
                <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>{t(`Yukarıdaki ${added} kaydın hesabıma eklenmesini onaylıyorum.`, `Saya setuju ${added} catatan di atas ditambahkan ke akun saya.`)}</span></label>
                <button className="btn" disabled={!agree || busy === 'restore'} onClick={() => void restore()}>{busy === 'restore' ? t('Geri yükleniyor…', 'Memulihkan…') : t('Geri yükle', 'Pulihkan')}</button>
              </>}
          <button className="btn ghost" onClick={() => setPending(null)}>{t('Vazgeç', 'Batal')}</button>
        </Sheet>
      )}
    </div>
  );
}
