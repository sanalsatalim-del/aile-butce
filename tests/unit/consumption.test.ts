import { fromRow } from '../../src/fs';
import { describe, expect, it } from 'vitest';
import { cleanName, packageOf, priceStory, productOf, sumMarkets, sumProducts, toMilli, toPurchase, type StoredLine } from '../../src/lib/consumption';

let n = 0;
const line = (rawName: string, quantity: string | null, unitRaw: string | null, lineTotalMinor: number | null, more: Partial<StoredLine> = {}): StoredLine =>
  ({ id: `l${++n}`, txnId: `t${n}`, docId: 'd', lineIndex: 0, merchant: 'BİM', purchaseDate: '2026-12-10', rawName, quantity, unitRaw, unitPriceMinor: null, discountMinor: null, lineTotalMinor, productKey: null, ...more });

describe('names', () => {
  it.each([
    ['ÇENGELKÖYSALATALIKKG', 'Salatalık'], ['Salkım domates', 'Domates'], ['Domates Lüks', 'Domates'], ['Kuru domatesli baget 300 g', 'Kuru domatesli baget'],
    ['PATATES', 'Patates'], ['Açık patates', 'Patates'], ['Dondurulmuş patates 1 KG', 'Dondurulmuş patates'], ['MOR SOĞAN', 'Soğan'], ['SOĞAN HALKASI 450G', 'Soğan halkası'], ['Arpacık soğan', 'Arpacık soğan'],
    ['GÜNLÜK SÜT 1L DOST', 'Süt'], ['SÜT YAĞLI 1L TORKU', 'Süt'], ['İçim yarım yağlı süt', 'Süt'], ['SÜTLÜ ÇİKOLATA 80G BUONO', 'Sütlü çikolata buono'], ['Sütaş Krema 200 ML Yemeklik', 'Sütaş krema yemeklik'],
    ['Havuç siyah', 'Siyah havuç'], ['Havuç', 'Havuç'], ['BİBER KAPYA', 'Kapya biber'], ['Kırmızı biber kapya', 'Kapya biber'], ['Kapya Biber', 'Kapya biber'],
    ['Baldo pirinç 2,5 kg', 'Pirinç'], ['Efsane buğday unu 5 kg', 'Un'], ['HAMUR KABARTMA TOZU 10X10G', 'Hamur kabartma tozu'], ['MISIR UNU', 'Mısır unu'], ['Harras kakao 100 g', 'Harras kakao'],
    ['BUZLUÇAYŞEFTALİ 2,5L', 'Buzlu çay'], ['Buz çay şeftali 2,5 L', 'Buzlu çay'], ['Erikli su', 'Su'], ['Beypazarı su 500 ml', 'Su'], ['Çamaşır suyu', 'Çamaşır suyu'],
    ['Aynes Tereyağ 1000 GR', 'Tereyağı'], ['Tereyağı 1 kg', 'Tereyağı'], ['Tere', 'Tere'], ['ZEYTİNYAĞI SIZMA 1L', 'Zeytinyağı'], ['YUMURTA 30 LU 53-62G', 'Yumurta'], ["Yumurta 10'lu", 'Yumurta'],
    ['MAKARNA SPAGETİ 500G', 'Makarna'], ['BURGU MAKARNA 500G', 'Makarna'], ['TOST EKMEĞİ 670G', 'Tost ekmeği'], ['Nimet Tost Ekmeği 670G', 'Tost ekmeği'], ['Tost peyniri', 'Tost peyniri'], ['EKMEK TEKLİ', 'Ekmek'], ['Cabata ekmek', 'Ekmek'], ['SİMİT EKMEK', 'Simit ekmek'],
    ['ALIŞVERİŞ POŞETİ BİM', 'Poşet'], ['Sarf Baskılı Poşet', 'Poşet'], ['Çöp poşeti', 'Çöp poşeti'], ['Papia asmalı havlu', 'Papia asmalı havlu'], ["Papia kağıt havlu 3 kat 6'lı", 'Kağıt havlu'],
    ['SUPANGLE 200G', 'Supangle'], ['Supangle 200 g', 'Supangle'], ['Hindistan cevizi', 'Hindistan cevizi'], ['Türkşeker Toz Şeker 3 KG', 'Toz şeker'], ['LİMON', 'Limon'], ['Elma eko', 'Elma'], ['Ekici Kaşar 600 GR', 'Kaşar peyniri'],
    ['LAHMACUN400G4 LÜ', 'Lahmacun'], ['LAHMACUN 4 LÜ 400 G', 'Lahmacun'], ['NOODLE 10 LU 700G/750G', 'Noodle'],
  ])('%s → %s', (raw, want) => expect(productOf(raw).product).toBe(want));
  it('keeps a name that is only a size', () => expect(cleanName('500 g')).toBe('500 g'));
});

describe('quantities', () => {
  it.each([['1.25', 1250], ['0.390', 390], ['2', 2000], ['1,5', 1500], ['0', null], ['', null], [null, null], ['-1', null]])('%s → %s', (q, want) => expect(toMilli(q)).toBe(want));
  it.each([
    ['Baldo pirinç 2,5 kg', 'kg', 2500], ['HAMUR KABARTMA TOZU 10X10G', 'kg', 100], ['Eker bidon yoğurt 2000 g', 'kg', 2000], ['Süzme yoğurt 1.000 g', 'kg', 1000], ['Beypazarı su 500 ml', 'l', 500], ['LAHMACUN400G4 LÜ', 'kg', 400],
    ['YUMURTA 30 LU 53-62G', 'adet', 30000], ['YUMURTA 63-72G 15 Lİ', 'adet', 15000], ['NOODLE 10 LU 700G/750G', 'adet', 10000], ["Papia kağıt havlu 3 kat 6'lı", 'adet', 6000],
  ])('package of %s', (raw, unit, milli) => expect(packageOf(raw, null)).toEqual({ unit, milli }));
  it('no package: a container size, a plain name, YLU', () => {
    expect(packageOf('ERZAK KABI 1,7L', 'Ev ve mutfak')).toBeNull();
    expect(packageOf('Maydanoz', null)).toBeNull();
    expect(packageOf('YBWR SNL 18LN YLU', null)).toBeNull();
  });
  it('weights, packages, pieces, prices per unit', () => {
    expect(toPurchase(line('Domates', '1.250', 'KG', 11250))).toMatchObject({ unit: 'kg', milli: 1250, unitMinor: 9000 });
    expect(toPurchase(line('Baldo pirinç 2,5 kg', '2', 'AD', 40000))).toMatchObject({ unit: 'kg', milli: 5000, unitMinor: 8000 });
    expect(toPurchase(line('YUMURTA 30 LU 53-62G', '1', 'AD', 15000))).toMatchObject({ unit: 'adet', milli: 30000, unitMinor: 500 });
    expect(toPurchase(line('Gofret Fındıklı 32G T', '5', null, 3750))).toMatchObject({ unit: 'kg', milli: 160 });
    expect(toPurchase(line('Pil', '500', 'gr', 1000))).toMatchObject({ unit: 'kg', milli: 500 });
  });
  it('a weight that was not read comes from price and amount, and nothing else is made up', () => {
    expect(toPurchase(line('Armut Ankara', null, 'KG', 7500, { unitPriceMinor: 6000 }))).toMatchObject({ unit: 'kg', milli: 1250, unitMinor: 6000 });
    expect(toPurchase(line('Ekmek', null, null, 4000))).toMatchObject({ unit: null, milli: null, unitMinor: null });
    expect(toPurchase(line('Beyaz peynir 600 g', null, null, 22500))).toMatchObject({ milli: null });
    expect(toPurchase(line('X', '1', 'demet', 100))).toMatchObject({ milli: null, unit: null });
  });
});

it('a row whose empty columns are missing, as the records hand it out', () => {
  const bare = fromRow<StoredLine>({ id: 'x', txn_id: 't', doc_id: 'd', line_index: 0, merchant: null, purchase_date: '2026-12-10', raw_name: 'Ekmek', quantity: null, unit_raw: null, unit_price_minor: null, discount_minor: null, line_total_minor: null, product_key: null });
  expect('quantity' in bare).toBe(false);
  expect(toPurchase(bare)).toMatchObject({ product: 'Ekmek', market: '', category: null, unit: null, milli: null, totalMinor: null, unitMinor: null });
});

describe('sums and prices', () => {
  const list = [
    line('Domates', '1.5', 'KG', 15000, { purchaseDate: '2026-12-01', txnId: 'a' }), line('Domates', '0.5', 'KG', 5000, { purchaseDate: '2026-12-01', txnId: 'a' }),
    line('DOMATES', '2', 'KG', 24000, { purchaseDate: '2026-12-10' }), line('Salkım domates', '1', 'KG', 9000, { purchaseDate: '2026-12-11', merchant: 'ŞİRİN' }),
    line('Domates', '1', 'AD', 9900, { purchaseDate: '2026-12-12' }), line('Domates', null, null, 1000, { purchaseDate: '2026-12-13' }),
  ].map(toPurchase);
  it('adds like with like', () => {
    expect(sumProducts(list)).toEqual([{ key: 'domates', product: 'Domates', category: null, amounts: { kg: 5000, adet: 1000 }, times: 5, unknown: 1, totalMinor: 63900 }]);
  });
  it('compares the same product in the same shop only', () => {
    const s = priceStory(list.filter((p) => p.market === 'BİM'))!;
    expect(s).toMatchObject({ unit: 'kg', change: 200 });
    expect(s.last.unitMinor).toBe(12000);
    const all = priceStory(list)!;
    expect(all.points.length).toBe(4);
    expect(all).toMatchObject({ before: null, change: null });
    expect(all.cheapest.market).toBe('ŞİRİN');
    expect(priceStory([toPurchase(line('Ekmek', null, null, 4000))])).toBeNull();
  });
  it('shops: one line per shop whatever the letters', () => {
    expect(sumMarkets([{ merchant: 'Şirin', amountMinor: 100 }, { merchant: 'ŞİRİN', amountMinor: 200 }, { merchant: 'ŞİRİN', amountMinor: 1 }, { merchant: '', amountMinor: 5 }, { merchant: 'BİM', amountMinor: 50 }]))
      .toEqual([{ key: 'sirin', market: 'ŞİRİN', times: 3, totalMinor: 301 }, { key: 'bim', market: 'BİM', times: 1, totalMinor: 50 }]);
  });
});
