import { describe, expect, it } from 'vitest';
import { receiptDiscrepancy, receiptFromAi, type AiReceipt } from '../../src/lib/documents';
import { productCsvRows, toCsv } from '../../src/lib/csv';

// The reading model returns values exactly as printed; receiptFromAi converts and checks them (synthetic receipts).
const line = (name: string, quantity: string | null, unit: string | null, unitPrice: string | null, lineTotal: string | null, discount: string | null = null) =>
  ({ name, quantity, unit, unitPrice, discount, lineTotal, uncertain: false });
const receipt = (lines: AiReceipt['lines'], total: string | null, more: Partial<AiReceipt> = {}): AiReceipt =>
  ({ merchant: 'ÖRNEK MARKET', date: '2026-12-07', currency: 'TRY', total, discountTotal: null, lines, uncertainFields: [], ...more });

describe('receiptFromAi', () => {
  it('converts printed amounts; fractional kg, a line discount and repeated identical lines are kept as printed', () => {
    const d = receiptFromAi(receipt([
      line('HAVUÇ', '0,705', 'KG', '39,00', '27,50'),
      line('ŞİLOR BADEM', '0,734', 'KG', '134,90', '99,02'),
      line('ÇAMAŞIR SUYU', '1', 'AD', '30,00', '22,50', '7,50'),
      line("MUM 5'Lİ", '1', 'AD', '24,90', '24,90'),
      line("MUM 5'Lİ", '1', 'AD', '24,90', '24,90'),
    ], '198,82'));
    expect(d.lines.map((l) => [l.rawName, l.quantity, l.unit, l.unitPriceMinor, l.discountMinor, l.lineTotalMinor, l.uncertain])).toEqual([
      ['HAVUÇ', '0,705', 'KG', 3900, null, 2750, false],
      ['ŞİLOR BADEM', '0,734', 'KG', 13490, null, 9902, false],
      ['ÇAMAŞIR SUYU', '1', 'AD', 3000, 750, 2250, false],
      ["MUM 5'Lİ", '1', 'AD', 2490, null, 2490, false],
      ["MUM 5'Lİ", '1', 'AD', 2490, null, 2490, false],
    ]);
    expect(d).toMatchObject({ totalMinor: 19882, currency: 'TRY', date: '2026-12-07', uncertainFields: [] });
    expect(receiptDiscrepancy(d)).toMatchObject({ ok: true, diffMinor: 0 });
  });

  it('an unparsable printed value becomes empty and flagged; nothing is filled in', () => {
    const d = receiptFromAi(receipt([line('SÜT', 'iki', 'AD', '1O,0O', 'x')], 'yüz', { date: '31.02.2026', currency: 'TL' }));
    expect(d.lines[0]).toMatchObject({ quantity: null, unitPriceMinor: null, lineTotalMinor: null, uncertain: true });
    expect(d).toMatchObject({ totalMinor: null, date: null, currency: null });
    expect(d.uncertainFields).toEqual(expect.arrayContaining(['total', 'date']));
  });

  it('flags a line whose quantity × unit price is not its amount (before or after its discount)', () => {
    const d = receiptFromAi(receipt([line('PEYNİR', '2', 'AD', '50,00', '90,00'), line('EKMEK', '2', 'AD', '15,00', '25,00', '5,00')], '115,00'));
    expect(d.lines.map((l) => l.uncertain)).toEqual([true, false]);
  });

  it('a total that the lines do not add up to shows the difference instead of being adjusted', () => {
    const d = receiptFromAi(receipt([line('SU', null, null, null, '5,00'), line('EKMEK', null, null, null, null)], '20,00'));
    expect(d.totalMinor).toBe(2000);
    expect(receiptDiscrepancy(d)).toMatchObject({ ok: false, linesSumMinor: 500, diffMinor: 1500, missingLineTotals: 1 });
  });

  it('dollar receipts swap the separators; IDR keeps whole rupiah', () => {
    expect(receiptFromAi(receipt([line('MILK', '1', 'PCS', '1,234.50', '1,234.50')], '1,234.50', { currency: 'usd' })).totalMinor).toBe(123450);
    expect(receiptFromAi(receipt([line('AQUA', '2', 'PCS', '3.500', '7.000')], '7.000', { currency: 'IDR' })).lines[0]).toMatchObject({ unitPriceMinor: 350000, lineTotalMinor: 700000, uncertain: false });
  });

  it('→ CSV: Turkish letters, fractional kg and repeated lines survive', () => {
    const d = receiptFromAi(receipt([line('ŞİLOR BADEM', '0,734', 'KG', '134,90', '99,02'), line("MUM 5'Lİ", '1', 'AD', '24,90', '24,90'), line("MUM 5'Lİ", '1', 'AD', '24,90', '24,90')], '148,82'));
    const rows = d.lines.map((l, i) => ({ docId: 'D1', lineIndex: i, merchant: d.merchant, purchaseDate: d.date!, rawName: l.rawName, quantity: l.quantity, unitRaw: l.unit,
      unitPriceMinor: l.unitPriceMinor, discountMinor: l.discountMinor, lineTotalMinor: l.lineTotalMinor }));
    const lines = toCsv(productCsvRows(rows, new Map([['D1', { currency: 'TRY', totalMinor: d.totalMinor }]]), 'Aile Bütçe')).split('\r\n');
    expect(lines[4]).toContain('"ŞİLOR BADEM";"0,734"');
    expect(lines[5]).toBe(lines[6]);
    expect(lines[5]).toContain(`"MUM 5'Lİ";"1"`);
  });
});
