// Receipts read by the ChatGPT app on the user's own phone: the app hands out the instruction,
// the user brings the answer back as CSV. Same rules as the server reader: amounts are converted here, never by the
// model; what cannot be read stays empty and flagged; nothing is saved before the user approves the draft.
import { receiptFromAi, type AiReceipt, type ReceiptDraft } from './documents';
import { fold } from './text';
import { matchProductCategory, PRODUCT_CATEGORIES } from './products';
import { t } from './lang';

const COLUMNS = ['fis_no', 'tarih', 'market', 'para_birimi', 'fis_toplami', 'fis_indirimi', 'urun', 'miktar', 'birim', 'birim_fiyat', 'indirim', 'tutar', 'kategori', 'emin_degil'] as const;
type Column = (typeof COLUMNS)[number];

/** Other headings an AI app may write for the same column, folded and without punctuation. */
const ALIASES: Record<Column, string[]> = {
  fis_no: ['fisno', 'fis', 'fisnumarasi', 'fiskimligi'],
  tarih: ['tarih', 'date', 'tanggal'],
  market: ['market', 'isyeri', 'magaza', 'merchant', 'store', 'toko'],
  para_birimi: ['parabirimi', 'currency', 'matauang'],
  fis_toplami: ['fistoplami', 'geneltoplam', 'toplam', 'total', 'totalstruk'],
  fis_indirimi: ['fisindirimi', 'genelindirim'],
  urun: ['urun', 'urunadi', 'product', 'productname', 'item', 'produk', 'namaproduk'],
  miktar: ['miktar', 'adet', 'quantity', 'qty', 'kuantitas'],
  birim: ['birim', 'unit', 'satuan'],
  birim_fiyat: ['birimfiyat', 'birimfiyati', 'unitprice', 'hargasatuan'],
  indirim: ['indirim', 'satirindirimi', 'discount', 'diskon'],
  tutar: ['tutar', 'satirtoplami', 'satirtutari', 'linetotal', 'amount', 'fiyat', 'totalbaris', 'jumlah'],
  kategori: ['kategori', 'category', 'sinif'],
  emin_degil: ['emindegil', 'uncertain', 'belirsiz'],
};
const columnOf = (cell: string): Column | undefined => {
  const k = fold(cell).replace(/[^a-z]/g, '');
  return COLUMNS.find((c) => ALIASES[c].includes(k));
};

/** What the user's AI app is asked to do. Always Turkish: the column names and categories are fixed ids. */
const PROMPT_START = 'Ekteki fiş fotoğrafını oku ve yalnızca CSV ver';
/** ChatGPT ends its answer with this, where the user is looking. No separator in it: a copy of the whole answer is still read. */
export const NEXT_STEP = 'Şimdi kopyala simgesine (iki kare) bas.';
export const receiptPrompt = () => `${PROMPT_START} (tek bir kod bloğu içinde).

İlk satır tam olarak şu olsun:
${COLUMNS.join(';')}

Kurallar:
- Her ürün ayrı bir satır. Ayraç noktalı virgül (;). Fişe ait bilgileri (fis_no, tarih, market, para_birimi, fis_toplami, fis_indirimi) her satırda tekrarla.
- fis_no: ilk fiş 1; birden fazla fiş varsa (aynı veya ayrı fotoğraflarda) 2, 3 diye devam et, hiçbirini atlama.
- tarih: YYYY-AA-GG. para_birimi: TRY, IDR, USD veya EUR.
- Tutarları fişte yazdığı gibi yaz (örnek: 1.234,56); para işareti koyma, hesap yapma.
- tutar: ürünün satır indirimi düşülmüş tutarı. indirim: o ürünün indirimi. fis_indirimi: fişin geneline yapılan indirim.
- miktar ve birim fişte yazdığı gibi (1,250 ve KG; 2 ve AD). Yazmıyorsa boş bırak.
- Okuyamadığın veya fişte olmayan alanı boş bırak; tahmin etme, toplamı tutturmak için değer uydurma. Zor okunan satırda emin_degil sütununa evet yaz.
- KDV, ara toplam, toplam, ödeme, kart ve para üstü satırları ürün değildir. Kart numarası gibi bilgileri yazma.
- kategori: yalnızca şunlardan biri: ${PRODUCT_CATEGORIES.join(', ')}.

Kod bloğundan sonra yalnızca şu cümleyi yaz, başka açıklama yazma:
${NEXT_STEP}`;

/** Cells of every row; quotes may hold the separator, "" and line breaks. */
function cells(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = '', quoted = false;
  const endRow = () => { row.push(cur.trim()); cur = ''; rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cur += c;
      else if (text[i + 1] === '"') { cur += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cur.trim()) { quoted = true; cur = ''; }
    else if (c === sep) { row.push(cur.trim()); cur = ''; }
    else if (c === '\n') endRow();
    else cur += c;
  }
  endRow();
  return rows;
}

const isoDate = (s: string | null) => {
  const m = s && /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s); // 05.12.2026
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s;
};
const isoCurrency = (s: string | null) => (s && /^(₺|TL)$/i.test(s) ? 'TRY' : s && /^RP$/i.test(s) ? 'IDR' : s === '$' ? 'USD' : s === '€' ? 'EUR' : s);
const YES = /^(evet|e|x|1|true|yes|ya)$/i;

/** Longest file or pasted answer accepted (a 400-line receipt is about 40 KB). */
export const MAX_IMPORT_CHARS = 500_000;

/**
 * The AI app's answer (a CSV, a CSV inside a code block, a pasted table, with or without sentences around it) → one
 * draft per receipt. Throws a readable message when there is no product table in it.
 */
export function receiptsFromCsv(input: string): ReceiptDraft[] {
  if (input.length > MAX_IMPORT_CHARS) throw new Error(t('Metin çok uzun.', 'Teks terlalu panjang.'));
  // The instruction itself is on the clipboard after sending: pasting it back is the easiest mistake to make.
  if (input.includes(PROMPT_START)) throw new Error(t('Bu, ChatGPT’ye giden talimat. ChatGPT’nin verdiği cevabı kopyalayıp tekrar deneyin.', 'Ini instruksi untuk ChatGPT. Salin jawaban ChatGPT lalu coba lagi.'));
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const all = text.split('\n');
  // the heading row: the first line that names a product and an amount column, whatever the separator is
  let start = -1, sep = ';', columns: (Column | undefined)[] = [];
  for (let i = 0; i < all.length && start < 0; i++) {
    for (const s of [';', '\t', '|', ',']) {
      const h = cells(all[i], s)[0].map(columnOf);
      if (h.includes('urun') && h.includes('tutar')) { start = i; sep = s; columns = h; break; }
    }
  }
  if (start < 0) throw new Error(t('Metinde ürün tablosu bulunamadı. ChatGPT’nin verdiği CSV’nin tamamını, başlık satırıyla birlikte kopyalayın.', 'Tabel produk tidak ditemukan. Salin seluruh CSV dari ChatGPT, termasuk baris judul.'));

  let body = all.slice(start + 1).join('\n');
  const fence = body.search(/^\s*```/m);
  if (fence >= 0) body = body.slice(0, fence);

  const groups = new Map<string, { ai: AiReceipt; categories: (string | null)[] }>();
  for (const row of cells(body, sep)) {
    if (row.filter(Boolean).length < 2 || row.every((c) => /^:?-*:?$/.test(c))) continue; // empty line, a sentence, a table rule
    if (row.map(columnOf).filter((c, i) => c && c === columns[i]).length > 2) continue; // heading repeated per receipt
    const get = (c: Column) => { const i = columns.indexOf(c); return (i >= 0 && row[i]?.replace(/^'(?=[=+\-@])/, '')) || null; };
    // More cells than headings: an unquoted separator shifted the row, so its figures can't be trusted.
    const shifted = row.length > columns.length && row.slice(columns.length).some(Boolean);
    const head = { date: isoDate(get('tarih')), merchant: get('market')?.slice(0, 80) ?? null, currency: isoCurrency(get('para_birimi')), total: get('fis_toplami'), discountTotal: get('fis_indirimi') };
    const key = get('fis_no') ?? JSON.stringify([head.date, head.merchant, head.total]);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { ai: { ...head, uncertainFields: [], lines: [] }, categories: [] });
    // A receipt field left empty on one row may be filled on another; two different values are shown as uncertain.
    for (const k of ['date', 'merchant', 'currency', 'total', 'discountTotal'] as const) {
      if (shifted) { if (!g.ai.uncertainFields.includes(k)) g.ai.uncertainFields.push(k); continue; }
      if (g.ai[k] === null) g.ai[k] = head[k];
      else if (head[k] !== null && head[k] !== g.ai[k] && !g.ai.uncertainFields.includes(k)) g.ai.uncertainFields.push(k);
    }
    const num = (c: Column) => (shifted ? null : get(c));
    g.ai.lines.push({ name: (get('urun') ?? '').slice(0, 200), quantity: num('miktar')?.slice(0, 20) ?? null, unit: num('birim')?.slice(0, 20) ?? null, unitPrice: num('birim_fiyat'), discount: num('indirim'), lineTotal: num('tutar'),
      uncertain: shifted || YES.test(get('emin_degil') ?? '') });
    g.categories.push(shifted ? null : matchProductCategory(get('kategori')));
  }
  if (!groups.size) throw new Error(t('Tabloda ürün satırı yok.', 'Tidak ada baris produk di tabel.'));
  return [...groups.values()].map(({ ai, categories }) => {
    const d = receiptFromAi(ai);
    return { ...d, lines: d.lines.map((l, i) => ({ ...l, category: categories[i] })) };
  });
}

/**
 * A line without a printed quantity counts as one piece (shops print only "2 AD x …" or a weight). Left alone, and so
 * marked for checking: a line that was hard to read, a weight without its number, a unit price that differs from the amount.
 */
export function countAsOne(d: ReceiptDraft): ReceiptDraft {
  return { ...d, lines: d.lines.map((l) => {
    if (l.quantity || l.uncertain || l.lineTotalMinor === null || (l.unit && !/^(ad|adet|pcs?)\.?$/i.test(l.unit))) return l;
    const price = l.lineTotalMinor + (l.discountMinor ?? 0);
    if (l.unitPriceMinor !== null && l.unitPriceMinor !== price) return l;
    return { ...l, quantity: '1', unit: l.unit || 'AD', unitPriceMinor: price };
  }) };
}
