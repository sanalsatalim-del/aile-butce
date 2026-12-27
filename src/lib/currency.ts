// Display currency, React-free like lang.ts. Data is always TRY (kuruş); this only changes how amounts are shown.
// Rates: European Central Bank daily reference rates via frankfurter.dev (free, no key, CORS open; no user data is sent).
export type Cur = 'TRY' | 'IDR' | 'USD';
export type Rates = { date: string; IDR: number; USD: number }; // units of currency per 1 TRY

const KEY = 'currency';
const RATES_KEY = 'currency-rates';
const RATES_URL = 'https://api.frankfurter.dev/v1/latest?base=TRY&symbols=IDR,USD';

type Settings = { main: Cur; alt: Cur | 'none' };
const isCur = (x: unknown): x is Cur => x === 'TRY' || x === 'IDR' || x === 'USD';

function read<T>(key: string): T | null {
  try { const s = globalThis.localStorage?.getItem(key); return s ? (JSON.parse(s) as T) : null; } catch { return null; }
}
function write(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode: this session only */ }
}

function validRates(r: Rates | null): r is Rates {
  return !!r && typeof r.date === 'string' && r.IDR > 0 && r.USD > 0;
}

let rates: Rates | null = read<Rates>(RATES_KEY);
if (!validRates(rates)) rates = null;
const saved = read<Settings>(KEY);
let settings: Settings = { main: isCur(saved?.main) ? saved.main : 'TRY', alt: isCur(saved?.alt) ? saved.alt : 'none' };

export const getRates = () => rates;
export const getCurrency = () => settings;
/** Currency amounts are shown in now: falls back to TRY while no rate is known. */
export const mainCur = (): Cur => (rates ? settings.main : 'TRY');
/** Second, approximate currency under an amount, or null. */
export const altCur = (): Cur | null => (rates && settings.alt !== 'none' && settings.alt !== mainCur() ? settings.alt : null);

/** Key that changes whenever displayed amounts would change (App remounts on it, like on a language change). */
export const currencyKey = () => `${mainCur()}-${altCur() ?? ''}`;

const listeners = new Set<() => void>();
export function subscribeCurrency(f: () => void) {
  listeners.add(f);
  return () => { listeners.delete(f); };
}

/** Today's rates, cached for the day. Throws when offline and nothing is cached. */
export async function loadRates(): Promise<Rates> {
  const fresh = rates && Date.now() - (read<number>(RATES_KEY + '-at') ?? 0) < 12 * 3600_000;
  if (fresh) return rates!;
  try {
    const res = await fetch(RATES_URL, { signal: AbortSignal.timeout(10_000) }); // a hung request must not lock the pickers
    const j = (await res.json()) as { date: string; rates: { IDR: number; USD: number } };
    const next = { date: j.date, IDR: j.rates.IDR, USD: j.rates.USD };
    if (!validRates(next)) throw new Error('bad rates');
    write(RATES_KEY, next);
    write(RATES_KEY + '-at', Date.now());
    rates = next; // no notify: a background refresh must not remount the screens mid-edit; shown from the next change/load
    return next;
  } catch (e) {
    if (rates) return rates;
    throw e;
  }
}

/** New main currency, from what is shown now; picking the currency shown underneath swaps the two. */
export function withMain(main: Cur): Settings {
  const alt = altCur();
  return { main, alt: alt === main ? mainCur() : alt ?? 'none' };
}

export function setCurrency(next: Settings) {
  settings = next;
  write(KEY, next);
  listeners.forEach((f) => f());
}

/** TRY kuruş → whole units of `cur` (float). */
export function convert(minor: number, cur: Cur): number {
  const tl = minor / 100;
  return cur === 'TRY' || !rates ? tl : tl * rates[cur];
}
