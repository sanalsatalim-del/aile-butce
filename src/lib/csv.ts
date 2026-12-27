// CSV for Excel: UTF-8 with BOM (keeps ç, ğ, ş, ı and Indonesian text), semicolon separator and decimal comma
// (Turkish and Indonesian Excel both read that), every cell quoted.
import { saveFile } from '../phone/native';
import { normalizeUnit } from './products';
import { catLabel, t } from './lang';

const NUMBER = /^[-−]?\d+(,\d+)?$/;

/**
 * One cell. Text that Excel would run as a formula (= + - @, tab, CR) gets a leading apostrophe; plain numbers such as
 * "-7,50" stay numbers. Quotes are doubled.
 */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !NUMBER.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export const toCsv = (rows: (string | number | null)[][]) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';

/** Saves the file on this device only; nothing is uploaded. */
export function downloadCsv(name: string, rows: (string | number | null)[][]) {
  return saveFile(name, new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
}

/** hundredths → "1234,56" (no grouping, so Excel reads it as a number) */
export const csvAmount = (minor: number | null | undefined) => {
  if (minor === null || minor === undefined || !Number.isSafeInteger(minor)) return '';
  const a = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}${Math.trunc(a / 100)},${String(a % 100).padStart(2, '0')}`;
};

/** One stored product row (purchase_lines) — the fields the export needs. */
export interface ProductRow {
  docId: string;
  lineIndex: number;
  merchant: string | null;
  purchaseDate: string;
  rawName: string;
  quantity: string | null; // "1.25"
  unitRaw: string | null;
  unitPriceMinor: number | null;
  discountMinor: number | null;
  lineTotalMinor: number | null;
  category?: string | null;
}

/** Receipt-level fields from the approved document. */
export interface ReceiptHead { currency: string; totalMinor: number | null }

/**
 * Report: a title, a note that the receipt total repeats on every product row, an empty row, the header and one row
 * per product. Rows are sorted by date, receipt and line.
 */
export function productCsvRows(lines: ProductRow[], heads: Map<string, ReceiptHead>, title: string): (string | number | null)[][] {
  const sorted = [...lines].sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate) || a.docId.localeCompare(b.docId) || a.lineIndex - b.lineIndex);
  return [
    [title],
    [t('Not: "Fiş toplamı" sütunu fişin tamamının tutarıdır ve o fişin her ürün satırında tekrarlanır. Toplam harcama için bu sütunu toplamayın, her fişi bir kez sayın. "Satır toplamı" fiş geneli indirimleri içermez.',
      'Catatan: kolom "Total struk" adalah jumlah seluruh struk dan diulang di setiap baris produk struk itu. Untuk total belanja, jangan jumlahkan kolom ini, hitung setiap struk sekali saja. "Total baris" tidak memuat diskon seluruh struk.')],
    [],
    [t('Fiş kimliği', 'ID struk'), t('Tarih', 'Tanggal'), t('Market', 'Toko'), t('Para birimi', 'Mata uang'), t('Ürün adı', 'Nama produk'), t('Miktar', 'Kuantitas'), t('Birim', 'Satuan'),
      t('Birim fiyat', 'Harga satuan'), t('İndirim', 'Diskon'), t('Satır toplamı', 'Total baris'), t('Fiş toplamı (her satırda tekrarlanır)', 'Total struk (diulang di setiap baris)'), t('Kategori', 'Kategori')],
    ...sorted.map((l) => {
      const head = heads.get(l.docId);
      return [l.docId, l.purchaseDate, l.merchant ?? '', head?.currency ?? '', l.rawName, l.quantity ? l.quantity.replace('.', ',') : '',
        normalizeUnit(l.unitRaw).unit ?? l.unitRaw ?? '', csvAmount(l.unitPriceMinor), csvAmount(l.discountMinor), csvAmount(l.lineTotalMinor), csvAmount(head?.totalMinor), l.category ? catLabel(l.category) : ''];
    }),
  ];
}
