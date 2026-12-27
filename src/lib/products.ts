// Product normalization for future agricultural analysis. Extend the tables; never guess.
// Unknown units/quantities stay null — they are not coerced to 1 or "adet".

import { fold } from './text';

/** Product groups. Stored as written (in purchase_lines.product_key); labels are translated by catLabel(). */
export const PRODUCT_CATEGORIES = ['Meyve ve sebze', 'Et, tavuk ve balık', 'Süt ve kahvaltılık', 'Ekmek ve unlu mamul', 'Temel gıda', 'İçecek', 'Atıştırmalık',
  'Temizlik', 'Kişisel bakım', 'Bebek', 'Ev ve mutfak', 'Evcil hayvan', 'Tarım girdisi', 'Giyim', 'Sağlık', 'Diğer'] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

/** A category written by an AI app ("SÜT VE KAHVALTILIK") → ours, or null when it is not on the list. */
export const matchProductCategory = (s: string | null | undefined): ProductCategory | null =>
  (s && PRODUCT_CATEGORIES.find((c) => fold(c) === fold(s.trim()))) || null;

// Word beginnings on folded names, tried in this order: what decides the group comes before the ingredient
// ("çamaşır suyu" is not water, "domates salçası" and "çikolatalı süt" are not produce or chocolate).
const WORDS: [ProductCategory, string][] = [
  ['Temel gıda', 'zeytinyag'],
  ['Süt ve kahvaltılık', 'krem peynir'],
  ['Meyve ve sebze', 'bal kabagi|balkabagi'],
  ['Ev ve mutfak', 'cay bardagi|cay tabagi'],
  ['Tarım girdisi', 'gubre|ure|tohum|fide|zirai|herbisit|fungisit|insektisit|yem|dap'],
  ['Bebek', 'bebek|bebe|mama|cocuk bezi|prima|sleepy'],
  ['Evcil hayvan', 'kedi|kopek|kus yemi'],
  ['Temizlik', 'camasir|bulasik|deterjan|yumusatici|temizleyici|domestos|cif|cop poseti|tuvalet kagidi|kagit havlu|pecete|islak mendil|sunger|yuzey'],
  ['Kişisel bakım', 'sampuan|sac|dis macunu|dis fircasi|sabun|dus jeli|deodorant|krem|losyon|tiras|hijyenik ped|kolonya|parfum'],
  ['Sağlık', 'ilac|vitamin|agri|bandaj|maske|parasetamol|aspirin'],
  ['İçecek', 'su|maden suyu|soda|kola|gazoz|ayran|meyve suyu|cay|kahve|nescafe|limonata|salgam|fanta|sprite|pepsi|coca|teh|kopi'],
  ['Süt ve kahvaltılık', 'sut|yogurt|peynir|kasar|tereyag|margarin|yumurta|zeytin|bal|recel|kaymak|labne|kefir|tahin|pekmez|telur|susu'],
  ['Atıştırmalık', 'cikolata|biskuvi|kraker|cips|gofret|sakiz|sekerleme|kuruyemis|findik|fistik|cekirdek|dondurma|kek'],
  ['Temel gıda', 'makarna|pirinc|bulgur|un|seker|tuz|salca|domates salcasi|aycicek|zeytinyag|yag|sivi yag|mercimek|nohut|fasulye|irmik|baharat|karabiber|sirke|konserve|corba|eriste|beras|minyak|gula|mie|indomie'],
  ['Ekmek ve unlu mamul', 'ekmek|simit|pogaca|borek|yufka|lavas|pide|pasta|roti'],
  ['Et, tavuk ve balık', 'et|dana|kuzu|kiyma|tavuk|pilic|hindi|balik|hamsi|somon|sucuk|salam|sosis|pastirma|kofte|ayam|ikan|daging'],
  ['Meyve ve sebze', 'domates|salatalik|biber|patates|sogan|sarimsak|havuc|kabak|patlican|marul|maydanoz|ispanak|lahana|limon|elma|armut|muz|portakal|mandalina|uzum|karpuz|kavun|cilek|kiraz|seftali|kayisi|nar|avokado|mantar|roka|dereotu|pirasa|brokoli|pisang|bawang|cabai|wortel'],
  ['Ev ve mutfak', 'tabak|bardak|tencere|tava|catal|kasik|bicak|ampul|pil|mum|strec|folyo|poset|saklama kabi|havlu'],
  ['Giyim', 'corap|tisort|pantolon|gomlek|kazak|ayakkabi|terlik|atlet'],
];
/** Short words that begin many others must match whole ("su" ≠ "sucuk"); longer ones may carry a suffix. */
const RULES = WORDS.map(([c, w]) => [c, new RegExp(`(?:^| )(?:${w.split('|').map((x) => (x.length <= 4 ? `${x}(?= |$)` : x)).join('|')})`)] as const);

/** Suggests a group from the printed name; null when no word is known. The user confirms or changes it. */
export function suggestProductCategory(rawName: string): ProductCategory | null {
  const n = fold(rawName).replace(/[^a-z0-9]+/g, ' ').trim();
  return RULES.find(([, re]) => re.test(n))?.[0] ?? null;
}

export type BaseUnit = 'kg' | 'l' | 'adet';

/** printed unit (normalized lowercase) → [canonical unit, base unit, factor to base as decimal string] */
export const UNIT_TABLE: Record<string, [string, BaseUnit, string]> = {
  kg: ['kg', 'kg', '1'], kilo: ['kg', 'kg', '1'], kilogram: ['kg', 'kg', '1'], kgm: ['kg', 'kg', '1'],
  g: ['g', 'kg', '0.001'], gr: ['g', 'kg', '0.001'], gram: ['g', 'kg', '0.001'],
  ton: ['ton', 'kg', '1000'],
  l: ['l', 'l', '1'], lt: ['l', 'l', '1'], litre: ['l', 'l', '1'], ltr: ['l', 'l', '1'],
  ml: ['ml', 'l', '0.001'], cl: ['cl', 'l', '0.01'],
  ad: ['adet', 'adet', '1'], adet: ['adet', 'adet', '1'], ade: ['adet', 'adet', '1'], pcs: ['adet', 'adet', '1'], 'x': ['adet', 'adet', '1'],
};

export function normalizeName(raw: string): string {
  return raw.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}%.,]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeUnit(raw: string | null): { unit: string | null; base: BaseUnit | null; factor: string | null } {
  if (!raw) return { unit: null, base: null, factor: null };
  const k = raw.toLocaleLowerCase('tr-TR').replace(/[.\s]/g, '');
  const hit = UNIT_TABLE[k];
  return hit ? { unit: hit[0], base: hit[1], factor: hit[2] } : { unit: null, base: null, factor: null };
}

/** Exact decimal multiply of two decimal strings → decimal string (no floats). */
export function mulDecimal(a: string, b: string): string {
  const parse = (s: string) => { const [i, f = ''] = s.split('.'); return { n: BigInt(i + f), scale: f.length }; };
  const x = parse(a), y = parse(b);
  const scale = x.scale + y.scale;
  let s = (x.n * y.n).toString().padStart(scale + 1, '0');
  if (scale) s = s.slice(0, -scale) + '.' + s.slice(-scale);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

export function parseQuantity(raw: string | null): string | null {
  if (raw === null) return null;
  const s = raw.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(s) ? s : null;
}

export interface PurchaseLine {
  rawName: string;
  normalizedName: string;
  quantity: string | null;
  unitRaw: string | null;
  unit: string | null;
  baseUnit: BaseUnit | null;
  baseQuantity: string | null;
  unitPriceMinor: number | null;
  discountMinor: number | null;
  lineTotalMinor: number | null;
  /** Product group (PRODUCT_CATEGORIES); null = not classified. */
  productKey: string | null;
}

export function toPurchaseLine(l: { rawName: string; quantity: string | null; unit: string | null; unitPriceMinor: number | null; discountMinor: number | null; lineTotalMinor: number | null; category?: string | null }): PurchaseLine {
  const q = parseQuantity(l.quantity);
  const u = normalizeUnit(l.unit);
  return {
    rawName: l.rawName,
    normalizedName: normalizeName(l.rawName),
    quantity: q,
    unitRaw: l.unit,
    unit: u.unit,
    baseUnit: u.base,
    baseQuantity: q !== null && u.factor ? mulDecimal(q, u.factor) : null,
    unitPriceMinor: l.unitPriceMinor,
    discountMinor: l.discountMinor,
    lineTotalMinor: l.lineTotalMinor,
    productKey: l.category || null,
  };
}
