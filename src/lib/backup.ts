// Personal backup file (made and restored by src/phone/local-db.ts) and its readable report.
// Pure: no React state, no network. Rows are the database's snake_case columns, exactly as the file stores them.
import { formatDateTR } from './dates';
import { getLang, locale, t } from './lang';
import { installmentSchedule, loanSchedule, type InstallmentPlan, type LoanTerms } from './loan';
import { formatRate, formatTRYExact as formatTRY } from './money';
import { ACCOUNT_LABEL, type AccountType } from './types';

export const BACKUP_FORMAT = 'aile-butce-yedek';
export const BACKUP_VERSION = 1;

type Row = Record<string, unknown>;
export interface Backup { format: string; version: number; exportedAt: string; owner: string; profile: Row | null; data: Record<string, Row[]> }
export type RestoreSummary = Record<string, { total: number; existing: number; new: number; skipped: number }>;

/** Restore order. */
export const TABLES = ['accounts', 'recurrences', 'documents', 'transactions', 'purchase_lines'] as const;

export const tableLabel = (k: string) => ({
  accounts: t('Hesaplar', 'Akun'),
  recurrences: t('Tekrarlayan kayıtlar', 'Catatan berulang'),
  documents: t('Onaylı fiş ve ekstreler', 'Struk dan rekening koran yang disetujui'),
  transactions: t('Hareketler', 'Transaksi'),
  purchase_lines: t('Ürün satırları', 'Baris produk'),
} as Record<string, string>)[k] ?? k;

export const included = () => [
  t('Size ait hesaplar (KMH, kredi ve taksit planları dahil), tek tek hareketler, borç ödemeleri ve tekrarlayan kayıtlar.',
    'Akun milik Anda (termasuk KMH, jadwal pinjaman dan cicilan), setiap transaksi, pembayaran utang, dan catatan berulang.'),
  t('Onayladığınız fiş ve ekstrelerin metni (tarih, işyeri, tutarlar, satırlar) ve ürün satırları.',
    'Teks struk dan rekening koran yang Anda setujui (tanggal, toko, jumlah, baris) dan baris produk.'),
  t('Profil tercihleri: görünen ad, borç başlangıcı ve açılış tarihi.',
    'Preferensi profil: nama tampilan, saldo awal utang, dan tanggal pembukaan.'),
];

export const excluded = () => [
  t('Fiş ve ekstre fotoğrafları, henüz onaylanmamış belgeler ve yapay zekâ taslakları.',
    'Foto struk dan rekening koran, dokumen yang belum disetujui, dan draf AI.'),
  t('ChatGPT bağlantısı, Google Drive yedeği ayarı, dil ve para birimi seçimi.',
    'Koneksi ChatGPT, pengaturan cadangan Google Drive, serta pilihan bahasa dan mata uang.'),
  t('Kayıtların oluşturulma ve güncellenme zamanları (geri yüklemede yenilenir).',
    'Waktu pembuatan dan pembaruan catatan (diperbarui saat pemulihan).'),
];

/** Quick check; the restore validates everything again. */
export function checkBackup(x: unknown): string | null {
  const b = x as Partial<Backup> | null;
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT || !b.data || typeof b.data !== 'object') return t('Bu dosya bir Aile Bütçe yedeği değil.', 'Berkas ini bukan cadangan Aile Bütçe.');
  if (b.version !== BACKUP_VERSION) return t(`Bu yedek sürümü (${String(b.version)}) desteklenmiyor.`, `Versi cadangan ini (${String(b.version)}) tidak didukung.`);
  return null;
}

// restore_backup's refusals are Turkish (database); shown in Indonesian when that is the UI language.
const TABLE_ID: Record<string, string> = { Hesaplar: 'Akun', 'Tekrarlayan kayıtlar': 'Catatan berulang', Belgeler: 'Dokumen', Hareketler: 'Transaksi', 'Ürün satırları': 'Baris produk', Profil: 'Profil' };
const tb = (s: string) => TABLE_ID[s] ?? s;
const SERVER_ID: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^Bu dosya bir Aile Bütçe yedeği değil\./, () => 'Berkas ini bukan cadangan Aile Bütçe.'],
  [/^Bu yedek sürümü \((.*)\) desteklenmiyor\./, (m) => `Versi cadangan ini (${m[1]}) tidak didukung.`],
  [/^Yedek dosyasının yapısı geçersiz\./, () => 'Struktur berkas cadangan tidak valid.'],
  [/^Bu yedek başka bir hesaba ait\./, () => 'Cadangan ini milik akun lain. Cadangan hanya dapat dipulihkan ke akun asalnya.'],
  [/^Yedekte geçersiz kayıt var \((.*)\)\./, (m) => `Ada catatan tidak valid dalam cadangan (${tb(m[1])}).`],
  [/^Yedek çok büyük \((\d+) kayıt/, (m) => `Cadangan terlalu besar (${m[1]} catatan, maksimal 50.000).`],
  [/^Yedekteki bir kayıt numarası .*\((.*)\)\./, (m) => `Nomor catatan dalam cadangan sudah dipakai catatan pengguna lain (${tb(m[1])}). Tidak ada yang dipulihkan.`],
  [/^Geri yükleme yapılmadı: .*\((.*)\)\./, (m) => `Pemulihan tidak dilakukan: ada catatan tidak valid dalam cadangan (${tb(m[1])}). Tidak ada yang diubah.`],
  [/^Önizlemeden sonra kayıtlarınız değişti\./, () => 'Catatan Anda berubah setelah pratinjau. Tidak ada yang dipulihkan; pilih berkas lagi untuk pratinjau baru.'],
];
export function backupMsg(msg: string): string {
  if (getLang() !== 'id') return msg;
  for (const [re, f] of SERVER_ID) { const m = re.exec(msg); if (m) return f(m); }
  return msg;
}

const ACC_ID: Record<AccountType, string> = { cash: 'Tunai', bank: 'Rekening bank', credit_card: 'Kartu kredit', loan: 'Pinjaman', installment: 'Utang cicilan' };
const accType = (v: unknown) => (t(ACCOUNT_LABEL[v as AccountType], ACC_ID[v as AccountType]) ?? String(v));
const kind = (v: unknown) => ({
  expense: t('Gider', 'Pengeluaran'), income: t('Gelir', 'Pemasukan'), transfer: t('Transfer', 'Transfer'), debt_payment: t('Borç ödemesi', 'Pembayaran utang'),
  opening: t('Açılış bakiyesi', 'Saldo awal'), interest: t('Faiz ve vergi', 'Bunga dan pajak'), adjustment: t('Düzeltme', 'Penyesuaian'),
} as Record<string, string>)[String(v)] ?? String(v ?? '');
const status = (v: unknown) => ({ scheduled: t('Planlı', 'Terjadwal'), posted: t('Gerçekleşti', 'Terlaksana'), cancelled: t('İptal', 'Batal') } as Record<string, string>)[String(v)] ?? String(v ?? '');
const freq = (v: unknown) => ({ weekly: t('Her hafta', 'Setiap minggu'), monthly: t('Her ay', 'Setiap bulan'), yearly: t('Her yıl', 'Setiap tahun') } as Record<string, string>)[String(v)] ?? String(v ?? '');

const esc = (v: unknown) => (v === null || v === undefined ? '' : String(v)).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (v: unknown) => (typeof v === 'number' ? esc(formatTRY(v)) : '');
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? esc(formatDateTR(v.slice(0, 10))) : '');
const rate = (v: unknown) => (typeof v === 'number' ? esc(formatRate(v)) : '');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

function table(title: string, head: string[], rows: string[][], level = 'h2'): string {
  return `<${level}>${esc(title)} (${rows.length})</${level}>` + (rows.length
    ? `<div class="s"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<p>${t('Kayıt yok.', 'Tidak ada catatan.')}</p>`);
}

const dl = (items: [string, string][]) => `<ul>${items.filter(([, v]) => v !== '').map(([k, v]) => `<li>${esc(k)}: ${v}</li>`).join('')}</ul>`;

/** One debt's plan: its stored terms and the payment table they produce (paid rows marked). */
function planHtml(a: Row, acc: (id: unknown) => string): string {
  const title = `<h3>${esc(a.name)} — ${esc(accType(a.type))}</h3>`;
  const paidMark = (n: number, paid: number) => (n <= paid ? t('Ödendi', 'Lunas') : t('Kalan', 'Sisa'));
  try {
    if (a.loan && typeof a.loan === 'object') {
      const l = a.loan as LoanTerms & { paidCount?: number; payFromAccountId?: string };
      const s = loanSchedule(l);
      const paid = num(l.paidCount);
      return title + dl([
        [t('Anapara', 'Pokok'), money(l.principalMinor)], [t('Aylık faiz', 'Bunga bulanan'), rate(l.monthlyRatePpm)],
        ['KKDF', rate(l.kkdfPpm)], ['BSMV', rate(l.bsmvPpm)], [t('Taksit sayısı', 'Jumlah cicilan'), esc(l.termCount)],
        [t('Ödeme aralığı', 'Interval pembayaran'), l.frequencyMonths === 3 ? t('3 ayda bir', 'Setiap 3 bulan') : t('Her ay', 'Setiap bulan')],
        [t('İlk taksit', 'Cicilan pertama'), day(l.firstPaymentDate)], [t('Ödenmiş taksit', 'Cicilan terbayar'), esc(paid)],
        [t('Masraf', 'Biaya'), l.feeMinor ? money(l.feeMinor) : ''], [t('Ödeyen hesap', 'Dibayar dari akun'), acc(l.payFromAccountId)],
        [t('Toplam geri ödeme', 'Total pembayaran'), money(s.totalPaidMinor)],
      ]) + table(t('Ödeme planı', 'Jadwal pembayaran'), ['#', t('Tarih', 'Tanggal'), t('Taksit', 'Cicilan'), t('Faiz', 'Bunga'), 'KKDF + BSMV', t('Anapara', 'Pokok'), t('Kalan borç', 'Sisa utang'), t('Durum', 'Status')],
        s.rows.map((r) => [esc(r.n), day(r.date), money(r.paymentMinor), money(r.interestMinor), money(r.kkdfMinor + r.bsmvMinor), money(r.principalMinor), money(r.balanceAfterMinor), paidMark(r.n, paid)]), 'h4');
    }
    if (a.installment && typeof a.installment === 'object') {
      const p = a.installment as InstallmentPlan & { payFromAccountId?: string };
      const s = installmentSchedule({ ...p, paidCount: 0 }); // every row; the paid ones are marked below
      return title + dl([
        [t('Toplam borç', 'Total utang'), money(p.totalMinor)], [t('Aylık taksit', 'Cicilan bulanan'), money(p.installmentMinor)],
        [t('Taksit sayısı', 'Jumlah cicilan'), esc(p.termCount)], [t('İlk taksit', 'Cicilan pertama'), day(p.firstPaymentDate)],
        [t('Ödenmiş taksit', 'Cicilan terbayar'), esc(p.paidCount)], [t('Ödeyen hesap', 'Dibayar dari akun'), acc(p.payFromAccountId)],
      ]) + table(t('Ödeme planı', 'Jadwal pembayaran'), ['#', t('Tarih', 'Tanggal'), t('Taksit', 'Cicilan'), t('Kalan borç', 'Sisa utang'), t('Durum', 'Status')],
        s.rows.map((r) => [esc(r.n), day(r.date), money(r.paymentMinor), money(r.balanceAfterMinor), paidMark(r.n, num(p.paidCount))]), 'h4');
    }
  } catch { return title + `<p>${t('Plan bilgisi okunamadı.', 'Data jadwal tidak dapat dibaca.')}</p>`; }
  return '';
}

/** Readable, self-contained HTML (no scripts; CSP forbids them). Every value is escaped; amounts are exact kuruş. */
export function reportHtml(b: Backup): string {
  const d = b.data;
  const list = (k: string) => (Array.isArray(d[k]) ? d[k] : []);
  const accName = new Map(list('accounts').map((a) => [a.id, String(a.name ?? a.id)]));
  const acc = (id: unknown) => esc(id ? accName.get(id) ?? id : '');
  const p = b.profile ?? {};
  const byDate = (k: string) => (x: Row, y: Row) => String(x[k] ?? '').localeCompare(String(y[k] ?? '')) || String(x.id).localeCompare(String(y.id));
  const plans = list('accounts').map((a) => planHtml(a, acc)).filter(Boolean);
  const kmh = list('accounts').filter((a) => a.kmh && typeof a.kmh === 'object').map((a) => {
    const k = a.kmh as Row;
    return [esc(a.name), money(a.limit_minor), rate(k.monthlyRatePpm), rate(k.kkdfPpm), rate(k.bsmvPpm), esc(k.statementDay)];
  });

  const docs = list('documents').map((doc) => {
    const r = (doc.reviewed ?? {}) as Row;
    const lines = Array.isArray(r.lines) ? (r.lines as Row[]) : [];
    const head = r.type === 'statement'
      ? `${t('Ekstre', 'Rekening koran')} · ${esc(r.institution)}`
      : `${t('Fiş', 'Struk')} · ${esc(r.merchant)} · ${day(r.date)} · ${t('Toplam', 'Total')} ${money(r.totalMinor)}`;
    const body = r.type === 'statement'
      ? lines.map((l) => `<li>${day(l.date)} · ${esc(l.description)} · ${money(l.amountMinor)} ${l.direction === 'credit' ? t('(giriş)', '(masuk)') : l.direction === 'debit' ? t('(çıkış)', '(keluar)') : ''}</li>`)
      : lines.map((l) => `<li>${esc(l.rawName)} · ${esc(l.quantity)} ${esc(l.unit)} · ${money(l.lineTotalMinor)}</li>`);
    return `<li><strong>${head}</strong> <span class="m">${esc(doc.file_name)} · ${t('onay', 'disetujui')} ${day(doc.approved_at)}</span><ul>${body.join('')}</ul></li>`;
  });
  const posted = (k: string) => money(list('transactions').filter((x) => x.kind === k && x.status === 'posted').reduce((s, x) => s + num(x.amount_minor), 0));
  const title = t('Aile Bütçe — kişisel veri raporu', 'Aile Bütçe — laporan data pribadi');

  return `<!doctype html><html lang="${getLang()}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>body{font:14px/1.45 system-ui,sans-serif;margin:16px;color:#111}h1{font-size:20px}h2{font-size:16px;margin-top:24px}h3,h4{font-size:14px;margin:16px 0 4px}
.s{overflow-x:auto}table{border-collapse:collapse;min-width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top;white-space:nowrap}
td:last-child{white-space:normal}.m{color:#555}</style></head><body>
<h1>${esc(title)}</h1>
<p class="m">${t('Oluşturulma', 'Dibuat')}: ${esc(new Date(b.exportedAt).toLocaleString(locale()))} · ${t('Biçim', 'Format')}: ${esc(b.format)} ${t('sürüm', 'versi')} ${esc(b.version)}. ${t('Bu rapor yalnızca okumak içindir; geri yükleme için JSON yedeğini kullanın.', 'Laporan ini hanya untuk dibaca; gunakan cadangan JSON untuk pemulihan.')}</p>
<h2>${t('Profil', 'Profil')}</h2>${dl([[t('Ad', 'Nama'), esc(p.display_name)], [t('Borç başlangıcı', 'Saldo awal utang'), `${money(p.debt_baseline_minor)} ${day(p.debt_baseline_date)}`.trim()], [t('Açılış tarihi', 'Tanggal pembukaan'), day(p.opening_date)]])}
${table(t('Hesaplar', 'Akun'), [t('Ad', 'Nama'), t('Tür', 'Jenis'), t('Limit', 'Limit'), t('Durum', 'Status')], list('accounts').map((a) => [esc(a.name), esc(accType(a.type)), money(a.limit_minor), a.archived ? t('Arşivde', 'Diarsipkan') : t('Açık', 'Aktif')]))}
<h2>${t('Borç ve taksit planları', 'Jadwal utang dan cicilan')} (${plans.length})</h2>${plans.join('') || `<p>${t('Kayıt yok.', 'Tidak ada catatan.')}</p>`}
${kmh.length ? table(t('KMH koşulları', 'Ketentuan KMH'), [t('Hesap', 'Akun'), t('Limit', 'Limit'), t('Aylık faiz', 'Bunga bulanan'), 'KKDF', 'BSMV', t('Hesap kesim günü', 'Tanggal cetak')], kmh) : ''}
${table(t('Hareketler', 'Transaksi'), [t('Tarih', 'Tanggal'), t('Tür', 'Jenis'), t('Durum', 'Status'), t('Hesap', 'Akun'), t('Hedef hesap', 'Akun tujuan'), t('Tutar', 'Jumlah'), t('Faiz ve vergi', 'Bunga dan pajak'), t('Kategori', 'Kategori'), t('İşyeri', 'Toko'), t('Not', 'Catatan')],
    [...list('transactions')].sort(byDate('date')).map((x) => [day(x.date), esc(kind(x.kind)), esc(status(x.status)), acc(x.account_id), acc(x.to_account_id), money(x.amount_minor), money(x.cost_minor), esc(x.category), esc(x.merchant), esc(x.note)]))}
${table(t('Tekrarlayan kayıtlar', 'Catatan berulang'), [t('Tür', 'Jenis'), t('Hesap', 'Akun'), t('Tutar', 'Jumlah'), t('Sıklık', 'Frekuensi'), t('Başlangıç', 'Mulai'), t('Bitiş', 'Selesai'), t('Durum', 'Status'), t('Not', 'Catatan')],
    list('recurrences').map((r) => [esc(kind(r.kind)), acc(r.account_id), money(r.amount_minor), esc(freq(r.frequency)), day(r.start_date), day(r.end_date), r.active ? t('Etkin', 'Aktif') : t('Durduruldu', 'Dihentikan'), esc(r.note ?? r.category)]))}
<h2>${t('Onaylı fiş ve ekstreler', 'Struk dan rekening koran yang disetujui')} (${docs.length})</h2>${docs.length ? `<ul>${docs.join('')}</ul>` : `<p>${t('Kayıt yok.', 'Tidak ada catatan.')}</p>`}
${table(t('Ürün satırları', 'Baris produk'), [t('Tarih', 'Tanggal'), t('İşyeri', 'Toko'), t('Ürün', 'Produk'), t('Miktar', 'Jumlah'), t('Birim', 'Satuan'), t('Birim fiyat', 'Harga satuan'), t('Satır tutarı', 'Total baris')],
    [...list('purchase_lines')].sort(byDate('purchase_date')).map((l) => [day(l.purchase_date), esc(l.merchant), esc(l.normalized_name ?? l.raw_name), esc(l.quantity), esc(l.unit ?? l.unit_raw), money(l.unit_price_minor), money(l.line_total_minor)]))}
<h2>${t('Toplamlar', 'Total')}</h2><p>${t('Gerçekleşen gelir', 'Pemasukan terlaksana')}: ${posted('income')} · ${t('Gerçekleşen gider', 'Pengeluaran terlaksana')}: ${posted('expense')}</p>
<h2>${t('Bu dosyada olmayanlar', 'Yang tidak ada dalam berkas ini')}</h2><ul>${excluded().map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
</body></html>`;
}
