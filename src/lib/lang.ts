// UI language state, React-free: src/lib is also bundled into the edge functions (which stay Turkish).
export type Lang = 'tr' | 'id';
const KEY = 'lang';

function stored(): Lang {
  try { return globalThis.localStorage?.getItem(KEY) === 'id' ? 'id' : 'tr'; } catch { return 'tr'; }
}

let lang: Lang = stored();
const listeners = new Set<() => void>();
if (typeof document !== 'undefined') document.documentElement.lang = lang;

export const getLang = () => lang;
/** Intl locale for dates and numbers. */
export const locale = () => (lang === 'id' ? 'id-ID' : 'tr-TR');

export function setLang(next: Lang) {
  lang = next;
  try { localStorage.setItem(KEY, next); } catch { /* private mode: this session only */ }
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  listeners.forEach((f) => f());
}

export function subscribeLang(f: () => void) {
  listeners.add(f);
  return () => { listeners.delete(f); };
}

/** Turkish text, Indonesian text: picks the current language. */
export const t = (tr: string, id: string) => (lang === 'id' ? id : tr);

// Built-in category names are stored as-is (stable ids); only their label is translated. User-typed categories pass through.
const CATEGORY_ID: Record<string, string> = {
  Market: 'Belanja harian', Fatura: 'Tagihan', Kira: 'Sewa', Ulaşım: 'Transportasi', Sağlık: 'Kesehatan', Eğitim: 'Pendidikan',
  Giyim: 'Pakaian', 'Yeme-içme': 'Makan & minum', 'Tarım girdisi': 'Input pertanian', 'Faiz ve vergi': 'Bunga dan pajak', Diğer: 'Lainnya',
  'Meyve ve sebze': 'Buah & sayur', 'Et, tavuk ve balık': 'Daging, ayam & ikan', 'Süt ve kahvaltılık': 'Susu & sarapan', 'Ekmek ve unlu mamul': 'Roti & kue',
  'Temel gıda': 'Bahan pokok', İçecek: 'Minuman', Atıştırmalık: 'Camilan', Temizlik: 'Kebersihan', 'Kişisel bakım': 'Perawatan diri', Bebek: 'Bayi',
  'Ev ve mutfak': 'Rumah & dapur', 'Evcil hayvan': 'Hewan peliharaan',
  Maaş: 'Gaji', 'Ek gelir': 'Pendapatan tambahan', Satış: 'Penjualan', 'Kira geliri': 'Pendapatan sewa',
};
export const catLabel = (c: string) => (lang === 'id' ? CATEGORY_ID[c] ?? c : c);
