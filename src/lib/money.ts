// Money is always an integer number of kuruş ("minor units"). Never store floats.
// Rates are integers in ppm (parts per million): 4,08 % => 40_800.

import { convert, mainCur, type Cur } from './currency';
import { getLang, locale } from './lang';

export const PPM = 1_000_000n;

/** Integer division of bigints rounded half away from zero (bankers do "yarım yukarı"). */
export function divRound(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error('division by zero');
  const neg = a < 0n !== b < 0n;
  const A = a < 0n ? -a : a;
  const B = b < 0n ? -b : b;
  const q = (A * 2n + B) / (B * 2n);
  return neg ? -q : q;
}

/** amountMinor * ratePpm / 1e6, rounded half-up to kuruş. Exact (BigInt). */
export function applyRate(amountMinor: number, ratePpm: number): number {
  return Number(divRound(BigInt(amountMinor) * BigInt(ratePpm), PPM));
}

/** BigInt kuruş -> number, rejecting values that a JS number cannot hold exactly. */
export function toMinor(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Toplam tutar desteklenen sınırı aştı.');
  return Number(v);
}

/** Exact sum: intermediate values may exceed 2^53; only the final value is range-checked. */
export function sumMinor(values: Iterable<number>): number {
  let s = 0n;
  for (const v of values) s += BigInt(v);
  return toMinor(s);
}

/** Checked addition of kuruş amounts: an aggregate that leaves the exact-integer range is rejected, never rounded. */
export function addMinor(a: number, b: number): number {
  const s = a + b;
  if (!Number.isSafeInteger(s)) throw new RangeError('Toplam tutar desteklenen sınırı aştı.');
  return s;
}

export function assertMinor(n: number, label = 'tutar'): number {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} tam sayı kuruş olmalı: ${n}`);
  return n;
}

/**
 * Parses Turkish formatted input: "1.234,56", "1234,5", "1234.56" (single dot + 1-2 digits is decimal), "-50".
 * Returns kuruş or null if invalid. Exact: works on the digit string, never on floats.
 */
export function parseTRY(input: string): number | null {
  let s = input.trim().replace(/\s|₺|TL/gi, '');
  if (!s) return null;
  let sign = 1;
  if (s.startsWith('-') || s.startsWith('−')) { sign = -1; s = s.slice(1); }
  if (s.includes(',')) {
    // "1.234,56" or "1234,56" only: malformed grouping like "1.2,34" is rejected, not guessed
    const [int, frac, extra] = s.split(',');
    if (extra !== undefined || !/^(\d+|\d{1,3}(\.\d{3})+)$/.test(int) || !/^\d{0,2}$/.test(frac)) return null;
    s = `${int.replace(/\./g, '')}.${frac}`;
  }
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // "1.234" = bin iki yüz otuz dört
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? sign * minor : null;
}

/** "4,08" (percent) => 40800 ppm. Up to 4 decimals. */
export function parseRatePercent(input: string): number | null {
  const s = input.trim().replace('%', '').replace(',', '.');
  const m = /^(\d+)(?:\.(\d{0,4}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 10_000 + Number((m[2] ?? '').padEnd(4, '0'));
}

export function formatRate(ppm: number): string {
  const n = (ppm / 10_000).toLocaleString(locale(), { maximumFractionDigits: 4 });
  return getLang() === 'id' ? n + '%' : '%' + n;
}

// narrowSymbol: "₺", "Rp", "$" (id-ID would otherwise print "TRY"); tr-TR and id-ID group and decimal alike.
const fmts = new Map<string, Intl.NumberFormat>();

/** Amount in `cur`. Converted amounts are approximate and start with "≈"; rupiah has no decimals. */
export function formatIn(minor: number, cur: Cur, opts: { sign?: 'auto' | 'always' } = {}): string {
  const loc = locale();
  let fmt = fmts.get(loc + cur);
  if (!fmt) fmts.set(loc + cur, fmt = new Intl.NumberFormat(loc, { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', ...(cur === 'IDR' ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2 }) }));
  const value = convert(minor, cur);
  const approx = cur === 'TRY' ? '' : '≈';
  const abs = fmt.format(Math.abs(value));
  if (abs === fmt.format(0)) return approx + abs; // zero, or rounds to zero after conversion: no sign
  if (minor < 0) return approx + '−' + abs; // U+2212 real minus sign
  if (opts.sign === 'always') return approx + '+' + abs;
  return approx + abs;
}

/** Display only, in the chosen display currency (TRY by default). sign:'always' shows + for positives; debts are passed negative so they show −. */
export function formatTRY(minor: number, opts: { sign?: 'auto' | 'always' } = {}): string {
  return formatIn(minor, mainCur(), opts);
}

/** Exact TRY regardless of the display setting (reports, backups). */
export const formatTRYExact = (minor: number, opts: { sign?: 'auto' | 'always' } = {}) => formatIn(minor, 'TRY', opts);

/** A receipt's own amount in its own currency (any ISO code), never converted. Whole rupiah print without decimals. */
export function formatMinorIn(minor: number, cur: string): string {
  const whole = cur === 'IDR' && minor % 100 === 0;
  try {
    return new Intl.NumberFormat(locale(), { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(minor / 100);
  } catch { return `${toInputTRY(minor)} ${cur}`; } // not an ISO code
}

/** "₺", "Rp", "$"… for an amount field; the code itself when it is not an ISO currency. */
export function currencySymbol(cur: string): string {
  try {
    return new Intl.NumberFormat(locale(), { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? cur;
  } catch { return cur; }
}

/** Value for <input>: 123456 => "1234,56" */
export function toInputTRY(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const a = Math.abs(minor);
  return `${sign}${Math.trunc(a / 100)},${String(a % 100).padStart(2, '0')}`;
}
