import { afterEach, describe, expect, it, vi } from 'vitest';
import { altCur, currencyKey, loadRates, mainCur, setCurrency, withMain } from '../../src/lib/currency';
import { formatIn, formatTRY, formatTRYExact } from '../../src/lib/money';

describe('display currency', () => {
  afterEach(() => setCurrency({ main: 'TRY', alt: 'none' }));

  it('stays TRY without rates, converts approximately once rates are loaded', async () => {
    setCurrency({ main: 'IDR', alt: 'TRY' });
    expect(mainCur()).toBe('TRY'); // no rate known yet: TRY, no second line
    expect(altCur()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ date: '2026-12-04', rates: { IDR: 360.93, USD: 0.019609 } }) })));
    await loadRates();
    vi.unstubAllGlobals();
    expect(currencyKey()).toBe('IDR-TRY');
    expect(formatTRY(100_000).replace(/\s/g, '')).toBe('≈Rp360.930'); // 1.000 ₺, no decimals
    expect(formatTRY(-25_075).replace(/\s/g, '')).toBe('≈−Rp90.503');
    expect(formatTRYExact(-25_075).replace(/\s/g, '')).toBe('−₺250,75'); // reports keep exact TRY
    expect(formatIn(25_075, 'USD', { sign: 'always' }).replace(/\s/g, '')).toBe('≈+$4,92');
    expect(formatIn(-1, 'USD').replace(/\s/g, '')).toBe('≈$0,00'); // rounds to zero: no sign
    setCurrency({ main: 'TRY', alt: 'IDR' });
    expect(withMain('IDR')).toEqual({ main: 'IDR', alt: 'TRY' }); // picking the currency underneath swaps the two
    expect(withMain('USD')).toEqual({ main: 'USD', alt: 'IDR' });
    setCurrency({ main: 'TRY', alt: 'TRY' });
    expect(altCur()).toBeNull(); // same as main: nothing under the amount
  });
});
