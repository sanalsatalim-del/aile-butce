import { useSyncExternalStore } from 'react';
import { getLang, setLang, subscribeLang, t, type Lang } from './lib/lang';
import { ACCOUNT_LABEL, type AccountType } from './lib/types';

// UI language. Turkish is the source and default; Bahasa Indonesia sits beside it inline: t('Kaydet', 'Simpan').
// Only the display changes: stored data, category ids and money input ("1.234,56", same in both) stay as they are.
export { catLabel, getLang, locale, t, type Lang } from './lib/lang';

export const useLang = (): Lang => useSyncExternalStore(subscribeLang, getLang);

// Messages written in Turkish by code this layer does not own (data.tsx, ops.ts, local-db.ts).
// Shown through tMsg(); unknown messages pass through unchanged.
const MESSAGES: Record<string, string> = {
  'Bu işlem için yetkiniz yok.': 'Anda tidak berwenang melakukan tindakan ini.',
  'Beklenmeyen bir hata oluştu.': 'Terjadi kesalahan tak terduga.',
  'Bu tekrar artık yok.': 'Pengulangan ini sudah tidak ada.',
  'Toplam tutar desteklenen sınırı aştı.': 'Jumlah total melebihi batas yang didukung.',
  'Kayıt bulunamadı veya yetkiniz yok.': 'Catatan tidak ditemukan atau Anda tidak berwenang.',
  // Notes the app itself writes on generated transactions (stored in Turkish; translated only when shown).
  'Açılış bakiyesi': 'Saldo awal',
  'Kredi kullanımı': 'Pencairan pinjaman',
  'Kredi masrafı': 'Biaya pinjaman',
  'Ödeme planına göre borç düzeltmesi': 'Penyesuaian utang sesuai jadwal pembayaran',
  'KMH faizi + KKDF + BSMV (tahmini)': 'Bunga KMH + KKDF + BSMV (perkiraan)',
};

/** Translates a message produced elsewhere in Turkish (errorText, thrown errors). */
export function tMsg(msg: string): string {
  if (getLang() !== 'id') return msg;
  return MESSAGES[msg] ?? msg;
}

const ACCOUNT_ID: Record<AccountType, string> = { cash: 'Tunai', bank: 'Rekening bank', credit_card: 'Kartu kredit', loan: 'Pinjaman', installment: 'Utang cicilan' };
export const accountLabel = (type: AccountType) => (getLang() === 'id' ? ACCOUNT_ID[type] : ACCOUNT_LABEL[type]);

/** Language picker. */
export function LangSwitch() {
  const current = useLang();
  return (
    <label className="lang-switch">
      <span className="visually-hidden">{t('Dil', 'Bahasa')}</span>
      <select className="pill-select" value={current} onChange={(e) => setLang(e.target.value as Lang)}>
        <option value="tr" lang="tr">Türkçe</option>
        <option value="id" lang="id">Bahasa Indonesia</option>
      </select>
    </label>
  );
}
