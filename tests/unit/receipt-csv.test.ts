import { describe, expect, it } from 'vitest';
import { csvCell, productCsvRows, toCsv, type ProductRow } from '../../src/lib/csv';
import { missingFields, parseReceiptAmount, receiptCurrency, receiptDiscrepancy, type ReceiptDraft } from '../../src/lib/documents';
import { setLang } from '../../src/lib/lang';
import { currencySymbol } from '../../src/lib/money';

describe('receipt amounts', () => {
  it('reads amounts as printed, per currency, and never guesses', () => {
    expect(parseReceiptAmount('1.234,56', 'TRY')).toBe(123_456);
    expect(parseReceiptAmount('₺ 40,00', 'TRY')).toBe(4_000);
    expect(parseReceiptAmount('Rp 25.000', 'IDR')).toBe(2_500_000);
    expect(parseReceiptAmount('$1,234.56', 'USD')).toBe(123_456);
    expect(parseReceiptAmount('-7,50', 'TRY')).toBe(-750);
    expect(parseReceiptAmount('1,887.44', 'TRY')).toBe(188_744); // one reading only
    expect(parseReceiptAmount('1,887', 'TRY')).toBeNull(); // 1887 or 1,887: not guessed
    expect(parseReceiptAmount('1.2,34', 'TRY')).toBeNull(); // malformed → flagged
    expect(parseReceiptAmount(null, 'TRY')).toBeNull();
  });

  it('flags an unreadable currency; receipts saved before currencies are TRY', () => {
    const d: ReceiptDraft = { type: 'receipt', merchant: 'A', date: '2026-12-07', currency: null, totalMinor: 100, discountTotalMinor: null, lines: [], uncertainFields: [] };
    expect(missingFields(d)).toContain('currency');
    expect(receiptCurrency({})).toBe('TRY');
    expect(receiptCurrency({ currency: 'IDR' })).toBe('IDR');
  });

  it('a discounted line and a receipt discount add up to the printed total', () => {
    const d: ReceiptDraft = { type: 'receipt', merchant: 'A', date: '2026-12-07', currency: 'TRY', totalMinor: 18_750, discountTotalMinor: 500, uncertainFields: [], lines: [
      { rawName: 'DOMATES', quantity: '1,250', unit: 'KG', unitPriceMinor: 4_000, discountMinor: null, lineTotalMinor: 5_000 },
      { rawName: 'EKMEK', quantity: '2', unit: 'AD', unitPriceMinor: 1_500, discountMinor: null, lineTotalMinor: 3_000 },
      { rawName: 'ÇAMAŞIR SUYU', quantity: '1', unit: 'AD', unitPriceMinor: 3_000, discountMinor: 750, lineTotalMinor: 2_250 },
      { rawName: 'ÜRE', quantity: null, unit: null, unitPriceMinor: null, discountMinor: null, lineTotalMinor: 9_000 },
    ] };
    expect(receiptDiscrepancy(d)).toMatchObject({ linesSumMinor: 18_750, diffMinor: 0, ok: true });
  });
});

describe('product CSV', () => {
  it('neutralises formulas but keeps numbers numeric', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+90 555')).toBe(`"'+90 555"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('-cmd')).toBe(`"'-cmd"`);
    expect(csvCell('-7,50')).toBe('"-7,50"');
    expect(csvCell('12,50')).toBe('"12,50"');
    expect(csvCell(null)).toBe('""');
  });

  it('one row per product, receipt total repeated and said so, Turkish and Indonesian text kept', () => {
    setLang('tr');
    const lines: ProductRow[] = [
      { docId: 'B2', lineIndex: 0, merchant: 'Toko Sumber Rejeki', purchaseDate: '2026-12-02', rawName: 'Beras Pandan Wangi', quantity: '5', unitRaw: 'KG', unitPriceMinor: 1_500_000, discountMinor: null, lineTotalMinor: 7_500_000 },
      { docId: 'A1', lineIndex: 1, merchant: 'Şok Market', purchaseDate: '2026-12-01', rawName: 'ÇAMAŞIR SUYU', quantity: '1', unitRaw: 'AD', unitPriceMinor: 3_000, discountMinor: 750, lineTotalMinor: 2_250 },
      { docId: 'A1', lineIndex: 0, merchant: 'Şok Market', purchaseDate: '2026-12-01', rawName: '=1+1 DOMATES', quantity: '1.25', unitRaw: 'KG', unitPriceMinor: 4_000, discountMinor: null, lineTotalMinor: 5_000 },
    ];
    const heads = new Map([['A1', { currency: 'TRY', totalMinor: 7_250 }], ['B2', { currency: 'IDR', totalMinor: 7_500_000 }]]);
    const rows = productCsvRows(lines, heads, 'Rapor');
    expect(rows[1][0]).toMatch(/her ürün satırında tekrarlanır/);
    expect(rows[3]).toHaveLength(12);
    expect(rows[3][10]).toMatch(/tekrarlanır/);
    const body = rows.slice(4);
    expect(body.map((r) => [r[0], r[4]])).toEqual([['A1', '=1+1 DOMATES'], ['A1', 'ÇAMAŞIR SUYU'], ['B2', 'Beras Pandan Wangi']]);
    expect(body[0].slice(5)).toEqual(['1,25', 'kg', '40,00', '', '50,00', '72,50', '']); // fractional quantity
    expect(body[1].slice(7)).toEqual(['30,00', '7,50', '22,50', '72,50', '']); // discounted line, total repeated
    expect(body[2][3]).toBe('IDR');

    const csv = toCsv(rows);
    expect(csv.startsWith('﻿')).toBe(true); // UTF-8 BOM: Excel keeps ş, ç, ı
    expect(csv).toContain(`"'=1+1 DOMATES"`);
    expect(csv).toContain('"Şok Market"');
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(new TextEncoder().encode(csv))).toBe(csv);
  });

  it('headers follow the language', () => {
    setLang('id');
    expect(productCsvRows([], new Map(), 'x')[3][0]).toBe('ID struk');
    setLang('tr');
  });
});

describe('receipt currency in the review form', () => {
  it('labels amount fields with the receipt currency, not always ₺', () => {
    expect(currencySymbol('TRY')).toBe('₺');
    expect(currencySymbol('USD')).toBe('$');
    expect(currencySymbol('IDR')).toBe('Rp');
    expect(currencySymbol('XYZ1')).toBe('XYZ1'); // not an ISO code
  });
});
