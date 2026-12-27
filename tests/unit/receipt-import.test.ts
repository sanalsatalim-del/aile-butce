import { describe, expect, it } from 'vitest';
import { receiptDiscrepancy } from '../../src/lib/documents';
import { PRODUCT_CATEGORIES, suggestProductCategory, toPurchaseLine } from '../../src/lib/products';
import { countAsOne, NEXT_STEP, receiptPrompt, receiptsFromCsv } from '../../src/lib/receipt-import';

const HEAD = 'fis_no;tarih;market;para_birimi;fis_toplami;fis_indirimi;urun;miktar;birim;birim_fiyat;indirim;tutar;kategori;emin_degil';

describe('CSV from the AI app on the phone', () => {
  it('asks for the columns and categories it can read back', () => {
    const p = receiptPrompt();
    expect(p).toContain(HEAD);
    PRODUCT_CATEGORIES.forEach((c) => expect(p).toContain(c));
    // the prompt itself, pasted back by mistake, has a heading but no product
    expect(() => receiptsFromCsv(p)).toThrow();
  });

  it('reads a code block with sentences around it: amounts, quantity, category, nothing invented', () => {
    const [d, ...rest] = receiptsFromCsv(`İşte CSV:\n\n\`\`\`csv\n${HEAD}
1;2026-12-05;Şok Market;TRY;192,25;5,00;DOMATES;1,250;KG;40,00;;50,00;MEYVE VE SEBZE;
1;2026-12-05;Şok Market;TRY;192,25;5,00;"ÇAMAŞIR SUYU; 1 L";1;AD;30,00;7,50;22,50;Temizlik;
1;2026-12-05;Şok Market;TRY;192,25;5,00;ÜRE GÜBRE;;;;;1O4,75;Uydurma;evet
\`\`\`\nBaşka fiş var mı?`);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ merchant: 'Şok Market', date: '2026-12-05', currency: 'TRY', totalMinor: 19_225, discountTotalMinor: 500, uncertainFields: [] });
    expect(d.lines[0]).toMatchObject({ rawName: 'DOMATES', quantity: '1,250', unit: 'KG', unitPriceMinor: 4_000, lineTotalMinor: 5_000, category: 'Meyve ve sebze', uncertain: false });
    expect(d.lines[1]).toMatchObject({ rawName: 'ÇAMAŞIR SUYU; 1 L', discountMinor: 750, lineTotalMinor: 2_250, uncertain: false });
    expect(d.lines[2]).toMatchObject({ quantity: null, lineTotalMinor: null, category: null, uncertain: true }); // a misread and an unknown category stay empty
    expect(receiptDiscrepancy(d).ok).toBe(false);
  });

  it('ignores the closing sentence, copied with the code block or without its marks', () => {
    const row = '1;2026-12-05;A;TRY;10,00;;SÜT;1;AD;;;10,00;;';
    for (const s of [`\`\`\`csv\n${HEAD}\n${row}\n\`\`\`\n\n${NEXT_STEP}`, `${HEAD}\n${row}\n\n${NEXT_STEP}`]) {
      const [d, ...rest] = receiptsFromCsv(s);
      expect(rest).toEqual([]);
      expect(d).toMatchObject({ totalMinor: 1_000, uncertainFields: [] });
      expect(d.lines).toHaveLength(1);
    }
  });

  it('splits several receipts and flags fields that disagree between rows', () => {
    const ds = receiptsFromCsv(`${HEAD}\n1;05.12.2026;A;TL;10,00;;SÜT;1;AD;10,00;;10,00;;\n2;2026-12-06;B;Rp;25.000;;TEH;1;AD;25.000;;25.000;;\n1;05.12.2026;A;TL;12,00;;EKMEK;;;;;2,00;;`);
    expect(ds.map((d) => [d.merchant, d.date, d.currency, d.lines.length])).toEqual([['A', '2026-12-05', 'TRY', 2], ['B', '2026-12-06', 'IDR', 1]]);
    expect(ds[0].uncertainFields).toEqual(['total']);
    expect(ds[1].totalMinor).toBe(2_500_000);
  });

  it('accepts pasted tables: tabs, Markdown and commas', () => {
    const tab = receiptsFromCsv('Tarih\tMarket\tÜrün adı\tTutar\n2026-12-05\tA\tSÜT\t10,00\n');
    const md = receiptsFromCsv('| Tarih | Market | Ürün | Tutar |\n|---|:--|---|---|\n| 2026-12-05 | A | SÜT | 10,00 |\n');
    const comma = receiptsFromCsv('Tarih,Market,Ürün,Tutar\n2026-12-05,A,SÜT,"10,00"\n');
    for (const [d] of [tab, md, comma]) expect(d).toMatchObject({ date: '2026-12-05', merchant: 'A', lines: [{ rawName: 'SÜT', lineTotalMinor: 1_000 }] });
  });

  it('a row shifted by an unquoted separator keeps no figures', () => {
    const [d] = receiptsFromCsv('Tarih,Market,Ürün,Tutar\n2026-12-05,A,SÜT,10,00\n');
    expect(d.lines[0]).toMatchObject({ rawName: 'SÜT', lineTotalMinor: null, uncertain: true });
  });

  it('says so when there is no table or no product', () => {
    expect(() => receiptsFromCsv('Fişi okuyamadım.')).toThrow(/bulunamadı/);
    expect(() => receiptsFromCsv(HEAD)).toThrow(/ürün satırı yok/);
  });
});

describe('product categories', () => {
  it.each([
    ['DOMATES KG', 'Meyve ve sebze'], ['DOMATES SALÇASI', 'Temel gıda'], ['ÇAMAŞIR SUYU 1L', 'Temizlik'], ['ERİKLİ SU 5 L', 'İçecek'], ['SUCUK', 'Et, tavuk ve balık'],
    ['ZEYTİNYAĞI 1 L', 'Temel gıda'], ['YEŞİL ZEYTİN', 'Süt ve kahvaltılık'], ['KREM PEYNİR', 'Süt ve kahvaltılık'], ['ÜRE GÜBRE 46%', 'Tarım girdisi'], ['EKMEK', 'Ekmek ve unlu mamul'],
    ['KEDİ MAMASI', 'Evcil hayvan'], ['ETİ BİSKÜVİ', 'Atıştırmalık'], ['XYZ 123', null],
  ])('%s → %s', (name, want) => expect(suggestProductCategory(name)).toBe(want));

  it('is stored with the product row; a cleared one is stored as none', () => {
    const l = { rawName: 'SÜT', quantity: '1', unit: 'AD', unitPriceMinor: null, discountMinor: null, lineTotalMinor: 1 };
    expect(toPurchaseLine({ ...l, category: 'İçecek' }).productKey).toBe('İçecek');
    expect(toPurchaseLine({ ...l, category: '' }).productKey).toBeNull();
  });

  it('a line without a printed quantity counts as one piece, except where something is unclear', () => {
    const row = (r: string) => `1;2026-12-20;BİM;TRY;900,00;;${r}`;
    const [d] = receiptsFromCsv([HEAD, row('SUCUK;;;;;300,00;;'), row('PEYNİR;;;;10,00;90,00;;'), row('LİMON;1,595;KG;39,00;;62,21;;'),
      row('BULANIK;;;;;30,00;;evet'), row('ELMA;;KG;;;40,00;;'), row('PİL;;;39,00;;78,00;;'), row('TUTARSIZ;;;;;;;')].join('\n'));
    expect(countAsOne(d).lines.map((l) => [l.quantity, l.unit, l.unitPriceMinor])).toEqual([
      ['1', 'AD', 30_000], ['1', 'AD', 10_000], ['1,595', 'KG', 3_900], [null, null, null], [null, 'KG', null], [null, null, 3_900], [null, null, null]]);
  });
});
