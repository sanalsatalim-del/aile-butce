import { afterEach, describe, expect, it } from 'vitest';
import { catLabel, setLang, t } from '../../src/lib/lang';
import { validateInstallment } from '../../src/lib/loan';
import { formatRate, formatTRY, parseTRY } from '../../src/lib/money';
import { formatDateTR } from '../../src/lib/dates';

describe('language', () => {
  afterEach(() => setLang('tr'));
  it('defaults to Turkish', () => {
    expect(t('Kaydet', 'Simpan')).toBe('Kaydet');
    expect(formatDateTR('2026-03-05')).toBe('5 Mart 2026');
  });
  it('Bahasa Indonesia keeps TRY and the same amount convention', () => {
    setLang('id');
    expect(t('Kaydet', 'Simpan')).toBe('Simpan');
    expect(formatTRY(-123456)).toMatch(/^−₺\s?1\.234,56$/);
    expect(formatRate(40800)).toBe('4,08%');
    expect(formatDateTR('2026-03-05')).toBe('5 Maret 2026');
    expect(parseTRY('1.234,56')).toBe(123456);
    expect(catLabel('Market')).toBe('Belanja harian');
    expect(catLabel('Benim kategorim')).toBe('Benim kategorim'); // user data passes through
    expect(validateInstallment({ totalMinor: 0, termCount: 3, installmentMinor: 100, paidCount: 0, firstPaymentDate: '2026-01-01' } as never)[0]).toBe('Total utang harus lebih dari nol.');
  });
});
