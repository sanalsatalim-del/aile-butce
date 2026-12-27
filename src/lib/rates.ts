import type { RateSource } from './types';
import { t } from './lang';

/**
 * Default rates offered in forms. Every value is editable per account, and each records its source and
 * effective date. "verified: false" = taken from secondary sources; confirm against the official text
 * (Resmî Gazete / TCMB) or your bank contract before relying on it. See docs/CALCULATIONS.md.
 */
export interface RateRule { ppm: number; source: RateSource; verified: boolean; note: string }

export const RATE_DEFAULTS = {
  kmhMonthlyMax: {
    ppm: 40_800,
    verified: false,
    // getters: the note follows the UI language; source.label is copied into account data, so it stays as written
    get note() { return t('TCMB azami KMH/nakit avans akdi faizi; 1 Aralık 2026 itibarıyla %4,25 → %4,08 (haber kaynakları). Bankanızın uyguladığı oran daha düşük olabilir.', 'Bunga maksimum KMH/tarik tunai TCMB; per 1 Desember 2026 4,25% → 4,08% (sumber berita). Tarif yang diterapkan bank Anda bisa lebih rendah.'); },
    source: { label: 'TCMB azami KMH faizi (haber kaynaklı)', url: 'https://www.tcmb.gov.tr', effectiveFrom: '2026-12-01' },
  },
  kkdfConsumer: {
    ppm: 150_000,
    verified: false,
    get note() { return t('Tüketici (ihtiyaç/taşıt) kredilerinde faiz üzerinden KKDF %15; konut kredisinde %0 (yürürlük tarihi yaklaşık).', 'KKDF 15% atas bunga pada pinjaman konsumen (kebutuhan/kendaraan); 0% pada KPR (tanggal berlaku perkiraan).'); },
    source: { label: 'KKDF tüketici kredisi (ikincil kaynak)', url: 'https://www.resmigazete.gov.tr', effectiveFrom: '2023-07-01' },
  },
  bsmvConsumer: {
    ppm: 150_000,
    verified: false,
    get note() { return t('Tüketici kredilerinde faiz üzerinden BSMV %15 (2023 ikinci yarısında %10’dan artırıldı; yürürlük tarihi yaklaşık). Konut kredisi muaf.', 'BSMV 15% atas bunga pada pinjaman konsumen (naik dari 10% pada paruh kedua 2023; tanggal berlaku perkiraan). KPR dikecualikan.'); },
    source: { label: 'BSMV tüketici kredisi (ikincil kaynak)', url: 'https://www.resmigazete.gov.tr', effectiveFrom: '2023-07-01' },
  },
} satisfies Record<string, RateRule>;
