// What was bought, how much of it, where and at what price, worked out from the stored product rows.
// Pure. Quantities are integers in thousandths of the base unit (g, ml, 1/1000 piece); amounts are kuruş.
// Never guesses: a row without a readable quantity counts for its amount and its number of purchases only.
import { fold } from './text';
import { matchProductCategory, normalizeUnit, type BaseUnit } from './products';
import { divRound, sumMinor, toMinor } from './money';

/** A row as fromRow() hands it out: a column that is null in the table is missing here. */
export interface StoredLine {
  id: string; txnId?: string | null; docId: string; lineIndex: number; merchant?: string | null; purchaseDate: string; rawName: string;
  quantity?: string | null; unitRaw?: string | null; unitPriceMinor?: number | null; discountMinor?: number | null; lineTotalMinor?: number | null; productKey?: string | null;
}

export interface Purchase {
  id: string; txnId: string | null; date: string; market: string; marketKey: string; raw: string;
  /** Name that spellings and brands of the same thing share, and its comparison key. */
  product: string; key: string;
  category: string | null;
  unit: BaseUnit | null; milli: number | null;
  totalMinor: number | null;
  /** Paid per kg, litre or piece, discount included. */
  unitMinor: number | null;
}

// ---------- names ----------
/** Folded, digits kept, punctuation gone. */
const plain = (s: string) => fold(s).replace(/[^a-z0-9%]+/g, ' ').trim();
/** The printed name without package size, piece count and unit: "SUPANGLE 200G" and "Supangle 200 g" are one product. */
export function cleanName(raw: string): string {
  const s = raw.replace(/\d+(?:[.,]\d+)?\s*[x×]\s*\d+(?:[.,]\d+)?\s*(?:kg|gr|g|ml|cl|lt|l)(?!\p{L})/giu, ' ')
    .replace(/(?:\d+(?:[.,]\d+)?\s*[-/]\s*)?\d+(?:[.,]\d+)?\s*(?:kg|gram|gr|g|ml|cl|litre|lt|l)(?!\p{L})(?:\s*\/)?/giu, ' ')
    .replace(/\d+\s*['’]?\s*l[iıuü](?!\p{L})/giu, ' ').replace(/(?<=\s)(?:kg|ad|adet)\.?\s*$/iu, ' ')
    .replace(/[\s.,/*'’-]+$/u, '').replace(/\s+/g, ' ').trim() || raw.trim();
  const low = s.toLocaleLowerCase('tr-TR');
  return low.charAt(0).toLocaleUpperCase('tr-TR') + low.slice(1);
}

/**
 * Everyday products whose receipts write brand and variety around the name. Tried in order on the folded name; what is
 * made OF something stands before the thing itself ("domates salçası", "patates cipsi"). Not listed = its own cleaned name.
 * Spaces are optional (shops print "ÇENGELKÖYSALATALIKKG"); `\b` marks short words that begin or end others.
 */
const PRODUCTS: [string, RegExp][] = ([
  ['Poşet', 'poseti?\\b(?<!cop poseti)'],
  ['Domates salçası', 'domates ?salca'], ['Biber salçası', 'biber ?salca'], ['Ketçap', 'ketcap'], ['Cips', '\\bcips'],
  ['Buzlu çay', 'buz(lu)? ?cay|ice ?tea'], ['Maden suyu', 'maden ?suyu|\\bsoda\\b'], ['Meyve suyu', 'meyve ?suyu'], ['Ayran', '\\bayran'],
  ['Tost ekmeği', 'tost ?ekme'], ['Simit ekmek', 'simit ?ekme'], ['Tandır ekmeği', 'tandir ?ekme'], ['Galeta unu', 'galeta'], ['Ekmek', '\\bekme[kg]'],
  ['Mısır unu', 'misir ?unu'], ['Un', '\\bunu?\\b'],
  ['Kuru domates', 'kuru(tulmus)? ?domates\\b'], ['Domates', '^(?!.*(kuru|domatesli|rende|sos|corba|konserve)).*domates'],
  ['Kapya biber', 'kapya'], ['Sivri biber', 'sivri ?biber'], ['Çarliston biber', 'carliston'], ['Dolmalık biber', 'dolma(lik)? ?biber'], ['Köy biberi', 'koy ?biber'],
  ['Salatalık', 'salatalik|hiyar'],
  ['Patates', '^(?!.*(dondurulmus|donuk|kizart|patatesli|pure|unu|nisasta)).*\\bpatates'],
  ['Arpacık soğan', 'arpacik'], ['Taze soğan', '(taze|yesil) ?sogan'], ['Soğan', '^(?!.*(halka|soganli|kizar|toz)).*\\bsogan'],
  ['Sarımsak', '^(?!.*(sarimsakli|toz)).*\\bsarimsak'], ['Siyah havuç', '(siyah ?havuc|havuc ?siyah)'], ['Havuç', '^(?!.*havuclu).*\\bhavuc'],
  ['Balkabağı', 'bal ?kabagi'], ['Kabak', '^(?!.*cekirde).*\\bkabak'], ['Patlıcan', '\\bpatlican'], ['Ispanak', '^(?!.*ispanakli).*\\bispanak'],
  ['Maydanoz', '\\bmaydanoz'], ['Dereotu', '\\bdere ?otu'], ['Marul', '\\bmarul'], ['Brokoli', '\\bbrokoli'], ['Mantar', '^(?!.*(mantarli|corba)).*\\bmantar'],
  ['Limon', '^(?!.*(limonlu|limonata|suyu|sos|tuzu|kolonya)).*\\blimon'], ['Portakal', '^(?!.*(portakalli|suyu)).*\\bportakal'], ['Mandalina', '\\bmandalina'],
  ['Elma', '^(?!.*(elmali|suyu|sirke|cips)).*\\belma'], ['Armut', '\\barmut'], ['Muz', '^(?!.*muzlu).*\\bmuz\\b'], ['Üzüm', '^(?!.*(kuru|uzumlu|suyu)).*\\buzum'], ['Kivi', '\\bkivi\\b'], ['Karpuz', '\\bkarpuz'],
  ['Yumurta', '\\byumurta(?!li)'],
  ['Tereyağı', '\\btere ?yag(?!li)'], ['Zeytinyağı', '\\bzeytin ?yag(?!li)'], ['Ayçiçek yağı', '\\bay ?cicek.*yag'],
  ['Krem peynir', 'krem ?peynir'], ['Tost peyniri', 'tost ?peynir'], ['Beyaz peynir', 'beyaz ?peynir'], ['Kaşar peyniri', '^(?!.*kasarli).*\\bkasar'], ['Yoğurt', '^(?!.*(yogurtlu|corba)).*\\byogurt'],
  ['Süt', '^(?!.*(kahve|cikolata|cilek|muz|kakao|misir|tatli|tozu|krema)).*\\bsut\\b'],
  ['Pirinç', '^(?!.*(unu|patla)).*\\bpirinc'], ['Bulgur', '\\bbulgur'], ['Makarna', '\\bmakarna|spag(h)?et|\\bnuh .*burgu'], ['Erişte', '\\beriste'],
  ['Kırmızı mercimek', 'kirmizi ?mercimek'], ['Yeşil mercimek', 'yesil ?mercimek'], ['Nohut', '\\bnohut'], ['Kuru fasulye', 'kuru ?fasulye'],
  ['Toz şeker', '(toz|kristal) ?seker\\b'], ['Küp şeker', 'kup ?seker'],
  ['Kıyma', '\\bkiyma(?!li)'], ['Piliç bonfile', '(pilic|tavuk) ?bonfile'], ['Piliç baget', '(pilic|tavuk) ?baget'],
  ['Su', '^(?!.*(maden|meyve|camasir|limon|gul|tursu)).*\\bsu\\b'],
  ['Kağıt havlu', 'kagit ?havlu'], ['Tuvalet kağıdı', 'tuvalet ?kagi'],
] as [string, string][]).map(([n, r]) => [n, new RegExp(r)]);

export function productOf(raw: string): { product: string; key: string } {
  const clean = cleanName(raw), name = plain(clean);
  const product = PRODUCTS.find(([, re]) => re.test(name))?.[0] ?? clean;
  return { product, key: plain(product) || raw };
}

// ---------- quantities ----------
/** "1.25" → 1250; null when it is not a positive plain number. */
export function toMilli(q: string | null | undefined): number | null {
  const m = typeof q !== 'string' ? null : /^(\d{1,9})(?:\.(\d+))?$/.exec(q.trim().replace(',', '.'));
  if (!m) return null;
  const n = Number(divRound(BigInt(m[1] + (m[2] ?? '').slice(0, 9).padEnd(9, '0')), 1_000_000n));
  return n > 0 ? n : null;
}

/** Net content printed in the name, per package: "2,5 kg" → 2500 g, "10X10G" → 100 g, "30 LU" → 30 pieces. */
export function packageOf(raw: string, category: string | null): { unit: BaseUnit; milli: number } | null {
  const s = fold(raw);
  const eggs = /yumurta/.test(s);
  // a bowl of 1,7 l or a bin bag's size is not something consumed by the litre
  const weighs = !eggs && !['Ev ve mutfak', 'Giyim', 'Sağlık', 'Diğer'].includes(category ?? '');
  const num = (x: string, small: boolean) => toMilli(small && /^\d{1,3}\.\d{3}$/.test(x) ? x.replace('.', '') : x);
  if (weighs) {
    const hits = [...s.matchAll(/(?<![\d.,/-])(?:(\d{1,3})\s*[x×*]\s*)?(\d+(?:[.,]\d+)?)\s*(kg|gram|gr|g|ml|cl|litre|lt|l)(?![a-z])(?!\s*[/-]\s*\d)/g)];
    if (hits.length === 1) {
      const [, times, n, u] = hits[0];
      const { base, factor } = normalizeUnit(u);
      const small = factor !== '1', v = num(n, small);
      const milli = v && Math.round(v * Number(factor) * Number(times ?? 1));
      if (base && milli && milli <= 50_000) return { unit: base, milli };
    }
  }
  const pack = /(?<![\d.,])(\d{1,3})\s*['’]?\s*l[iu](?![a-z])/.exec(s);
  const n = pack ? Number(pack[1]) : 0;
  return n > 1 && n <= 500 ? { unit: 'adet', milli: n * 1000 } : null;
}

export function toPurchase(l: StoredLine): Purchase {
  const { base, factor } = normalizeUnit(l.unitRaw ?? null);
  const category = matchProductCategory(l.productKey) ?? l.productKey ?? null;
  const total = Number.isSafeInteger(l.lineTotalMinor) ? l.lineTotalMinor! : null;
  let unit: BaseUnit | null = base, milli: number | null = null;
  const q = toMilli(l.quantity);
  if (q && base && factor) milli = Math.round(q * Number(factor)) || null;
  else if (q && !l.unitRaw && q % 1000 === 0) { unit = 'adet'; milli = q; } // "5" beside a price: five pieces
  // The scale's number was not read, but price per kg and amount were: their ratio is the weight.
  else if (!q && base && base !== 'adet' && factor === '1' && total && l.unitPriceMinor && l.unitPriceMinor > 0) milli = Number(divRound(BigInt(total + (l.discountMinor ?? 0)) * 1000n, BigInt(l.unitPriceMinor)));
  if (milli && unit === 'adet') {
    const p = packageOf(l.rawName, category);
    if (p) { unit = p.unit; milli = Math.round((milli * p.milli) / 1000); }
  }
  if (!milli) unit = null;
  const market = (l.merchant ?? '').trim();
  return {
    id: l.id, txnId: l.txnId ?? null, date: l.purchaseDate, market, marketKey: plain(market), raw: l.rawName, ...productOf(l.rawName), category, unit, milli, totalMinor: total,
    unitMinor: milli && total && total > 0 ? toMinor(divRound(BigInt(total) * 1000n, BigInt(milli))) : null,
  };
}

// ---------- sums ----------
export type Amounts = Partial<Record<BaseUnit, number>>;
export interface ProductSum { key: string; product: string; category: string | null; amounts: Amounts; times: number; unknown: number; totalMinor: number }

/** The spelling used most often (the later one on a tie). */
export function usual(names: string[]): string {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].reduce((a, b) => (b[1] >= a[1] ? b : a), ['', 0] as [string, number])[0];
}
const groupBy = <T>(items: T[], key: (x: T) => string) => {
  const g = new Map<string, T[]>();
  for (const x of items) { const k = key(x), l = g.get(k); if (l) l.push(x); else g.set(k, [x]); }
  return g;
};
export const amountsOf = (list: Purchase[]): Amounts => {
  const a: Amounts = {};
  for (const p of list) if (p.unit && p.milli) a[p.unit] = (a[p.unit] ?? 0) + p.milli; // kg and pieces are never added together
  return a;
};
/** Dearest first. `times`: shopping trips, not rows (the same thing on two rows of one receipt is one purchase). */
export function sumProducts(list: Purchase[]): ProductSum[] {
  return [...groupBy(list, (p) => p.key)].map(([key, ps]) => ({
    key, product: usual(ps.map((p) => p.product)), category: usual(ps.map((p) => p.category ?? '')) || null, amounts: amountsOf(ps),
    times: new Set(ps.map((p) => p.txnId ?? p.id)).size, unknown: ps.filter((p) => !p.milli).length, totalMinor: sumMinor(ps.map((p) => p.totalMinor ?? 0)),
  })).sort((a, b) => b.totalMinor - a.totalMinor || a.product.localeCompare(b.product, 'tr'));
}

export interface MarketSum { key: string; market: string; times: number; totalMinor: number }
/** Money per shop from the expenses themselves, so it agrees with the other screens (receipt discounts, unread rows). */
export function sumMarkets(txns: { merchant?: string | null; amountMinor: number }[]): MarketSum[] {
  return [...groupBy(txns.filter((t) => plain(t.merchant ?? '')), (t) => plain(t.merchant!))]
    .map(([key, ts]) => ({ key, market: usual(ts.map((t) => t.merchant!.trim())), times: ts.length, totalMinor: sumMinor(ts.map((t) => t.amountMinor)) }))
    .sort((a, b) => b.totalMinor - a.totalMinor || a.market.localeCompare(b.market, 'tr'));
}

export interface PriceStory {
  unit: BaseUnit;
  /** Oldest first. */
  points: Purchase[];
  last: Purchase;
  /** The purchase before the last one of the same printed product in the same shop, and the change in tenths of a percent. */
  before: Purchase | null; change: number | null;
  cheapest: Purchase;
}
/** Prices in the unit this product is mostly bought in; null when no price per unit is known. */
export function priceStory(list: Purchase[]): PriceStory | null {
  const priced = list.filter((p) => p.unit && p.unitMinor);
  if (!priced.length) return null;
  const unit = usual(priced.map((p) => p.unit!)) as BaseUnit;
  const points = priced.filter((p) => p.unit === unit).map((p, i) => ({ p, i })).sort((a, b) => a.p.date.localeCompare(b.p.date) || a.i - b.i).map((x) => x.p);
  const last = points[points.length - 1];
  const kind = (p: Purchase) => plain(cleanName(p.raw)).replace(/ /g, '');
  const before = points.filter((p) => p.date < last.date && p.marketKey === last.marketKey && kind(p) === kind(last)).pop() ?? null;
  return {
    unit, points, last, before,
    change: before ? Math.round(((last.unitMinor! - before.unitMinor!) / before.unitMinor!) * 1000) : null,
    cheapest: points.reduce((a, b) => (b.unitMinor! <= a.unitMinor! ? b : a)),
  };
}
